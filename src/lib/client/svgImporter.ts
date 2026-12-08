import { SVGPathData } from "svg-pathdata";
import type { Layer, Point2D, PolygonShape, VectorObject } from "@/types/embroidery";
import { createEllipsePolygon, createRectPolygon } from "@/lib/clipperService";

function normalizeHex(color: string | null | undefined): string | null {
  if (!color || color === "none" || color === "transparent") return null;
  const c = color.trim().toLowerCase();
  if (c.startsWith("#")) {
    if (c.length === 4) {
      return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
    }
    return c.slice(0, 7);
  }
  const rgbMatch = c.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]).toString(16).padStart(2, "0");
    const g = Number(rgbMatch[2]).toString(16).padStart(2, "0");
    const b = Number(rgbMatch[3]).toString(16).padStart(2, "0");
    return `#${r}${g}${b}`;
  }
  // Common named colors
  const named: Record<string, string> = {
    black: "#000000",
    white: "#ffffff",
    red: "#ef4444",
    green: "#22c55e",
    blue: "#3b82f6",
    yellow: "#eab308",
    orange: "#f97316",
    purple: "#a855f7",
    pink: "#ec4899",
    brown: "#92400e",
    gray: "#6b7280",
    grey: "#6b7280",
  };
  return named[c] ?? "#1e293b";
}

function sampleCubicBezier(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  steps = 10
): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push({
      x:
        mt * mt * mt * p0.x +
        3 * mt * mt * t * p1.x +
        3 * mt * t * t * p2.x +
        t * t * t * p3.x,
      y:
        mt * mt * mt * p0.y +
        3 * mt * mt * t * p1.y +
        3 * mt * t * t * p2.y +
        t * t * t * p3.y,
    });
  }
  return pts;
}

function sampleQuadBezier(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  steps = 8
): Point2D[] {
  const pts: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    pts.push({
      x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
      y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
    });
  }
  return pts;
}

function flattenSvgPath(d: string): { points: Point2D[]; closed: boolean }[] {
  const pathData = new SVGPathData(d).toAbs();
  const subpaths: { points: Point2D[]; closed: boolean }[] = [];
  let current: Point2D[] = [];
  let curX = 0;
  let curY = 0;
  let startX = 0;
  let startY = 0;
  let lastCx = 0;
  let lastCy = 0;
  let lastCmdType = 0;

  for (const cmd of pathData.commands) {
    switch (cmd.type) {
      case SVGPathData.MOVE_TO:
        if (current.length > 0) {
          subpaths.push({ points: current, closed: false });
        }
        curX = cmd.x;
        curY = cmd.y;
        startX = curX;
        startY = curY;
        current = [{ x: curX, y: curY }];
        break;
      case SVGPathData.LINE_TO:
        curX = cmd.x;
        curY = cmd.y;
        current.push({ x: curX, y: curY });
        break;
      case SVGPathData.HORIZ_LINE_TO:
        curX = cmd.x;
        current.push({ x: curX, y: curY });
        break;
      case SVGPathData.VERT_LINE_TO:
        curY = cmd.y;
        current.push({ x: curX, y: curY });
        break;
      case SVGPathData.CURVE_TO:
        current.push(
          ...sampleCubicBezier(
            { x: curX, y: curY },
            { x: cmd.x1, y: cmd.y1 },
            { x: cmd.x2, y: cmd.y2 },
            { x: cmd.x, y: cmd.y }
          )
        );
        lastCx = cmd.x2;
        lastCy = cmd.y2;
        curX = cmd.x;
        curY = cmd.y;
        break;
      case SVGPathData.SMOOTH_CURVE_TO: {
        const c1x =
          lastCmdType === SVGPathData.CURVE_TO ||
          lastCmdType === SVGPathData.SMOOTH_CURVE_TO
            ? 2 * curX - lastCx
            : curX;
        const c1y =
          lastCmdType === SVGPathData.CURVE_TO ||
          lastCmdType === SVGPathData.SMOOTH_CURVE_TO
            ? 2 * curY - lastCy
            : curY;
        current.push(
          ...sampleCubicBezier(
            { x: curX, y: curY },
            { x: c1x, y: c1y },
            { x: cmd.x2, y: cmd.y2 },
            { x: cmd.x, y: cmd.y }
          )
        );
        lastCx = cmd.x2;
        lastCy = cmd.y2;
        curX = cmd.x;
        curY = cmd.y;
        break;
      }
      case SVGPathData.QUAD_TO:
        current.push(
          ...sampleQuadBezier(
            { x: curX, y: curY },
            { x: cmd.x1, y: cmd.y1 },
            { x: cmd.x, y: cmd.y }
          )
        );
        lastCx = cmd.x1;
        lastCy = cmd.y1;
        curX = cmd.x;
        curY = cmd.y;
        break;
      case SVGPathData.SMOOTH_QUAD_TO: {
        const qx =
          lastCmdType === SVGPathData.QUAD_TO ||
          lastCmdType === SVGPathData.SMOOTH_QUAD_TO
            ? 2 * curX - lastCx
            : curX;
        const qy =
          lastCmdType === SVGPathData.QUAD_TO ||
          lastCmdType === SVGPathData.SMOOTH_QUAD_TO
            ? 2 * curY - lastCy
            : curY;
        current.push(
          ...sampleQuadBezier(
            { x: curX, y: curY },
            { x: qx, y: qy },
            { x: cmd.x, y: cmd.y }
          )
        );
        lastCx = qx;
        lastCy = qy;
        curX = cmd.x;
        curY = cmd.y;
        break;
      }
      case SVGPathData.ARC:
        // Approximate arc with line segment if needed or midpoints
        curX = cmd.x;
        curY = cmd.y;
        current.push({ x: curX, y: curY });
        break;
      case SVGPathData.CLOSE_PATH:
        if (current.length > 0) {
          subpaths.push({ points: current, closed: true });
          current = [];
        }
        curX = startX;
        curY = startY;
        break;
    }
    lastCmdType = cmd.type;
  }

  if (current.length > 0) {
    subpaths.push({ points: current, closed: false });
  }
  return subpaths;
}

