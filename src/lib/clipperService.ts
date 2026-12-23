import {
  Clipper,
  EndType,
  FillRule,
  JoinType,
  Path64,
  Paths64,
  Point64,
} from "clipper2-js";
import type {
  ClipperBooleanOp,
  Point2D,
  PolygonShape,
} from "@/types/embroidery";

export const CLIPPER_SCALE = 1000; // 1 mm = 1000 integer units (1 micron precision)

export function toPath64(points: Point2D[]): Path64 {
  const path = new Path64();
  for (const pt of points) {
    path.push(
      new Point64(
        Math.round(pt.x * CLIPPER_SCALE),
        Math.round(pt.y * CLIPPER_SCALE)
      )
    );
  }
  return path;
}

export function fromPath64(path: Path64): Point2D[] {
  return path.map((pt) => ({
    x: pt.x / CLIPPER_SCALE,
    y: pt.y / CLIPPER_SCALE,
  }));
}

export function shapeToPaths64(shape: PolygonShape): Paths64 {
  const paths = new Paths64();
  if (shape.outer.length >= 3) {
    let outer = toPath64(shape.outer);
    if (Clipper.area(outer) < 0) {
      outer = Clipper.reversePath(outer);
    }
    paths.push(outer);
  }
  for (const hole of shape.holes) {
    if (hole.length >= 3) {
      let h = toPath64(hole);
      if (Clipper.area(h) > 0) {
        h = Clipper.reversePath(h);
      }
      paths.push(h);
    }
  }
  return paths;
}

export function shapesToPaths64(shapes: PolygonShape[]): Paths64 {
  const all = new Paths64();
  for (const s of shapes) {
    for (const p of shapeToPaths64(s)) {
      all.push(p);
    }
  }
  return all;
}

/**
 * Converts Clipper2 Paths64 (mixed positive outers & negative holes) into PolygonShape[]
 */
export function paths64ToShapes(paths: Paths64): PolygonShape[] {
  const outers: { path: Path64; pts: Point2D[]; area: number }[] = [];
  const holes: { path: Path64; pts: Point2D[] }[] = [];

  for (const p of paths) {
    if (p.length < 3) continue;
    const area = Clipper.area(p);
    if (Math.abs(area) < 1) continue;
    if (area > 0) {
      outers.push({ path: p, pts: fromPath64(p), area });
    } else {
      holes.push({ path: p, pts: fromPath64(p) });
    }
  }

  // Sort outers smallest-first so a hole inside nested island goes to innermost outer
  outers.sort((a, b) => a.area - b.area);

  const shapes: PolygonShape[] = outers.map((o) => ({
    outer: o.pts,
    holes: [],
  }));

  for (const hole of holes) {
    const testPt = hole.path[0];
    let assigned = false;
    for (let i = 0; i < outers.length; i++) {
      // PointInPolygonResult: 0 = IsOn, 1 = IsInside, 2 = IsOutside (in clipper2-js enum)
      const res = Clipper.pointInPolygon(
        new Point64(testPt.x, testPt.y),
        outers[i].path
      );
      if (res !== 2) {
        shapes[i].holes.push(hole.pts);
        assigned = true;
        break;
      }
    }
    if (!assigned && shapes.length > 0) {
      shapes[0].holes.push(hole.pts);
    }
  }

  return shapes;
}

export function booleanOp(
  op: ClipperBooleanOp,
  subjects: PolygonShape[],
  clips: PolygonShape[]
): PolygonShape[] {
  const subjPaths = shapesToPaths64(subjects);
  const clipPaths = shapesToPaths64(clips);

  let result: Paths64;
  switch (op) {
    case "union":
      result = Clipper.Union(subjPaths, clipPaths, FillRule.NonZero);
      break;
    case "difference":
      result = Clipper.Difference(subjPaths, clipPaths, FillRule.NonZero);
      break;
    case "intersection":
      result = Clipper.Intersect(subjPaths, clipPaths, FillRule.NonZero);
      break;
    case "xor":
      result = Clipper.Xor(subjPaths, clipPaths, FillRule.NonZero);
      break;
  }

  return paths64ToShapes(result);
}

export function inflateShape(
  shape: PolygonShape,
  deltaMm: number
): PolygonShape[] {
  if (Math.abs(deltaMm) < 1e-4) return [shape];
  const paths = shapeToPaths64(shape);
  const inflated = Clipper.InflatePaths(
    paths,
    deltaMm * CLIPPER_SCALE,
    JoinType.Round,
    EndType.Polygon,
    2.0
  );
  return paths64ToShapes(inflated);
}

