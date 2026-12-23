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

export type GarmentPreset = "tshirt" | "cap" | "patch" | "terry";

export type SequenceMode = "by_color" | "inside_out" | "closest_join";

export interface StitchIssue {
  id: string;
  layerId: string;
  layerName: string;
  severity: "warn" | "info";
  type: "long_jump" | "micro_stitch" | "dense_area";
  message: string;
  distanceMm?: number;
  x?: number;
  y?: number;
}

export interface ProductionStats {
  estMinutes: number;
  threadMeters: number;
  jumpCount: number;
  trimCount: number;
}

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
  rowOffset?: number;    // 0..1 Tatami brick-step phase offset (default 0.33)
  randomize?: number;    // 0..1 Tatami row jitter to prevent rigid banding (default 0.08)
  tieIn?: boolean;       // anchor lock stitches on segment entry (default true)
  tieOff?: boolean;      // anchor lock stitches before jump/trim (default true)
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
  garmentPreset?: GarmentPreset;
  sequenceMode?: SequenceMode;
  rowOffset?: number;
  randomize?: number;
  tieIn?: boolean;
  tieOff?: boolean;
  scaleToTarget?: boolean;
}

export const GARMENT_PRESET_DEFAULTS: Record<
  GarmentPreset,
  {
    fabricPreset: FabricPreset;
    pullCompMm: number;
    pushCompMm: number;
    densityMm: number;
    underlay: boolean;
    overlapMm: number;
  }
> = {
  tshirt: { fabricPreset: "stretch", pullCompMm: 0.7, pushCompMm: -0.15, densityMm: 0.38, underlay: true, overlapMm: 0.45 },
  cap: { fabricPreset: "heavy", pullCompMm: 0.5, pushCompMm: -0.1, densityMm: 0.35, underlay: true, overlapMm: 0.4 },
  patch: { fabricPreset: "standard", pullCompMm: 0.35, pushCompMm: -0.08, densityMm: 0.34, underlay: true, overlapMm: 0.35 },
  terry: { fabricPreset: "stretch", pullCompMm: 0.9, pushCompMm: -0.15, densityMm: 0.32, underlay: true, overlapMm: 0.55 },
};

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
