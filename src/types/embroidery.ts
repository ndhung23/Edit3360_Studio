export interface Point2D {
  x: number; // mm
  y: number; // mm
}

export interface PolygonShape {
  outer: Point2D[];
  holes: Point2D[][];
}

export type StitchStyle = "auto" | "tatami" | "satin" | "running";

export type ObjectRole = "fill" | "border" | "detail";

export type FabricPreset = "standard" | "stretch" | "heavy";

export interface LayerStitchConfig {
  style: StitchStyle;
  angleDeg: number;      // e.g. 45
  densityMm: number;     // row spacing in mm, e.g. 0.4
  stitchLengthMm: number;// max stitch length in mm, e.g. 3.8
  pullCompMm: number;    // pull compensation along stitch axis in mm, e.g. 0.3 - 1.4
  pushCompMm?: number;   // push compensation perpendicular to stitch axis (typically <= 0, e.g. -0.15)
  overlapMm?: number;    // explicit overlap under upper layers in mm, e.g. 0.6
  shorteningEnabled?: boolean; // enable multi-level shortening on tight curves/holes
  fractionalSpacing?: number;  // 0.0 (outer) to 1.0 (inner), default 0.35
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
  role?: ObjectRole;
  overlapApplied?: boolean;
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
  fabricPreset?: FabricPreset;
  scaleToTarget?: boolean;
}

export const FABRIC_PRESET_DEFAULTS: Record<
  FabricPreset,
  { pullCompMm: number; pushCompMm: number; overlapMm: number }
> = {
  standard: { pullCompMm: 0.4, pushCompMm: -0.1, overlapMm: 0.6 },
  stretch: { pullCompMm: 0.8, pushCompMm: -0.15, overlapMm: 0.9 },
  heavy: { pullCompMm: 0.5, pushCompMm: -0.1, overlapMm: 0.7 },
};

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
