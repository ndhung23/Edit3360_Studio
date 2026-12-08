import type {
  DigitizedDesign,
  DigitizedLayer,
  DigitizingGlobalConfig,
  Layer,
  LayerStitchConfig,
  Point2D,
  PolygonShape,
  StitchCommand,
  StitchStyle,
  VectorObject,
} from "@/types/embroidery";
import { inflateShape, polygonAreaMm2 } from "@/lib/clipperService";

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
  return avgWidth < 4.2 ? "satin" : "tatami";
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
      } else if (dist(lastEnd, startPt) > 2.5) {
        rawStitches.push({ ...startPt, type: "jump" });
        rawStitches.push({ ...startPt, type: "stitch" });
      } else {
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

function generateSatinFill(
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

    // Zig-zag across each span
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

    for (const obj of layerObjs) {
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
          layer.stitchConfig.pullCompMm ??
          config.fullnessMm,
      };

      if (obj.type === "polyline") {
        layerStitches.push(
          ...generateRunningPolyline(obj.geometry.outer, cfg.stitchLengthMm, false)
        );
        continue;
      }

      // Apply pull compensation via Clipper2 InflatePaths
      const pullDelta = (cfg.pullCompMm || 0) * 0.25;
      const compensatedShapes = inflateShape(obj.geometry, pullDelta);

      for (const shape of compensatedShapes) {
        const effectiveStyle = resolveAutoStyle(shape, cfg.style);

        if (effectiveStyle === "running") {
          layerStitches.push(
            ...generateRunningPolyline(shape.outer, cfg.stitchLengthMm, true)
          );
          for (const hole of shape.holes) {
            layerStitches.push(
              ...generateRunningPolyline(hole, cfg.stitchLengthMm, true)
            );
          }
          continue;
        }

        // Edge-walk underlay
        if (cfg.underlay) {
          const insetShapes = inflateShape(shape, -0.4);
          for (const uShape of insetShapes) {
            layerStitches.push(
              ...generateRunningPolyline(uShape.outer, 3.0, true)
            );
          }
        }

        if (effectiveStyle === "satin") {
          layerStitches.push(...generateSatinFill(shape, cfg));
        } else {
          layerStitches.push(...generateTatamiFill(shape, cfg));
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
