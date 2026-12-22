import fs from "node:fs";
import path from "node:path";
import { decodeDstBuffer } from "../src/lib/server/exporters/dstExporter";

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function main() {
  const dstDir = "D:/project_diff/thieu/Dst";
  const files = fs
    .readdirSync(dstDir)
    .filter((f) => f.toLowerCase().endsWith(".dst"))
    .sort();

  const allStitchLens: number[] = [];
  const allRowSpacings: number[] = [];
  const perFile: Array<{
    file: string;
    stitches: number;
    jumps: number;
    colorChanges: number;
    widthMm: number;
    heightMm: number;
    medianLenMm: number;
    p90LenMm: number;
    maxLenMm: number;
    over6_5mm: number;
    over12_7mm: number;
    microUnder0_3mm: number;
    medianRowSpacingMm: number;
    jumpRatioPct: number;
  }> = [];

  for (const file of files) {
    const buf = fs.readFileSync(path.join(dstDir, file));
    const { commands } = decodeDstBuffer(buf);

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let stitches = 0;
    let jumps = 0;
    let colorChanges = 0;
    let over6_5 = 0;
    let over12_7 = 0;
    let micro = 0;
    const lens: number[] = [];
    const rowSpacings: number[] = [];

    let prevCmd: { x: number; y: number; type: string } | null = null;
    let prevSeg: { ax: number; ay: number; bx: number; by: number; len: number; ux: number; uy: number } | null = null;

    for (const c of commands) {
      if (c.x < minX) minX = c.x;
      if (c.y < minY) minY = c.y;
      if (c.x > maxX) maxX = c.x;
      if (c.y > maxY) maxY = c.y;

      if (c.type === "color_change") colorChanges++;
      if (c.type === "jump") {
        jumps++;
        prevSeg = null;
      }
      if (c.type === "stitch") {
        stitches++;
        if (prevCmd?.type === "stitch") {
          const dx = c.x - prevCmd.x;
          const dy = c.y - prevCmd.y;
          const len = Math.hypot(dx, dy);
          lens.push(len);
          allStitchLens.push(len);
          if (len > 6.5) over6_5++;
          if (len > 12.7) over12_7++;
          if (len < 0.3) micro++;

          if (len >= 0.8) {
            const ux = dx / len;
            const uy = dy / len;
            if (prevSeg && prevSeg.len >= 0.8) {
              // Parallel back-and-forth row check (opposite direction, dot <= -0.92)
              const dot = ux * prevSeg.ux + uy * prevSeg.uy;
              if (dot <= -0.92) {
                const midX = (prevCmd.x + c.x) * 0.5;
                const midY = (prevCmd.y + c.y) * 0.5;
                const pMidX = (prevSeg.ax + prevSeg.bx) * 0.5;
                const pMidY = (prevSeg.ay + prevSeg.by) * 0.5;
                // Perpendicular distance between the two parallel stitch lines
                const perp = Math.abs((midX - pMidX) * -uy + (midY - pMidY) * ux);
                if (perp >= 0.15 && perp <= 0.85) {
                  rowSpacings.push(perp);
                  allRowSpacings.push(perp);
                }
              }
            }
            prevSeg = { ax: prevCmd.x, ay: prevCmd.y, bx: c.x, by: c.y, len, ux, uy };
          } else {
            prevSeg = null;
          }
        }
      }
      prevCmd = c;
    }

    const sortedLens = [...lens].sort((a, b) => a - b);
    const sortedRows = [...rowSpacings].sort((a, b) => a - b);
    perFile.push({
      file,
      stitches,
      jumps,
      colorChanges,
      widthMm: Number((maxX - minX).toFixed(1)),
      heightMm: Number((maxY - minY).toFixed(1)),
      medianLenMm: Number(percentile(sortedLens, 50).toFixed(2)),
      p90LenMm: Number(percentile(sortedLens, 90).toFixed(2)),
      maxLenMm: Number(percentile(sortedLens, 100).toFixed(2)),
      over6_5mm: over6_5,
      over12_7mm: over12_7,
      microUnder0_3mm: micro,
      medianRowSpacingMm: Number(percentile(sortedRows, 50).toFixed(3)),
      jumpRatioPct: stitches > 0 ? Number(((jumps / stitches) * 100).toFixed(2)) : 0,
    });
  }

  allStitchLens.sort((a, b) => a - b);
  allRowSpacings.sort((a, b) => a - b);
  const jumpRatios = perFile.map((f) => f.jumpRatioPct).sort((a, b) => a - b);

  const summary = {
    fileCount: files.length,
    totalStitches: allStitchLens.length,
    stitchLengthMm: {
      p10: Number(percentile(allStitchLens, 10).toFixed(2)),
      p25: Number(percentile(allStitchLens, 25).toFixed(2)),
      median: Number(percentile(allStitchLens, 50).toFixed(2)),
      p75: Number(percentile(allStitchLens, 75).toFixed(2)),
      p90: Number(percentile(allStitchLens, 90).toFixed(2)),
      p99: Number(percentile(allStitchLens, 99).toFixed(2)),
      max: Number(percentile(allStitchLens, 100).toFixed(2)),
    },
    rowSpacingMm: {
      sampleCount: allRowSpacings.length,
      p25: Number(percentile(allRowSpacings, 25).toFixed(3)),
      median: Number(percentile(allRowSpacings, 50).toFixed(3)),
      p75: Number(percentile(allRowSpacings, 75).toFixed(3)),
    },
    jumpRatioPct: {
      p25: percentile(jumpRatios, 25),
      median: percentile(jumpRatios, 50),
      p75: percentile(jumpRatios, 75),
    },
    perFile,
  };

  fs.writeFileSync("D:/project_diff/thieu/training_data/dst_profile.json", JSON.stringify(summary, null, 2));
  console.log("DST Dataset Summary (" + files.length + " files):");
  console.log("  Stitch length (mm):", summary.stitchLengthMm);
  console.log("  Row spacing (mm):", summary.rowSpacingMm);
  console.log("  Jump ratio (%):", summary.jumpRatioPct);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
