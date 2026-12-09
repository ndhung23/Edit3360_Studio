import {
  FABRIC_PRESET_DEFAULTS,
  type DigitizedDesign,
  type DigitizedLayer,
  type DigitizingGlobalConfig,
  type Layer,
  type LayerStitchConfig,
  type Point2D,
  type PolygonShape,
  type StitchCommand,
  type StitchStyle,
  type VectorObject,
} from "@/types/embroidery";
import {
  applyDirectionalPullPush,
  decomposePolygonWithAngles,
  inflateShape,
  isPointInShape,
  polygonAreaMm2,
  type DecomposedBlock,
} from "@/lib/clipperService";

// Embroidery machine physical & optimal stitch length limits (mm)
export const OPTIMAL_MAX_STITCH_MM = 12.7;
export const HARD_MAX_STITCH_MM = 20.0;
const AUTO_SPLIT_SATIN_LEN_MM = 6.5;

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function rotatePoint(pt: Point2D, rad: number): Point2D {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    x: pt.x * c - pt.y * s,
    y: pt.x * s + pt.y * c,
  };
}

function rotateShape(shape: PolygonShape, rad: number): PolygonShape {
  return {
    outer: shape.outer.map((p) => rotatePoint(p, rad)),
    holes: shape.holes.map((h) => h.map((p) => rotatePoint(p, rad))),
  };
}

function polygonPerimeter(pts: Point2D[]): number {
  if (pts.length < 2) return 0;
  let total = 0;
  for (let i = 0; i < pts.length; i++) {
    total += dist(pts[i], pts[(i + 1) % pts.length]);
  }
  return total;
}

function resolveAutoStyle(shape: PolygonShape, requested: StitchStyle): StitchStyle {
  if (requested !== "auto") return requested;
  const area = polygonAreaMm2(shape.outer);
  const perim = polygonPerimeter(shape.outer);
  if (perim < 1e-3) return "tatami";
  const avgWidth = (2 * area) / perim;
  return avgWidth <= 8.0 ? "satin" : "tatami";
}

function generateRunningPolyline(
  pts: Point2D[],
  stitchLengthMm: number,
  closed: boolean
): StitchCommand[] {
  if (pts.length < 2) return [];
  const cmds: StitchCommand[] = [];
  const stepLen = Math.max(0.5, stitchLengthMm);

  cmds.push({ x: pts[0].x, y: pts[0].y, type: "jump" });
  cmds.push({ x: pts[0].x, y: pts[0].y, type: "stitch" });

  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const d = dist(a, b);
    if (d < 0.05) continue;
    const steps = Math.max(1, Math.ceil(d / stepLen));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      cmds.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        type: "stitch",
      });
    }
  }
  return cmds;
}

function scanlineIntersections(shape: PolygonShape, y: number): number[] {
  const xs: number[] = [];
  const rings = [shape.outer, ...shape.holes];

  for (const ring of rings) {
    const n = ring.length;
    if (n < 3) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
        const t = (y - a.y) / (b.y - a.y);
        xs.push(a.x + t * (b.x - a.x));
      }
    }
  }

  xs.sort((a, b) => a - b);
  return xs;
}