function rotatePt(pt: Point2D, rad: number): Point2D {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: pt.x * c - pt.y * s, y: pt.x * s + pt.y * c };
}

function offsetRingDirectional(
  ring: Point2D[],
  isHole: boolean,
  pullX: number,
  pushY: number
): Point2D[] {
  const n = ring.length;
  if (n < 3) return ring;

  // Ensure CCW for outer (area > 0) and CW for hole (area < 0)
  let signedArea = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    signedArea += a.x * b.y - b.x * a.y;
  }
  const ordered =
    (!isHole && signedArea < 0) || (isHole && signedArea > 0)
      ? [...ring].reverse()
      : ring;

  const out: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const prev = ordered[(i - 1 + n) % n];
    const curr = ordered[i];
    const next = ordered[(i + 1) % n];

    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const l1 = Math.hypot(e1x, e1y) || 1;
    const l2 = Math.hypot(e2x, e2y) || 1;

    // For CCW outer, outward normal of edge (dx, dy) is (dy, -dx).
    // For CW hole, inward-into-hole (outward from material) normal is also (dy, -dx).
    const n1x = e1y / l1;
    const n1y = -e1x / l1;
    const n2x = e2y / l2;
    const n2y = -e2x / l2;

    let ax = n1x + n2x;
    let ay = n1y + n2y;
    const al = Math.hypot(ax, ay);
    if (al < 1e-6) {
      ax = n1x;
      ay = n1y;
    } else {
      ax /= al;
      ay /= al;
    }

    const dot = ax * n1x + ay * n1y;
    const miter = Math.min(2.0, 1.0 / Math.max(0.35, dot));

    out.push({
      x: curr.x + ax * pullX * miter,
      y: curr.y + ay * pushY * miter,
    });
  }
  return out;
}

/**
 * Applies directional Pull (along stitch angle) and Push (perpendicular to stitch angle)
 * compensation. Pull expands along the stitch axis to counter thread shrinkage;
 * Push slightly insets (or clamps) perpendicular to the stitch axis to counter thread spread.
 */
export function applyDirectionalPullPush(
  shape: PolygonShape,
  angleDeg: number,
  pullMm: number,
  pushMm = 0
): PolygonShape[] {
  if (Math.abs(pullMm) < 1e-4 && Math.abs(pushMm) < 1e-4) {
    return [shape];
  }

  const rad = (angleDeg * Math.PI) / 180;
  const rotOuter = shape.outer.map((p) => rotatePt(p, -rad));
  const rotHoles = shape.holes.map((h) => h.map((p) => rotatePt(p, -rad)));

  // Guard narrow shapes from collapsing under negative push compensation
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of rotOuter) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const spanY = maxY - minY;
  const safePush =
    pushMm < 0
      ? spanY < 1.0
        ? 0
        : Math.max(pushMm, -(spanY * 0.15))
      : pushMm;

  const compShape: PolygonShape = {
    outer: offsetRingDirectional(rotOuter, false, pullMm, safePush),
    holes: rotHoles.map((h) => offsetRingDirectional(h, true, pullMm, safePush)),
  };

  const cleaned = Clipper.Union(
    shapeToPaths64(compShape),
    undefined,
    FillRule.NonZero
  );
  const resolved = paths64ToShapes(cleaned);
  if (resolved.length === 0) return [shape];

  return resolved.map((s) => ({
    outer: s.outer.map((p) => rotatePt(p, rad)),
    holes: s.holes.map((h) => h.map((p) => rotatePt(p, rad))),
  }));
}

export function simplifyPolygon(
  points: Point2D[],
  epsilonMm: number,
  closed = true
): Point2D[] {
  if (points.length < 3) return points;
  const path = toPath64(points);
  const simplified = Clipper.simplifyPath(
    path,
    epsilonMm * CLIPPER_SCALE,
    closed
  );
  return fromPath64(simplified);
}

export function polygonAreaMm2(points: Point2D[]): number {
  if (points.length < 3) return 0;
  return Math.abs(Clipper.area(toPath64(points))) / (CLIPPER_SCALE * CLIPPER_SCALE);
}

