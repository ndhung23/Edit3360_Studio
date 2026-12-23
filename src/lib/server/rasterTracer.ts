import sharp from "sharp";
import { Clipper, EndType, FillRule, JoinType, Paths64 } from "clipper2-js";
import type {
  Layer,
  ObjectRole,
  Point2D,
  PolygonShape,
  VectorObject,
} from "@/types/embroidery";
import {
  CLIPPER_SCALE,
  paths64ToShapes,
  polygonAreaMm2,
  shapeToPaths64,
  shapesToPaths64,
  toPath64,
} from "@/lib/clipperService";
import { computeAdaptiveFillAngleDeg } from "@/lib/server/stitchOptimizer";
import { deltaE2000, matchThreadSpools } from "@/lib/threadCatalog";

export interface RasterTraceOptions {
  targetWidthMm?: number;
  maxColors?: number;
  ignoreWhiteBg?: boolean;
  omitLargeEnclosedWhite?: boolean;
  simplifyEpsilonMm?: number;
  minAreaMm2?: number;
  overlapMm?: number;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

function rgbToHex({ r, g, b }: RGB): string {
  const rr = Math.max(0, Math.min(255, Math.round(r))).toString(16).padStart(2, "0");
  const gg = Math.max(0, Math.min(255, Math.round(g))).toString(16).padStart(2, "0");
  const bb = Math.max(0, Math.min(255, Math.round(b))).toString(16).padStart(2, "0");
  return `#${rr}${gg}${bb}`;
}

function colorDistSq(a: RGB, b: RGB): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return dr * dr + dg * dg + db * db;
}

/**
 * Deterministic K-Means color quantization on interior (non-anti-aliased) pixels,
 * then assigns all foreground pixels to their nearest pure core centroid.
 */
