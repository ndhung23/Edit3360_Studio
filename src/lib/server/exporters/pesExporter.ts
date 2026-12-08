import type { DigitizedDesign } from "@/types/embroidery";

// Standard Brother PEC 64-color palette (subset of key RGB values mapped to 1-based PEC indices)
const BROTHER_PALETTE: [number, number, number, number][] = [
  [1, 26, 10, 148],    // Prussian Blue
  [2, 15, 117, 255],   // Blue
  [5, 0, 0, 0],        // Black
  [10, 255, 255, 255], // White
  [11, 237, 23, 31],   // Red
  [13, 255, 217, 17],  // Yellow
  [16, 0, 135, 62],    // Green
  [19, 255, 130, 0],   // Orange
  [21, 137, 81, 41],   // Brown
  [24, 150, 75, 180],  // Purple
  [29, 255, 153, 204], // Pink
  [33, 128, 128, 128], // Gray
  [37, 198, 146, 86],  // Tan / Gold
];

function nearestBrotherColorIndex(hex: string): number {
  const clean = hex.replace("#", "");
  if (clean.length < 6) return 5;
  const r = parseInt(clean.slice(0, 2), 16) || 0;
  const g = parseInt(clean.slice(2, 4), 16) || 0;
  const b = parseInt(clean.slice(4, 6), 16) || 0;

  let bestIdx = 5;
  let bestDist = Infinity;
  for (const [idx, pr, pg, pb] of BROTHER_PALETTE) {
    const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = idx;
    }
  }
  return bestIdx;
}

function encodePecValue(val: number, isJump: boolean): number[] {
  // Short 7-bit signed form: [-63, 63] when normal stitch
  if (!isJump && val >= -63 && val <= 63) {
    return [val & 0x7f];
  }
  // Long 12-bit signed form: [-2047, 2047]
  const clamped = Math.max(-2047, Math.min(2047, val));
  let encoded = clamped & 0x0fff;
  encoded |= 0x8000; // long-form bit
  if (isJump) {
    encoded |= 0x1000; // jump flag (0x90xx)
  }
  return [(encoded >> 8) & 0xff, encoded & 0xff];
}

export function exportPesBuffer(design: DigitizedDesign): Buffer {
  // Compute bounds in 0.1mm units
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const layer of design.layers) {
    for (const cmd of layer.stitches) {
      const ux = Math.round(cmd.x * 10);
      const uy = Math.round(cmd.y * 10);
      if (ux < minX) minX = ux;
      if (uy < minY) minY = uy;
      if (ux > maxX) maxX = ux;
      if (uy > maxY) maxY = uy;
    }
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }

  const widthUnits = Math.max(0, maxX - minX);
  const heightUnits = Math.max(0, maxY - minY);

  // Encode PEC stitch stream (origin at 0,0)
  const stitchBytes: number[] = [];
  let curX = 0;
  let curY = 0;

  for (let lIdx = 0; lIdx < design.layers.length; lIdx++) {
    const layer = design.layers[lIdx];
    if (lIdx > 0) {
      // PEC color change command
      stitchBytes.push(0xfe, 0xb0, lIdx % 2 === 0 ? 0x02 : 0x01);
    }

    for (const cmd of layer.stitches) {
      const tx = Math.round(cmd.x * 10);
      const ty = Math.round(cmd.y * 10);
      let remX = tx - curX;
      let remY = ty - curY;
      const isJump = cmd.type === "jump" || cmd.type === "trim";

      while (Math.abs(remX) > 2047 || Math.abs(remY) > 2047) {
        const sx = Math.max(-2047, Math.min(2047, remX));
        const sy = Math.max(-2047, Math.min(2047, remY));
        stitchBytes.push(...encodePecValue(sx, true), ...encodePecValue(sy, true));
        remX -= sx;
        remY -= sy;
      }

      if (remX !== 0 || remY !== 0 || !isJump) {
        stitchBytes.push(...encodePecValue(remX, isJump), ...encodePecValue(remY, isJump));
      }
      curX = tx;
      curY = ty;
    }
  }

  stitchBytes.push(0xff); // End of PEC stitch stream

  // Minimal #PES0001 header (48 bytes) pointing to PEC block at offset 48
  const pecOffset = 48;
  const pesHeader = Buffer.alloc(pecOffset, 0x00);
  pesHeader.write("#PES0001", 0, "ascii");
  pesHeader.writeUInt32LE(pecOffset, 8);
  pesHeader.writeUInt16LE(1, 12); // scale/units flag
  pesHeader.writeUInt16LE(1, 14); // 100x100 hoop

  // 512-byte PEC header
  const pecHeader = Buffer.alloc(512, 0x20);
  const label = (design.name || "EDIT3360")
    .replace(/[^a-zA-Z0-9 _-]/g, "")
    .slice(0, 16)
    .padEnd(16, " ");
  pecHeader.write(`LA:${label}\r`, 0, "ascii");
  pecHeader[32] = 0xff;
  pecHeader[33] = 0x00;
  pecHeader[34] = 0x06; // thumbnail byte width (48 / 8)
  pecHeader[35] = 0x26; // thumbnail height (38)

  const colorCount = Math.max(1, design.layers.length);
  pecHeader[48] = colorCount - 1;
  for (let i = 0; i < colorCount; i++) {
    const hex = design.layers[i]?.colorHex ?? "#000000";
    pecHeader[49 + i] = nearestBrotherColorIndex(hex);
  }

  // Graphic / stitch block header (20 bytes before stitchBytes)
  const blockLen = stitchBytes.length + 17;
  const stitchMeta = Buffer.alloc(20, 0x00);
  stitchMeta[0] = 0x00;
  stitchMeta[1] = 0x00;
  stitchMeta[2] = blockLen & 0xff;
  stitchMeta[3] = (blockLen >> 8) & 0xff;
  stitchMeta[4] = (blockLen >> 16) & 0xff;
  stitchMeta[5] = 0x31;
  stitchMeta[6] = 0xff;
  stitchMeta[7] = 0xf0;
  stitchMeta.writeInt16LE(Math.min(32767, widthUnits), 8);
  stitchMeta.writeInt16LE(Math.min(32767, heightUnits), 10);
  stitchMeta[12] = 0xe0;
  stitchMeta[13] = 0x01;
  stitchMeta[14] = 0xb0;
  stitchMeta[15] = 0x01;

  // 1-bit 48x38 thumbnail bitmaps (228 bytes each, 1 for whole design + 1 per color)
  const thumbBytes = Buffer.alloc((colorCount + 1) * 228, 0x00);

  return Buffer.concat([
    pesHeader,
    pecHeader,
    stitchMeta,
    Buffer.from(stitchBytes),
    thumbBytes,
  ]);
}
