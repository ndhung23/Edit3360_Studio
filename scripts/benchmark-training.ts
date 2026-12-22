import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { traceRasterToVectors } from "../src/lib/server/rasterTracer";
import { digitizeDesign, OPTIMAL_MAX_STITCH_MM } from "../src/lib/server/digitizer";
import type { DigitizedDesign, StitchStyle, VectorObject } from "../src/types/embroidery";

interface SampleManifest {
  id: string;
  source: string;
  input: string;
  targetPreview: string;
}

interface StyleMetrics {
  style: StitchStyle;
  totalStitches: number;
  jumps: number;
  trims: number;
  maxStitchMm: number;
  overLimitCount: number;
  widthMm: number;
  heightMm: number;
  bboxCoverageX: number;
  bboxCoverageY: number;
  digitizeMs: number;
}

function measureDesign(design: DigitizedDesign, objects: VectorObject[], style: StitchStyle, digitizeMs: number): StyleMetrics {
  let objMinX = Infinity;
  let objMinY = Infinity;
  let objMaxX = -Infinity;
  let objMaxY = -Infinity;
  for (const o of objects) {
    for (const p of o.geometry.outer) {
      if (p.x < objMinX) objMinX = p.x;
      if (p.y < objMinY) objMinY = p.y;
      if (p.x > objMaxX) objMaxX = p.x;
      if (p.y > objMaxY) objMaxY = p.y;
    }
  }
  const objW = Math.max(0.1, objMaxX - objMinX);
  const objH = Math.max(0.1, objMaxY - objMinY);

  let jumps = 0;
  let trims = 0;
  let maxStitchMm = 0;
  let overLimitCount = 0;

  for (const layer of design.layers) {
    let prev: { x: number; y: number; type: string } | null = null;
    for (const s of layer.stitches) {
      if (s.type === "jump") jumps++;
      if (s.type === "trim") trims++;
      if (s.type === "stitch" && prev?.type === "stitch") {
        const len = Math.hypot(s.x - prev.x, s.y - prev.y);
        if (len > maxStitchMm) maxStitchMm = len;
        if (len > OPTIMAL_MAX_STITCH_MM + 0.05) overLimitCount++;
      }
      prev = s;
    }
  }

  return {
    style,
    totalStitches: design.totalStitches,
    jumps,
    trims,
    maxStitchMm: Number(maxStitchMm.toFixed(2)),
    overLimitCount,
    widthMm: design.widthMm,
    heightMm: design.heightMm,
    bboxCoverageX: Number((design.widthMm / objW).toFixed(2)),
    bboxCoverageY: Number((design.heightMm / objH).toFixed(2)),
    digitizeMs,
  };
}

