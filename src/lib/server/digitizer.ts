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
  isPointInShape,
  polygonAreaMm2,
  removeUnderlyingOverlaps,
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

function resolveAutoStyle(
  shape: PolygonShape,
  requested: StitchStyle,
  role?: VectorObject["role"]
): StitchStyle {
  if (requested !== "auto") return requested;
  const outerArea = polygonAreaMm2(shape.outer);
  const outerPerim = polygonPerimeter(shape.outer);
  let area = outerArea;
  let totalPerim = outerPerim;
  for (const h of shape.holes) {
    area -= polygonAreaMm2(h);
    totalPerim += polygonPerimeter(h);
  }
  area = Math.max(0, area);
  if (outerPerim < 1e-3 || totalPerim < 1e-3) return "tatami";

  // Use outer perimeter for fill-width checks so punched holes under emblems don't turn wide fills into Satin
  const outerAvgWidth = (2 * area) / outerPerim;
  const avgWidth = (2 * area) / totalPerim;
  const compactness = (4 * Math.PI * area) / (outerPerim * outerPerim);

  if (role === "border" && avgWidth <= 4.5 && outerAvgWidth <= 5.5) return "satin";
  // Compact blobs & medium/wide fills (bow lobes, hat brim, ovals, faces) must use Tatami
  if (compactness >= 0.38 && outerAvgWidth > 3.2) return "tatami";
  if (area > 35 && outerAvgWidth > 3.0) return "tatami";
  // Large multi-cornered solid background fills should use uniform Tatami, not Satin
  if (area > 80 && outerAvgWidth > 2.4 && role !== "border") return "tatami";
  return avgWidth <= 3.6 ? "satin" : "tatami";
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

function isSegmentInsideShape(a: Point2D, b: Point2D, shape: PolygonShape): boolean {
  const d = dist(a, b);
  if (d <= 0.3) return true;
  const checks = Math.min(8, Math.max(3, Math.ceil(d / 2.0)));
  for (let i = 1; i < checks; i++) {
    const t = i / checks;
    if (!isPointInShape({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, shape)) {
      return false;
    }
  }
  return true;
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

  // 1. Collect scanline spans per row and group into 1-to-1 Monotone Sections
  interface RowSpan {
    y: number;
    xL: number;
    xR: number;
  }
  interface MonotoneSection {
    rows: RowSpan[];
    lastXL: number;
    lastXR: number;
    active: boolean;
  }

  const sections: MonotoneSection[] = [];
  let activeSections: MonotoneSection[] = [];

  for (let y = minY + spacing * 0.5; y < maxY; y += spacing) {
    const xs = scanlineIntersections(rotated, y);
    const curSpans: { xL: number; xR: number }[] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] > 0.25) {
        curSpans.push({ xL: xs[i], xR: xs[i + 1] });
      }
    }

    if (curSpans.length === 0) {
      for (const sec of activeSections) sec.active = false;
      activeSections = [];
      continue;
    }

    // Determine 1-to-1 overlap between activeSections and curSpans
    const secMatches: number[][] = activeSections.map(() => []);
    const spanMatches: number[][] = curSpans.map(() => []);

    for (let si = 0; si < activeSections.length; si++) {
      const sec = activeSections[si];
      for (let ci = 0; ci < curSpans.length; ci++) {
        const sp = curSpans[ci];
        if (Math.min(sec.lastXR, sp.xR) > Math.max(sec.lastXL, sp.xL)) {
          secMatches[si].push(ci);
          spanMatches[ci].push(si);
        }
      }
    }

    const nextActive: MonotoneSection[] = [];
    const matchedSpans = new Set<number>();

    for (let si = 0; si < activeSections.length; si++) {
      const sec = activeSections[si];
      if (secMatches[si].length === 1) {
        const ci = secMatches[si][0];
        if (spanMatches[ci].length === 1) {
          const sp = curSpans[ci];
          sec.rows.push({ y, xL: sp.xL, xR: sp.xR });
          sec.lastXL = sp.xL;
          sec.lastXR = sp.xR;
          nextActive.push(sec);
          matchedSpans.add(ci);
          continue;
        }
      }
      sec.active = false;
    }

    for (let ci = 0; ci < curSpans.length; ci++) {
      if (!matchedSpans.has(ci)) {
        const sp = curSpans[ci];
        const newSec: MonotoneSection = {
          rows: [{ y, xL: sp.xL, xR: sp.xR }],
          lastXL: sp.xL,
          lastXR: sp.xR,
          active: true,
        };
        sections.push(newSec);
        nextActive.push(newSec);
      }
    }

    activeSections = nextActive;
  }

  if (sections.length === 0) return [];

  // 2. Sequence monotone sections by Nearest-Neighbor & sew with interior underpathing
  const rawStitches: StitchCommand[] = [];
  const remaining = [...sections];
  let lastEnd: Point2D | null = null;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestFlipV = false;
    let bestD = Infinity;

    if (lastEnd) {
      for (let i = 0; i < remaining.length; i++) {
        const rows = remaining[i].rows;
        const firstRow = rows[0];
        const lastRow = rows[rows.length - 1];
        const dTop = Math.min(
          dist(lastEnd, { x: firstRow.xL, y: firstRow.y }),
          dist(lastEnd, { x: firstRow.xR, y: firstRow.y })
        );
        const dBot = Math.min(
          dist(lastEnd, { x: lastRow.xL, y: lastRow.y }),
          dist(lastEnd, { x: lastRow.xR, y: lastRow.y })
        );
        if (dTop < bestD) {
          bestD = dTop;
          bestIdx = i;
          bestFlipV = false;
        }
        if (dBot < bestD) {
          bestD = dBot;
          bestIdx = i;
          bestFlipV = true;
        }
      }
    }

    const sec = remaining.splice(bestIdx, 1)[0];
    const orderedRows = bestFlipV ? [...sec.rows].reverse() : sec.rows;
    if (orderedRows.length === 0) continue;

    // Pick initial horizontal direction closest to lastEnd
    const r0 = orderedRows[0];
    let startForward: boolean = true;
    if (lastEnd) {
      startForward =
        dist(lastEnd, { x: r0.xL, y: r0.y }) <= dist(lastEnd, { x: r0.xR, y: r0.y });
    }

    const firstStartPt = { x: startForward ? r0.xL : r0.xR, y: r0.y };
    if (!lastEnd) {
      rawStitches.push({ ...firstStartPt, type: "jump" });
      rawStitches.push({ ...firstStartPt, type: "stitch" });
    } else if (
      dist(lastEnd, firstStartPt) <= 18.0 &&
      isSegmentInsideShape(lastEnd, firstStartPt, rotated)
    ) {
      // Hidden interior underpath instead of jumping across the design
      rawStitches.push(...generateTravelRun(lastEnd, firstStartPt, 2.5));
    } else {
      rawStitches.push({ ...lastEnd, type: "trim" });
      rawStitches.push({ ...firstStartPt, type: "jump" });
      rawStitches.push({ ...firstStartPt, type: "stitch" });
    }

    for (let rowIdx = 0; rowIdx < orderedRows.length; rowIdx++) {
      const row = orderedRows[rowIdx];
      const forward: boolean = rowIdx % 2 === 0 ? startForward : !startForward;
      const x0: number = forward ? row.xL : row.xR;
      const x1: number = forward ? row.xR : row.xL;
      const startPt: Point2D = { x: x0, y: row.y };
      const endPt: Point2D = { x: x1, y: row.y };

      if (rowIdx > 0) {
        rawStitches.push({ ...startPt, type: "stitch" });
      }

      const phaseOffset = ((rowIdx % 3) / 3) * stitchLen;
      const spanLen = Math.abs(x1 - x0);
      if (spanLen > stitchLen) {
        const dir = forward ? 1 : -1;
        let covered = stitchLen - phaseOffset;
        if (covered < 0.6) covered += stitchLen;
        while (covered < spanLen - 0.5) {
          rawStitches.push({
            x: x0 + dir * covered,
            y: row.y,
            type: "stitch",
          });
          covered += stitchLen;
        }
      }

      rawStitches.push({ ...endPt, type: "stitch" });
      lastEnd = endPt;
    }
  }

  // Rotate back to world coordinates
  return rawStitches.map((cmd) => {
    const worldPt = rotatePoint({ x: cmd.x, y: cmd.y }, rad);
    return { x: worldPt.x, y: worldPt.y, type: cmd.type };
  });
}

