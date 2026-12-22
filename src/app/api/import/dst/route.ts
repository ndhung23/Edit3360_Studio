import { NextRequest, NextResponse } from "next/server";
import { decodeDstBuffer } from "@/lib/server/exporters/dstExporter";
import { stitchCommandsToStudioData } from "@/lib/server/emb/ole2Inspector";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "Missing 'file' in form data" }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const decoded = decodeDstBuffer(buffer);
    const designName = file.name.replace(/\.[^.]+$/, "") || "DST Design";
    return NextResponse.json({
      mode: "dst",
      ...stitchCommandsToStudioData(decoded.commands, designName),
    });
  } catch (err) {
    console.error("[/api/import/dst] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to import .DST file" },
      { status: 400 }
    );
  }
}