function pointInRing(pt: Point2D, ring: Point2D[]): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let inside = false;
  const x = pt.x;
  const y = pt.y;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i].x;
    const yi = ring[i].y;
    const xj = ring[j].x;
    const yj = ring[j].y;
    if ((yi > y) !== (yj > y)) {
      const xInt = ((xj - xi) * (y - yi)) / (yj - yi) + xi;
      if (x < xInt) inside = !inside;
    }
  }
  return inside;
}

export function isPointInShape(pt: Point2D, shape: PolygonShape): boolean {
  if (!pointInRing(pt, shape.outer)) return false;
  for (const hole of shape.holes) {
    if (pointInRing(pt, hole)) return false;
  }
  return true;
}

export function createRectPolygon(
  x: number,
  y: number,
  width: number,
  height: number
): PolygonShape {
  const x0 = Math.min(x, x + width);
  const y0 = Math.min(y, y + height);
  const x1 = Math.max(x, x + width);
  const y1 = Math.max(y, y + height);
  return {
    outer: [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ],
    holes: [],
  };
}

export function createEllipsePolygon(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  steps = 36
): PolygonShape {
  const outer: Point2D[] = [];
  const absRx = Math.abs(rx);
  const absRy = Math.abs(ry);
  for (let i = 0; i < steps; i++) {
    const theta = (i / steps) * Math.PI * 2;
    outer.push({
      x: cx + Math.cos(theta) * absRx,
      y: cy + Math.sin(theta) * absRy,
    });
  }
  return { outer, holes: [] };
}

export interface DecomposedBlock {
  shape: PolygonShape;
  suggestedAngleDeg?: number;
}

function estimateDominantStrokeAngleDeg(shape: PolygonShape): number | undefined {
  const pts = shape.outer;
  if (pts.length < 3) return undefined;

  // Edge-length-weighted orientation tensor (2*theta) so vertex density never skews stroke direction
  let sumCos2 = 0;
  let sumSin2 = 0;
  let totalLen = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) continue;
    const ux = dx / len;
    const uy = dy / len;
    // cos(2*theta) = ux^2 - uy^2, sin(2*theta) = 2*ux*uy
    sumCos2 += len * (ux * ux - uy * uy);
    sumSin2 += len * (2 * ux * uy);
    totalLen += len;
  }
  if (totalLen < 1e-4) return undefined;

  // Major axis angle of stroke; Satin stitches run perpendicular (+90 deg)
  const majorRad = 0.5 * Math.atan2(sumSin2, sumCos2);
  let stitchDeg = ((majorRad * 180) / Math.PI + 90) % 180;
  if (stitchDeg < 0) stitchDeg += 180;
  return Number(stitchDeg.toFixed(1));
}

function buildHalfPlaneClip(
  origin: Point2D,
  outwardDir: Point2D,
  extent: number
): PolygonShape {
  // Half-plane covering all points p where dot(p - origin, outwardDir) >= 0
  const nx = -outwardDir.y;
  const ny = outwardDir.x;
  const p0 = { x: origin.x - nx * extent, y: origin.y - ny * extent };
  const p1 = { x: origin.x + nx * extent, y: origin.y + ny * extent };
  const p2 = {
    x: p1.x + outwardDir.x * extent,
    y: p1.y + outwardDir.y * extent,
  };
  const p3 = {
    x: p0.x + outwardDir.x * extent,
    y: p0.y + outwardDir.y * extent,
  };
  return { outer: [p0, p1, p2, p3], holes: [] };
}

