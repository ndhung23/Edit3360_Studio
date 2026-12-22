const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

// Load the project's TypeScript modules directly so the reference can be
// regenerated through the same raster tracer, digitizer, and DST exporter.
const resolveFilename = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith("@/")) request = path.join(process.cwd(), "src", request.slice(2));
  return resolveFilename.call(this, request, parent, isMain, options);
};
require.extensions[".ts"] = (mod, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  mod._compile(output, filename);
};

const DST_STEP_MM = 0.1;

function decodeDst(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 515) throw new Error(`${file}: invalid DST length`);
  const header = {};
  for (const line of buf.subarray(0, 512).toString("ascii").split("\x1a")[0].split("\r")) {
    const colon = line.indexOf(":");
    if (colon > 0) header[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  const commands = [];
  let x = 0, y = 0;
  for (let i = 512; i + 2 < buf.length; i += 3) {
    const b0 = buf[i], b1 = buf[i + 1], b2 = buf[i + 2];
    if (b0 === 0 && b1 === 0 && b2 === 0xf3) break;
    let dx = 0, dy = 0;
    if (b0 & 0x01) dx += 1; if (b0 & 0x02) dx -= 1;
    if (b0 & 0x04) dx += 9; if (b0 & 0x08) dx -= 9;
    if (b0 & 0x80) dy += 1; if (b0 & 0x40) dy -= 1;
    if (b0 & 0x20) dy += 9; if (b0 & 0x10) dy -= 9;
    if (b1 & 0x01) dx += 3; if (b1 & 0x02) dx -= 3;
    if (b1 & 0x04) dx += 27; if (b1 & 0x08) dx -= 27;
    if (b1 & 0x80) dy += 3; if (b1 & 0x40) dy -= 3;
    if (b1 & 0x20) dy += 27; if (b1 & 0x10) dy -= 27;
    if (b2 & 0x04) dx += 81; if (b2 & 0x08) dx -= 81;
    if (b2 & 0x20) dy += 81; if (b2 & 0x10) dy -= 81;
    x += dx; y += dy;
    const type = (b2 & 0xc3) === 0xc3 ? "color" : (b2 & 0x80) ? "jump" : "stitch";
    commands.push({ x: x * DST_STEP_MM, y: -y * DST_STEP_MM, type });
  }
  return { file, header, commands };
}

function percentile(sorted, p) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] : 0;
}

function analyze(decoded) {
  let x = 0, y = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let color = 1, jumps = 0, colors = 0, travelMm = 0;
  const lengths = [], angles = new Array(12).fill(0), cells = new Set();
  const blocks = [{ color: 1, stitches: 0, jumps: 0, lengths: [], angleMass: new Array(12).fill(0) }];
  const sewn = [];
  for (const c of decoded.commands) {
    if (c.type === "color") {
      colors++; color++;
      blocks.push({ color, stitches: 0, jumps: 0, lengths: [], angleMass: new Array(12).fill(0) });
      x = c.x; y = c.y; continue;
    }
    const dx = c.x - x, dy = c.y - y, len = Math.hypot(dx, dy);
    minX = Math.min(minX, c.x); minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x); maxY = Math.max(maxY, c.y);
    if (c.type === "jump") {
      jumps++; travelMm += len; blocks.at(-1).jumps++;
    } else {
      lengths.push(len); blocks.at(-1).lengths.push(len); blocks.at(-1).stitches++;
      if (len > 1e-6) {
        let deg = (Math.atan2(dy, dx) * 180 / Math.PI + 180) % 180;
        const bucket = Math.floor(deg / 15) % 12;
        angles[bucket] += len; blocks.at(-1).angleMass[bucket] += len;
        sewn.push({ x1: x, y1: y, x2: c.x, y2: c.y, color });
        const n = Math.max(1, Math.ceil(len / 0.5));
        for (let k = 0; k <= n; k++) {
          const t = k / n;
          cells.add(`${Math.floor((x + dx * t) / 2)},${Math.floor((y + dy * t) / 2)}`);
        }
      }
    }
    x = c.x; y = c.y;
  }
  lengths.sort((a, b) => a - b);
  const totalStitches = blocks.reduce((n, b) => n + b.stitches, 0);
  return {
    ...decoded, totalStitches, jumps, colors, minX, minY, maxX, maxY,
    widthMm: maxX - minX, heightMm: maxY - minY, travelMm,
    meanMm: lengths.reduce((a, b) => a + b, 0) / Math.max(1, lengths.length),
    p50Mm: percentile(lengths, 0.5), p90Mm: percentile(lengths, 0.9),
    maxMm: lengths.at(-1) || 0, under03: lengths.filter((v) => v < 0.3).length,
    direction: angles.map((mm, idx) => ({ angle: idx * 15, mm })),
    occupiedCells05mm: cells.size, blocks, sewn,
  };
}

