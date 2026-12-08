import { NextRequest, NextResponse } from "next/server";
import type { DigitizedDesign } from "@/types/embroidery";
import { exportDstBuffer } from "@/lib/server/exporters/dstExporter";
import { exportPesBuffer } from "@/lib/server/exporters/pesExporter";
import { EmbExportNotAvailableError, exportEmbBufferAsync } from "@/lib/server/exporters/embExporter";

export const runtime = "nodejs";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ format: string }> }
) {
  try {
    const { format } = await context.params;
    const fmt = format.toLowerCase();
    const design = (await req.json()) as DigitizedDesign;

    if (!design || !Array.isArray(design.layers)) {
      return NextResponse.json({ error: "Invalid digitized design payload" }, { status: 400 });
    }

    const safeName = (design.name || "design").replace(/[^a-zA-Z0-9_-]/g, "_");

    if (fmt === "dst") {
      const buf = exportDstBuffer(design);
      return new NextResponse(new Uint8Array(buf), {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${safeName}.dst"`,
        },
      });
    }

    if (fmt === "pes") {
      const buf = exportPesBuffer(design);
      return new NextResponse(new Uint8Array(buf), {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${safeName}.pes"`,
        },
      });
    }

    if (fmt === "emb") {
      const buf = await exportEmbBufferAsync(design);
      return new NextResponse(new Uint8Array(buf), {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": `attachment; filename="${safeName}.emb"`,
        },
      });
    }

    return NextResponse.json({ error: `Unsupported export format: ${format}` }, { status: 400 });
  } catch (err) {
    if (err instanceof EmbExportNotAvailableError) {
      return NextResponse.json({ error: err.message, phase: 2 }, { status: 501 });
    }
    console.error("[/api/export] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Export failed" },
      { status: 500 }
    );
  }
}
