import sharp from "sharp";
import { Clipper, FillRule, Paths64 } from "clipper2-js";
import type { Layer, Point2D, PolygonShape, VectorObject } from "@/types/embroidery";
import {
  CLIPPER_SCALE,
  paths64ToShapes,
  polygonAreaMm2,
  simplifyPolygon,
  toPath64,
} from "@/lib/clipperService";

export interface RasterTraceOptions {
  targetWidthMm?: number;
  maxColors?: number;
  ignoreWhiteBg?: boolean;
  simplifyEpsilonMm?: number;
  minAreaMm2?: number;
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
 * Deterministic K-Means color quantization on foreground pixels.
 */
function quantizeColors(pixels: RGB[], k: number): { centroids: RGB[]; labels: Int32Array } {
  const n = pixels.length;
  const labels = new Int32Array(n);
  if (n === 0) return { centroids: [], labels };

  const actualK = Math.min(k, n);
  const centroids: RGB[] = [{ ...pixels[0] }];

  // Farthest-first initialization for deterministic, well-separated palette
  const minDist = new Float64Array(n).fill(Infinity);
  for (let c = 1; c < actualK; c++) {
    let farthestIdx = 0;
    let farthestDist = -1;
    const prev = centroids[c - 1];
    for (let i = 0; i < n; i++) {
      const d = colorDistSq(pixels[i], prev);
      if (d < minDist[i]) minDist[i] = d;
      if (minDist[i] > farthestDist) {
        farthestDist = minDist[i];
        farthestIdx = i;
      }
    }
    centroids.push({ ...pixels[farthestIdx] });
  }

  // 8 K-Means iterations
  for (let iter = 0; iter < 8; iter++) {
    const sums = Array.from({ length: actualK }, () => ({ r: 0, g: 0, b: 0, count: 0 }));
    for (let i = 0; i < n; i++) {
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < actualK; c++) {
        const d = colorDistSq(pixels[i], centroids[c]);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      labels[i] = bestC;
      sums[bestC].r += pixels[i].r;
      sums[bestC].g += pixels[i].g;
      sums[bestC].b += pixels[i].b;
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

  // Merge very close centroids (< 28 RGB distance)
  const merged: RGB[] = [];
  const remap = new Int32Array(actualK);
  for (let c = 0; c < actualK; c++) {
    let found = -1;
    for (let m = 0; m < merged.length; m++) {
      if (colorDistSq(centroids[c], merged[m]) < 28 * 28) {
        found = m;
        break;
      }
    }
    if (found >= 0) {
      remap[c] = found;
    } else {
      remap[c] = merged.length;
      merged.push(centroids[c]);
    }
  }
  for (let i = 0; i < n; i++) {
    labels[i] = remap[labels[i]];
  }

  return { centroids: merged, labels };
}

/**
 * Extracts closed boundary loops from a binary mask using directed grid-edge tracing.
 * Grid cell (x, y) is inside if mask[y * w + x] === 1.
 */
function traceMaskContours(mask: Uint8Array, w: number, h: number): Point2D[][] {
  // Directed edges on the (w+1) x (h+1) vertex grid.
  // Key: `${vx},${vy},${dir}` where dir: 0=right, 1=down, 2=left, 3=up
  const nextMap = new Map<string, { nx: number; ny: number; dir: number }[]>();

  const addEdge = (x0: number, y0: number, x1: number, y1: number, dir: number) => {
    const key = `${x0},${y0}`;
    const list = nextMap.get(key) ?? [];
    list.push({ nx: x1, ny: y1, dir });
    nextMap.set(key, list);
  };

  const isInside = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return false;
    return mask[y * w + x] === 1;
  };

  // Keep inside on the right-hand side (clockwise in screen Y-down coords)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isInside(x, y)) continue;
      if (!isInside(x, y - 1)) addEdge(x, y, x + 1, y, 0);         // top edge -> right
      if (!isInside(x + 1, y)) addEdge(x + 1, y, x + 1, y + 1, 1); // right edge -> down
      if (!isInside(x, y + 1)) addEdge(x + 1, y + 1, x, y + 1, 2); // bottom edge -> left
      if (!isInside(x - 1, y)) addEdge(x, y + 1, x, y, 3);         // left edge -> up
    }
  }

  const loops: Point2D[][] = [];
  const used = new Set<string>();

  for (const [startKey, edges] of nextMap.entries()) {
    for (const firstEdge of edges) {
      const edgeId = `${startKey}->${firstEdge.nx},${firstEdge.ny}`;
      if (used.has(edgeId)) continue;

      const [sx, sy] = startKey.split(",").map(Number);
      const loop: Point2D[] = [{ x: sx, y: sy }];
      used.add(edgeId);

      let cx = firstEdge.nx;
      let cy = firstEdge.ny;
      let prevDir = firstEdge.dir;

      let guard = 0;
      while ((cx !== sx || cy !== sy) && guard < w * h * 4) {
        guard++;
        loop.push({ x: cx, y: cy });
        const candidates = nextMap.get(`${cx},${cy}`);
        if (!candidates || candidates.length === 0) break;

        // Prefer turning right/straight over turning left to resolve saddle vertices cleanly
        let chosen = candidates.find(
          (e) => !used.has(`${cx},${cy}->${e.nx},${e.ny}`) && e.dir === (prevDir + 1) % 4
        );
        if (!chosen) {
          chosen = candidates.find(
            (e) => !used.has(`${cx},${cy}->${e.nx},${e.ny}`) && e.dir === prevDir
          );
        }
        if (!chosen) {
          chosen = candidates.find((e) => !used.has(`${cx},${cy}->${e.nx},${e.ny}`));
        }
        if (!chosen) break;

        used.add(`${cx},${cy}->${chosen.nx},${chosen.ny}`);
        cx = chosen.nx;
        cy = chosen.ny;
        prevDir = chosen.dir;
      }

      if (loop.length >= 4) {
        loops.push(loop);
      }
    }
  }

