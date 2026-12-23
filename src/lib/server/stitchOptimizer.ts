import type {
  DigitizedDesign,
  Point2D,
  PolygonShape,
  ProductionStats,
  StitchCommand,
  StitchIssue,
} from "@/types/embroidery";
import { decodeDstBuffer } from "@/lib/server/exporters/dstExporter";

export interface StitchOptimizeOptions {
  minStitchMm?: number;
  maxStitchMm?: number;
  tieIn?: boolean;
  tieOff?: boolean;
}

export interface DstValidationReport {
  valid: boolean;
  errors: string[];
  stitchCount: number;
  jumpCount: number;
  colorChanges: number;
  widthMm: number;
  heightMm: number;
  maxStitchMm: number;
  hasEndRecord: boolean;
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Computes a geometry-adapted Tatami fill angle (0..180 deg) from the polygon's
 * principal axis (PCA), nudged by layerOrder so adjacent layers avoid parallel pull.
 */
export function computeAdaptiveFillAngleDeg(
  shape: PolygonShape,
  layerOrder = 0
): number {
  const pts = shape.outer;
  if (pts.length < 3) return (45 + (layerOrder % 4) * 30) % 180;

  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const p of pts) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  // If nearly isotropic (circle/square), fall back to classic staggered embroidery angles
  const trace = sxx + syy;
  const diff = sxx - syy;
  const anisotropy = trace > 1e-6 ? Math.hypot(diff, 2 * sxy) / trace : 0;
  if (anisotropy < 0.12) {
    const baseAngles = [45, 135, 30, 120];
    return baseAngles[layerOrder % baseAngles.length];
  }

  const principalRad = 0.5 * Math.atan2(2 * sxy, diff);
  let deg = ((principalRad * 180) / Math.PI + 180) % 180;
  // Bias slightly away from exact 0/90 to reduce fabric puckering on woven grain
  if (deg < 12 || deg > 168) deg = 25;
  else if (Math.abs(deg - 90) < 10) deg = 75;
  return Math.round(deg);
}

/**
 * Cleans and optimizes a layer's stitch sequence:
 * 1. Collapses redundant consecutive jump/trim commands.
 * 2. Splits sewn stitches longer than maxStitchMm into evenly spaced penetrations.
 * 3. Removes tiny interior micro-stitches (< minStitchMm) while preserving endpoints.
 */