function quantizeCoreColors(
  allFgPixels: RGB[],
  interiorPixels: RGB[],
  k: number
): { centroids: RGB[]; labels: Int32Array } {
  const rawSample = interiorPixels.length >= 20 ? interiorPixels : allFgPixels;
  // Subsample large high-res images during K-Means iterations for fast (<150ms) convergence
  const stride = Math.max(1, Math.floor(rawSample.length / 40000));
  const sample = stride > 1 ? rawSample.filter((_, idx) => idx % stride === 0) : rawSample;
  const sn = sample.length;
  const n = allFgPixels.length;
  const labels = new Int32Array(n);
  if (n === 0 || sn === 0) return { centroids: [], labels };

  const actualK = Math.min(k, sn);
  const centroids: RGB[] = [{ ...sample[0] }];

  // Farthest-first initialization on core interior pixels
  const minDist = new Float64Array(sn).fill(Infinity);
  for (let c = 1; c < actualK; c++) {
    let farthestIdx = 0;
    let farthestDist = -1;
    const prev = centroids[c - 1];
    for (let i = 0; i < sn; i++) {
      const d = colorDistSq(sample[i], prev);
      if (d < minDist[i]) minDist[i] = d;
      if (minDist[i] > farthestDist) {
        farthestDist = minDist[i];
        farthestIdx = i;
      }
    }
    centroids.push({ ...sample[farthestIdx] });
  }

  // 8 K-Means iterations on interior pixels only (prevents AA halo centroids)
  for (let iter = 0; iter < 8; iter++) {
    const sums = Array.from({ length: actualK }, () => ({ r: 0, g: 0, b: 0, count: 0 }));
    for (let i = 0; i < sn; i++) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < actualK; c++) {
        const d = colorDistSq(sample[i], centroids[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      sums[bestC].r += sample[i].r;
      sums[bestC].g += sample[i].g;
      sums[bestC].b += sample[i].b;
      sums[bestC].count++;
    }
    for (let c = 0; c < actualK; c++) {
      if (sums[c].count > 0) {
        centroids[c] = {
          r: sums[c].r / sums[c].count,
          g: sums[c].g / sums[c].count,
          b: sums[c].b / sums[c].count,
        };
      }
    }
  }

  // Merge perceptually close centroids (CIELAB ΔE2000 < 6.0)
  const merged: RGB[] = [];
  for (let c = 0; c < actualK; c++) {
    const exists = merged.some((m) => deltaE2000(centroids[c], m) < 6.0);
    if (!exists) {
      merged.push(centroids[c]);
    }
  }

  // Assign every foreground pixel (including AA edge pixels) to nearest core centroid
  for (let i = 0; i < n; i++) {
    let bestC = 0;
    let bestD = Infinity;
    for (let c = 0; c < merged.length; c++) {
      const d = colorDistSq(allFgPixels[i], merged[c]);
      if (d < bestD) {
        bestD = d;
        bestC = c;
      }
    }
    labels[i] = bestC;
  }

  // Absorb tiny minority clusters (< 0.5% of foreground) into nearest major centroid
  const counts = new Int32Array(merged.length);
  for (let i = 0; i < n; i++) counts[labels[i]]++;
  const minClusterPixels = Math.max(12, Math.floor(n * 0.005));
  const majorIds = merged
    .map((_, idx) => idx)
    .filter((idx) => counts[idx] >= minClusterPixels);

  if (majorIds.length > 0 && majorIds.length < merged.length) {
    const remap = new Int32Array(merged.length);
    for (let c = 0; c < merged.length; c++) {
      if (counts[c] >= minClusterPixels) {
        remap[c] = c;
      } else {
        let bestM = majorIds[0];
        let bestD = Infinity;
        for (const m of majorIds) {
          const d = colorDistSq(merged[c], merged[m]);
          if (d < bestD) {
            bestD = d;
            bestM = m;
          }
        }
        remap[c] = bestM;
      }
    }
    for (let i = 0; i < n; i++) {
      labels[i] = remap[labels[i]];
    }
  }

  return { centroids: merged, labels };
}

/**
 * Extracts closed boundary loops from a binary mask using Marching Squares
 * (midpoint edge interpolation) so horizontal/vertical edges stay straight
 * and curves/diagonals are smooth without pixel stair-stepping.
 */
function traceMaskContours(mask: Uint8Array, w: number, h: number): Point2D[][] {
  const isInside = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= w || y >= h) return 0;
    return mask[y * w + x] === 1 ? 1 : 0;
  };

  // Directed segments between edge midpoints (using integer 2x coordinates to avoid float key issues)
  // Edge midpoints in 2x grid:
  // Top:    (2*x + 1, 2*y)
  // Right:  (2*x + 2, 2*y + 1)
  // Bottom: (2*x + 1, 2*y + 2)
  // Left:   (2*x,     2*y + 1)
  const nextMap = new Map<string, { nx: number; ny: number }[]>();

  const addSeg = (x0: number, y0: number, x1: number, y1: number) => {
    const k = `${x0},${y0}`;
    const list = nextMap.get(k) ?? [];
    list.push({ nx: x1, ny: y1 });
    nextMap.set(k, list);
  };

  for (let y = -1; y < h; y++) {
    for (let x = -1; x < w; x++) {
      const tl = isInside(x, y);
      const tr = isInside(x + 1, y);
      const br = isInside(x + 1, y + 1);
      const bl = isInside(x, y + 1);
      const code = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (code === 0 || code === 15) continue;

      const tx = 2 * x + 1, ty = 2 * y;
      const rx = 2 * x + 2, ry = 2 * y + 1;
      const bx = 2 * x + 1, by = 2 * y + 2;
      const lx = 2 * x,     ly = 2 * y + 1;

      // Keep inside on the right-hand side of directed segments
      switch (code) {
        case 1:  addSeg(lx, ly, bx, by); break;
        case 2:  addSeg(bx, by, rx, ry); break;
        case 3:  addSeg(lx, ly, rx, ry); break;
        case 4:  addSeg(rx, ry, tx, ty); break;
        case 5:  addSeg(lx, ly, tx, ty); addSeg(rx, ry, bx, by); break;
        case 6:  addSeg(bx, by, tx, ty); break;
        case 7:  addSeg(lx, ly, tx, ty); break;
        case 8:  addSeg(tx, ty, lx, ly); break;
        case 9:  addSeg(tx, ty, bx, by); break;
        case 10: addSeg(tx, ty, rx, ry); addSeg(bx, by, lx, ly); break;
        case 11: addSeg(tx, ty, rx, ry); break;
        case 12: addSeg(rx, ry, lx, ly); break;
        case 13: addSeg(rx, ry, bx, by); break;
        case 14: addSeg(bx, by, lx, ly); break;
      }
    }
  }

  const loops: Point2D[][] = [];
  const used = new Set<string>();

  for (const [startKey, outs] of nextMap.entries()) {
    for (const first of outs) {
      const firstId = `${startKey}->${first.nx},${first.ny}`;
      if (used.has(firstId)) continue;

      const [sx, sy] = startKey.split(",").map(Number);
      const loop: Point2D[] = [{ x: sx / 2, y: sy / 2 }];
      used.add(firstId);

      let cx = first.nx;
      let cy = first.ny;
      let guard = 0;

      while ((cx !== sx || cy !== sy) && guard < w * h * 4) {
        guard++;
        loop.push({ x: cx / 2, y: cy / 2 });
        const cands = nextMap.get(`${cx},${cy}`);
        const chosen = cands?.find((e) => !used.has(`${cx},${cy}->${e.nx},${e.ny}`));
        if (!chosen) break;
        used.add(`${cx},${cy}->${chosen.nx},${chosen.ny}`);
        cx = chosen.nx;
        cy = chosen.ny;
      }

      if (loop.length >= 4) {
        loops.push(loop);
      }
    }
  }

  return loops;
}