function generateTatamiFill(
  shape: PolygonShape,
  cfg: LayerStitchConfig
): StitchCommand[] {
  const rad = (cfg.angleDeg * Math.PI) / 180;
  const rotated = rotateShape(shape, -rad);

  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of rotated.outer) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const spacing = Math.max(0.2, cfg.densityMm);
  const stitchLen = Math.max(1.0, cfg.stitchLengthMm);
  const rawStitches: StitchCommand[] = [];

  let rowIdx = 0;
  let lastEnd: Point2D | null = null;

  for (let y = minY + spacing * 0.5; y < maxY; y += spacing) {
    const xs = scanlineIntersections(rotated, y);
    if (xs.length < 2) {
      rowIdx++;
      continue;
    }

    const spans: [number, number][] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > 0.25) {
        spans.push([xs[i], xs[i + 1]]);
      }
    }

    const forward = rowIdx % 2 === 0;
    if (!forward) spans.reverse();

    const phaseOffset = ((rowIdx % 3) / 3) * stitchLen;

    for (const [xStartRaw, xEndRaw] of spans) {
      const x0 = forward ? xStartRaw : xEndRaw;
      const x1 = forward ? xEndRaw : xStartRaw;
      const startPt = { x: x0, y };

      if (!lastEnd) {
        rawStitches.push({ ...startPt, type: "jump" });
        rawStitches.push({ ...startPt, type: "stitch" });
      } else {
        const midPt = {
          x: (lastEnd.x + startPt.x) * 0.5,
          y: (lastEnd.y + startPt.y) * 0.5,
        };
        const crossesHoleOrOutside =
          dist(lastEnd, startPt) > 2.0 || !isPointInShape(midPt, rotated);
        if (crossesHoleOrOutside) {
          rawStitches.push({ ...lastEnd, type: "trim" });
          rawStitches.push({ ...startPt, type: "jump" });
        }
        rawStitches.push({ ...startPt, type: "stitch" });
      }

      const spanLen = Math.abs(x1 - x0);
      if (spanLen > stitchLen) {
        const dir = forward ? 1 : -1;
        let covered = stitchLen - phaseOffset;
        if (covered < 0.6) covered += stitchLen;
        while (covered < spanLen - 0.5) {
          rawStitches.push({
            x: x0 + dir * covered,
            y,
            type: "stitch",
          });
          covered += stitchLen;
        }
      }

      const endPt = { x: x1, y };
      rawStitches.push({ ...endPt, type: "stitch" });
      lastEnd = endPt;
    }

    rowIdx++;
  }

  // Rotate back to world coordinates
  return rawStitches.map((cmd) => {
    const worldPt = rotatePoint({ x: cmd.x, y: cmd.y }, rad);
    return { x: worldPt.x, y: worldPt.y, type: cmd.type };
  });
}

/**
 * Casts a ray from `origin` along unit vector `dir` and returns the closest
 * positive intersection distance with any ring edge of `shape`.
 */
function raycastShapeBoundary(
  origin: Point2D,
  dir: Point2D,
  shape: PolygonShape,
  maxDist: number
): number | null {
  let bestT = Infinity;
  const rings = [shape.outer, ...shape.holes];

  for (const ring of rings) {
    const n = ring.length;
    if (n < 2) continue;
    for (let i = 0; i < n; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % n];
      const sx = b.x - a.x;
      const sy = b.y - a.y;
      const denom = dir.x * sy - dir.y * sx;
      if (Math.abs(denom) < 1e-9) continue;

      const ox = a.x - origin.x;
      const oy = a.y - origin.y;
      const t = (ox * sy - oy * sx) / denom;
      const u = (ox * dir.y - oy * dir.x) / denom;

      if (t >= 0 && t <= maxDist && u >= -1e-4 && u <= 1 + 1e-4) {
        if (t < bestT) bestT = t;
      }
    }
  }

  return bestT < Infinity ? bestT : null;
}

function generateSatinScanlineFallback(
  shape: PolygonShape,
  cfg: LayerStitchConfig
): StitchCommand[] {
  const rad = (cfg.angleDeg * Math.PI) / 180;
  const rotated = rotateShape(shape, -rad);

  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of rotated.outer) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const spacing = Math.max(0.2, Math.min(0.4, cfg.densityMm));
  const rawStitches: StitchCommand[] = [];
  let lastPt: Point2D | null = null;

  for (let y = minY + spacing * 0.5; y < maxY; y += spacing) {
    const xs = scanlineIntersections(rotated, y);
    if (xs.length < 2) continue;

    for (let i = 0; i + 1 < xs.length; i += 2) {
      const xL = xs[i];
      const xR = xs[i + 1];
      if (xR - xL < 0.2) continue;

      const pA = { x: xL, y };
      const pB = { x: xR, y: y + spacing * 0.45 };

      if (!lastPt || dist(lastPt, pA) > 4.0) {
        rawStitches.push({ ...pA, type: "jump" });
      }
      rawStitches.push({ ...pA, type: "stitch" });
      rawStitches.push({ ...pB, type: "stitch" });
      lastPt = pB;
    }
  }

  return rawStitches.map((cmd) => {
    const worldPt = rotatePoint({ x: cmd.x, y: cmd.y }, rad);
    return { x: worldPt.x, y: worldPt.y, type: cmd.type };
  });
}

