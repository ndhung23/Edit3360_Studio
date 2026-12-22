import type { DigitizedDesign, StitchCommand } from "@/types/embroidery";

function encodeDstTriple(dx: number, dy: number, flags: number): [number, number, number] {
  let b0 = 0;
  let b1 = 0;
  let b2 = flags;

  let x = dx;
  let y = dy;

  if (x >= 41) { b2 |= 0x04; x -= 81; }
  if (x <= -41) { b2 |= 0x08; x += 81; }
  if (x >= 14) { b1 |= 0x04; x -= 27; }
  if (x <= -14) { b1 |= 0x08; x += 27; }
  if (x >= 5) { b0 |= 0x04; x -= 9; }
  if (x <= -5) { b0 |= 0x08; x += 9; }
  if (x >= 2) { b1 |= 0x01; x -= 3; }
  if (x <= -2) { b1 |= 0x02; x += 3; }
  if (x >= 1) { b0 |= 0x01; x -= 1; }
  if (x <= -1) { b0 |= 0x02; x += 1; }

  if (y >= 41) { b2 |= 0x20; y -= 81; }
  if (y <= -41) { b2 |= 0x10; y += 81; }
  if (y >= 14) { b1 |= 0x20; y -= 27; }
  if (y <= -14) { b1 |= 0x10; y += 27; }
  if (y >= 5) { b0 |= 0x20; y -= 9; }
  if (y <= -5) { b0 |= 0x10; y += 9; }
  if (y >= 2) { b1 |= 0x80; y -= 3; }
  if (y <= -2) { b1 |= 0x40; y += 3; }
  if (y >= 1) { b0 |= 0x80; y -= 1; }
  if (y <= -1) { b0 |= 0x40; y += 1; }

  return [b0, b1, b2];
}

export function exportDstBuffer(design: DigitizedDesign): Buffer {
  const bodyBytes: number[] = [];

  let curX = 0; // in 0.1mm units
  let curY = 0;
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  let stitchRecordCount = 0;

  const emitDelta = (dxTotal: number, dyTotal: number, isJump: boolean) => {
    let remX = dxTotal;
    let remY = dyTotal;

    while (Math.abs(remX) > 121 || Math.abs(remY) > 121) {
      const stepX = Math.max(-121, Math.min(121, remX));
      const stepY = Math.max(-121, Math.min(121, remY));
      const [b0, b1, b2] = encodeDstTriple(stepX, stepY, 0x83); // intermediate jump
      bodyBytes.push(b0, b1, b2);
      stitchRecordCount++;
      remX -= stepX;
      remY -= stepY;
    }

    const flags = isJump ? 0x83 : 0x03;
    const [b0, b1, b2] = encodeDstTriple(remX, remY, flags);
    bodyBytes.push(b0, b1, b2);
    stitchRecordCount++;
  };

  for (let lIdx = 0; lIdx < design.layers.length; lIdx++) {
    const layer = design.layers[lIdx];
    if (lIdx > 0) {
      // Color change record
      bodyBytes.push(0x00, 0x00, 0xc3);
      stitchRecordCount++;
    }

    for (const cmd of layer.stitches) {
      const targetX = Math.round(cmd.x * 10);
      // DST +Y is UP, whereas canvas +Y is DOWN
      const targetY = Math.round(-cmd.y * 10);

      const dx = targetX - curX;
      const dy = targetY - curY;

      // DST coordinates have 0.1 mm precision. A distinct source point can
      // round onto the previous needle position; emitting it as a sewn record
      // creates a zero-length penetration that does not move the machine.
      if (dx === 0 && dy === 0 && (cmd.type === "jump" || cmd.type === "stitch")) continue;

      emitDelta(dx, dy, cmd.type === "jump" || cmd.type === "trim");
      curX = targetX;
      curY = targetY;

      if (curX < minX) minX = curX;
      if (curX > maxX) maxX = curX;
      if (curY < minY) minY = curY;
      if (curY > maxY) maxY = curY;
    }
  }

  // End of file record
  bodyBytes.push(0x00, 0x00, 0xf3);

  // Build 512-byte ASCII header
  const label = (design.name || "EDIT3360")
    .replace(/[^a-zA-Z0-9 _-]/g, "")
    .slice(0, 16)
    .padEnd(16, " ");
  const stCount = String(stitchRecordCount).padStart(7, " ");
  const coCount = String(Math.max(0, design.layers.length - 1)).padStart(3, " ");
  const px = String(Math.max(0, maxX)).padStart(5, " ");
  const nx = String(Math.max(0, -minX)).padStart(5, " ");
  const py = String(Math.max(0, maxY)).padStart(5, " ");
  const ny = String(Math.max(0, -minY)).padStart(5, " ");

  const headerStr =
    `LA:${label}\r` +
    `ST:${stCount}\r` +
    `CO:${coCount}\r` +
    `+X:${px}\r` +
    `-X:${nx}\r` +
    `+Y:${py}\r` +
    `-Y:${ny}\r` +
    `AX:+    0\r` +
    `AY:+    0\r` +
    `MX:+    0\r` +
    `MY:+    0\r` +
    `PD:******\r`;

  const headerBuf = Buffer.alloc(512, 0x20);
  headerBuf.write(headerStr, 0, "ascii");
  headerBuf[headerStr.length] = 0x1a;

  return Buffer.concat([headerBuf, Buffer.from(bodyBytes)]);
}

