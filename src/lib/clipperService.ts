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

export function isPointInShape(pt: Point2D, shape: PolygonShape): boolean {
  if (shape.outer.length < 3) return false;
  const p64 = new Point64(
    Math.round(pt.x * CLIPPER_SCALE),
    Math.round(pt.y * CLIPPER_SCALE)
  );
  const outerRes = Clipper.pointInPolygon(p64, toPath64(shape.outer));
  if (outerRes === 2) return false; // outside
  for (const hole of shape.holes) {
    if (hole.length < 3) continue;
    const holeRes = Clipper.pointInPolygon(p64, toPath64(hole));
    if (holeRes === 1) return false; // inside hole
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