function scanlineRingIntersections(shape: PolygonShape, y: number): number[] {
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

function splitAtSharpReflexCorners(
  shape: PolygonShape,
  minBlockAreaMm2: number,
  seamOverlapMm: number
): DecomposedBlock[] {
  let outerPath0 = toPath64(shape.outer);
  if (Clipper.area(outerPath0) < 0) outerPath0 = Clipper.reversePath(outerPath0);
  const ord0 = fromPath64(outerPath0);
  const sharpCorners: { pt: Point2D; bisector: Point2D }[] = [];

  for (let i = 0; i < ord0.length; i++) {
    const prev = ord0[(i - 1 + ord0.length) % ord0.length];
    const curr = ord0[i];
    const next = ord0[(i + 1) % ord0.length];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 0.45 || l2 < 0.45) continue;
    const cross = (v1x * v2y - v1y * v2x) / (l1 * l2);
    if (cross < -0.45) {
      const u1x = -v1x / l1;
      const u1y = -v1y / l1;
      const u2x = v2x / l2;
      const u2y = v2y / l2;
      let bx = -(u1x + u2x);
      let by = -(u1y + u2y);
      const bLen = Math.hypot(bx, by);
      if (bLen > 1e-4) {
        bx /= bLen;
        by /= bLen;
        sharpCorners.push({ pt: curr, bisector: { x: bx, y: by } });
      }
    }
  }

  if (sharpCorners.length === 0 || sharpCorners.length > 16) {
    return [{ shape, suggestedAngleDeg: estimateDominantStrokeAngleDeg(shape) }];
  }

  const cornerSlots = new Paths64();
  const rings = [shape.outer, ...shape.holes];
  for (const sc of sharpCorners) {
    let bestT = Infinity;
    const probe = {
      x: sc.pt.x + sc.bisector.x * 0.15,
      y: sc.pt.y + sc.bisector.y * 0.15,
    };
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const sx = b.x - a.x;
        const sy = b.y - a.y;
        const denom = sc.bisector.x * sy - sc.bisector.y * sx;
        if (Math.abs(denom) < 1e-9) continue;
        const ox = a.x - probe.x;
        const oy = a.y - probe.y;
        const t = (ox * sy - oy * sx) / denom;
        const u = (ox * sc.bisector.y - oy * sc.bisector.x) / denom;
        if (t >= 0.2 && t <= 10.0 && u >= -1e-4 && u <= 1 + 1e-4) {
          if (t < bestT) bestT = t;
        }
      }
    }
    if (!Number.isFinite(bestT)) continue;
    const len = bestT + 0.35;
    const nx = -sc.bisector.y;
    const ny = sc.bisector.x;
    const halfT = 0.03;
    const pStart = { x: sc.pt.x - sc.bisector.x * 0.15, y: sc.pt.y - sc.bisector.y * 0.15 };
    const pEnd = { x: probe.x + sc.bisector.x * len, y: probe.y + sc.bisector.y * len };
    const slotPoly: PolygonShape = {
      outer: [
        { x: pStart.x - nx * halfT, y: pStart.y - ny * halfT },
        { x: pEnd.x - nx * halfT, y: pEnd.y - ny * halfT },
        { x: pEnd.x + nx * halfT, y: pEnd.y + ny * halfT },
        { x: pStart.x + nx * halfT, y: pStart.y + ny * halfT },
      ],
      holes: [],
    };
    for (const p of shapeToPaths64(slotPoly)) cornerSlots.push(p);
  }

  if (cornerSlots.length === 0) {
    return [{ shape, suggestedAngleDeg: estimateDominantStrokeAngleDeg(shape) }];
  }

  const parentP = shapeToPaths64(shape);
  const splitP = Clipper.Difference(parentP, cornerSlots, FillRule.NonZero);
  const pieces = paths64ToShapes(splitP).filter(
    (s) => polygonAreaMm2(s.outer) >= minBlockAreaMm2
  );
  if (pieces.length <= 1) {
    return [{ shape, suggestedAngleDeg: estimateDominantStrokeAngleDeg(shape) }];
  }

  const cornerBlocks: DecomposedBlock[] = [];
  for (const pc of pieces) {
    const expShapes = applyDirectionalPullPush(pc, 0, seamOverlapMm, seamOverlapMm);
    const clp = Clipper.Intersect(shapesToPaths64(expShapes), parentP, FillRule.NonZero);
    for (const fs of paths64ToShapes(clp)) {
      if (polygonAreaMm2(fs.outer) >= minBlockAreaMm2) {
        cornerBlocks.push({
          shape: fs,
          suggestedAngleDeg: estimateDominantStrokeAngleDeg(fs),
        });
      }
    }
  }
  return cornerBlocks.length > 0
    ? cornerBlocks
    : [{ shape, suggestedAngleDeg: estimateDominantStrokeAngleDeg(shape) }];
}

/**
 * Skeleton-guided junction decomposition for complex polygons (e.g. serif letters H, I, T, E).
 * Detects T-junctions and 4-way junctions via Zhang-Suen medial axis, keeps collinear stems
 * continuous, and slices terminating branches with 0.35mm seam overlap so no gaps appear.
 */