  return loops;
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
  const simplifyEpsilonMm = options.simplifyEpsilonMm ?? 0.35;
  const minAreaMm2 = options.minAreaMm2 ?? 0.6;

  // Resize for fast, clean vectorization
  const resized = sharp(imageBuffer)
    .resize({ width: 500, height: 500, fit: "inside", withoutEnlargement: true })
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

  // Check if opaque image has white corners
  const cornerIdx = [0, w - 1, (h - 1) * w, h * w - 1];
  const cornersAreWhite = cornerIdx.every((idx) => {
    const r = data[idx * 4];
    const g = data[idx * 4 + 1];
    const b = data[idx * 4 + 2];
    return r > 240 && g > 240 && b > 240;
  });
  const shouldIgnoreWhite = ignoreWhiteBg && !hasAlphaBg && cornersAreWhite;

  // Collect foreground pixels
  const fgPixels: RGB[] = [];
  const fgIndices: number[] = [];

  for (let i = 0; i < w * h; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const a = data[i * 4 + 3];
    if (a < 128) continue;
    if (shouldIgnoreWhite && r > 242 && g > 242 && b > 242) continue;
    fgPixels.push({ r, g, b });
    fgIndices.push(i);
  }

  if (fgPixels.length === 0) {
    return { layers: [], objects: [], widthMm: targetWidthMm, heightMm, previewDataUrl };
  }

  const { centroids, labels } = quantizeColors(fgPixels, maxColors);
  const pixelCluster = new Int32Array(w * h).fill(-1);
  for (let i = 0; i < fgIndices.length; i++) {
    pixelCluster[fgIndices[i]] = labels[i];
  }

  const layers: Layer[] = [];
  const objects: VectorObject[] = [];
  let objCounter = 1;

  // Sort clusters by pixel count descending (larger background fills first, details on top)
  const clusterCounts = centroids.map((_, idx) => ({ idx, count: 0 }));
  for (let i = 0; i < labels.length; i++) {
    clusterCounts[labels[i]].count++;
  }
  clusterCounts.sort((a, b) => b.count - a.count);

  let layerOrder = 0;
  for (const { idx: cIdx, count } of clusterCounts) {
    if (count < 6) continue;
    const hex = rgbToHex(centroids[cIdx]);

    const mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      if (pixelCluster[i] === cIdx) mask[i] = 1;
    }

    const rawLoops = traceMaskContours(mask, w, h);
    if (rawLoops.length === 0) continue;

    // Convert pixel coords to centered mm coords & run Clipper2 EvenOdd union to resolve holes cleanly
    const paths64 = new Paths64();
    for (const loop of rawLoops) {
      const mmPts = loop.map((p) => ({
        x: (p.x - w / 2) * scale,
        y: (p.y - h / 2) * scale,
      }));
      const simplified = simplifyPolygon(mmPts, simplifyEpsilonMm, true);
      if (simplified.length >= 3) {
        paths64.push(toPath64(simplified));
      }
    }

    if (paths64.length === 0) continue;
    const unified = Clipper.Union(paths64, undefined, FillRule.EvenOdd);
    const cleaned = Clipper.simplifyPaths(unified, simplifyEpsilonMm * CLIPPER_SCALE * 0.5, true);
    const shapes: PolygonShape[] = paths64ToShapes(cleaned).filter(
      (s) => polygonAreaMm2(s.outer) >= minAreaMm2
    );

    if (shapes.length === 0) continue;

    const layerId = `layer-${layerOrder + 1}-${Date.now()}`;
    layers.push({
      id: layerId,
      name: `Color ${layerOrder + 1} (${hex})`,
      visible: true,
      locked: false,
      order: layerOrder,
      threadColor: { hex, name: hex },
      stitchConfig: {
        style: "auto",
        angleDeg: 45 + (layerOrder % 4) * 30,
        densityMm: 0.4,
        stitchLengthMm: 3.8,
        pullCompMm: 0.4,
        underlay: true,
      },
    });

    for (const shape of shapes) {
      objects.push({
        id: `obj-${objCounter++}-${Date.now()}`,
        name: `Shape ${objCounter - 1}`,
        layerId,
        type: "polygon",
        geometry: shape,
        fillColor: hex,
      });
    }

    layerOrder++;
  }

  return {
    layers,
    objects,
    widthMm: targetWidthMm,
    heightMm,
    previewDataUrl,
  };
}