function renderSvg(items, outFile) {
  const all = items.flatMap((a) => a.sewn);
  const minX = Math.min(...all.map((s) => Math.min(s.x1, s.x2)));
  const minY = Math.min(...all.map((s) => Math.min(s.y1, s.y2)));
  const maxX = Math.max(...all.map((s) => Math.max(s.x1, s.x2)));
  const maxY = Math.max(...all.map((s) => Math.max(s.y1, s.y2)));
  const pad = 2, panelWidth = maxX - minX + pad * 2, panelHeight = maxY - minY + pad * 2;
  const heading = 3.5, gap = 3;
  const palette = ["#1d4ed8", "#dc2626", "#16a34a", "#eab308", "#9333ea", "#0f172a"];
  const body = items.map((item, panel) => {
    const xOffset = panel * (panelWidth + gap);
    const strokes = item.sewn.map((s) => {
      const color = palette[(s.color - 1) % palette.length];
      return `<path d="M${(xOffset + s.x1 - minX + pad).toFixed(2)} ${(heading + s.y1 - minY + pad).toFixed(2)}L${(xOffset + s.x2 - minX + pad).toFixed(2)} ${(heading + s.y2 - minY + pad).toFixed(2)}" stroke="${color}" stroke-width="0.075"/>`;
    }).join("");
    return `<text x="${xOffset + pad}" y="2.6" font-family="sans-serif" font-size="2.1" fill="#0f172a">${path.basename(item.file)}; palette = color order</text>${strokes}`;
  }).join("");
  const width = items.length * (panelWidth + gap) - gap, height = panelHeight + heading;
  fs.writeFileSync(outFile, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width * 8}" height="${height * 8}"><rect width="100%" height="100%" fill="#f8fafc"/>${body}</svg>`);
}

function format(item) {
  return {
    name: path.basename(item.file), header: item.header,
    records: item.commands.length, stitches: item.totalStitches, jumps: item.jumps,
    colorChanges: item.colors, boundsMm: [item.widthMm, item.heightMm].map((v) => +v.toFixed(2)),
    meanLengthMm: +item.meanMm.toFixed(3), medianLengthMm: +item.p50Mm.toFixed(3),
    p90LengthMm: +item.p90Mm.toFixed(3), maxLengthMm: +item.maxMm.toFixed(3),
    under03mm: item.under03, jumpDistanceMm: +item.travelMm.toFixed(1),
    occupiedGridCellsAt2mm: item.occupiedCells05mm,
    directionLengthBy15deg: item.direction.map((d) => +d.mm.toFixed(1)),
    colorBlocks: item.blocks.map((b) => ({
      colorOrder: b.color, stitches: b.stitches, jumps: b.jumps,
      meanLengthMm: +(b.lengths.reduce((a, v) => a + v, 0) / Math.max(1, b.lengths.length)).toFixed(3),
      directionLengthBy15deg: b.angleMass.map((v) => +v.toFixed(1)),
    })),
  };
}

async function main() {
  const [currentFile, targetFile, pngFile, outDir = "artifacts/dst-compare"] = process.argv.slice(2);
  if (!currentFile || !targetFile || !pngFile) {
    throw new Error("Usage: node scripts/compare-dst.cjs current.dst target.dst source.png [out-dir]");
  }
  fs.mkdirSync(outDir, { recursive: true });
  console.error("Decoding supplied DST files...");
  const current = analyze(decodeDst(currentFile));
  const target = analyze(decodeDst(targetFile));

  console.error("Tracing source artwork...");
  const { traceRasterToVectors } = require("../src/lib/server/rasterTracer.ts");
  const { digitizeDesign } = require("../src/lib/server/digitizer.ts");
  const { exportDstBuffer } = require("../src/lib/server/exporters/dstExporter.ts");
  const raster = await traceRasterToVectors(fs.readFileSync(pngFile), {
    targetWidthMm: 90, maxColors: 4, ignoreWhiteBg: true,
    omitLargeEnclosedWhite: true,
  });
  console.error(`Digitizing ${raster.layers.length} colors / ${raster.objects.length} shapes...`);
  const design = digitizeDesign(raster.layers, raster.objects, {
    targetWidthMm: 90, defaultStyle: process.env.DIGITIZER_STYLE || "auto", fullnessMm: 1.0, scaleToTarget: true,
  }, "output_new");
  console.error("Writing new DST and comparison visuals...");
  const newDstFile = path.join(outDir, "output_new.dst");
  fs.writeFileSync(newDstFile, exportDstBuffer(design));
  const generated = analyze(decodeDst(newDstFile));

  const report = {
    input: path.basename(pngFile), targetWidthMm: 90, maxColors: 4,
    requestedStyle: process.env.DIGITIZER_STYLE || "auto",
    note: "Color order is known from DST change commands; DST does not preserve reliable thread RGB names.",
    current: format(current), reference: format(target), generated: format(generated),
    tracer: { layers: raster.layers.length, objects: raster.objects.length },
  };
  const reportFile = path.join(outDir, "comparison.json");
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  renderSvg([current, target, generated], path.join(outDir, "stitch-paths.svg"));
  console.log(JSON.stringify({ reportFile, newDstFile, svg: path.join(outDir, "stitch-paths.svg"), comparison: report }, null, 2));
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exitCode = 1; });
}

module.exports = { decodeDst, analyze, format, renderSvg };