export function decomposePolygonWithAngles(
  shape: PolygonShape,
  minBlockAreaMm2 = 0.8,
  seamOverlapMm = 0.35
): DecomposedBlock[] {
  const pts = shape.outer;
  if (pts.length < 6) {
    return [{ shape, suggestedAngleDeg: estimateDominantStrokeAngleDeg(shape) }];
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const spanW = maxX - minX;
  const spanH = maxY - minY;
  const maxSpan = Math.max(spanW, spanH);
  if (maxSpan < 1.5) {
    return [{ shape, suggestedAngleDeg: estimateDominantStrokeAngleDeg(shape) }];
  }

  const cell = Math.max(0.2, maxSpan / 120);
  const gw = Math.min(128, Math.ceil(spanW / cell) + 4);
  const gh = Math.min(128, Math.ceil(spanH / cell) + 4);
  const ox = minX - cell * 2;
  const oy = minY - cell * 2;

  const grid = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    const wy = oy + (y + 0.5) * cell;
    const xs = scanlineRingIntersections(shape, wy);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const gx0 = Math.max(1, Math.floor((xs[i] - ox) / cell));
      const gx1 = Math.min(gw - 2, Math.ceil((xs[i + 1] - ox) / cell));
      for (let x = gx0; x <= gx1; x++) {
        grid[y * gw + x] = 1;
      }
    }
  }

  // Zhang-Suen medial axis thinning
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

  // Identify junction pixels (degree >= 3)
  const junctionSet = new Set<number>();
  for (let y = 1; y < gh - 1; y++) {
    for (let x = 1; x < gw - 1; x++) {
      if (grid[y * gw + x] === 1 && getNeighbors(x, y).length >= 3) {
        junctionSet.add(y * gw + x);
      }
    }
  }

  if (junctionSet.size === 0) {
    return splitAtSharpReflexCorners(shape, minBlockAreaMm2, seamOverlapMm);
  }

  // Cluster adjacent junction pixels (within 2 cells)
  const visitedJ = new Set<number>();
  const junctionClusters: { cx: number; cy: number; pixels: [number, number][] }[] = [];
  for (const idx of junctionSet) {
    if (visitedJ.has(idx)) continue;
    const queue: number[] = [idx];
    visitedJ.add(idx);
    const pixels: [number, number][] = [];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const px = cur % gw;
      const py = Math.floor(cur / gw);
      pixels.push([px, py]);
      for (const other of junctionSet) {
        if (visitedJ.has(other)) continue;
        const qx = other % gw;
        const qy = Math.floor(other / gw);
        if (Math.abs(px - qx) <= 2 && Math.abs(py - qy) <= 2) {
          visitedJ.add(other);
          queue.push(other);
        }
      }
    }
    const cx = pixels.reduce((s, p) => s + p[0], 0) / pixels.length;
    const cy = pixels.reduce((s, p) => s + p[1], 0) / pixels.length;
    junctionClusters.push({ cx, cy, pixels });
  }

  // Collect reflex (concave) vertices in world mm to snap cut origins accurately to stem edges
  let outerPath = toPath64(pts);
  if (Clipper.area(outerPath) < 0) outerPath = Clipper.reversePath(outerPath);
  const ordered = fromPath64(outerPath);
  const reflexPts: Point2D[] = [];
  for (let i = 0; i < ordered.length; i++) {
    const prev = ordered[(i - 1 + ordered.length) % ordered.length];
    const curr = ordered[i];
    const next = ordered[(i + 1) % ordered.length];
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 >= 0.35 && l2 >= 0.35 && (v1x * v2y - v1y * v2x) / (l1 * l2) < -0.35) {
      reflexPts.push(curr);
    }
  }

  // For each junction cluster, trace outgoing branches and pick non-collinear terminating branches to cut
  interface CutPlane {
    originExact: Point2D;
    originOverlap: Point2D;
    outwardDir: Point2D;
  }
  const cuts: CutPlane[] = [];

  for (const jc of junctionClusters) {
    const jWorld = { x: ox + (jc.cx + 0.5) * cell, y: oy + (jc.cy + 0.5) * cell };
    const clusterPixelSet = new Set(jc.pixels.map(([x, y]) => y * gw + x));

    // Find skeleton pixels adjacent to the junction cluster
    const entryPixels: [number, number][] = [];
    const entrySeen = new Set<number>();
    for (const [jx, jy] of jc.pixels) {
      for (const [nx, ny] of getNeighbors(jx, jy)) {
        const nIdx = ny * gw + nx;
        if (!clusterPixelSet.has(nIdx) && !entrySeen.has(nIdx)) {
          entrySeen.add(nIdx);
          entryPixels.push([nx, ny]);
        }
      }
    }

    // Trace each outgoing branch 4-8 steps to get stable unit direction
    const branches: { dir: Point2D; endWorld: Point2D; steps: number }[] = [];
    for (const [ex, ey] of entryPixels) {
      const seen = new Set<number>(clusterPixelSet);
      let cx = ex;
      let cy = ey;
      let steps = 0;
      while (steps < 10) {
        seen.add(cy * gw + cx);
        steps++;
        const nxt = getNeighbors(cx, cy).find(([nx, ny]) => !seen.has(ny * gw + nx));
        if (!nxt) break;
        cx = nxt[0];
        cy = nxt[1];
      }
      if (steps < 2) continue;
      const bWorld = { x: ox + (cx + 0.5) * cell, y: oy + (cy + 0.5) * cell };
      const dx = bWorld.x - jWorld.x;
      const dy = bWorld.y - jWorld.y;
      const dLen = Math.hypot(dx, dy);
      if (dLen > 1e-4) {
        branches.push({
          dir: { x: dx / dLen, y: dy / dLen },
          endWorld: bWorld,
          steps,
        });
      }
    }

    if (branches.length < 3) continue;

    // Find best collinear pair (dot < -0.72) to preserve as continuous through-stem
    let bestPair: [number, number] | null = null;
    let bestDot = -0.72;
    for (let i = 0; i < branches.length; i++) {
      for (let j = i + 1; j < branches.length; j++) {
        const d = branches[i].dir.x * branches[j].dir.x + branches[i].dir.y * branches[j].dir.y;
        if (d < bestDot) {
          bestDot = d;
          bestPair = [i, j];
        }
      }
    }

    const keepSet = new Set<number>(bestPair ?? [0]);
    for (let i = 0; i < branches.length; i++) {
      if (keepSet.has(i)) continue;
      const b = branches[i];

      // Find nearest reflex corners ahead of junction along this branch to place cut right at stem edge
      let originExact = {
        x: jWorld.x + b.dir.x * Math.max(0.6, cell * 3.5),
        y: jWorld.y + b.dir.y * Math.max(0.6, cell * 3.5),
      };
      let cutDir = b.dir;

      const nearReflex = reflexPts
        .map((rp) => {
          const rx = rp.x - jWorld.x;
          const ry = rp.y - jWorld.y;
          const proj = rx * b.dir.x + ry * b.dir.y;
          const signedPerp = rx * -b.dir.y + ry * b.dir.x;
          return { rp, proj, signedPerp, dist: Math.hypot(rx, ry) };
        })
        .filter((r) => r.proj > 0.1 && r.dist < maxSpan * 0.45)
        .sort((a, c) => a.dist - c.dist);

      if (nearReflex.length >= 2) {
        const rA = nearReflex[0];
        const rB = nearReflex.find((r) => r.signedPerp * rA.signedPerp < 0);
        if (rB) {
          originExact = {
            x: (rA.rp.x + rB.rp.x) * 0.5,
            y: (rA.rp.y + rB.rp.y) * 0.5,
          };
          const cx = rB.rp.x - rA.rp.x;
          const cy = rB.rp.y - rA.rp.y;
          const cLen = Math.hypot(cx, cy);
          if (cLen > 1e-4) {
            let nx = -cy / cLen;
            let ny = cx / cLen;
            if (nx * b.dir.x + ny * b.dir.y < 0) {
              nx = -nx;
              ny = -ny;
            }
            cutDir = { x: nx, y: ny };
          }
        } else {
          originExact = {
            x: jWorld.x + b.dir.x * rA.proj,
            y: jWorld.y + b.dir.y * rA.proj,
          };
        }
      } else if (nearReflex.length === 1) {
        originExact = {
          x: jWorld.x + b.dir.x * nearReflex[0].proj,
          y: jWorld.y + b.dir.y * nearReflex[0].proj,
        };
      }

      const originOverlap = {
        x: originExact.x - cutDir.x * seamOverlapMm,
        y: originExact.y - cutDir.y * seamOverlapMm,
      };

      cuts.push({ originExact, originOverlap, outwardDir: cutDir });
    }
  }

  if (cuts.length === 0) {
    return splitAtSharpReflexCorners(shape, minBlockAreaMm2, seamOverlapMm);
  }

  // Raycast perpendicular to outwardDir from originExact to size each cut-slot strictly to the branch neck
  const raycastNeck = (origin: Point2D, dir: Point2D, maxD: number): number => {
    let best = maxD;
    const rings = [shape.outer, ...shape.holes];
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        const sx = b.x - a.x;
        const sy = b.y - a.y;
        const denom = dir.x * sy - dir.y * sx;
        if (Math.abs(denom) < 1e-9) continue;
        const ox = a.x - origin.x;
        const oy = a.y - origin.y;
        const t = (ox * sy - oy * sx) / denom;
        const u = (ox * dir.y - oy * dir.x) / denom;
        if (t >= 0 && t <= maxD && u >= -1e-4 && u <= 1 + 1e-4) {
          if (t < best) best = t;
        }
      }
    }
    return best;
  };

  const cutSlots = new Paths64();
  const slotHalfThick = 0.03; // 0.06mm thin cut slot
  for (const cut of cuts) {
    const perp = { x: -cut.outwardDir.y, y: cut.outwardDir.x };
    // Step 0.2mm into the branch when measuring neck width so collinear stem edges don't interfere
    const neckProbe = {
      x: cut.originExact.x + cut.outwardDir.x * 0.2,
      y: cut.originExact.y + cut.outwardDir.y * 0.2,
    };
    const dPos = raycastNeck(neckProbe, perp, maxSpan * 0.5) + 0.15;
    const dNeg = raycastNeck(neckProbe, { x: -perp.x, y: -perp.y }, maxSpan * 0.5) + 0.15;

    const c0 = {
      x: cut.originExact.x - perp.x * dNeg - cut.outwardDir.x * slotHalfThick,
      y: cut.originExact.y - perp.y * dNeg - cut.outwardDir.y * slotHalfThick,
    };
    const c1 = {
      x: cut.originExact.x + perp.x * dPos - cut.outwardDir.x * slotHalfThick,
      y: cut.originExact.y + perp.y * dPos - cut.outwardDir.y * slotHalfThick,
    };
    const c2 = {
      x: cut.originExact.x + perp.x * dPos + cut.outwardDir.x * slotHalfThick,
      y: cut.originExact.y + perp.y * dPos + cut.outwardDir.y * slotHalfThick,
    };
    const c3 = {
      x: cut.originExact.x - perp.x * dNeg + cut.outwardDir.x * slotHalfThick,
      y: cut.originExact.y - perp.y * dNeg + cut.outwardDir.y * slotHalfThick,
    };
    for (const p of shapeToPaths64({ outer: [c0, c1, c2, c3], holes: [] })) {
      cutSlots.push(p);
    }
  }

  const parentPaths = shapeToPaths64(shape);
  const splitPaths = Clipper.Difference(parentPaths, cutSlots, FillRule.NonZero);
  const rawPieces = paths64ToShapes(splitPaths).filter(
    (s) => polygonAreaMm2(s.outer) >= minBlockAreaMm2
  );

  if (rawPieces.length <= 1) {
    return [{ shape, suggestedAngleDeg: estimateDominantStrokeAngleDeg(shape) }];
  }

  // Expand each piece by seamOverlapMm clipped strictly to the parent shape
  // so adjacent blocks overlap cleanly at cut seams without altering outer silhouette
  const blocks: DecomposedBlock[] = [];
  for (const piece of rawPieces) {
    const expandedShapes = applyDirectionalPullPush(
      piece,
      0,
      seamOverlapMm,
      seamOverlapMm
    );
    const expanded = shapesToPaths64(expandedShapes);
    const clipped = Clipper.Intersect(expanded, parentPaths, FillRule.NonZero);
    const finalShapes = paths64ToShapes(clipped).filter(
      (s) => polygonAreaMm2(s.outer) >= minBlockAreaMm2
    );
    for (const fs of finalShapes) {
      blocks.push({
        shape: fs,
        suggestedAngleDeg: estimateDominantStrokeAngleDeg(fs),
      });
    }
  }

  return blocks.length > 0
    ? blocks
    : [{ shape, suggestedAngleDeg: estimateDominantStrokeAngleDeg(shape) }];
}

