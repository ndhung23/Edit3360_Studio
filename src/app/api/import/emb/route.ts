import { NextRequest, NextResponse } from "next/server";
import {
  inspectEmbBuffer,
  stitchCommandsToStudioData,
} from "@/lib/server/emb/ole2Inspector";
import { importEmbViaCom } from "@/lib/server/emb/wilcomComBridge";
import { importEmbViaEwa } from "@/lib/server/emb/wilcomEwaClient";
import { traceRasterToVectors } from "@/lib/server/rasterTracer";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "Missing 'file' in form data" }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const inspection = await inspectEmbBuffer(buffer);
    if (!inspection.isValidOle2) {
      return NextResponse.json(
        { error: "Invalid .EMB file: missing OLE2 Compound Document header (D0 CF 11 E0)." },
        { status: 400 }
      );
    }

    const provider = (process.env.EMB_PROVIDER || "ole2_preview").toLowerCase();
    const designName = file.name.replace(/\.[^.]+$/, "") || "EMB Design";

    if (provider === "wilcom_com" || provider === "wilcom_ewa") {
      const commands =
        provider === "wilcom_com"
          ? await importEmbViaCom(buffer)
          : await importEmbViaEwa(buffer);
      const studioData = stitchCommandsToStudioData(commands, designName);
      return NextResponse.json({
        mode: provider,
        inspection,
        previewDataUrl: inspection.previewDataUrl,
        ...studioData,
      });
    }

    // Fallback: ole2_preview (pure Node.js stream & thumbnail extraction + auto-trace)
    if (inspection.previewDataUrl) {
      const base64Part = inspection.previewDataUrl.split(",")[1];
      if (base64Part) {
        const iconPngBuf = Buffer.from(base64Part, "base64");
        const traced = await traceRasterToVectors(iconPngBuf, {
          targetWidthMm: 90,
          maxColors: 8,
          ignoreWhiteBg: true,
        });
        return NextResponse.json({
          mode: "ole2_preview",
          inspection,
          previewDataUrl: inspection.previewDataUrl,
          layers: traced.layers,
          objects: traced.objects,
          digitizedDesign: null,
          message:
            `Imported .EMB thumbnail (${inspection.streams.length} OLE2 streams) -> traced ${traced.objects.length} vector shapes across ${traced.layers.length} colors.`,
        });
      }
    }

    return NextResponse.json({
      mode: "ole2_preview",
      inspection,
      previewDataUrl: inspection.previewDataUrl,
      layers: [],
      objects: [],
      digitizedDesign: null,
      message:
        `OLE2 .EMB parsed (${inspection.streams.length} streams). ` +
        `Set EMB_PROVIDER=wilcom_com or wilcom_ewa in .env for full stitch/vector conversion.`,
    });
  } catch (err) {
    console.error("[/api/import/emb] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to import .EMB file" },
      { status: 500 }
    );
  }
}
