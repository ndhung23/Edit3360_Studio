import { NextRequest, NextResponse } from "next/server";
import { digitizeDesign } from "@/lib/server/digitizer";
import type { DigitizingGlobalConfig, Layer, VectorObject } from "@/types/embroidery";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      layers: Layer[];
      objects: VectorObject[];
      config: DigitizingGlobalConfig;
      name?: string;
    };

    if (!Array.isArray(body.layers) || !Array.isArray(body.objects)) {
      return NextResponse.json({ error: "Invalid layers or objects payload" }, { status: 400 });
    }

    const design = digitizeDesign(
      body.layers,
      body.objects,
      body.config ?? {
        targetWidthMm: 90,
        defaultStyle: "auto",
        fullnessMm: 1.0,
      },
      body.name || "StitchCraft Design"
    );

    return NextResponse.json(design);
  } catch (err) {
    console.error("[/api/digitize] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Digitizing failed" },
      { status: 500 }
    );
  }
}