/**
 * Automatically decomposes a complex polygon (e.g. serif letters H, I, E, T)
 * at its T/X junctions into clean stroke sub-blocks with seam overlap.
 */
export function autoSplitComplexPolygon(
  shape: PolygonShape,
  minBlockAreaMm2 = 0.8
): PolygonShape[] {
  return decomposePolygonWithAngles(shape, minBlockAreaMm2).map((b) => b.shape);
}

/**
 * Wilcom-style "Remove Underlying Stitching":
 * Subtracts wide upper-layer shapes (inset by `cuttingOverlapMm` so a safe overlap margin remains)
 * from lower fill shapes, preventing double-thick stitching while ignoring thin borders (< 2.0mm).
 */
export function buildOverlapCutterPaths(
  upperShapes: PolygonShape[],
  cuttingOverlapMm = 0.55
): Paths64 {
  const cutterPaths = new Paths64();
  for (const up of upperShapes) {
    let area = polygonAreaMm2(up.outer);
    let perim = 0;
    for (let i = 0; i < up.outer.length; i++) {
      const a = up.outer[i];
      const b = up.outer[(i + 1) % up.outer.length];
      perim += Math.hypot(b.x - a.x, b.y - a.y);
    }
    for (const h of up.holes) {
      area -= polygonAreaMm2(h);
    }
    const avgW = perim > 1e-3 ? (2 * Math.max(0, area)) / perim : 0;
    // Ignore narrow Satin borders/emblems (< 4.0mm wide) or small details (< 25mm^2)
    // so underlying fills stay solid beneath thin emblems and never show white gaps.
    if (avgW < 4.0 || area < 25.0) continue;

    // Inset cutter by cuttingOverlapMm so underlying fill stays tucked under the edge
    const insetCutters = applyDirectionalPullPush(
      up,
      0,
      -cuttingOverlapMm,
      -cuttingOverlapMm
    );
    for (const ic of insetCutters) {
      for (const p of shapeToPaths64(ic)) {
        cutterPaths.push(p);
      }
    }
  }
  if (cutterPaths.length === 0) return cutterPaths;
  return Clipper.Union(cutterPaths, undefined, FillRule.NonZero);
}

