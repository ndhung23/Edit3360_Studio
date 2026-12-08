export interface Point2D {
  x: number; // mm
  y: number; // mm
}

export interface PolygonShape {
  outer: Point2D[];
  holes: Point2D[][];
}

export type StitchStyle = "auto" | "tatami" | "satin" | "running";

export interface LayerStitchConfig {
  style: StitchStyle;
  angleDeg: number;      // e.g. 45
  densityMm: number;     // row spacing in mm, e.g. 0.4
  stitchLengthMm: number;// max stitch length in mm, e.g. 3.8
  pullCompMm: number;    // pull compensation / fullness in mm, e.g. 0.2 - 1.4
  underlay: boolean;
}

export interface ThreadColor {
  hex: string;
  code?: string;
  brand?: string;
  name?: string;
}

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  order: number;
  threadColor: ThreadColor;
  stitchConfig: LayerStitchConfig;
}

export interface VectorObject {
  id: string;
  name: string;
  layerId: string;
  type: "polygon" | "polyline";
  geometry: PolygonShape; // For polyline, outer holds points, holes is []
  fillColor: string;
  strokeColor?: string;
  stitchOverride?: Partial<LayerStitchConfig>;
}

export type StitchCommandType = "stitch" | "jump" | "trim" | "color_change" | "end";

export interface StitchCommand {
  x: number; // mm (absolute coordinate)
  y: number; // mm (absolute coordinate)
  type: StitchCommandType;
}

export interface DigitizedLayer {
  layerId: string;
  layerName: string;
  colorHex: string;
  threadCode?: string;
  threadName?: string;
  stitches: StitchCommand[];
}

export interface DigitizedDesign {
  name: string;
  widthMm: number;
  heightMm: number;
  totalStitches: number;
  colorChanges: number;
  layers: DigitizedLayer[];
}

export interface DigitizingGlobalConfig {
  targetWidthMm: number;
  targetHeightMm?: number;
  defaultStyle: StitchStyle;
  fullnessMm: number;
}

export type EditorTool =
  | "select"
  | "node_edit"
  | "draw_polygon"
  | "draw_polyline"
  | "draw_rect"
  | "draw_ellipse"
  | "pan";

export type ViewMode = "vector" | "2d_stitch" | "3d_trueview" | "original";

export type ClipperBooleanOp = "union" | "difference" | "intersection" | "xor";
