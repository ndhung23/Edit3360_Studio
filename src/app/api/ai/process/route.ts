import { NextRequest, NextResponse } from "next/server";
import {
  runAiEmbroideryTask,
  type AiProvider,
  type AiTaskMode,
} from "@/lib/server/aiService";
import type { Layer } from "@/types/embroidery";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as {
      provider: AiProvider;
      apiKey?: string;
      mode: AiTaskMode;
      layers: Layer[];
      imageDataUrl?: string | null;
      locale?: "vi" | "en";
    };

    if (body.provider !== "gemini" && body.provider !== "openai") {
      return NextResponse.json({ error: "Invalid AI provider" }, { status: 400 });
    }
    if (body.mode !== "optimize_layers" && body.mode !== "trace_svg") {
      return NextResponse.json({ error: "Invalid AI mode" }, { status: 400 });
    }

    const result = await runAiEmbroideryTask({
      provider: body.provider,
      apiKey: body.apiKey,
      mode: body.mode,
      layers: body.layers ?? [],
      imageDataUrl: body.imageDataUrl,
      locale: body.locale ?? "vi",
    });

    return NextResponse.json(result);
  } catch (err) {
    console.error("[/api/ai/process] error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "AI processing failed" },
      { status: 500 }
    );
  }
}