/**
 * Turning-angle Satin generator using Zhang-Suen medial-axis skeletonization
 * + vector boundary ray-casting, so stitches automatically run perpendicular
 * to strokes, stems, serifs, and curves.
 */
function generateSatinFill(
  shape: PolygonShape,
  cfg: LayerStitchConfig
): StitchCommand[] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of shape.outer) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const spanW = maxX - minX;
  const spanH = maxY - minY;
  const maxSpan = Math.max(spanW, spanH);
  if (maxSpan < 0.3) return [];

  // Grid resolution ~0.22mm, capped at 160x160 for speed
  const cell = Math.max(0.22, maxSpan / 160);
  const gw = Math.min(164, Math.ceil(spanW / cell) + 4);
  const gh = Math.min(164, Math.ceil(spanH / cell) + 4);
  const ox = minX - cell * 2;
  const oy = minY - cell * 2;

  const grid = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    const wy = oy + (y + 0.5) * cell;
    const xs = scanlineIntersections(shape, wy);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const gx0 = Math.max(1, Math.floor((xs[i] - ox) / cell));
      const gx1 = Math.min(gw - 2, Math.ceil((xs[i + 1] - ox) / cell));
      for (let x = gx0; x <= gx1; x++) {
        grid[y * gw + x] = 1;
      }
    }
  }

  // Zhang-Suen thinning to extract 1-pixel medial axis
  let changed = true;
  let iter = 0;
  const toRemove: number[] = [];

  while (changed && iter < 40) {
    changed = false;
    iter++;
    for (let step = 0; step < 2; step++) {
      toRemove.length = 0;
      for (let y = 1; y < gh - 1; y++) {
        for (let x = 1; x < gw - 1; x++) {
          const idx = y * gw + x;
          if (grid[idx] === 0) continue;

          const p2 = grid[(y - 1) * gw + x];
          const p3 = grid[(y - 1) * gw + (x + 1)];
          const p4 = grid[y * gw + (x + 1)];
          const p5 = grid[(y + 1) * gw + (x + 1)];
          const p6 = grid[(y + 1) * gw + x];
          const p7 = grid[(y + 1) * gw + (x - 1)];
          const p8 = grid[y * gw + (x - 1)];
          const p9 = grid[(y - 1) * gw + (x - 1)];

          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;

          const A =
            (p2 === 0 && p3 === 1 ? 1 : 0) +
            (p3 === 0 && p4 === 1 ? 1 : 0) +
            (p4 === 0 && p5 === 1 ? 1 : 0) +
            (p5 === 0 && p6 === 1 ? 1 : 0) +
            (p6 === 0 && p7 === 1 ? 1 : 0) +
            (p7 === 0 && p8 === 1 ? 1 : 0) +
            (p8 === 0 && p9 === 1 ? 1 : 0) +
            (p9 === 0 && p2 === 1 ? 1 : 0);
          if (A !== 1) continue;

          if (step === 0) {
            if (p2 * p4 * p6 === 0 && p4 * p6 * p8 === 0) toRemove.push(idx);
          } else {
            if (p2 * p4 * p8 === 0 && p2 * p6 * p8 === 0) toRemove.push(idx);
          }
        }
      }
      if (toRemove.length > 0) {
        changed = true;
        for (const idx of toRemove) grid[idx] = 0;
      }
    }
  }

  // Trace skeleton pixels into ordered polylines
  const visited = new Uint8Array(gw * gh);
  const branches: Point2D[][] = [];

  const getNeighbors = (x: number, y: number): [number, number][] => {
    const res: [number, number][] = [];
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < gw && ny >= 0 && ny < gh && grid[ny * gw + nx] === 1) {
          res.push([nx, ny]);
        }
      }
    }
    return res;
  };

  // Start from endpoints (degree == 1) first, then any remaining pixels (loops)
  const startCandidates: [number, number][] = [];
  const loopCandidates: [number, number][] = [];
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      if (grid[y * gw + x] === 1) {
        const deg = getNeighbors(x, y).length;
        if (deg === 1) startCandidates.push([x, y]);
        else loopCandidates.push([x, y]);
      }
    }
  }

  for (const [sx, sy] of [...startCandidates, ...loopCandidates]) {
    if (visited[sy * gw + sx]) continue;
    const branch: Point2D[] = [];
    let cx = sx;
    let cy = sy;

    while (true) {
      visited[cy * gw + cx] = 1;
      branch.push({
        x: ox + (cx + 0.5) * cell,
        y: oy + (cy + 0.5) * cell,
      });
      const next = getNeighbors(cx, cy).find(([nx, ny]) => !visited[ny * gw + nx]);
      if (!next) break;
      cx = next[0];
      cy = next[1];
    }

    if (branch.length >= 2) {
      branches.push(branch);
    }
  }

  if (branches.length === 0) {
    return generateSatinScanlineFallback(shape, cfg);
  }

  // Resample each branch at fine step and apply Fractional Spacing + Multi-Level Shortening
  const spacing = Math.max(0.22, Math.min(0.45, cfg.densityMm));
  const fineStep = spacing * 0.5;
  const fracOffset = Math.max(0, Math.min(1, cfg.fractionalSpacing ?? 0.35));
  const useShortening = cfg.shorteningEnabled !== false;
  const stitches: StitchCommand[] = [];
  let lastPt: Point2D | null = null;
  const maxRayDist = Math.max(10, maxSpan);

  for (const branch of branches) {
    // Simple 3-point moving average to smooth staircase pixelation of skeleton
    const smoothed: Point2D[] = branch.map((p, i) => {
      if (i === 0 || i === branch.length - 1) return p;
      return {
        x: (branch[i - 1].x + p.x * 2 + branch[i + 1].x) / 4,
        y: (branch[i - 1].y + p.y * 2 + branch[i + 1].y) / 4,
      };
    });

    // Walk along smoothed branch at `fineStep` intervals to build candidate rails
    const candidates: { pA: Point2D; pB: Point2D; pt: Point2D; totalW: number }[] = [];
    let accDist = 0;
    for (let i = 0; i < smoothed.length - 1; i++) {
      const a = smoothed[i];
      const b = smoothed[i + 1];
      const segLen = dist(a, b);
      if (segLen < 1e-4) continue;
      const tx = (b.x - a.x) / segLen;
      const ty = (b.y - a.y) / segLen;
      const normal = { x: -ty, y: tx };

      let t = accDist === 0 ? 0 : fineStep - accDist;
      while (t <= segLen) {
        const pt = { x: a.x + tx * t, y: a.y + ty * t };
        const dPos = raycastShapeBoundary(pt, normal, shape, maxRayDist);
        const dNeg = raycastShapeBoundary(
          pt,
          { x: -normal.x, y: -normal.y },
          shape,
          maxRayDist
        );
        if (dPos !== null && dNeg !== null) {
          const totalW = dPos + dNeg;
          if (totalW >= 0.25 && totalW <= 40.0) {
            candidates.push({
              pt,
              totalW,
              pA: { x: pt.x + normal.x * dPos, y: pt.y + normal.y * dPos },
              pB: { x: pt.x - normal.x * dNeg, y: pt.y - normal.y * dNeg },
            });
          }
        }
        t += fineStep;
      }
      accDist = segLen - (t - fineStep);
    }

    if (candidates.length === 0) continue;

    // Fractional Spacing selection along the curve
    const selected: typeof candidates = [candidates[0]];
    let lastSel = candidates[0];
    for (let i = 1; i < candidates.length; i++) {
      const cur = candidates[i];
      const dA = dist(lastSel.pA, cur.pA);
      const dB = dist(lastSel.pB, cur.pB);
      const dOuter = Math.max(dA, dB);
      const dInner = Math.min(dA, dB);
      const dFrac = (1 - fracOffset) * dOuter + fracOffset * dInner;
      if (dFrac >= spacing || i === candidates.length - 1) {
        selected.push(cur);
        lastSel = cur;
      }
    }

    let prevA: Point2D | null = null;
    let prevB: Point2D | null = null;
    let shortCounter = 0;

    for (let sIdx = 0; sIdx < selected.length; sIdx++) {
      const { pt, totalW } = selected[sIdx];
      let pA = selected[sIdx].pA;
      let pB = selected[sIdx].pB;

      // Multi-level randomized shortening on tight inner curves / holes (threshold < 0.25mm)
      if (useShortening && prevA && prevB) {
        const dA = dist(prevA, pA);
        const dB = dist(prevB, pB);
        const jitter = (((sIdx * 37) % 11) - 5) * 0.01; // +-5% deterministic randomization
        const levelFrac = (shortCounter % 2 === 0 ? 0.52 : 0.76) + jitter;

        if (dA < 0.25 && dB > 0.3) {
          // Side A is the tight inner rail: shorten toward side B
          pA = {
            x: pB.x + (pA.x - pB.x) * levelFrac,
            y: pB.y + (pA.y - pB.y) * levelFrac,
          };
          shortCounter++;
        } else if (dB < 0.25 && dA > 0.3) {
          // Side B is the tight inner rail: shorten toward side A
          pB = {
            x: pA.x + (pB.x - pA.x) * levelFrac,
            y: pA.y + (pB.y - pA.y) * levelFrac,
          };
          shortCounter++;
        } else {
          // Update unshortened boundary reference
          prevA = pA;
          prevB = pB;
        }
      } else {
        prevA = pA;
        prevB = pB;
      }

      const first = sIdx % 2 === 0 ? pA : pB;
      const second = sIdx % 2 === 0 ? pB : pA;

      if (!lastPt || dist(lastPt, first) > 2.5) {
        if (lastPt) stitches.push({ ...lastPt, type: "trim" });
        stitches.push({ ...first, type: "jump" });
      }
      stitches.push({ ...first, type: "stitch" });

      // Multi-split wide satin stitches so no single stitch exceeds machine limit (<= 6.5mm split, well under 12.7mm)
      const splitLimit = Math.min(AUTO_SPLIT_SATIN_LEN_MM, OPTIMAL_MAX_STITCH_MM);
      if (totalW > splitLimit) {
        const segs = Math.ceil(totalW / splitLimit);
        const phaseShift = ((sIdx % 3) - 1) * 0.06;
        for (let k = 1; k < segs; k++) {
          const t = Math.max(0.1, Math.min(0.9, k / segs + phaseShift));
          stitches.push({
            x: first.x + (second.x - first.x) * t,
            y: first.y + (second.y - first.y) * t,
            type: "stitch",
          });
        }
      }

      stitches.push({ ...second, type: "stitch" });
      lastPt = second;
    }
  }

  return stitches.length >= 4 ? stitches : generateSatinScanlineFallback(shape, cfg);
}