interface BoundaryHit {
  dist: number;
  pt: Point2D;
  ringIdx: number;
  u: number; // edgeIdx + t in [0, ring.length)
}

/**
 * Casts a ray from `origin` along unit vector `dir` and returns the closest
 * positive intersection hit (distance, point, ring index, and ring parameter).
 */
function raycastShapeHit(
  origin: Point2D,
  dir: Point2D,
  shape: PolygonShape,
  maxDist: number
): BoundaryHit | null {
  let bestHit: BoundaryHit | null = null;
  const rings = [shape.outer, ...shape.holes];

  for (let ringIdx = 0; ringIdx < rings.length; ringIdx++) {
    const ring = rings[ringIdx];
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
        if (!bestHit || t < bestHit.dist) {
          const clampedU = Math.max(0, Math.min(1, u));
          bestHit = {
            dist: t,
            pt: { x: origin.x + dir.x * t, y: origin.y + dir.y * t },
            ringIdx,
            u: i + clampedU,
          };
        }
      }
    }
  }

  return bestHit;
}

function raycastShapeBoundary(
  origin: Point2D,
  dir: Point2D,
  shape: PolygonShape,
  maxDist: number
): number | null {
  return raycastShapeHit(origin, dir, shape, maxDist)?.dist ?? null;
}

