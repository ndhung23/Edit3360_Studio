const fs = require("node:fs");
const sharp = require("sharp");
const { decodeDst, analyze } = require("./compare-dst.cjs");

function classify(r, g, b) {
  if (Math.min(r, g, b) > 224) return "white/fabric";
  if (Math.max(r, g, b) < 72) return "black";
  if (r > 145 && g > 105 && b < 125) return "yellow";
  if (r > 135 && r > g * 1.45 && r > b * 1.3) return "red";
  return "other/edge";
}

async function main() {
  const [png, ...dstFiles] = process.argv.slice(2);
  if (!png || !dstFiles.length) throw new Error("Usage: node scripts/map-dst-colors.cjs source.png file1.dst [file2.dst ...]");
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let minX = info.width, minY = info.height, maxX = 0, maxY = 0;
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * 4 + 3] < 128) continue;
    minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
  }
  const results = [];
  for (const file of dstFiles) {
    const parsed = analyze(decodeDst(file));
    const counts = new Map();
    for (const s of parsed.sewn) {
      const nx = Math.max(0, Math.min(1, ((s.x1 + s.x2) / 2 - parsed.minX) / parsed.widthMm));
      const ny = Math.max(0, Math.min(1, ((s.y1 + s.y2) / 2 - parsed.minY) / parsed.heightMm));
      const px = Math.round(minX + nx * (maxX - minX));
      const py = Math.round(minY + ny * (maxY - minY));
      const i = (py * info.width + px) * 4;
      const label = classify(data[i], data[i + 1], data[i + 2]);
      const key = `${s.color}:${label}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const blocks = [...new Set([...counts.keys()].map((key) => key.split(":")[0]))].map((block) => {
      const entries = [...counts].filter(([key]) => key.startsWith(`${block}:`)).sort((a, b) => b[1] - a[1]);
      return { colorOrder: Number(block), dominantArtworkColor: entries[0]?.[0].split(":")[1], samples: Object.fromEntries(entries.map(([key, value]) => [key.split(":")[1], value])) };
    });
    results.push({ file, blocks });
  }
  console.log(JSON.stringify({ source: png, sourceAlphaBounds: { minX, minY, maxX, maxY }, note: "DST has no RGB; this samples stitch-segment midpoints against the source image after bbox normalization and is an approximate semantic mapping.", results }, null, 2));
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
