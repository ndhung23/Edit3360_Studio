import CFB from "cfb";
import sharp from "sharp";
import type {
  DigitizedDesign,
  DigitizedLayer,
  Layer,
  Point2D,
  StitchCommand,
  VectorObject,
} from "@/types/embroidery";

export interface EmbOle2Inspection {
  isValidOle2: boolean;
  streams: string[];
  hasDesignIcon: boolean;
  hasContents: boolean;
  previewDataUrl: string | null;
}

const DEFAULT_THREAD_PALETTE = [
  "#2563eb",
  "#dc2626",
  "#16a34a",
  "#eab308",
  "#9333ea",
  "#ea580c",
  "#0f172a",
  "#ec4899",
];

export function isOle2Buffer(buf: Buffer): boolean {
  if (buf.length < 8) return false;
  return (
    buf[0] === 0xd0 &&
    buf[1] === 0xcf &&
    buf[2] === 0x11 &&
    buf[3] === 0xe0 &&
    buf[4] === 0xa1 &&
    buf[5] === 0xb1 &&
    buf[6] === 0x1a &&
    buf[7] === 0xe1
  );
}

/**
 * Decodes Windows BMP ("BM") or headerless DIB (BITMAPINFOHEADER) into a PNG Buffer via sharp.
 */
async function decodeBmpOrDibToPng(raw: Buffer): Promise<Buffer | null> {
  try {
    // Try sharp directly first (works if PNG/JPEG/WebP)
    return await sharp(raw).png().toBuffer();
  } catch {
    // Fall through to BMP/DIB parser
  }

  let dibOffset = 0;
  let pixelOffset = -1;

  if (raw.length >= 14 && raw[0] === 0x42 && raw[1] === 0x4d) {
    // "BM" Windows BMP file header (14 bytes)
    pixelOffset = raw.readUInt32LE(10);
    dibOffset = 14;
  }

  if (raw.length < dibOffset + 40) return null;
  const headerSize = raw.readUInt32LE(dibOffset);
  if (headerSize < 40) return null;

  const width = raw.readInt32LE(dibOffset + 4);
  const rawHeight = raw.readInt32LE(dibOffset + 8);
  const bpp = raw.readUInt16LE(dibOffset + 14);
  const compression = raw.readUInt32LE(dibOffset + 16);

  if (width <= 0 || width > 2048 || rawHeight === 0 || Math.abs(rawHeight) > 2048) {
    return null;
  }
  if (compression !== 0 && compression !== 3) return null; // BI_RGB or BI_BITFIELDS

  const height = Math.abs(rawHeight);
  const bottomUp = rawHeight > 0;
  const paletteEntries =
    bpp <= 8 ? (raw.readUInt32LE(dibOffset + 32) || 1 << bpp) : 0;
  const paletteOffset = dibOffset + headerSize;

  if (pixelOffset < 0) {
    pixelOffset = paletteOffset + paletteEntries * 4;
  }

  const rowStride = Math.floor((bpp * width + 31) / 32) * 4;
  if (raw.length < pixelOffset + rowStride * height) return null;

  const rgba = Buffer.alloc(width * height * 4);

  for (let y = 0; y < height; y++) {
    const srcY = bottomUp ? height - 1 - y : y;
    const rowStart = pixelOffset + srcY * rowStride;

    for (let x = 0; x < width; x++) {
      const dstIdx = (y * width + x) * 4;
      if (bpp === 24) {
        const idx = rowStart + x * 3;
        rgba[dstIdx] = raw[idx + 2];     // R
        rgba[dstIdx + 1] = raw[idx + 1]; // G
        rgba[dstIdx + 2] = raw[idx];     // B
        rgba[dstIdx + 3] = 255;
      } else if (bpp === 32) {
        const idx = rowStart + x * 4;
        rgba[dstIdx] = raw[idx + 2];
        rgba[dstIdx + 1] = raw[idx + 1];
        rgba[dstIdx + 2] = raw[idx];
        rgba[dstIdx + 3] = raw[idx + 3] || 255;
      } else if (bpp === 8) {
        const palIdx = raw[rowStart + x];
        const pOff = paletteOffset + palIdx * 4;
        rgba[dstIdx] = raw[pOff + 2];
        rgba[dstIdx + 1] = raw[pOff + 1];
        rgba[dstIdx + 2] = raw[pOff];
        rgba[dstIdx + 3] = 255;
      } else if (bpp === 4) {
        const byte = raw[rowStart + (x >> 1)];
        const palIdx = x % 2 === 0 ? (byte >> 4) & 0x0f : byte & 0x0f;
        const pOff = paletteOffset + palIdx * 4;
        rgba[dstIdx] = raw[pOff + 2];
        rgba[dstIdx + 1] = raw[pOff + 1];
        rgba[dstIdx + 2] = raw[pOff];
        rgba[dstIdx + 3] = 255;
      } else {
        return null;
      }
    }
  }

  return await sharp(rgba, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

/**
 * Inspects a Wilcom .EMB OLE2 container, lists internal streams,
 * and extracts the embedded DESIGN_ICON preview if decodable.
 */
export async function inspectEmbBuffer(buf: Buffer): Promise<EmbOle2Inspection> {
  if (!isOle2Buffer(buf)) {
    return {
      isValidOle2: false,
      streams: [],
      hasDesignIcon: false,
      hasContents: false,
      previewDataUrl: null,
    };
  }

  const container = CFB.read(buf, { type: "buffer" });
  const streams = container.FullPaths.filter((p) => !p.endsWith("/"));

  const iconEntry = CFB.find(container, "/DESIGN_ICON") ?? CFB.find(container, "DESIGN_ICON");
  const contentsEntry = CFB.find(container, "/Contents") ?? CFB.find(container, "Contents");

  let previewDataUrl: string | null = null;
  if (iconEntry && iconEntry.content && iconEntry.content.length > 16) {
    const rawIcon = Buffer.from(iconEntry.content);
    const pngBuf = await decodeBmpOrDibToPng(rawIcon);
    if (pngBuf) {
      previewDataUrl = `data:image/png;base64,${pngBuf.toString("base64")}`;
    }
  }

  return {
    isValidOle2: true,
    streams,
    hasDesignIcon: Boolean(iconEntry),
    hasContents: Boolean(contentsEntry),
    previewDataUrl,
  };
}

/**
 * Converts decoded .DST StitchCommands (from Wilcom COM/EWA conversion)
 * into Edit3360 Studio Layers, VectorObjects (polylines), and DigitizedDesign.
 */
export function stitchCommandsToStudioData(
  commands: StitchCommand[],
  designName: string
): {
  layers: Layer[];
  objects: VectorObject[];
  digitizedDesign: DigitizedDesign;
} {
  const layers: Layer[] = [];
  const objects: VectorObject[] = [];
  const digitizedLayers: DigitizedLayer[] = [];

  // Split commands by color_change
  const groups: StitchCommand[][] = [[]];
  for (const cmd of commands) {
    if (cmd.type === "end") break;
    if (cmd.type === "color_change") {
      groups.push([]);
    } else {
      groups[groups.length - 1].push(cmd);
    }
  }

  let totalStitches = 0;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  groups.forEach((grp, idx) => {
    if (grp.length === 0) return;
    const hex = DEFAULT_THREAD_PALETTE[idx % DEFAULT_THREAD_PALETTE.length];
    const layerId = `emb-layer-${idx + 1}-${Date.now()}`;

    layers.push({
      id: layerId,
      name: `EMB Color ${idx + 1}`,
      visible: true,
      locked: false,
      order: idx,
      threadColor: { hex, name: hex },
      stitchConfig: {
        style: "running",
        angleDeg: 0,
        densityMm: 0.4,
        stitchLengthMm: 3.5,
        pullCompMm: 0.4,
        underlay: false,
      },
    });

    // Split continuous stitch runs into polylines (break on jump)
    let currentRun: Point2D[] = [];
    let runIdx = 1;
    const flushRun = () => {
      if (currentRun.length >= 2) {
        objects.push({
          id: `emb-obj-${idx + 1}-${runIdx++}-${Date.now()}`,
          name: `Stitch Run ${runIdx - 1}`,
          layerId,
          type: "polyline",
          geometry: { outer: currentRun, holes: [] },
          fillColor: hex,
        });
      }
      currentRun = [];
    };

    for (const cmd of grp) {
      if (cmd.x < minX) minX = cmd.x;
      if (cmd.y < minY) minY = cmd.y;
      if (cmd.x > maxX) maxX = cmd.x;
      if (cmd.y > maxY) maxY = cmd.y;

      if (cmd.type === "jump" || cmd.type === "trim") {
        flushRun();
      } else if (cmd.type === "stitch") {
        totalStitches++;
        currentRun.push({ x: cmd.x, y: cmd.y });
      }
    }
    flushRun();

    digitizedLayers.push({
      layerId,
      layerName: `EMB Color ${idx + 1}`,
      colorHex: hex,
      stitches: grp,
    });
  });

  const widthMm = maxX > minX ? Number((maxX - minX).toFixed(2)) : 0;
  const heightMm = maxY > minY ? Number((maxY - minY).toFixed(2)) : 0;

  return {
    layers,
    objects,
    digitizedDesign: {
      name: designName,
      widthMm,
      heightMm,
      totalStitches,
      colorChanges: Math.max(0, digitizedLayers.length - 1),
      layers: digitizedLayers,
    },
  };
}
