import fs from "node:fs";
import sharp from "sharp";
import { decodeDstBuffer, exportDstBuffer } from "../src/lib/server/exporters/dstExporter";
import { validateDstBuffer } from "../src/lib/server/stitchOptimizer";
import { traceRasterToVectors } from "../src/lib/server/rasterTracer";
import { digitizeDesign } from "../src/lib/server/digitizer";
import type { StitchCommand } from "../src/types/embroidery";

function analyzeLayer(cmds: StitchCommand[]) {
  let stitches = 0;
  let jumps = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const lens: number[] = [];
  let prev: StitchCommand | null = null;
  for (const c of cmds) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
    if (c.type === "jump") jumps++;
    if (c.type === "stitch") {
      stitches++;
      if (prev?.type === "stitch") {
        lens.push(Math.hypot(c.x - prev.x, c.y - prev.y));
      }
    }
    prev = c;
  }
  lens.sort((a, b) => a - b);
  return {
    stitches,
    jumps,
    widthMm: Number((maxX - minX).toFixed(2)),
    heightMm: Number((maxY - minY).toFixed(2)),
    medianLen: lens.length ? Number(lens[Math.floor(lens.length * 0.5)].toFixed(2)) : 0,
    p90Len: lens.length ? Number(lens[Math.floor(lens.length * 0.9)].toFixed(2)) : 0,
    maxLen: lens.length ? Number(lens[lens.length - 1].toFixed(2)) : 0,
  };
}

function cmdsToSvg(layers: { color: string; cmds: StitchCommand[] }[], size = 600): string {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const l of layers) {
    for (const c of l.cmds) {
      if (c.x < minX) minX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.x > maxX) maxX = c.x;
      if (c.y > maxY) maxY = c.y;
    }
  }
  const dw = Math.max(1, maxX - minX + 4);
  const dh = Math.max(1, maxY - minY + 4);
  const scale = Math.min((size * 0.9) / dw, (size * 0.9) / dh);
  const ox = (size - dw * scale) / 2 - (minX - 2) * scale;
  const oy = (size - dh * scale) / 2 - (minY - 2) * scale;

  const paths = layers.map((l) => {
    let d = "";
    let down = false;
    for (const c of l.cmds) {
      const px = (c.x * scale + ox).toFixed(1);
      const py = (c.y * scale + oy).toFixed(1);
      if (c.type === "stitch") {
        d += down ? `L${px},${py}` : `M${px},${py}`;
        down = true;
      } else {
        down = false;
      }
    }
    return `<path d="${d}" fill="none" stroke="${l.color}" stroke-width="0.9" stroke-linecap="round" stroke-linejoin="round"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="#f8fafc"/>${paths.join("")}</svg>`;
}

async function main() {
  const dstBuf = fs.readFileSync("D:/project_diff/thieu/training_data/kitti_kansas.DST");
  const { commands } = decodeDstBuffer(dstBuf);
  const dstColors = ["#2563eb", "#eab308", "#dc2626", "#16a34a", "#9333ea", "#ea580c"];
  const dstLayers: { color: string; cmds: StitchCommand[] }[] = [];
  let cur: StitchCommand[] = [];
  for (const c of commands) {
    if (c.type === "color_change") {
      if (cur.length > 0) dstLayers.push({ color: dstColors[dstLayers.length % dstColors.length], cmds: cur });
      cur = [];
    } else if (c.type !== "end") {
      cur.push(c);
    }
  }
  if (cur.length > 0) dstLayers.push({ color: dstColors[dstLayers.length % dstColors.length], cmds: cur });

  const allStats = analyzeLayer(commands);
  console.log("=== TARGET DST (kitti_kansas.DST) ===");
  console.log("Overall:", allStats, "colorBlocks:", dstLayers.length);
  dstLayers.forEach((l, i) => console.log(`  DST Layer ${i + 1}:`, analyzeLayer(l.cmds)));

  const pngBuf = fs.readFileSync("D:/project_diff/thieu/training_data/kitti_kansas.png");
  const targetWidthMm = allStats.widthMm || 90;
  const traced = await traceRasterToVectors(pngBuf, {
    targetWidthMm,
    maxColors: 8,
    ignoreWhiteBg: true,
    omitLargeEnclosedWhite: false,
  });

  console.log("\n=== CURRENT PIPELINE (kitti_kansas.png -> traced -> digitized) ===");
  console.log("Traced layers:", traced.layers.map((l) => `${l.name}(objs=${traced.objects.filter((o) => o.layerId === l.id).length}, roles=${[...new Set(traced.objects.filter((o) => o.layerId === l.id).map((o) => o.role))].join("/")})`));
  const redLayer = traced.layers[0];
  const redObjs = traced.objects.filter((o) => o.layerId === redLayer.id);
  console.log("Red objs areas (top 10):", redObjs.map((o) => o.geometry.outer.length).sort((a,b)=>b-a).slice(0,10));
  const vecSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="-50 -50 100 100"><rect x="-50" y="-50" width="100" height="100" fill="#fff"/>${traced.objects.map(o => {
    const pts = o.geometry.outer.map(p => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ");
    return `<polygon points="${pts}" fill="${o.fillColor}" fill-opacity="0.7" stroke="#000" stroke-width="0.1"/>`;
  }).join("")}</svg>`;
  await sharp(Buffer.from(vecSvg)).png().toFile("D:/project_diff/thieu/training_data/kitti_vectors.png");

  for (const style of ["satin", "auto"] as const) {
    const design = digitizeDesign(
      traced.layers,
      traced.objects,
      { targetWidthMm, defaultStyle: style, fullnessMm: 1.0, scaleToTarget: true },
      `kitti_${style}`
    );
    console.log(`\nStyle=${style}: totalStitches=${design.totalStitches}, size=${design.widthMm}x${design.heightMm}mm, layers=${design.layers.length}`);
    design.layers.forEach((l, i) => console.log(`  Gen Layer ${i + 1} (${l.colorHex}):`, analyzeLayer(l.stitches)));

    const dstOutBuf = exportDstBuffer(design);
    const dstOutPath = `D:/project_diff/thieu/training_data/kitti_generated_${style}.dst`;
    fs.writeFileSync(dstOutPath, dstOutBuf);
    const validation = validateDstBuffer(dstOutBuf);
    console.log(`  DST Validation (${style}):`, validation);

    const genSvg = cmdsToSvg(
      design.layers.map((l) => ({
        color: l.colorHex.toLowerCase() === "#fcfcfc" || l.colorHex.toLowerCase() === "#ffffff" ? "#60a5fa" : l.colorHex,
        cmds: l.stitches,
      })),
      600
    );
    const dstSvg = cmdsToSvg(dstLayers, 600);
    const genPng = await sharp(Buffer.from(genSvg)).png().toBuffer();
    const dstPng = await sharp(Buffer.from(dstSvg)).png().toBuffer();
    await sharp({ create: { width: 1200, height: 600, channels: 3, background: { r: 248, g: 250, b: 252 } } })
      .composite([{ input: genPng, left: 0, top: 0 }, { input: dstPng, left: 600, top: 0 }])
      .png()
      .toFile(`D:/project_diff/thieu/training_data/kitti_compare_${style}.png`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
