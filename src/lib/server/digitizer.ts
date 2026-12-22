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
  buildOverlapCutterPaths,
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
const MIN_SEWN_STITCH_MM = 0.3;

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/** Remove tiny interior needle movements while retaining run endpoints and travel commands. */
function cleanMicroStitches(commands: StitchCommand[]): StitchCommand[] {
  const cleaned: StitchCommand[] = [];
  for (let i = 0; i < commands.length; i++) {
    const cmd = commands[i];
    if (cmd.type !== "stitch") {
      cleaned.push(cmd);
      continue;
    }

    const prev = cleaned[cleaned.length - 1];
    const next = commands[i + 1];
    if (
      prev?.type === "stitch" &&
      next?.type === "stitch" &&
      dist(prev, cmd) < MIN_SEWN_STITCH_MM
    ) {
      continue;
    }
    cleaned.push(cmd);
  }
  return cleaned;
}

function optimizeSewnStitchLengths(commands: StitchCommand[]): StitchCommand[] {
  const split: StitchCommand[] = [];
  for (const cmd of commands) {
    const prev = split[split.length - 1];
    if (cmd.type === "stitch" && prev?.type === "stitch") {
      const length = dist(prev, cmd);
      if (length > AUTO_SPLIT_SATIN_LEN_MM) {
        const parts = Math.ceil(length / AUTO_SPLIT_SATIN_LEN_MM);
        for (let i = 1; i < parts; i++) {
          const t = i / parts;
          split.push({
            x: prev.x + (cmd.x - prev.x) * t,
            y: prev.y + (cmd.y - prev.y) * t,
            type: "stitch",
          });
        }
      }
    }
    split.push(cmd);
  }
  return cleanMicroStitches(split);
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
  const path: Point2D[] = [];
  for (const pt of pts) {
    if (path.length === 0 || dist(path[path.length - 1], pt) >= 1e-4) path.push(pt);
  }
  if (closed && path.length > 2 && dist(path[0], path[path.length - 1]) < 1e-4) {
    path.pop();
  }
  if (path.length < 2) return [];

  const stepLen = Math.max(0.5, stitchLengthMm);
  const minLen = MIN_SEWN_STITCH_MM;
  const pathEnd = closed ? path[0] : path[path.length - 1];
  const segmentCount = closed ? path.length : path.length - 1;
  const totalLength = Array.from({ length: segmentCount }, (_, i) =>
    dist(path[i], path[(i + 1) % path.length])
  ).reduce((sum, length) => sum + length, 0);
  if (totalLength < minLen) return [];

  const cmds: StitchCommand[] = [
    { x: path[0].x, y: path[0].y, type: "jump" },
    { x: path[0].x, y: path[0].y, type: "stitch" },
  ];
  let cumulative = 0;
  let nextSampleAt = stepLen;
  let lastSewn = path[0];

  const appendIfLongEnough = (pt: Point2D) => {
    if (dist(lastSewn, pt) >= minLen) {
      cmds.push({ x: pt.x, y: pt.y, type: "stitch" });
      lastSewn = pt;
    }
  };

  for (let i = 0; i < segmentCount; i++) {
    const a = path[i];
    const b = path[(i + 1) % path.length];
    const d = dist(a, b);
    if (d < 1e-4) continue;

    while (nextSampleAt < cumulative + d - 1e-6) {
      const t = (nextSampleAt - cumulative) / d;
      appendIfLongEnough({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      });
      nextSampleAt += stepLen;
    }

    cumulative += d;

    // Preserve real corners without forcing every raster contour vertex into
    // the stitch path. Sampling remains based on cumulative path length.
    const isInteriorVertex = i < segmentCount - 1 || closed;
    if (isInteriorVertex) {
      const prev = path[(i - 1 + path.length) % path.length];
      const next = path[(i + 2) % path.length];
      const inLen = dist(prev, b);
      const outLen = dist(b, next);
      if (inLen > 1e-4 && outLen > 1e-4) {
        const turnCos =
          ((b.x - prev.x) * (next.x - b.x) + (b.y - prev.y) * (next.y - b.y)) /
          (inLen * outLen);
        if (turnCos < Math.cos((42 * Math.PI) / 180)) appendIfLongEnough(b);
      }
    }
  }

  if (!closed) {
    if (dist(lastSewn, pathEnd) >= minLen) {
      cmds.push({ x: pathEnd.x, y: pathEnd.y, type: "stitch" });
    } else if (cmds.length > 2) {
      // Keep the true endpoint while avoiding a final sub-minimum penetration.
      cmds[cmds.length - 1] = { x: pathEnd.x, y: pathEnd.y, type: "stitch" };
    }
  } else if (dist(lastSewn, pathEnd) >= minLen) {
    cmds.push({ x: pathEnd.x, y: pathEnd.y, type: "stitch" });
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
  // Check densely enough to catch a segment that crosses a narrow hole or the
  // empty center of an outline band. Sparse samples can approve a travel run
  // that visibly cuts across the garment between two nearby spans.
  const checks = Math.max(3, Math.ceil(d / 0.5));
  for (let i = 1; i < checks; i++) {
    const t = i / checks;
    if (!isPointInShape({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }, shape)) {
      return false;
    }
  }
  return true;
}

/**
 * A fill row may only continue into the next row when the strip between them
 * belongs to the polygon. X-range overlap alone incorrectly joins separate
 * lobes at diagonal necks and around holes (the same topology check used by
 * routed-fill implementations such as Ink/Stitch's pull_runs).
 */
function fillRowsShareInterior(
  prev: { xL: number; xR: number; y: number },
  next: { xL: number; xR: number; y: number },
  shape: PolygonShape
): boolean {
  const directCost =
    dist({ x: prev.xL, y: prev.y }, { x: next.xL, y: next.y }) +
    dist({ x: prev.xR, y: prev.y }, { x: next.xR, y: next.y });
  const reverseCost =
    dist({ x: prev.xL, y: prev.y }, { x: next.xR, y: next.y }) +
    dist({ x: prev.xR, y: prev.y }, { x: next.xL, y: next.y });
  const nextL = reverseCost < directCost ? next.xR : next.xL;
  const nextR = reverseCost < directCost ? next.xL : next.xR;

  let inside = 0;
  let samples = 0;
  // Sample the swept quadrilateral. Border samples may land exactly on raster
  // contour edges, so use interior points only and require 90% coverage.
  for (let vStep = 1; vStep <= 4; vStep++) {
    const v = vStep / 5;
    const y = prev.y + (next.y - prev.y) * v;
    const left = prev.xL + (nextL - prev.xL) * v;
    const right = prev.xR + (nextR - prev.xR) * v;
    for (let uStep = 1; uStep <= 5; uStep++) {
      const u = uStep / 6;
      samples++;
      if (isPointInShape({ x: left + (right - left) * u, y }, shape)) inside++;
    }
  }
  return inside / samples >= 0.9;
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
        const overlapsHorizontally =
          Math.min(sec.lastXR, sp.xR) > Math.max(sec.lastXL, sp.xL);
        const previousRow = sec.rows[sec.rows.length - 1];
        if (
          overlapsHorizontally &&
          fillRowsShareInterior(previousRow, { ...sp, y }, rotated)
        ) {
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
      // Route between sections with short underpath stitches only when the
      // entire connector stays within this exact fill shape. This keeps the
      // route buried by same-color fill without crossing a hole or color gap.
      rawStitches.push(...generateTravelRun(lastEnd, firstStartPt, 1.5));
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

function isWideFillForSatin(
  shape: PolygonShape,
  role?: VectorObject["role"]
): boolean {
  if (role === "border") return false;
  const outerArea = polygonAreaMm2(shape.outer);
  const outerPerim = polygonPerimeter(shape.outer);
  if (outerPerim < 1e-3) return false;

  let netArea = outerArea;
  let totalPerim = outerPerim;
  for (const h of shape.holes) {
    netArea -= polygonAreaMm2(h);
    totalPerim += polygonPerimeter(h);
  }
  netArea = Math.max(0, netArea);
  const outerAvgWidth = (2 * outerArea) / outerPerim;
  const avgWidth = (2 * netArea) / totalPerim;
  const compactness = (4 * Math.PI * outerArea) / (outerPerim * outerPerim);

  if (outerAvgWidth > 5.2 || avgWidth > 4.6) return true;
  if (netArea > 35 && outerAvgWidth > 3.6) return true;
  if (compactness >= 0.42 && outerAvgWidth > 3.0) return true;
  return false;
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

  const spacing = Math.max(0.20, Math.min(0.28, cfg.densityMm * 0.7));
  const splitLimit = Math.min(AUTO_SPLIT_SATIN_LEN_MM, OPTIMAL_MAX_STITCH_MM);

  // Group scanline spans into 1-to-1 MonotoneSections so holes and lobes
  // are filled continuously without jumping back and forth across gaps.
  interface RowSpan {
    y: number;
    xL: number;
    xR: number;
  }
  interface MonotoneSection {
    rows: RowSpan[];
    lastXL: number;
    lastXR: number;
  }

  const sections: MonotoneSection[] = [];
  let activeSections: MonotoneSection[] = [];

  for (let y = minY + spacing * 0.5; y < maxY; y += spacing) {
    const xs = scanlineIntersections(rotated, y);
    const curSpans: { xL: number; xR: number }[] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] - xs[i] >= 0.2) curSpans.push({ xL: xs[i], xR: xs[i + 1] });
    }
    if (curSpans.length === 0) {
      activeSections = [];
      continue;
    }

    const secMatches: number[][] = activeSections.map(() => []);
    const spanMatches: number[][] = curSpans.map(() => []);
    for (let si = 0; si < activeSections.length; si++) {
      const sec = activeSections[si];
      const prevRow = sec.rows[sec.rows.length - 1];
      for (let ci = 0; ci < curSpans.length; ci++) {
        const sp = curSpans[ci];
        const overlaps = Math.min(sec.lastXR, sp.xR) > Math.max(sec.lastXL, sp.xL);
        if (overlaps && fillRowsShareInterior(prevRow, { ...sp, y }, rotated)) {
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
    }

    for (let ci = 0; ci < curSpans.length; ci++) {
      if (!matchedSpans.has(ci)) {
        const sp = curSpans[ci];
        const newSec: MonotoneSection = {
          rows: [{ y, xL: sp.xL, xR: sp.xR }],
          lastXL: sp.xL,
          lastXR: sp.xR,
        };
        sections.push(newSec);
        nextActive.push(newSec);
      }
    }
    activeSections = nextActive;
  }

  if (sections.length === 0) return [];

  const rawStitches: StitchCommand[] = [];
  const remaining = [...sections];
  let lastPt: Point2D | null = null;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestFlipV = false;
    let bestD = Infinity;

    if (lastPt) {
      for (let i = 0; i < remaining.length; i++) {
        const rows = remaining[i].rows;
        const firstRow = rows[0];
        const lastRow = rows[rows.length - 1];
        const dTop = Math.min(
          dist(lastPt, { x: firstRow.xL, y: firstRow.y }),
          dist(lastPt, { x: firstRow.xR, y: firstRow.y })
        );
        const dBot = Math.min(
          dist(lastPt, { x: lastRow.xL, y: lastRow.y }),
          dist(lastPt, { x: lastRow.xR, y: lastRow.y })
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
    const rows = bestFlipV ? [...sec.rows].reverse() : sec.rows;
    const firstRow = rows[0];
    const startLeft: boolean = lastPt
      ? dist(lastPt, { x: firstRow.xL, y: firstRow.y }) <=
        dist(lastPt, { x: firstRow.xR, y: firstRow.y })
      : true;

    for (let rIdx = 0; rIdx < rows.length; rIdx++) {
      const row = rows[rIdx];
      const reverseRow: boolean = startLeft ? rIdx % 2 === 1 : rIdx % 2 === 0;
      const pA: Point2D = { x: reverseRow ? row.xR : row.xL, y: row.y };
      const pB: Point2D = { x: reverseRow ? row.xL : row.xR, y: row.y + spacing * 0.45 };

      if (rIdx === 0) {
        if (!lastPt) {
          rawStitches.push({ ...pA, type: "jump" });
          rawStitches.push({ ...pA, type: "stitch" });
        } else if (dist(lastPt, pA) <= 1.5) {
          rawStitches.push({ ...pA, type: "stitch" });
        } else if (
          dist(lastPt, pA) <= 18.0 &&
          isSegmentInsideShape(lastPt, pA, rotated)
        ) {
          rawStitches.push(...generateTravelRun(lastPt, pA, 2.5));
        } else {
          rawStitches.push({ ...lastPt, type: "trim" });
          rawStitches.push({ ...pA, type: "jump" });
          rawStitches.push({ ...pA, type: "stitch" });
        }
      } else {
        rawStitches.push({ ...pA, type: "stitch" });
      }

      const acrossLen = dist(pA, pB);
      const acrossParts = Math.ceil(acrossLen / splitLimit);
      for (let part = 1; part < acrossParts; part++) {
        const t = part / acrossParts;
        rawStitches.push({
          x: pA.x + (pB.x - pA.x) * t,
          y: pA.y + (pB.y - pA.y) * t,
          type: "stitch",
        });
      }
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
  includeCenterUnderlay = false,
  role?: VectorObject["role"]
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

  // Filled regions (hat, bow, emblem, nose, eyes) stitch cleanest as parallel
  // MonotoneSection split-Satin rather than medial-axis skeletonization.
  if (role === "fill" || (role === "detail" && cfg.style === "satin")) {
    return fallback();
  }

  // Small compact ovals/spots (non-border) stitch cleanest as parallel Satin
  const shapeArea = polygonAreaMm2(shape.outer);
  const shapePerim = polygonPerimeter(shape.outer);
  const compactness = shapePerim > 1e-3 ? (4 * Math.PI * shapeArea) / (shapePerim * shapePerim) : 0;
  if (role !== "border" && compactness >= 0.45 && maxSpan <= 11.0 && shape.holes.length === 0) {
    return generateSatinScanlineFallback(shape, { ...cfg, angleDeg: 0 });
  }
  if (isWideFillForSatin(shape, role)) {
    return fallback();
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

  // Trace skeleton pixels into ordered polylines, splitting cleanly at degree >= 3
  // junctions so branches share junction pixels without cutting off or gapping.
  const visitedEdges = new Set<string>();
  const edgeKey = (ax: number, ay: number, bx: number, by: number) =>
    ax < bx || (ax === bx && ay < by) ? `${ax},${ay}-${bx},${by}` : `${bx},${by}-${ax},${ay}`;

  const degreeOf = new Int32Array(gw * gh);
  const startCandidates: [number, number][] = [];
  const junctionCandidates: [number, number][] = [];
  const loopCandidates: [number, number][] = [];
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      if (grid[y * gw + x] === 1) {
        const deg = getNeighbors(x, y).length;
        degreeOf[y * gw + x] = deg;
        if (deg === 1) startCandidates.push([x, y]);
        else if (deg >= 3) junctionCandidates.push([x, y]);
        else loopCandidates.push([x, y]);
      }
    }
  }

  for (const [sx, sy] of [...startCandidates, ...junctionCandidates, ...loopCandidates]) {
    const startNeighbors = getNeighbors(sx, sy).filter(
      ([nx, ny]) => !visitedEdges.has(edgeKey(sx, sy, nx, ny))
    );
    for (const firstNext of startNeighbors) {
      if (visitedEdges.has(edgeKey(sx, sy, firstNext[0], firstNext[1]))) continue;
      const branch: Point2D[] = [
        { x: ox + (sx + 0.5) * cell, y: oy + (sy + 0.5) * cell },
      ];
      visitedEdges.add(edgeKey(sx, sy, firstNext[0], firstNext[1]));
      let cx = firstNext[0];
      let cy = firstNext[1];
      visited[cy * gw + cx] = 1;

      while (true) {
        branch.push({
          x: ox + (cx + 0.5) * cell,
          y: oy + (cy + 0.5) * cell,
        });
        // Stop at junction pixels (deg >= 3) so incident branches meet cleanly
        if (degreeOf[cy * gw + cx] >= 3) break;
        const next = getNeighbors(cx, cy).find(
          ([nx, ny]) => !visitedEdges.has(edgeKey(cx, cy, nx, ny))
        );
        if (!next) break;
        visitedEdges.add(edgeKey(cx, cy, next[0], next[1]));
        cx = next[0];
        cy = next[1];
        visited[cy * gw + cx] = 1;
      }

      if (branch.length >= 3 || (branch.length === 2 && degreeOf[sy * gw + sx] >= 3 && degreeOf[cy * gw + cx] >= 3)) {
        branches.push(branch);
      }
    }
  }

  if (branches.length === 0) {
    return fallback();
  }

  // Keep all >= 2-point branches so short segments between close junctions don't gap
  const activeBranches = branches;

  // Skeleton extraction may return the same connected outline in many short
  // polylines. Process each next branch from the closest end and reverse its
  // direction when that shortens the route; endpoint order from raster scan
  // order otherwise creates avoidable jumps and long preview diagonals.
  const pendingBranches = [...activeBranches];
  const routedBranches: Point2D[][] = [];
  let routeFrom = shapeCentroid(shape);
  while (pendingBranches.length > 0) {
    let bestIndex = 0;
    let reverseBest = false;
    let bestDistance = Infinity;
    for (let i = 0; i < pendingBranches.length; i++) {
      const candidate = pendingBranches[i];
      const startDistance = dist(routeFrom, candidate[0]);
      const endDistance = dist(routeFrom, candidate[candidate.length - 1]);
      if (startDistance < bestDistance) {
        bestDistance = startDistance;
        bestIndex = i;
        reverseBest = false;
      }
      if (endDistance < bestDistance) {
        bestDistance = endDistance;
        bestIndex = i;
        reverseBest = true;
      }
    }
    const chosen = pendingBranches.splice(bestIndex, 1)[0];
    const routed = reverseBest ? [...chosen].reverse() : chosen;
    routedBranches.push(routed);
    routeFrom = routed[routed.length - 1];
  }

  // Skeleton tracing already splits a junction into independent polylines.
  // Treat each polyline as its own satin column and reject cross-sections that
  // jump across a junction below; falling back here turns outline networks
  // into a dense scanline fill and visibly loses the satin rail structure.

  // Resample each branch at fine step and apply Fractional Spacing + Multi-Level Shortening
  const spacing = Math.max(0.22, Math.min(0.42, cfg.densityMm));
  const fineStep = spacing * 0.5;
  const fracOffset = Math.max(0, Math.min(1, cfg.fractionalSpacing ?? 0.2));
  const useShortening = cfg.shorteningEnabled !== false;
  const stitches: StitchCommand[] = [];
  let lastPt: Point2D | null = null;
  let lastSatinPt: Point2D | null = null;
  // Cap raycast to 14.0mm so rays never shoot across distant parts of a large polygon
  const maxRayDist = 14.0;
  let totalRays = 0;
  let wideRays = 0;

  for (const branch of routedBranches) {
    lastPt = null;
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
      // Extend both open ends of the skeleton branch slightly toward boundary (capped to avoid shooting across junctions)
      const s0 = smoothed[0];
      const s1 = smoothed[Math.min(3, smoothed.length - 1)];
      const lStart = dist(s0, s1);
      if (lStart > 1e-4) {
        const dirStart = { x: (s0.x - s1.x) / lStart, y: (s0.y - s1.y) / lStart };
        const dEnd = raycastShapeBoundary(s0, dirStart, shape, 1.0);
        if (dEnd !== null && dEnd > 0.2) {
          smoothed = [
            { x: s0.x + dirStart.x * Math.max(0, dEnd - 0.1), y: s0.y + dirStart.y * Math.max(0, dEnd - 0.1) },
            ...smoothed,
          ];
        }
      }
      const e0 = smoothed[smoothed.length - 1];
      const e1 = smoothed[Math.max(0, smoothed.length - 4)];
      const lEnd = dist(e0, e1);
      if (lEnd > 1e-4) {
        const dirEnd = { x: (e0.x - e1.x) / lEnd, y: (e0.y - e1.y) / lEnd };
        const dEnd = raycastShapeBoundary(e0, dirEnd, shape, 1.0);
        if (dEnd !== null && dEnd > 0.2) {
          smoothed = [
            ...smoothed,
            { x: e0.x + dirEnd.x * Math.max(0, dEnd - 0.1), y: e0.y + dirEnd.y * Math.max(0, dEnd - 0.1) },
          ];
        }
      }
    }

    // Center-run underlay along smoothed skeleton spine for narrow Satin (< 3.2mm)
    if (includeCenterUnderlay && smoothed.length >= 2) {
      const underlayCmds = generateRunningPolyline(smoothed, 2.5, false);
      if (underlayCmds.length > 0) {
        stitches.push(...underlayCmds);
      }
    }
    // Underlay is a separate pass. Restore previous satin column endpoint so
    // adjacent branches at junctions can underpath instead of emitting trims/jumps.
    lastPt = lastSatinPt;

    // Place perpendicular rungs along smoothed centerline every ~0.8mm (plus endpoints)
    // so tight curves (nose, ears, bow) stay smooth.
    const rungStep = 0.8;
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
      if (i === smoothed.length - 2 && accRung > 0.2) {
        sampleAt(1.0);
      }
    }

    // Ensure short branches between close junctions still get at least 2 rungs
    if (rawRungs.length < 2 && smoothed.length >= 2) {
      const a = smoothed[0];
      const b = smoothed[smoothed.length - 1];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-4) {
        const normal = { x: -dy / len, y: dx / len };
        for (const frac of [0.1, 0.5, 0.9]) {
          const pt = { x: a.x + dx * frac, y: a.y + dy * frac };
          if (!isPointInShape(pt, shape)) continue;
          const hitA = raycastShapeHit(pt, normal, shape, maxRayDist);
          const hitB = raycastShapeHit(pt, { x: -normal.x, y: -normal.y }, shape, maxRayDist);
          if (hitA && hitB) {
            const totalW = hitA.dist + hitB.dist;
            if (totalW >= 0.25 && totalW <= 14.0 && isSegmentInsideShape(hitA.pt, hitB.pt, shape)) {
              rawRungs.push({ hitA, hitB, totalW });
            }
          }
        }
      }
    }

    if (rawRungs.length < 2) continue;

    // Filter out junction width spikes (e.g. whisker crossing face outline) using branch median width
    const sortedWidths = rawRungs.map((r) => r.totalW).sort((a, b) => a - b);
    const medianW = sortedWidths[Math.floor(sortedWidths.length / 2)];
    const halfCap = Math.max(0.85, medianW * 0.62);
    const maxAllowedW = Math.max(1.8, medianW * 1.45 + 0.4);
    const rungs: SatinRung[] = [];
    for (const r of rawRungs) {
      if (r.totalW <= maxAllowedW) {
        rungs.push(r);
        continue;
      }
      // Clamp asymmetric T-junction rays so columns stay uniform across intersections
      if (r.hitA.dist > halfCap && r.hitB.dist <= halfCap) {
        const lenA = r.hitA.dist;
        const clampedPt = {
          x: r.hitB.pt.x + ((r.hitA.pt.x - r.hitB.pt.x) / (lenA + r.hitB.dist)) * (r.hitB.dist + halfCap),
          y: r.hitB.pt.y + ((r.hitA.pt.y - r.hitB.pt.y) / (lenA + r.hitB.dist)) * (r.hitB.dist + halfCap),
        };
        if (isPointInShape(clampedPt, shape)) {
          rungs.push({
            hitA: { ...r.hitA, pt: clampedPt, dist: halfCap },
            hitB: r.hitB,
            totalW: halfCap + r.hitB.dist,
          });
        }
      } else if (r.hitB.dist > halfCap && r.hitA.dist <= halfCap) {
        const lenB = r.hitB.dist;
        const clampedPt = {
          x: r.hitA.pt.x + ((r.hitB.pt.x - r.hitA.pt.x) / (lenB + r.hitA.dist)) * (r.hitA.dist + halfCap),
          y: r.hitA.pt.y + ((r.hitB.pt.y - r.hitA.pt.y) / (lenB + r.hitA.dist)) * (r.hitA.dist + halfCap),
        };
        if (isPointInShape(clampedPt, shape)) {
          rungs.push({
            hitA: r.hitA,
            hitB: { ...r.hitB, pt: clampedPt, dist: halfCap },
            totalW: r.hitA.dist + halfCap,
          });
        }
      }
    }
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
        const gap = lastPt ? dist(lastPt, targetPt) : Infinity;
        if (lastPt && gap <= 3.5 && isSegmentInsideShape(lastPt, targetPt, shape)) {
          stitches.push(...generateTravelRun(lastPt, targetPt, 2.5));
          if (gap < 0.2) stitches.push({ ...targetPt, type: "stitch" });
        } else {
          if (lastPt) stitches.push({ ...lastPt, type: "trim" });
          stitches.push({ ...targetPt, type: "jump" });
          stitches.push({ ...targetPt, type: "stitch" });
        }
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
    if (lastPt) lastSatinPt = lastPt;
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
    const precomputedCutters =
      upperShapes.length > 0 ? buildOverlapCutterPaths(upperShapes, 0.55) : undefined;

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
      // Cap pull on narrow borders so thin outlines don't bloat and merge at junctions
      const rawPullMm = Math.max(0, cfg.pullCompMm || 0);
      const pullMm = obj.role === "border" ? Math.min(rawPullMm, 0.2) : rawPullMm;
      const pushMm = obj.role === "border" ? Math.max(cfg.pushCompMm ?? -0.05, -0.05) : (cfg.pushCompMm ?? -0.1);
      const compensatedShapes = applyDirectionalPullPush(
        obj.geometry,
        cfg.angleDeg,
        pullMm,
        pushMm
      );

      // Wilcom "Remove Underlying Stitching": hollow out underlying fills beneath wide upper shapes
      const trimmedShapes: PolygonShape[] = [];
      for (const cs of compensatedShapes) {
        if (precomputedCutters && precomputedCutters.length > 0 && obj.role !== "border") {
          trimmedShapes.push(
            ...removeUnderlyingOverlaps(cs, upperShapes, 0.55, 1.0, precomputedCutters)
          );
        } else {
          trimmedShapes.push(cs);
        }
      }

      // In explicit Satin mode, split every branched/elongated component into
      // independent columns. Compact islands remain single columns and are
      // filled by the Satin zigzag fallback.
      const rawBlocks: DecomposedBlock[] = [];
      for (const cs of trimmedShapes) {
        const preStyle = resolveAutoStyle(cs, cfg.style, obj.role);
        const csArea = polygonAreaMm2(cs.outer);
        const csPerim = polygonPerimeter(cs.outer);
        const csCompact = csPerim > 1e-3 ? (4 * Math.PI * csArea) / (csPerim * csPerim) : 0;
        const isLargeFill = obj.role === "fill" && csArea > 80 && cs.holes.length === 0;
        const wideSatinFill =
          obj.role === "fill" ||
          (obj.role === "detail" && cfg.style === "satin") ||
          isWideFillForSatin(cs, obj.role);
        if (
          preStyle === "satin" &&
          !wideSatinFill &&
          obj.role !== "border" &&
          (cfg.style === "satin" || (csCompact < 0.48 && !isLargeFill))
        ) {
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
        // Resolve `auto` before calling a stitch generator. The satin generator
        // uses the effective style to choose its safe satin fallback; passing
        // the unresolved layer value here silently turned auto-classified satin
        // borders into Tatami whenever the medial axis branched.
        const blockCfg: LayerStitchConfig = {
          ...cfg,
          style: effectiveStyle,
          ...(effectiveStyle === "satin" && block.suggestedAngleDeg !== undefined
            ? { angleDeg: block.suggestedAngleDeg }
            : {}),
        };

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
              ...generateSatinFill(shape, blockCfg, blockCfg.underlay && useCenterRun, obj.role)
            );
          } else {
            blockStitches.push(...generateTatamiFill(shape, blockCfg));
          }
        }

        if (blockStitches.length > 0) {
          // Underpath between same-color sub-blocks when the connector stays
          // inside their parent region. Limiting the distance created hundreds
          // of avoidable trims even though the path remains fully covered.
          const prevCmd =
            layerStitches.length > 0
              ? layerStitches[layerStitches.length - 1]
              : null;
          const firstCmd = blockStitches[0];
          if (prevCmd && (firstCmd.type === "jump" || firstCmd.type === "trim")) {
            const gap = dist(prevCmd, firstCmd);
            if (
              gap <= 1.2 ||
              (gap <= 18.0 && isSegmentInsideShape(prevCmd, firstCmd, obj.geometry))
            ) {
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
      const optimizedLayerStitches = optimizeSewnStitchLengths(layerStitches);
      for (const s of optimizedLayerStitches) {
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
        stitches: optimizedLayerStitches,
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