/**
 * VTracer-style corner-preserving smoothing:
 * Locks sharp corners (turn angle >= cornerThresholdDeg) so serifs & 90-deg edges
 * stay crisp, while smoothing curved segments using Chaikin relaxation.
 */
function smoothContourPreserveCorners(
  pts: Point2D[],
  cornerThresholdDeg = 52,
  iterations = 2
): Point2D[] {
  if (pts.length < 4) return pts;
  const cosThresh = Math.cos((cornerThresholdDeg * Math.PI) / 180);

  let current = pts;
  for (let iter = 0; iter < iterations; iter++) {
    const n = current.length;
    const isCorner = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      const prev = current[(i - 1 + n) % n];
      const curr = current[i];
      const next = current[(i + 1) % n];

      const v1x = curr.x - prev.x;
      const v1y = curr.y - prev.y;
      const v2x = next.x - curr.x;
      const v2y = next.y - curr.y;
      const len1 = Math.hypot(v1x, v1y);
      const len2 = Math.hypot(v2x, v2y);

      if (len1 < 1e-6 || len2 < 1e-6) {
        isCorner[i] = 1;
        continue;
      }

      const dot = (v1x * v2x + v1y * v2y) / (len1 * len2);
      if (dot < cosThresh) {
        isCorner[i] = 1;
      }
    }

    const nextPts: Point2D[] = [];
    for (let i = 0; i < n; i++) {
      if (isCorner[i]) {
        nextPts.push(current[i]);
      } else {
        const prev = current[(i - 1 + n) % n];
        const curr = current[i];
        const next = current[(i + 1) % n];
        nextPts.push({
          x: 0.25 * prev.x + 0.5 * curr.x + 0.25 * next.x,
          y: 0.25 * prev.y + 0.5 * curr.y + 0.25 * next.y,
        });
      }
    }
    current = nextPts;
  }

  return current;
}