function polylineLength(pts: Point2D[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  return len;
}

function extractRingArc(ring: Point2D[], u0: number, u1: number): Point2D[] {
  const n = ring.length;
  if (n < 2) return [];
  const evalU = (u: number): Point2D => {
    const wrapped = ((u % n) + n) % n;
    const idx = Math.floor(wrapped);
    const frac = wrapped - idx;
    const a = ring[idx];
    const b = ring[(idx + 1) % n];
    return { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac };
  };

  const buildArc = (startU: number, endU: number, forward: boolean): Point2D[] => {
    const pts: Point2D[] = [evalU(startU)];
    const iStart = Math.floor(((startU % n) + n) % n);
    const iEnd = Math.floor(((endU % n) + n) % n);
    if (forward) {
      let cur = (iStart + 1) % n;
      let guard = 0;
      const stop = (iEnd + 1) % n;
      while (cur !== stop && guard++ < n) {
        if (Math.abs(cur - startU) > 1e-4 && Math.abs(cur - endU) > 1e-4) {
          pts.push(ring[cur]);
        }
        cur = (cur + 1) % n;
      }
    } else {
      let cur = iStart;
      let guard = 0;
      while (cur !== iEnd && guard++ < n) {
        if (Math.abs(cur - startU) > 1e-4 && Math.abs(cur - endU) > 1e-4) {
          pts.push(ring[cur]);
        }
        cur = (cur - 1 + n) % n;
      }
    }
    pts.push(evalU(endU));
    return pts;
  };

  const fwd = buildArc(u0, u1, true);
  const bwd = buildArc(u0, u1, false);
  return polylineLength(fwd) <= polylineLength(bwd) ? fwd : bwd;
}

function samplePolylineAtFraction(pts: Point2D[], frac: number): Point2D {
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1 || frac <= 0) return pts[0];
  if (frac >= 1) return pts[pts.length - 1];
  const total = polylineLength(pts);
  if (total < 1e-6) return pts[0];
  const target = frac * total;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    if (acc + seg >= target) {
      const t = seg > 1e-6 ? (target - acc) / seg : 0;
      return {
        x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t,
        y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t,
      };
    }
    acc += seg;
  }
  return pts[pts.length - 1];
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
  cfg: LayerStitchConfig,
  includeCenterUnderlay = false
): StitchCommand[] {
  const fallback = () =>
    cfg.style === "satin"
      ? generateSatinScanlineFallback(shape, cfg)
      : generateTatamiFill(shape, cfg);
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

  // Small compact ovals/spots (eyes, nose, bow center knot) stitch cleanest as parallel Satin
  const shapeArea = polygonAreaMm2(shape.outer);
  const shapePerim = polygonPerimeter(shape.outer);
  const compactness = shapePerim > 1e-3 ? (4 * Math.PI * shapeArea) / (shapePerim * shapePerim) : 0;
  if (compactness >= 0.45 && maxSpan <= 11.0 && shape.holes.length === 0) {
    return generateSatinScanlineFallback(shape, { ...cfg, angleDeg: 0 });
  }

  // Grid resolution ~0.18mm, capped at 420x420 so thin outlines (1.5mm) have 7+ cells across
  const cell = Math.max(0.16, maxSpan / 420);
  const gw = Math.min(424, Math.ceil(spanW / cell) + 4);
  const gh = Math.min(424, Math.ceil(spanH / cell) + 4);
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
    return fallback();
  }

  // Prune 1-point spurs only so short outline segments are preserved
  const mainBranches = branches.filter((b) => b.length >= 3);
  const activeBranches = mainBranches.length > 0 ? mainBranches : branches;

  // A branched medial axis does not define a reliable pair of satin rails.
  // Use a coverage fill for complex junctions to avoid holes between branches.
  if (activeBranches.length > 2) {
    return fallback();
  }

  // Resample each branch at fine step and apply Fractional Spacing + Multi-Level Shortening
  const spacing = Math.max(0.22, Math.min(0.42, cfg.densityMm));
  const fineStep = spacing * 0.5;
  const fracOffset = Math.max(0, Math.min(1, cfg.fractionalSpacing ?? 0.2));
  const useShortening = cfg.shorteningEnabled !== false;
  const stitches: StitchCommand[] = [];
  let lastPt: Point2D | null = null;
  // Cap raycast to 14.0mm so rays never shoot across distant parts of a large polygon
  const maxRayDist = 14.0;
  let totalRays = 0;
  let wideRays = 0;

  for (const branch of activeBranches) {
    const isClosedLoop =
      branch.length >= 8 && dist(branch[0], branch[branch.length - 1]) <= cell * 2.5;

    // 10-pass moving average to eliminate staircase pixelation of skeleton normals on curves
    let smoothed = branch;
    for (let pass = 0; pass < 10; pass++) {
      const n = smoothed.length;
      smoothed = smoothed.map((p, i) => {
        if (!isClosedLoop && (i === 0 || i === n - 1)) return p;
        const prev = smoothed[(i - 1 + n) % n];
        const next = smoothed[(i + 1) % n];
        return {
          x: (prev.x + p.x * 2 + next.x) / 4,
          y: (prev.y + p.y * 2 + next.y) / 4,
        };
      });
    }

    if (isClosedLoop) {
      smoothed = [...smoothed, smoothed[0]];
    } else if (smoothed.length >= 2) {
      // Extend both open ends of the skeleton branch up to the polygon boundary so caps/joints never gap
      const s0 = smoothed[0];
      const s1 = smoothed[Math.min(3, smoothed.length - 1)];
      const lStart = dist(s0, s1);
      if (lStart > 1e-4) {
        const dirStart = { x: (s0.x - s1.x) / lStart, y: (s0.y - s1.y) / lStart };
        const dEnd = raycastShapeBoundary(s0, dirStart, shape, 3.0);
        if (dEnd !== null && dEnd > 0.25) {
          smoothed = [
            { x: s0.x + dirStart.x * Math.max(0, dEnd - 0.12), y: s0.y + dirStart.y * Math.max(0, dEnd - 0.12) },
            ...smoothed,
          ];
        }
      }
      const e0 = smoothed[smoothed.length - 1];
      const e1 = smoothed[Math.max(0, smoothed.length - 4)];
      const lEnd = dist(e0, e1);
      if (lEnd > 1e-4) {
        const dirEnd = { x: (e0.x - e1.x) / lEnd, y: (e0.y - e1.y) / lEnd };
        const dEnd = raycastShapeBoundary(e0, dirEnd, shape, 3.0);
        if (dEnd !== null && dEnd > 0.25) {
          smoothed = [
            ...smoothed,
            { x: e0.x + dirEnd.x * Math.max(0, dEnd - 0.12), y: e0.y + dirEnd.y * Math.max(0, dEnd - 0.12) },
          ];
        }
      }
    }

    // Center-run underlay along smoothed skeleton spine for narrow Satin (< 3.2mm)
    if (includeCenterUnderlay && smoothed.length >= 2) {
      const underlayCmds = generateRunningPolyline(smoothed, 2.5, false);
      if (underlayCmds.length > 0) {
        if (lastPt && dist(lastPt, underlayCmds[0]) > 1.0) {
          stitches.push({ ...lastPt, type: "trim" });
        }
        stitches.push(...underlayCmds);
        const tail = underlayCmds[underlayCmds.length - 1];
        lastPt = { x: tail.x, y: tail.y };
      }
    }

    // Place perpendicular rungs along smoothed centerline every ~1.5mm (plus endpoints),
    // then walk the actual vector boundary rails between consecutive rungs (Along::at_long).
    const rungStep = 1.5;
    interface SatinRung {
      hitA: BoundaryHit;
      hitB: BoundaryHit;
      totalW: number;
    }
    const rawRungs: SatinRung[] = [];
    const allRings = [shape.outer, ...shape.holes];
    let accRung = rungStep; // force sample at i = 0

    for (let i = 0; i < smoothed.length - 1; i++) {
      const a = smoothed[i];
      const b = smoothed[i + 1];
      const segLen = dist(a, b);
      if (segLen < 1e-4) continue;
      const wA = smoothed[Math.max(0, i - 5)];
      const wB = smoothed[Math.min(smoothed.length - 1, i + 6)];
      const chordLen = dist(wA, wB) || segLen;
      const tx = chordLen > 1e-4 ? (wB.x - wA.x) / chordLen : (b.x - a.x) / segLen;
      const ty = chordLen > 1e-4 ? (wB.y - wA.y) / chordLen : (b.y - a.y) / segLen;
      const normal = { x: -ty, y: tx };

      const sampleAt = (tFrac: number) => {
        const pt = { x: a.x + (b.x - a.x) * tFrac, y: a.y + (b.y - a.y) * tFrac };
        if (!isPointInShape(pt, shape)) return;
        const hitA = raycastShapeHit(pt, normal, shape, maxRayDist);
        const hitB = raycastShapeHit(pt, { x: -normal.x, y: -normal.y }, shape, maxRayDist);
        if (hitA && hitB) {
          const totalW = hitA.dist + hitB.dist;
          totalRays++;
          if (totalW > 10.0) wideRays++;
          if (totalW >= 0.25 && totalW <= 14.0 && isSegmentInsideShape(hitA.pt, hitB.pt, shape)) {
            const prevW = rawRungs.length > 0 ? rawRungs[rawRungs.length - 1].totalW : totalW;
            if (totalW <= 6.0 || totalW <= prevW * 2.0 + 0.8) {
              rawRungs.push({ hitA, hitB, totalW });
            }
          }
        }
      };

      let t = accRung >= rungStep ? 0 : rungStep - accRung;
      while (t <= segLen) {
        sampleAt(t / segLen);
        t += rungStep;
      }
      accRung = segLen - (t - rungStep);
      if (i === smoothed.length - 2 && accRung > 0.35) {
        sampleAt(1.0);
      }
    }

    if (rawRungs.length < 2) continue;

    // Filter out junction width spikes (e.g. whisker crossing face outline) using branch median width
    const sortedWidths = rawRungs.map((r) => r.totalW).sort((a, b) => a - b);
    const medianW = sortedWidths[Math.floor(sortedWidths.length / 2)];
    const maxAllowedW = Math.max(2.0, medianW * 1.65 + 0.6);
    const rungs = rawRungs.filter((r) => r.totalW <= maxAllowedW);
    if (rungs.length < 2) continue;

    // Ensure consecutive rungs do not twist rails 180 deg across corners
    for (let k = 1; k < rungs.length; k++) {
      const prev = rungs[k - 1];
      const cur = rungs[k];
      const dotKeep =
        (cur.hitA.pt.x - prev.hitA.pt.x) * (cur.hitB.pt.x - prev.hitB.pt.x) +
        (cur.hitA.pt.y - prev.hitA.pt.y) * (cur.hitB.pt.y - prev.hitB.pt.y);
      if (dotKeep < 0) {
        const directLen = dist(prev.hitA.pt, cur.hitA.pt) + dist(prev.hitB.pt, cur.hitB.pt);
        const swapLen = dist(prev.hitA.pt, cur.hitB.pt) + dist(prev.hitB.pt, cur.hitA.pt);
        if (swapLen < directLen) {
          const tmp = cur.hitA;
          cur.hitA = cur.hitB;
          cur.hitB = tmp;
        }
      }
    }

    // Walk actual boundary rails between consecutive rungs using Longer-Rail + Fractional Spacing
    const selected: { pA: Point2D; pB: Point2D; totalW: number }[] = [];
    for (let rIdx = 0; rIdx < rungs.length - 1; rIdx++) {
      const r0 = rungs[rIdx];
      const r1 = rungs[rIdx + 1];

      // Interpolate matched cross-sections directly. Following polygon contour
      // arcs here makes the needle walk along the edge and can join unrelated
      // branches at concave corners (the bad rail-like artifacts in the preview).
      const railA: Point2D[] = [r0.hitA.pt, r1.hitA.pt];
      const railB: Point2D[] = [r0.hitB.pt, r1.hitB.pt];

      const lenA = polylineLength(railA);
      const lenB = polylineLength(railB);
      const lenLong = Math.max(lenA, lenB);
      const lenShort = Math.min(lenA, lenB);
      const lenEff = (1 - fracOffset) * lenLong + fracOffset * lenShort;
      const steps = Math.max(2, Math.round(lenEff / fineStep));

      const startS = rIdx === 0 ? 0 : 1;
      for (let s = startS; s <= steps; s++) {
        const frac = s / steps;
        const pA = samplePolylineAtFraction(railA, frac);
        const pB = samplePolylineAtFraction(railB, frac);
        const totalW = dist(pA, pB);
        if (totalW >= 0.25 && totalW <= 14.0 && isSegmentInsideShape(pA, pB, shape)) {
          selected.push({ pA, pB, totalW });
        }
      }
    }

    if (selected.length === 0) continue;

    let prevA: Point2D | null = null;
    let prevB: Point2D | null = null;
    let shortCounter = 0;

    let prevRawA: Point2D | null = null;
    let prevRawB: Point2D | null = null;

    for (let sIdx = 0; sIdx < selected.length; sIdx++) {
      const rawA = selected[sIdx].pA;
      const rawB = selected[sIdx].pB;
      let pA = rawA;
      let pB = rawB;

      // Multi-level randomized shortening on tight inner curves / holes
      if (useShortening && prevA && prevB) {
        const dA = dist(prevA, pA);
        const dB = dist(prevB, pB);
        const jitter = (((sIdx * 37) % 11) - 5) * 0.01; // +-5% deterministic randomization
        const levelFrac = (shortCounter % 2 === 0 ? 0.52 : 0.76) + jitter;

        if (dA < 0.25 && dB > 0.15 && dA < dB * 0.55) {
          // Side A is the tight inner rail: shorten toward side B
          pA = {
            x: pB.x + (pA.x - pB.x) * levelFrac,
            y: pB.y + (pA.y - pB.y) * levelFrac,
          };
          shortCounter++;
        } else if (dB < 0.25 && dA > 0.15 && dB < dA * 0.55) {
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

      // True zigzag Satin: alternate rail A and rail B one point per half-step (no rail-stepping)
      const targetPt = sIdx % 2 === 0 ? pA : pB;
      const railDiscontinuity =
        prevRawA !== null &&
        prevRawB !== null &&
        dist(prevRawA, rawA) > 2.5 &&
        dist(prevRawB, rawB) > 2.5;
      prevRawA = rawA;
      prevRawB = rawB;

      if (!lastPt || sIdx === 0 || railDiscontinuity) {
        if (!lastPt || dist(lastPt, targetPt) > 1.0) {
          if (lastPt) stitches.push({ ...lastPt, type: "trim" });
          stitches.push({ ...targetPt, type: "jump" });
        }
        stitches.push({ ...targetPt, type: "stitch" });
        lastPt = targetPt;
        continue;
      }

      // Split long satin crossings along the same stitch path. These are
      // machine-safe intermediate penetrations, not extra zigzag excursions.
      const segLen = dist(lastPt, targetPt);
      const splitLimit = Math.min(AUTO_SPLIT_SATIN_LEN_MM, OPTIMAL_MAX_STITCH_MM);
      if (segLen > splitLimit) {
        const parts = Math.ceil(segLen / splitLimit);
        for (let k = 1; k < parts; k++) {
          const t = k / parts;
          stitches.push({
            x: lastPt.x + (targetPt.x - lastPt.x) * t,
            y: lastPt.y + (targetPt.y - lastPt.y) * t,
            type: "stitch",
          });
        }
      }

      stitches.push({ ...targetPt, type: "stitch" });
      lastPt = targetPt;
    }
  }

  if (stitches.length < 4 || (totalRays > 8 && wideRays / totalRays > 0.4)) {
    return fallback();
  }
  return stitches;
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

function scaleShape(
  shape: PolygonShape,
  cx: number,
  cy: number,
  sx: number,
  sy: number
): PolygonShape {
  const mapPt = (p: Point2D): Point2D => ({
    x: (p.x - cx) * sx + cx,
    y: (p.y - cy) * sy + cy,
  });
  return {
    outer: shape.outer.map(mapPt),
    holes: shape.holes.map((h) => h.map(mapPt)),
  };
}

export function digitizeDesign(
  layers: Layer[],
  objects: VectorObject[],
  config: DigitizingGlobalConfig,
  designName = "Edit3360 Studio",
  onProgress?: (progress: number) => void
): DigitizedDesign {
  const sortedLayers = [...layers]
    .filter((l) => l.visible)
    .sort((a, b) => a.order - b.order);

  // Optional auto-scale to config.targetWidthMm when requested by UI
  let workingObjects = objects;
  if (config.scaleToTarget && config.targetWidthMm > 0 && objects.length > 0) {
    const visibleLayerIds = new Set(sortedLayers.map((l) => l.id));
    let bMinX = Infinity;
    let bMinY = Infinity;
    let bMaxX = -Infinity;
    let bMaxY = -Infinity;
    for (const o of objects) {
      if (!visibleLayerIds.has(o.layerId)) continue;
      for (const p of o.geometry.outer) {
        if (p.x < bMinX) bMinX = p.x;
        if (p.y < bMinY) bMinY = p.y;
        if (p.x > bMaxX) bMaxX = p.x;
        if (p.y > bMaxY) bMaxY = p.y;
      }
    }
    const curW = bMaxX - bMinX;
    const curH = bMaxY - bMinY;
    if (curW > 0.5 && Math.abs(curW - config.targetWidthMm) / curW > 0.02) {
      const sx = config.targetWidthMm / curW;
      const sy = config.targetHeightMm && curH > 0.5 ? config.targetHeightMm / curH : sx;
      const cx = (bMinX + bMaxX) * 0.5;
      const cy = (bMinY + bMaxY) * 0.5;
      workingObjects = objects.map((o) => ({
        ...o,
        geometry: scaleShape(o.geometry, cx, cy, sx, sy),
      }));
    }
  }

  const digitizedLayers: DigitizedLayer[] = [];
  let totalStitches = 0;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (let layerIdx = 0; layerIdx < sortedLayers.length; layerIdx++) {
    const layer = sortedLayers[layerIdx];
    const layerObjs = workingObjects.filter((o) => o.layerId === layer.id);
    if (layerObjs.length === 0) {
      onProgress?.(Math.round(((layerIdx + 1) / Math.max(1, sortedLayers.length)) * 95));
      continue;
    }

    // Collect upper-layer polygon shapes for Wilcom-style "Remove Underlying Stitching"
    const upperShapes: PolygonShape[] = [];
    for (let uIdx = layerIdx + 1; uIdx < sortedLayers.length; uIdx++) {
      const uLayer = sortedLayers[uIdx];
      for (const uo of workingObjects) {
        if (uo.layerId === uLayer.id && uo.type === "polygon" && uo.role !== "border") {
          upperShapes.push(uo.geometry);
        }
      }
    }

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

      // Image tracing labels small details separately from fills and outlines.
      // Keep those compact islands as satin; auto width heuristics alone often
      // choose tatami for tiny bow knots, eyes, and nose details.
      if (cfg.style === "auto" && obj.role === "detail") {
        cfg.style = "satin";
      }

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

      // Wilcom "Remove Underlying Stitching": hollow out underlying fills beneath wide upper shapes
      const trimmedShapes: PolygonShape[] = [];
      for (const cs of compensatedShapes) {
        if (upperShapes.length > 0 && obj.role !== "border") {
          trimmedShapes.push(...removeUnderlyingOverlaps(cs, upperShapes, 0.55, 1.0));
        } else {
          trimmedShapes.push(cs);
        }
      }

      // Only decompose genuine elongated Satin strokes/letters; keep compact ovals & large Tatami intact
      const rawBlocks: DecomposedBlock[] = [];
      for (const cs of trimmedShapes) {
        const preStyle = resolveAutoStyle(cs, cfg.style, obj.role);
        const csArea = polygonAreaMm2(cs.outer);
        const csPerim = polygonPerimeter(cs.outer);
        const csCompact = csPerim > 1e-3 ? (4 * Math.PI * csArea) / (csPerim * csPerim) : 0;
        const isLargeFill = obj.role === "fill" && csArea > 80 && cs.holes.length === 0;
        if (preStyle === "satin" && csCompact < 0.48 && !isLargeFill) {
          rawBlocks.push(...decomposePolygonWithAngles(cs, 1.5, 0.25));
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
        const effectiveStyle = resolveAutoStyle(shape, cfg.style, obj.role);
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
          const area = polygonAreaMm2(shape.outer);
          const perim = polygonPerimeter(shape.outer);
          const avgW = perim > 1e-3 ? (2 * area) / perim : 0;
          const useCenterRun = effectiveStyle === "satin" && avgW < 3.2;

          // Edge-walk underlay for Tatami and wider Satin (>= 3.2mm); Center-Run for narrow Satin
          if (blockCfg.underlay && !useCenterRun) {
            const insetShapes = applyDirectionalPullPush(shape, 0, -0.4, -0.4);
            for (const uShape of insetShapes) {
              blockStitches.push(
                ...generateRunningPolyline(uShape.outer, 3.0, true)
              );
            }
          }

          if (effectiveStyle === "satin") {
            blockStitches.push(
              ...generateSatinFill(shape, blockCfg, blockCfg.underlay && useCenterRun)
            );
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
            if (gap <= 1.2 || (gap <= 3.5 && isSegmentInsideShape(prevCmd, firstCmd, obj.geometry))) {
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
    onProgress?.(Math.round(((layerIdx + 1) / Math.max(1, sortedLayers.length)) * 95));
  }

  const widthMm = maxX > minX ? Number((maxX - minX).toFixed(2)) : 0;
  const heightMm = maxY > minY ? Number((maxY - minY).toFixed(2)) : 0;

  onProgress?.(100);
  return {
    name: designName,
    widthMm,
    heightMm,
    totalStitches,
    colorChanges: Math.max(0, digitizedLayers.length - 1),
    layers: digitizedLayers,
  };
}