export function importSvgString(
  svgText: string,
  targetWidthMm = 90
): { layers: Layer[]; objects: VectorObject[] } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgText, "image/svg+xml");
  const svgEl = doc.querySelector("svg");
  if (!svgEl) {
    throw new Error("Invalid SVG file: missing <svg> root element.");
  }

  // Determine bounding box / viewBox for scaling to targetWidthMm
  let vbW = 100;
  let vbH = 100;
  let vbX = 0;
  let vbY = 0;
  const viewBox = svgEl.getAttribute("viewBox");
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every((n) => !Number.isNaN(n))) {
      [vbX, vbY, vbW, vbH] = parts;
    }
  } else {
    const wAttr = parseFloat(svgEl.getAttribute("width") || "100");
    const hAttr = parseFloat(svgEl.getAttribute("height") || "100");
    if (!Number.isNaN(wAttr) && wAttr > 0) vbW = wAttr;
    if (!Number.isNaN(hAttr) && hAttr > 0) vbH = hAttr;
  }

  const scale = targetWidthMm / (vbW || 100);
  const offsetX = -vbX - vbW / 2;
  const offsetY = -vbY - vbH / 2;

  const transformPt = (p: Point2D): Point2D => ({
    x: (p.x + offsetX) * scale,
    y: (p.y + offsetY) * scale,
  });

  const colorMap = new Map<string, Layer>();
  const objects: VectorObject[] = [];
  let objCounter = 1;

  const getOrCreateLayer = (hex: string): Layer => {
    let layer = colorMap.get(hex);
    if (!layer) {
      const order = colorMap.size;
      layer = {
        id: `layer-${order + 1}-${Date.now()}`,
        name: `Layer ${order + 1} (${hex})`,
        visible: true,
        locked: false,
        order,
        threadColor: { hex, name: hex },
        stitchConfig: {
          style: "auto",
          angleDeg: 45,
          densityMm: 0.4,
          stitchLengthMm: 3.8,
          pullCompMm: 0.4,
          underlay: true,
        },
      };
      colorMap.set(hex, layer);
    }
    return layer;
  };

  const elements = svgEl.querySelectorAll(
    "path, rect, circle, ellipse, polygon, polyline"
  );

  elements.forEach((el) => {
    const fillAttr = normalizeHex(
      el.getAttribute("fill") ??
        (el as HTMLElement).style?.fill ??
        "#1e293b"
    );
    const strokeAttr = normalizeHex(
      el.getAttribute("stroke") ?? (el as HTMLElement).style?.stroke
    );

    const tag = el.tagName.toLowerCase();
    const shapesToAdd: { shape: PolygonShape; type: "polygon" | "polyline"; color: string }[] = [];

    if (tag === "rect") {
      const x = parseFloat(el.getAttribute("x") || "0");
      const y = parseFloat(el.getAttribute("y") || "0");
      const w = parseFloat(el.getAttribute("width") || "0");
      const h = parseFloat(el.getAttribute("height") || "0");
      if (w > 0 && h > 0 && fillAttr) {
        const rect = createRectPolygon(x, y, w, h);
        rect.outer = rect.outer.map(transformPt);
        shapesToAdd.push({ shape: rect, type: "polygon", color: fillAttr });
      }
    } else if (tag === "circle") {
      const cx = parseFloat(el.getAttribute("cx") || "0");
      const cy = parseFloat(el.getAttribute("cy") || "0");
      const r = parseFloat(el.getAttribute("r") || "0");
      if (r > 0 && fillAttr) {
        const ell = createEllipsePolygon(cx, cy, r, r, 36);
        ell.outer = ell.outer.map(transformPt);
        shapesToAdd.push({ shape: ell, type: "polygon", color: fillAttr });
      }
    } else if (tag === "ellipse") {
      const cx = parseFloat(el.getAttribute("cx") || "0");
      const cy = parseFloat(el.getAttribute("cy") || "0");
      const rx = parseFloat(el.getAttribute("rx") || "0");
      const ry = parseFloat(el.getAttribute("ry") || "0");
      if (rx > 0 && ry > 0 && fillAttr) {
        const ell = createEllipsePolygon(cx, cy, rx, ry, 36);
        ell.outer = ell.outer.map(transformPt);
        shapesToAdd.push({ shape: ell, type: "polygon", color: fillAttr });
      }
    } else if (tag === "polygon" || tag === "polyline") {
      const ptsAttr = (el.getAttribute("points") || "").trim();
      const nums = ptsAttr.split(/[\s,]+/).map(Number);
      const pts: Point2D[] = [];
      for (let i = 0; i + 1 < nums.length; i += 2) {
        if (!Number.isNaN(nums[i]) && !Number.isNaN(nums[i + 1])) {
          pts.push(transformPt({ x: nums[i], y: nums[i + 1] }));
        }
      }
      const color = tag === "polygon" ? fillAttr || strokeAttr : strokeAttr || fillAttr;
      if (pts.length >= 2 && color) {
        shapesToAdd.push({
          shape: { outer: pts, holes: [] },
          type: tag === "polygon" ? "polygon" : "polyline",
          color,
        });
      }
    } else if (tag === "path") {
      const d = el.getAttribute("d");
      if (!d) return;
      const subpaths = flattenSvgPath(d);
      const color = fillAttr || strokeAttr;
      if (!color) return;
      for (const sp of subpaths) {
        if (sp.points.length < 2) continue;
        const pts = sp.points.map(transformPt);
        const isClosed = sp.closed || (fillAttr !== null && pts.length >= 3);
        shapesToAdd.push({
          shape: { outer: pts, holes: [] },
          type: isClosed ? "polygon" : "polyline",
          color,
        });
      }
    }

    for (const item of shapesToAdd) {
      const layer = getOrCreateLayer(item.color);
      objects.push({
        id: `obj-${objCounter++}-${Date.now()}`,
        name: `${tag.toUpperCase()} ${objCounter - 1}`,
        layerId: layer.id,
        type: item.type,
        geometry: item.shape,
        fillColor: item.color,
      });
    }
  });

  return {
    layers: Array.from(colorMap.values()),
    objects,
  };
}