export async function traceRasterToVectors(
  imageBuffer: Buffer,
  options: RasterTraceOptions = {}
): Promise<{
  layers: Layer[];
  objects: VectorObject[];
  widthMm: number;
  heightMm: number;
  previewDataUrl: string;
}> {
  const targetWidthMm = options.targetWidthMm ?? 90;
  const maxColors = Math.max(2, Math.min(15, options.maxColors ?? 8));
  const ignoreWhiteBg = options.ignoreWhiteBg ?? true;
  const omitLargeEnclosedWhite = options.omitLargeEnclosedWhite ?? ignoreWhiteBg;
  const simplifyEpsilonMm = options.simplifyEpsilonMm ?? 0.04;
  const minAreaMm2 = options.minAreaMm2 ?? 0.65;
  const overlapMm = options.overlapMm ?? 0.35;

  // Resize with Mitchell kernel up to 1800px for crisp small emblems & lettering
  const resized = sharp(imageBuffer)
    .resize({
      width: 1800,
      height: 1800,
      fit: "inside",
      withoutEnlargement: true,
      kernel: sharp.kernel.mitchell,
    })
    .ensureAlpha();

  const { data, info } = await resized.raw().toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;

  const scale = targetWidthMm / w;
  const heightMm = Number((h * scale).toFixed(2));

  // Generate base64 preview of original image
  const pngBuf = await sharp(imageBuffer)
    .resize({ width: 800, height: 800, fit: "inside", withoutEnlargement: true })
    .png()
    .toBuffer();
  const previewDataUrl = `data:image/png;base64,${pngBuf.toString("base64")}`;

  // Detect whether image uses alpha transparency (so white pixels are foreground, not background)
  let transparentCount = 0;
  for (let i = 0; i < w * h; i++) {
    if (data[i * 4 + 3] < 128) transparentCount++;
  }
  const hasAlphaBg = transparentCount > w * h * 0.02;

  // Check if opaque image has a uniform border/corner background (white, light gray, or solid backdrop)
  const cornerIdx = [0, w - 1, (h - 1) * w, h * w - 1];
  const cornerColors = cornerIdx.map((idx) => ({
    r: data[idx * 4],
    g: data[idx * 4 + 1],
    b: data[idx * 4 + 2],
  }));
  const bgRef = cornerColors[0];
  const cornersMatch =
    cornerColors.filter((c) => colorDistSq(c, bgRef) < 28 * 28).length >= 3;

  // Flood-fill exterior background from image borders so enclosed interior colors are preserved
  const bgMask = new Uint8Array(w * h);
  if (ignoreWhiteBg && !hasAlphaBg && cornersMatch) {
    const queue = new Int32Array(w * h);
    let head = 0;
    let tail = 0;
    const tryEnqueue = (x: number, y: number) => {
      const idx = y * w + x;
      if (bgMask[idx] === 1) return;
      if (data[idx * 4 + 3] < 128) {
        bgMask[idx] = 1;
        queue[tail++] = idx;
        return;
      }
      const px = { r: data[idx * 4], g: data[idx * 4 + 1], b: data[idx * 4 + 2] };
      if (colorDistSq(px, bgRef) < 32 * 32) {
        bgMask[idx] = 1;
        queue[tail++] = idx;
      }
    };
    for (let x = 0; x < w; x++) {
      tryEnqueue(x, 0);
      tryEnqueue(x, h - 1);
    }
    for (let y = 1; y < h - 1; y++) {
      tryEnqueue(0, y);
      tryEnqueue(w - 1, y);
    }
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % w;
      const y = (idx - x) / w;
      if (x > 0) tryEnqueue(x - 1, y);
      if (x < w - 1) tryEnqueue(x + 1, y);
      if (y > 0) tryEnqueue(x, y - 1);
      if (y < h - 1) tryEnqueue(x, y + 1);
    }
  }

  // A common logo source has a transparent or white page margin, a dark
  // rectangular artwork field, and a large enclosed white region that
  // represents the garment. Looking only at corner color misses that face.
  // Detect large enclosed white components independently from the exterior
  // background; small white details remain thread regions even on PNG alpha.
  const omittedWhiteFabricMask = new Uint8Array(w * h);
  if (omitLargeEnclosedWhite) {
    const whiteVisited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    const minFabricPixels = Math.floor(w * h * 0.2);
    for (let seed = 0; seed < w * h; seed++) {
      if (whiteVisited[seed] || bgMask[seed]) continue;
      const seedOffset = seed * 4;
      if (
        data[seedOffset + 3] < 128 ||
        data[seedOffset] < 238 ||
        data[seedOffset + 1] < 238 ||
        data[seedOffset + 2] < 238
      ) continue;

      let head = 0;
      let tail = 0;
      let touchesCanvasEdge = false;
      queue[tail++] = seed;
      whiteVisited[seed] = 1;
      while (head < tail) {
        const idx = queue[head++];
        const x = idx % w;
        const y = (idx - x) / w;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touchesCanvasEdge = true;
        const neighbors = [idx - 1, idx + 1, idx - w, idx + w];
        for (const next of neighbors) {
          if (next < 0 || next >= w * h) continue;
          const nx = next % w;
          if (Math.abs(nx - x) > 1) continue; // prevent wrapping across row boundaries
          const offset = next * 4;
          if (whiteVisited[next] || bgMask[next]) continue;
          if (
            data[offset + 3] >= 128 &&
            data[offset] >= 238 &&
            data[offset + 1] >= 238 &&
            data[offset + 2] >= 238
          ) {
            whiteVisited[next] = 1;
            queue[tail++] = next;
          }
        }
      }

      if (!touchesCanvasEdge && tail >= minFabricPixels) {
        for (let i = 0; i < tail; i++) omittedWhiteFabricMask[queue[i]] = 1;
      }
    }
  }

  // Collect foreground pixels & identify flat (non-anti-aliased) interior pixels
  const fgPixels: RGB[] = [];
  const interiorPixels: RGB[] = [];
  const fgIndices: number[] = [];

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = data[i * 4 + 3];
      if (a < 128 || bgMask[i] === 1) continue;
      const r = data[i * 4];
      const g = data[i * 4 + 1];
      const b = data[i * 4 + 2];
      if (omittedWhiteFabricMask[i]) continue;
      const rgb = { r, g, b };
      fgPixels.push(rgb);
      fgIndices.push(i);

      // Check if pixel matches its 4-neighbors (flat interior vs anti-aliased edge)
      if (x > 0 && x < w - 1 && y > 0 && y < h - 1) {
        const n1 = (y * w + (x - 1)) * 4;
        const n2 = (y * w + (x + 1)) * 4;
        const n3 = ((y - 1) * w + x) * 4;
        const n4 = ((y + 1) * w + x) * 4;
        const flat =
          colorDistSq(rgb, { r: data[n1], g: data[n1 + 1], b: data[n1 + 2] }) < 18 * 18 &&
          colorDistSq(rgb, { r: data[n2], g: data[n2 + 1], b: data[n2 + 2] }) < 18 * 18 &&
          colorDistSq(rgb, { r: data[n3], g: data[n3 + 1], b: data[n3 + 2] }) < 18 * 18 &&
          colorDistSq(rgb, { r: data[n4], g: data[n4 + 1], b: data[n4 + 2] }) < 18 * 18;
        if (flat) {
          interiorPixels.push(rgb);
        }
      }
    }
  }

  if (fgPixels.length === 0) {
    return { layers: [], objects: [], widthMm: targetWidthMm, heightMm, previewDataUrl };
  }

  const { centroids, labels } = quantizeCoreColors(fgPixels, interiorPixels, maxColors);
  const pixelCluster = new Int32Array(w * h).fill(-1);
  for (let i = 0; i < fgIndices.length; i++) {
    pixelCluster[fgIndices[i]] = labels[i];
  }

  // 2-pass 3x3 majority/mode despeckle on foreground cluster labels to remove AA fringe noise
  const cleanedCluster = new Int32Array(pixelCluster);
  for (let pass = 0; pass < 2; pass++) {
    const minSameToKeep = pass === 0 ? 2 : 1;
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        const cur = pixelCluster[idx];
        if (cur < 0) continue;
        let sameCount = 0;
        const votes = new Map<number, number>();
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nv = pixelCluster[(y + dy) * w + (x + dx)];
            if (nv >= 0) {
              if (nv === cur) sameCount++;
              votes.set(nv, (votes.get(nv) ?? 0) + 1);
            }
          }
        }
        if (sameCount <= minSameToKeep && votes.size > 0) {
          let bestLabel = cur;
          let bestVotes = 0;
          for (const [lbl, cnt] of votes.entries()) {
            if (cnt > bestVotes) {
              bestVotes = cnt;
              bestLabel = lbl;
            }
          }
          if (pass > 0 || bestVotes >= 4) {
            cleanedCluster[idx] = bestLabel;
          }
        }
      }
    }
    pixelCluster.set(cleanedCluster);
  }

  const ringPerimeterMm = (pts: Point2D[]): number => {
    if (pts.length < 2) return 0;
    let p = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      p += Math.hypot(b.x - a.x, b.y - a.y);
    }
    return p;
  };

  interface TracedCluster {
    cIdx: number;
    hex: string;
    rgb: RGB;
    shapes: PolygonShape[];
    totalAreaMm2: number;
    avgWidthMm: number;
    role: ObjectRole;
  }

  const tracedClusters: TracedCluster[] = [];

  for (let cIdx = 0; cIdx < centroids.length; cIdx++) {
    let count = 0;
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      if (pixelCluster[i] === cIdx) {
        mask[i] = 1;
        count++;
      }
    }
    if (count < 6) continue;

    const hex = rgbToHex(centroids[cIdx]);
    const rawLoops = traceMaskContours(mask, w, h);
    if (rawLoops.length === 0) continue;

    // Convert pixel coords to centered mm coords & run Clipper2 EvenOdd union first
    // so straight edges collapse cleanly before corner-preserving curve smoothing
    // Filter out tiny pixel-speck loops before Clipper.Union to avoid O(N^2) union on textured images
    const minPreUnionAreaMm2 = minAreaMm2 * 0.2;
    const paths64 = new Paths64();
    for (const loop of rawLoops) {
      if (loop.length < 3) continue;
      const mmPts = loop.map((p) => ({
        x: (p.x - w / 2) * scale,
        y: (p.y - h / 2) * scale,
      }));
      let area2 = 0;
      for (let i = 0; i < mmPts.length; i++) {
        const a = mmPts[i];
        const b = mmPts[(i + 1) % mmPts.length];
        area2 += a.x * b.y - b.x * a.y;
      }
      if (Math.abs(area2) * 0.5 >= minPreUnionAreaMm2) {
        paths64.push(toPath64(mmPts));
      }
    }

    if (paths64.length === 0) continue;
    const preSimplified = Clipper.simplifyPaths(paths64, simplifyEpsilonMm * CLIPPER_SCALE, true);
    const unified = Clipper.Union(preSimplified, undefined, FillRule.EvenOdd);
    const cleaned = Clipper.simplifyPaths(unified, simplifyEpsilonMm * CLIPPER_SCALE, true);
    const rawShapes: PolygonShape[] = paths64ToShapes(cleaned).filter(
      (s) => polygonAreaMm2(s.outer) >= minAreaMm2
    );
    const shapes: PolygonShape[] = rawShapes.map((s) => ({
      outer: smoothContourPreserveCorners(s.outer, 45, 2),
      holes: s.holes.map((h) => smoothContourPreserveCorners(h, 45, 2)),
    }));

    if (shapes.length === 0) continue;

    let totalAreaMm2 = 0;
    let totalEffAreaMm2 = 0;
    let totalEffPerimMm = 0;
    let maxSolidAreaMm2 = 0;
    for (const s of shapes) {
      const outerArea = polygonAreaMm2(s.outer);
      const outerPerim = ringPerimeterMm(s.outer);
      let holeArea = 0;
      let holePerim = 0;
      for (const h of s.holes) {
        holeArea += polygonAreaMm2(h);
        holePerim += ringPerimeterMm(h);
      }
      const netArea = Math.max(0, outerArea - holeArea);
      totalAreaMm2 += netArea;
      // Hollow frames/outlines (large hole > 35% of outer) use net area & full perimeter for true wall thickness;
      // solid fills with small emblem holes use outer area & outer perimeter so emblems don't shrink fill width.
      const isHollowFrame = holeArea > outerArea * 0.35;
      totalEffAreaMm2 += isHollowFrame ? netArea : outerArea;
      totalEffPerimMm += isHollowFrame ? outerPerim + holePerim : outerPerim;
      if (!isHollowFrame && netArea > maxSolidAreaMm2) {
        maxSolidAreaMm2 = netArea;
      }
    }

    const avgWidthMm =
      totalEffPerimMm > 1e-3 ? (2 * totalEffAreaMm2) / totalEffPerimMm : 0;
    const rgb = centroids[cIdx];
    const luminance = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;

    let role: ObjectRole = "fill";
    if (
      (avgWidthMm <= 3.8 && maxSolidAreaMm2 < 45) ||
      (avgWidthMm <= 4.8 && luminance < 75 && maxSolidAreaMm2 < 60)
    ) {
      role = "border";
    } else if (totalAreaMm2 < 12.0) {
      role = "detail";
    }

    tracedClusters.push({
      cIdx,
      hex,
      rgb,
      shapes,
      totalAreaMm2,
      avgWidthMm,
      role,
    });
  }

  // Sort by sew-order role (fill -> detail -> border), then largest area first within each role
  const rolePriority: Record<ObjectRole, number> = {
    fill: 0,
    detail: 1,
    border: 2,
  };
  tracedClusters.sort((a, b) => {
    const pDiff = rolePriority[a.role] - rolePriority[b.role];
    if (pDiff !== 0) return pDiff;
    return b.totalAreaMm2 - a.totalAreaMm2;
  });

  // Apply explicit vector overlap: underlying fills extend under upper layers without bloating outer silhouette
  if (overlapMm > 0.05 && tracedClusters.length > 1) {
    for (let i = 0; i < tracedClusters.length - 1; i++) {
      const cur = tracedClusters[i];
      if (cur.role === "border") continue; // Satin borders stay centered on their boundary

      const upperShapes: PolygonShape[] = [];
      for (let j = i + 1; j < tracedClusters.length; j++) {
        for (const us of tracedClusters[j].shapes) {
          if (polygonAreaMm2(us.outer) >= 1.5) upperShapes.push(us);
        }
      }
      if (upperShapes.length === 0) continue;

      const upperPaths = Clipper.Union(shapesToPaths64(upperShapes), undefined, FillRule.NonZero);
      const updatedShapes: PolygonShape[] = [];

      for (const s of cur.shapes) {
        if (polygonAreaMm2(s.outer) < 1.5) {
          updatedShapes.push(s);
          continue;
        }
        const origPaths = Clipper.Union(shapeToPaths64(s), undefined, FillRule.NonZero);
        const inflated = Clipper.InflatePaths(
          origPaths,
          overlapMm * CLIPPER_SCALE,
          JoinType.Round,
          EndType.Polygon,
          2.0
        );
        const allowedRegion = Clipper.Union(origPaths, upperPaths, FillRule.NonZero);
        const overlapped = Clipper.Intersect(inflated, allowedRegion, FillRule.NonZero);
        const res = paths64ToShapes(overlapped).filter(
          (r) => polygonAreaMm2(r.outer) >= minAreaMm2
        );
        if (res.length > 0) {
          updatedShapes.push(...res);
        } else {
          updatedShapes.push(s);
        }
      }
      cur.shapes = updatedShapes;
    }
  }

  const layers: Layer[] = [];
  const objects: VectorObject[] = [];
  let objCounter = 1;

  for (let layerOrder = 0; layerOrder < tracedClusters.length; layerOrder++) {
    const cluster = tracedClusters[layerOrder];
    const spoolMatch = matchThreadSpools(cluster.hex);
    const layerId = `layer-${layerOrder + 1}-${Date.now()}`;
    layers.push({
      id: layerId,
      name: `Color ${layerOrder + 1} (${spoolMatch.primary.name})`,
      visible: true,
      locked: false,
      order: layerOrder,
      threadColor: {
        hex: cluster.hex,
        code: spoolMatch.primary.code,
        brand: spoolMatch.primary.brand,
        name: spoolMatch.primary.name,
      },
      stitchConfig: {
        style: "auto",
        angleDeg: 45 + (layerOrder % 4) * 30,
        densityMm: cluster.role === "border" ? 0.32 : 0.35,
        stitchLengthMm: 4.3,
        pullCompMm: 0.4,
        pushCompMm: -0.1,
        overlapMm,
        shorteningEnabled: true,
        fractionalSpacing: 0.2,
        rowOffset: 0.33,
        randomize: 0.08,
        tieIn: true,
        tieOff: true,
        underlay: true,
      },
    });

    for (const shape of cluster.shapes) {
      const outerArea = polygonAreaMm2(shape.outer);
      const outerPerim = ringPerimeterMm(shape.outer);
      let holeArea = 0;
      for (const h of shape.holes) holeArea += polygonAreaMm2(h);
      const netArea = Math.max(0, outerArea - holeArea);
      const compactness =
        outerPerim > 1e-3 ? (4 * Math.PI * outerArea) / (outerPerim * outerPerim) : 0;

      // Solid compact islands (eyes, nose, dots) inside a border cluster should
      // stitch as filled Satin details rather than skeletonized border lines.
      let shapeRole: ObjectRole = cluster.role;
      if (
        cluster.role === "border" &&
        shape.holes.length === 0 &&
        compactness >= 0.48 &&
        netArea < 45
      ) {
        shapeRole = "detail";
      }

      objects.push({
        id: `obj-${objCounter++}-${Date.now()}`,
        name: `Shape ${objCounter - 1}`,
        layerId,
        type: "polygon",
        geometry: shape,
        fillColor: cluster.hex,
        role: shapeRole,
        overlapApplied: shapeRole !== "border" && layerOrder < tracedClusters.length - 1,
        ...(shapeRole === "fill"
          ? { stitchOverride: { angleDeg: computeAdaptiveFillAngleDeg(shape, layerOrder) } }
          : {}),
      });
    }
  }

  return {
    layers,
    objects,
    widthMm: targetWidthMm,
    heightMm,
    previewDataUrl,
  };
}
