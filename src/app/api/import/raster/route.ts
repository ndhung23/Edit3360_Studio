import { NextRequest, NextResponse } from "next/server";
import { traceRasterToVectors } from "@/lib/server/rasterTracer";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "Missing 'file' in form data" }, { status: 400 });
    }

    const targetWidthMm = Number(formData.get("targetWidthMm") ?? 90) || 90;
    const maxColors = Number(formData.get("maxColors") ?? 8) || 8;
    const ignoreWhiteBg = formData.get("ignoreWhiteBg") !== "false";
    const omitLargeEnclosedWhite = formData.get("omitLargeEnclosedWhite") === "true";
    const overlapMmRaw = formData.get("overlapMm");
    const overlapMm = overlapMmRaw !== null ? Number(overlapMmRaw) : undefined;

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const result = await traceRasterToVectors(buffer, {
      targetWidthMm,
      maxColors,
      ignoreWhiteBg,
      omitLargeEnclosedWhite,
      ...(overlapMm !== undefined && !Number.isNaN(overlapMm) ? { overlapMm } : {}),
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error("[/api/import/raster] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to trace raster image" },
      { status: 500 }
    );
  }
}