export function removeUnderlyingOverlaps(
  targetShape: PolygonShape,
  upperShapes: PolygonShape[],
  cuttingOverlapMm = 0.55,
  minFragmentAreaMm2 = 1.0,
  precomputedCutters?: Paths64
): PolygonShape[] {
  const allCutters =
    precomputedCutters ??
    (upperShapes.length > 0
      ? buildOverlapCutterPaths(upperShapes, cuttingOverlapMm)
      : new Paths64());

  if (allCutters.length === 0) return [targetShape];

  // Bounding-box filter: skip Clipper.Difference against cutters that don't overlap targetShape
  let tMinX = Infinity, tMinY = Infinity, tMaxX = -Infinity, tMaxY = -Infinity;
  for (const p of targetShape.outer) {
    if (p.x < tMinX) tMinX = p.x;
    if (p.y < tMinY) tMinY = p.y;
    if (p.x > tMaxX) tMaxX = p.x;
    if (p.y > tMaxY) tMaxY = p.y;
  }
  const sMinX = tMinX * CLIPPER_SCALE;
  const sMinY = tMinY * CLIPPER_SCALE;
  const sMaxX = tMaxX * CLIPPER_SCALE;
  const sMaxY = tMaxY * CLIPPER_SCALE;

  const overlappingCutters = new Paths64();
  for (const path of allCutters) {
    let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
    for (const pt of path) {
      if (pt.x < cMinX) cMinX = pt.x;
      if (pt.y < cMinY) cMinY = pt.y;
      if (pt.x > cMaxX) cMaxX = pt.x;
      if (pt.y > cMaxY) cMaxY = pt.y;
    }
    if (cMaxX >= sMinX && cMinX <= sMaxX && cMaxY >= sMinY && cMinY <= sMaxY) {
      overlappingCutters.push(path);
    }
  }

  if (overlappingCutters.length === 0) return [targetShape];

  const diff = Clipper.Difference(
    shapeToPaths64(targetShape),
    overlappingCutters,
    FillRule.NonZero
  );
  const res = paths64ToShapes(diff).filter(
    (s) => polygonAreaMm2(s.outer) >= minFragmentAreaMm2
  );
  return res.length > 0 ? res : [];
}