function shapeCentroid(shape: PolygonShape): Point2D {
  const pts = shape.outer;
  if (pts.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  return { x: sx / pts.length, y: sy / pts.length };
}

function generateTravelRun(from: Point2D, to: Point2D, stepMm = 2.5): StitchCommand[] {
  const d = dist(from, to);
  if (d < 0.2) return [];
  const steps = Math.max(1, Math.ceil(d / stepMm));
  const cmds: StitchCommand[] = [];
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    cmds.push({
      x: from.x + (to.x - from.x) * t,
      y: from.y + (to.y - from.y) * t,
      type: "stitch",
    });
  }
  return cmds;
}

export function digitizeDesign(
  layers: Layer[],
  objects: VectorObject[],
  config: DigitizingGlobalConfig,
  designName = "Edit3360 Studio"
): DigitizedDesign {
  const sortedLayers = [...layers]
    .filter((l) => l.visible)
    .sort((a, b) => a.order - b.order);

  const digitizedLayers: DigitizedLayer[] = [];
  let totalStitches = 0;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const layer of sortedLayers) {
    const layerObjs = objects.filter((o) => o.layerId === layer.id);
    if (layerObjs.length === 0) continue;

    const layerStitches: StitchCommand[] = [];
    let lastLayerPt: Point2D | null = null;

    // Order objects within the layer by Nearest-Neighbor from previous object
    const remainingObjs = [...layerObjs];
    const orderedObjs: VectorObject[] = [];
    while (remainingObjs.length > 0) {
      if (!lastLayerPt && orderedObjs.length === 0) {
        orderedObjs.push(remainingObjs.shift()!);
        continue;
      }
      const refPt =
        orderedObjs.length > 0
          ? shapeCentroid(orderedObjs[orderedObjs.length - 1].geometry)
          : { x: 0, y: 0 };
      let bestIdx = 0;
      let bestD = Infinity;
      for (let i = 0; i < remainingObjs.length; i++) {
        const c = shapeCentroid(remainingObjs[i].geometry);
        const d = dist(refPt, c);
        if (d < bestD) {
          bestD = d;
          bestIdx = i;
        }
      }
      orderedObjs.push(remainingObjs.splice(bestIdx, 1)[0]);
    }

    for (const obj of orderedObjs) {
      const presetDefaults = config.fabricPreset
        ? FABRIC_PRESET_DEFAULTS[config.fabricPreset]
        : undefined;
      const cfg: LayerStitchConfig = {
        ...layer.stitchConfig,
        ...(obj.stitchOverride ?? {}),
        style:
          obj.stitchOverride?.style ??
          (layer.stitchConfig.style === "auto"
            ? config.defaultStyle
            : layer.stitchConfig.style),
        pullCompMm:
          obj.stitchOverride?.pullCompMm ??
          presetDefaults?.pullCompMm ??
          layer.stitchConfig.pullCompMm ??
          config.fullnessMm,
        pushCompMm:
          obj.stitchOverride?.pushCompMm ??
          presetDefaults?.pushCompMm ??
          layer.stitchConfig.pushCompMm ??
          -0.1,
      };

      if (obj.type === "polyline") {
        const runCmds = generateRunningPolyline(obj.geometry.outer, cfg.stitchLengthMm, false);
        layerStitches.push(...runCmds);
        if (runCmds.length > 0) {
          const last = runCmds[runCmds.length - 1];
          lastLayerPt = { x: last.x, y: last.y };
        }
        continue;
      }

      // Apply directional Pull (along stitch angle) & Push (perpendicular inset)
      const pullMm = Math.max(0, cfg.pullCompMm || 0);
      const pushMm = cfg.pushCompMm ?? -0.1;
      const compensatedShapes = applyDirectionalPullPush(
        obj.geometry,
        cfg.angleDeg,
        pullMm,
        pushMm
      );

      // In auto/satin mode, decompose T/X junction polygons (e.g. H, I, serifs) into clean blocks
      const rawBlocks: DecomposedBlock[] = [];
      for (const cs of compensatedShapes) {
        if (cfg.style === "auto" || cfg.style === "satin") {
          rawBlocks.push(...decomposePolygonWithAngles(cs, 0.8, 0.45));
        } else {
          rawBlocks.push({ shape: cs });
        }
      }

      // Nearest-Neighbor sequence for decomposed blocks
      const workBlocks: DecomposedBlock[] = [];
      const remBlocks = [...rawBlocks];
      while (remBlocks.length > 0) {
        const ref = lastLayerPt ?? shapeCentroid(remBlocks[0].shape);
        let bestIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < remBlocks.length; i++) {
          const d = dist(ref, shapeCentroid(remBlocks[i].shape));
          if (d < bestD) {
            bestD = d;
            bestIdx = i;
          }
        }
        const chosen = remBlocks.splice(bestIdx, 1)[0];
        workBlocks.push(chosen);
        lastLayerPt = shapeCentroid(chosen.shape);
      }

      for (const block of workBlocks) {
        const shape = block.shape;
        const effectiveStyle = resolveAutoStyle(shape, cfg.style);
        const blockCfg: LayerStitchConfig =
          effectiveStyle === "satin" && block.suggestedAngleDeg !== undefined
            ? { ...cfg, angleDeg: block.suggestedAngleDeg }
            : cfg;

        const blockStitches: StitchCommand[] = [];

        if (effectiveStyle === "running") {
          blockStitches.push(
            ...generateRunningPolyline(shape.outer, blockCfg.stitchLengthMm, true)
          );
          for (const hole of shape.holes) {
            blockStitches.push(
              ...generateRunningPolyline(hole, blockCfg.stitchLengthMm, true)
            );
          }
        } else {
          // Edge-walk underlay
          if (blockCfg.underlay) {
            const insetShapes = inflateShape(shape, -0.4);
            for (const uShape of insetShapes) {
              blockStitches.push(
                ...generateRunningPolyline(uShape.outer, 3.0, true)
              );
            }
          }

          if (effectiveStyle === "satin") {
            blockStitches.push(...generateSatinFill(shape, blockCfg));
          } else {
            blockStitches.push(...generateTatamiFill(shape, blockCfg));
          }
        }

        if (blockStitches.length > 0) {
          // Connect from previous block via Travel Run if close (<= 3.5mm) or inside parent shape
          const prevCmd =
            layerStitches.length > 0
              ? layerStitches[layerStitches.length - 1]
              : null;
          const firstCmd = blockStitches[0];
          if (prevCmd && (firstCmd.type === "jump" || firstCmd.type === "trim")) {
            const gap = dist(prevCmd, firstCmd);
            if (gap <= 3.5) {
              const travel = generateTravelRun(prevCmd, firstCmd, 2.5);
              layerStitches.push(...travel);
              // Replace leading jump with direct stitch
              blockStitches[0] = { ...firstCmd, type: "stitch" };
            }
          }
          layerStitches.push(...blockStitches);
          const tail = blockStitches[blockStitches.length - 1];
          lastLayerPt = { x: tail.x, y: tail.y };
        }
      }
    }

    if (layerStitches.length > 0) {
      for (const s of layerStitches) {
        if (s.x < minX) minX = s.x;
        if (s.y < minY) minY = s.y;
        if (s.x > maxX) maxX = s.x;
        if (s.y > maxY) maxY = s.y;
        if (s.type === "stitch") totalStitches++;
      }

      digitizedLayers.push({
        layerId: layer.id,
        layerName: layer.name,
        colorHex: layer.threadColor.hex,
        threadCode: layer.threadColor.code,
        threadName: layer.threadColor.name,
        stitches: layerStitches,
      });
    }
  }

  const widthMm = maxX > minX ? Number((maxX - minX).toFixed(2)) : 0;
  const heightMm = maxY > minY ? Number((maxY - minY).toFixed(2)) : 0;

  return {
    name: designName,
    widthMm,
    heightMm,
    totalStitches,
    colorChanges: Math.max(0, digitizedLayers.length - 1),
    layers: digitizedLayers,
  };
}