function renderDesignToSvg(design: DigitizedDesign, targetW: number, targetH: number): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const l of design.layers) {
    for (const s of l.stitches) {
      if (s.x < minX) minX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.x > maxX) maxX = s.x;
      if (s.y > maxY) maxY = s.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${targetW}" height="${targetH}"><rect width="100%" height="100%" fill="#e5e7eb"/></svg>`;
  }
  const pad = 4;
  const dw = Math.max(1, maxX - minX + pad * 2);
  const dh = Math.max(1, maxY - minY + pad * 2);
  const scale = Math.min((targetW * 0.88) / dw, (targetH * 0.88) / dh);
  const ox = (targetW - dw * scale) / 2 - (minX - pad) * scale;
  const oy = (targetH - dh * scale) / 2 - (minY - pad) * scale;

  const paths: string[] = [];
  for (const layer of design.layers) {
    let d = "";
    let penDown = false;
    for (const s of layer.stitches) {
      const px = (s.x * scale + ox).toFixed(1);
      const py = (s.y * scale + oy).toFixed(1);
      if (s.type === "stitch") {
        d += penDown ? `L${px},${py}` : `M${px},${py}`;
        penDown = true;
      } else {
        penDown = false;
      }
    }
    if (d) {
      paths.push(`<path d="${d}" fill="none" stroke="${layer.colorHex}" stroke-width="0.9" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${targetW}" height="${targetH}"><rect width="100%" height="100%" fill="#e5e7eb"/>${paths.join("")}</svg>`;
}

async function main() {
  const onlyArg = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  const skipSet = new Set(
    (process.argv.find((a) => a.startsWith("--skip="))?.slice(7) ?? "")
      .split(",")
      .filter(Boolean)
  );
  const rootDir = path.resolve(__dirname, "..");
  const trainingDir = path.join(rootDir, "training_data");
  const manifestPath = path.join(trainingDir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as {
    samples: SampleManifest[];
  };

  const results: Array<{
    id: string;
    traceMs: number;
    layers: number;
    objects: { total: number; fill: number; detail: number; border: number };
    satin: StyleMetrics;
    auto: StyleMetrics;
  }> = [];

  for (const sample of manifest.samples) {
    if (onlyArg && sample.id !== onlyArg) continue;
    if (skipSet.has(sample.id)) {
      console.log(`[${sample.id}] skipped`);
      continue;
    }
    const inputPath = path.join(trainingDir, sample.input);
    const targetPath = path.join(trainingDir, sample.targetPreview);
    const sampleDir = path.dirname(inputPath);

    process.stdout.write(`[${sample.id}] trace... `);
    const buf = fs.readFileSync(inputPath);
    const t0 = performance.now();
    const traced = await traceRasterToVectors(buf, {
      targetWidthMm: 90,
      maxColors: 8,
      ignoreWhiteBg: true,
      omitLargeEnclosedWhite: true,
    });
    const traceMs = Math.round(performance.now() - t0);
    process.stdout.write(`${traceMs}ms | satin... `);

    const roleCounts = {
      total: traced.objects.length,
      fill: traced.objects.filter((o) => o.role === "fill").length,
      detail: traced.objects.filter((o) => o.role === "detail").length,
      border: traced.objects.filter((o) => o.role === "border").length,
    };

    const tSatin0 = performance.now();
    const satinDesign = digitizeDesign(
      traced.layers,
      traced.objects,
      { targetWidthMm: 90, defaultStyle: "satin", fullnessMm: 1.0, scaleToTarget: true },
      `${sample.id}_satin`
    );
    const satinMs = Math.round(performance.now() - tSatin0);
    process.stdout.write(`${satinMs}ms | auto... `);
    const satinMetrics = measureDesign(satinDesign, traced.objects, "satin", satinMs);

    const tAuto0 = performance.now();
    const autoDesign = digitizeDesign(
      traced.layers,
      traced.objects,
      { targetWidthMm: 90, defaultStyle: "auto", fullnessMm: 1.0, scaleToTarget: true },
      `${sample.id}_auto`
    );
    const autoMs = Math.round(performance.now() - tAuto0);
    console.log(`${autoMs}ms`);
    const autoMetrics = measureDesign(autoDesign, traced.objects, "auto", autoMs);

    // Render side-by-side comparison: [Generated Satin | Target Preview]
    const targetMeta = await sharp(targetPath).metadata();
    const w = targetMeta.width ?? 600;
    const h = targetMeta.height ?? 500;
    const svg = renderDesignToSvg(satinDesign, w, h);
    fs.writeFileSync(path.join(sampleDir, "generated_satin.svg"), svg);

    const genPng = await sharp(Buffer.from(svg)).png().toBuffer();
    const targetPng = await sharp(targetPath).resize(w, h).png().toBuffer();
    await sharp({
      create: {
        width: w * 2,
        height: h,
        channels: 3,
        background: { r: 229, g: 231, b: 235 },
      },
    })
      .composite([
        { input: genPng, left: 0, top: 0 },
        { input: targetPng, left: w, top: 0 },
      ])
      .png()
      .toFile(path.join(sampleDir, "compare_satin.png"));

    results.push({
      id: sample.id,
      traceMs,
      layers: traced.layers.length,
      objects: roleCounts,
      satin: satinMetrics,
      auto: autoMetrics,
    });

    console.log(
      `${sample.id} | layers=${traced.layers.length} objs=${roleCounts.total}(f:${roleCounts.fill},d:${roleCounts.detail},b:${roleCounts.border}) | ` +
        `SATIN: ${satinMetrics.totalStitches}st, j=${satinMetrics.jumps}, t=${satinMetrics.trims}, max=${satinMetrics.maxStitchMm}mm, cov=(${satinMetrics.bboxCoverageX},${satinMetrics.bboxCoverageY}) | ` +
        `AUTO: ${autoMetrics.totalStitches}st, j=${autoMetrics.jumps}, t=${autoMetrics.trims}`
    );
  }

  fs.writeFileSync(
    path.join(trainingDir, "benchmark_report.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2)
  );
  console.log("\nSaved report to training_data/benchmark_report.json");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