export function optimizeStitchSequence(
  commands: StitchCommand[],
  options: StitchOptimizeOptions = {}
): StitchCommand[] {
  const minStitchMm = options.minStitchMm ?? 0.3;
  const maxStitchMm = options.maxStitchMm ?? 6.5;

  // 1. Collapse redundant consecutive trims/jumps
  const collapsed: StitchCommand[] = [];
  for (const cmd of commands) {
    const prev = collapsed[collapsed.length - 1];
    if (cmd.type === "trim" && prev?.type === "trim") continue;
    if (cmd.type === "jump" && prev?.type === "jump") {
      collapsed[collapsed.length - 1] = cmd;
      continue;
    }
    collapsed.push(cmd);
  }

  // 2. Split overly long sewn stitches
  const split: StitchCommand[] = [];
  for (const cmd of collapsed) {
    const prev = split[split.length - 1];
    if (cmd.type === "stitch" && prev?.type === "stitch") {
      const length = dist(prev, cmd);
      if (length > maxStitchMm) {
        const parts = Math.ceil(length / maxStitchMm);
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

  // 3. Remove tiny interior micro-stitches while preserving run endpoints and travel commands
  const cleaned: StitchCommand[] = [];
  for (let i = 0; i < split.length; i++) {
    const cmd = split[i];
    if (cmd.type !== "stitch") {
      cleaned.push(cmd);
      continue;
    }
    const prev = cleaned[cleaned.length - 1];
    const next = split[i + 1];
    if (
      prev?.type === "stitch" &&
      next?.type === "stitch" &&
      dist(prev, cmd) < minStitchMm
    ) {
      continue;
    }
    cleaned.push(cmd);
  }

  if (!options.tieIn && !options.tieOff) {
    return cleaned;
  }

  // 4. Insert 0.4mm Tie-In / Tie-Off anchor stitches at jump/trim boundaries
  const anchored: StitchCommand[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const cmd = cleaned[i];
    const prev = cleaned[i - 1];
    const next = cleaned[i + 1];

    // Tie-Off before a trim or jump after a sewn run
    if (
      options.tieOff &&
      (cmd.type === "trim" || cmd.type === "jump") &&
      prev?.type === "stitch" &&
      i >= 2 &&
      cleaned[i - 2]?.type === "stitch"
    ) {
      const pPrev = cleaned[i - 2];
      const segLen = dist(pPrev, prev);
      if (segLen >= 0.6) {
        const backFrac = Math.min(0.4 / segLen, 0.4);
        const anchorPt = {
          x: prev.x + (pPrev.x - prev.x) * backFrac,
          y: prev.y + (pPrev.y - prev.y) * backFrac,
        };
        anchored.push({ ...anchorPt, type: "stitch" });
        anchored.push({ x: prev.x, y: prev.y, type: "stitch" });
      }
    }

    anchored.push(cmd);

    // Tie-In right after landing from a jump onto a sewn run
    if (
      options.tieIn &&
      cmd.type === "stitch" &&
      (!prev || prev.type === "jump" || prev.type === "trim") &&
      next?.type === "stitch"
    ) {
      const segLen = dist(cmd, next);
      if (segLen >= 0.6) {
        const fwdFrac = Math.min(0.4 / segLen, 0.4);
        const anchorPt = {
          x: cmd.x + (next.x - cmd.x) * fwdFrac,
          y: cmd.y + (next.y - cmd.y) * fwdFrac,
        };
        anchored.push({ ...anchorPt, type: "stitch" });
        anchored.push({ x: cmd.x, y: cmd.y, type: "stitch" });
      }
    }
  }

  return anchored;
}

/**
 * Audits a digitized design for long jumps (> 12mm) that trigger trims.
 */
export function auditDesignIssues(design: DigitizedDesign): StitchIssue[] {
  const issues: StitchIssue[] = [];
  let idx = 1;
  for (const layer of design.layers) {
    let lastPos: Point2D | null = null;
    for (const cmd of layer.stitches) {
      if (cmd.type === "jump" && lastPos) {
        const gap = dist(lastPos, cmd);
        if (gap > 12.0) {
          issues.push({
            id: `issue-${idx++}`,
            layerId: layer.layerId,
            layerName: layer.layerName,
            severity: gap > 25.0 ? "warn" : "info",
            type: "long_jump",
            distanceMm: Number(gap.toFixed(1)),
            x: cmd.x,
            y: cmd.y,
            message: `${gap.toFixed(1)} mm jump — will trigger a trim at export`,
          });
        }
      }
      if (cmd.type === "stitch" || cmd.type === "jump") {
        lastPos = { x: cmd.x, y: cmd.y };
      }
    }
  }
  return issues;
}

/**
 * Estimates real machine sew time (minutes at ~550 SPM + trim/color overhead)
 * and total upper thread consumption in meters.
 */
export function computeProductionStats(design: DigitizedDesign): ProductionStats {
  let totalLenMm = 0;
  let jumpCount = 0;
  let trimCount = 0;
  let stitchCount = 0;

  for (const layer of design.layers) {
    let prev: StitchCommand | null = null;
    for (const cmd of layer.stitches) {
      if (cmd.type === "jump") jumpCount++;
      if (cmd.type === "trim") trimCount++;
      if (cmd.type === "stitch") {
        stitchCount++;
        if (prev?.type === "stitch") {
          totalLenMm += dist(prev, cmd);
        }
      }
      prev = cmd;
    }
  }

  // Average ~550 SPM + 6s per color change + 3s per trim
  const sewSeconds = (stitchCount / 550) * 60 + design.colorChanges * 6 + trimCount * 3;
  // Upper + bobbin allowance (~1.12x path length in meters)
  const threadMeters = Number(((totalLenMm * 1.12) / 1000).toFixed(2));

  return {
    estMinutes: Math.max(1, Math.round(sewSeconds / 60)),
    threadMeters,
    jumpCount,
    trimCount,
  };
}

/**
 * Validates an exported Tajima .DST buffer by decoding it back and checking
 * header fields, EOF marker, coordinate bounds, and stitch length compliance.
 */
export function validateDstBuffer(buf: Buffer): DstValidationReport {
  const errors: string[] = [];
  if (buf.length < 515) {
    return {
      valid: false,
      errors: ["DST buffer shorter than 512-byte header + EOF"],
      stitchCount: 0,
      jumpCount: 0,
      colorChanges: 0,
      widthMm: 0,
      heightMm: 0,
      maxStitchMm: 0,
      hasEndRecord: false,
    };
  }

  const { header, commands } = decodeDstBuffer(buf);
  if (!header["LA"] && header["LA"] !== "") errors.push("Missing LA header");
  if (!header["ST"]) errors.push("Missing ST header");

  let stitchCount = 0;
  let jumpCount = 0;
  let colorChanges = 0;
  let maxStitchMm = 0;
  let hasEndRecord = false;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  let prev: StitchCommand | null = null;
  for (const cmd of commands) {
    if (cmd.type === "end") {
      hasEndRecord = true;
      continue;
    }
    if (cmd.x < minX) minX = cmd.x;
    if (cmd.y < minY) minY = cmd.y;
    if (cmd.x > maxX) maxX = cmd.x;
    if (cmd.y > maxY) maxY = cmd.y;

    if (Math.abs(cmd.x) > 3200 || Math.abs(cmd.y) > 3200) {
      errors.push(`Coordinate out of DST safe range: (${cmd.x}, ${cmd.y})`);
    }
    if (cmd.type === "color_change") colorChanges++;
    if (cmd.type === "jump") jumpCount++;
    if (cmd.type === "stitch") {
      stitchCount++;
      if (prev?.type === "stitch") {
        const len = dist(prev, cmd);
        if (len > maxStitchMm) maxStitchMm = len;
      }
    }
    prev = cmd;
  }

  if (!hasEndRecord) errors.push("Missing DST EOF (0x00 0x00 0xF3) record");
  if (maxStitchMm > 12.75) {
    errors.push(`Max sewn stitch length ${maxStitchMm.toFixed(2)}mm exceeds 12.7mm limit`);
  }

  const widthMm = maxX > minX ? Number((maxX - minX).toFixed(2)) : 0;
  const heightMm = maxY > minY ? Number((maxY - minY).toFixed(2)) : 0;

  return {
    valid: errors.length === 0,
    errors,
    stitchCount,
    jumpCount,
    colorChanges,
    widthMm,
    heightMm,
    maxStitchMm: Number(maxStitchMm.toFixed(2)),
    hasEndRecord,
  };
}