/**
 * Decodes a Tajima .DST buffer back into StitchCommands (for verification & testing).
 */
export function decodeDstBuffer(buf: Buffer): {
  header: Record<string, string>;
  commands: StitchCommand[];
} {
  if (buf.length < 515) {
    throw new Error("Invalid DST buffer: shorter than 512-byte header + EOF");
  }

  const headerText = buf.subarray(0, 512).toString("ascii").split("\x1a")[0];
  const header: Record<string, string> = {};
  for (const line of headerText.split("\r")) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      header[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }

  const commands: StitchCommand[] = [];
  let x = 0;
  let y = 0;

  for (let i = 512; i + 2 < buf.length; i += 3) {
    const b0 = buf[i];
    const b1 = buf[i + 1];
    const b2 = buf[i + 2];

    if (b0 === 0x00 && b1 === 0x00 && b2 === 0xf3) {
      commands.push({ x: x / 10, y: -y / 10, type: "end" });
      break;
    }

    let dx = 0;
    let dy = 0;
    if (b0 & 0x01) dx += 1;
    if (b0 & 0x02) dx -= 1;
    if (b0 & 0x04) dx += 9;
    if (b0 & 0x08) dx -= 9;
    if (b0 & 0x80) dy += 1;
    if (b0 & 0x40) dy -= 1;
    if (b0 & 0x20) dy += 9;
    if (b0 & 0x10) dy -= 9;

    if (b1 & 0x01) dx += 3;
    if (b1 & 0x02) dx -= 3;
    if (b1 & 0x04) dx += 27;
    if (b1 & 0x08) dx -= 27;
    if (b1 & 0x80) dy += 3;
    if (b1 & 0x40) dy -= 3;
    if (b1 & 0x20) dy += 27;
    if (b1 & 0x10) dy -= 27;

    if (b2 & 0x04) dx += 81;
    if (b2 & 0x08) dx -= 81;
    if (b2 & 0x20) dy += 81;
    if (b2 & 0x10) dy -= 81;

    x += dx;
    y += dy;

    const isColorChange = (b2 & 0xc3) === 0xc3;
    const isJump = !isColorChange && (b2 & 0x80) !== 0;

    commands.push({
      x: x / 10,
      y: -y / 10,
      type: isColorChange ? "color_change" : isJump ? "jump" : "stitch",
    });
  }

  return { header, commands };
}
