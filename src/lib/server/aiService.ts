import type { Layer, StitchStyle } from "@/types/embroidery";

export type AiProvider = "gemini" | "openai";
export type AiTaskMode = "optimize_layers" | "trace_svg";

export interface AiOptimizeResult {
  summary: string;
  recommendedFullnessMm?: number;
  layerRecommendations: {
    layerId: string;
    name?: string;
    style?: StitchStyle;
    angleDeg?: number;
    densityMm?: number;
    underlay?: boolean;
  }[];
}

export interface AiTraceSvgResult {
  summary: string;
  svg: string;
}

function parseDataUrl(dataUrl: string): { mimeType: string; base64: string } | null {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

function buildPrompt(mode: AiTaskMode, layers: Layer[], locale: "vi" | "en"): string {
  const langHint = locale === "vi" ? "Vietnamese" : "English";
  if (mode === "optimize_layers") {
    const layerSummary = layers.map((l) => ({
      layerId: l.id,
      name: l.name,
      colorHex: l.threadColor.hex,
      currentStyle: l.stitchConfig.style,
      currentAngleDeg: l.stitchConfig.angleDeg,
      currentDensityMm: l.stitchConfig.densityMm,
    }));

    return `You are a master embroidery digitizer (Wilcom / Tajima expert).
Analyze the provided artwork (if attached) and the current embroidery layers:
${JSON.stringify(layerSummary, null, 2)}

Return a valid JSON object with:
{
  "summary": "Brief explanation in ${langHint}",
  "recommendedFullnessMm": number between 0.4 and 1.4,
  "layerRecommendations": [
    {
      "layerId": "exact layerId from input",
      "name": "descriptive thread/part name",
      "style": "auto" | "tatami" | "satin" | "running",
      "angleDeg": number 0..180 (vary angles across adjacent layers to reduce fabric pull!),
      "densityMm": number 0.35..0.55,
      "underlay": boolean
    }
  ]
}`;
  }

  return `You are an expert vector illustrator for machine embroidery.
Convert the attached raster image into a clean, flat, embroidery-ready SVG.
Rules:
- Use solid hex fill colors only (no gradients, no filters, no text elements—convert everything to <path>, <rect>, <circle>, <polygon>).
- Keep shapes closed, clean, and well-separated by color.
- Include a valid viewBox="0 0 100 100" (or matching aspect ratio).
Return a valid JSON object:
{
  "summary": "Brief description in ${langHint}",
  "svg": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" viewBox=\\"...\\">...</svg>"
}`;
}

function formatFriendlyAiError(
  provider: AiProvider,
  status: number,
  rawBody: string,
  locale: "vi" | "en"
): string {
  const providerName = provider === "gemini" ? "Gemini" : "ChatGPT (OpenAI)";
  let rawMsg = "";
  try {
    const parsed = JSON.parse(rawBody);
    rawMsg = parsed?.error?.message || "";
  } catch {
    rawMsg = rawBody;
  }

  const lower = rawMsg.toLowerCase();
  const isInvalidKey =
    status === 401 ||
    lower.includes("api key not valid") ||
    lower.includes("api_key_invalid") ||
    lower.includes("incorrect api key") ||
    lower.includes("invalid_api_key");

  if (isInvalidKey) {
    return locale === "vi"
      ? `API Key ${providerName} không hợp lệ. Vui lòng kiểm tra lại hoặc nhập key mới.`
      : `${providerName} API Key is invalid. Please check or re-enter your key.`;
  }

  if (status === 429 || lower.includes("quota") || lower.includes("rate limit")) {
    return locale === "vi"
      ? `API Key ${providerName} đã hết hạn mức sử dụng (Quota) hoặc gửi quá nhanh. Vui lòng thử lại sau.`
      : `${providerName} API quota exceeded or rate-limited. Please try again later.`;
  }

  if (status === 403 || lower.includes("permission")) {
    return locale === "vi"
      ? `API Key ${providerName} không có quyền truy cập model này.`
      : `${providerName} API Key does not have permission for this model.`;
  }

  return locale === "vi"
    ? `Không thể xử lý bằng ${providerName} (mã lỗi ${status}). Vui lòng kiểm tra kết nối hoặc thử lại.`
    : `${providerName} request failed (status ${status}). Please check your connection and try again.`;
}

async function callGemini(
  apiKey: string,
  prompt: string,
  imageDataUrl: string | null | undefined,
  locale: "vi" | "en"
): Promise<string> {
  const parts: Record<string, unknown>[] = [{ text: prompt }];
  if (imageDataUrl) {
    const parsed = parseDataUrl(imageDataUrl);
    if (parsed) {
      parts.push({
        inline_data: {
          mime_type: parsed.mimeType,
          data: parsed.base64,
        },
      });
    }
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
    apiKey
  )}`;

  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.2,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(formatFriendlyAiError("gemini", res.status, errText, locale));
  }

  const json = await res.json();
  const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text || typeof text !== "string") {
    throw new Error(
      locale === "vi"
        ? "Gemini không trả về kết quả hợp lệ. Vui lòng thử lại."
        : "Gemini returned an empty response. Please try again."
    );
  }
  return text;
}

async function callOpenAI(
  apiKey: string,
  prompt: string,
  imageDataUrl: string | null | undefined,
  locale: "vi" | "en"
): Promise<string> {
  const content: Record<string, unknown>[] = [{ type: "text", text: prompt }];
  if (imageDataUrl) {
    content.push({
      type: "image_url",
      image_url: { url: imageDataUrl },
    });
  }

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      response_format: { type: "json_object" },
      temperature: 0.2,
      messages: [{ role: "user", content }],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(formatFriendlyAiError("openai", res.status, errText, locale));
  }

  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content;
  if (!text || typeof text !== "string") {
    throw new Error(
      locale === "vi"
        ? "ChatGPT không trả về kết quả hợp lệ. Vui lòng thử lại."
        : "OpenAI returned an empty response. Please try again."
    );
  }
  return text;
}

export function extractJsonFromAiText<T>(rawText: string): T {
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  return JSON.parse(cleaned) as T;
}

export async function runAiEmbroideryTask(params: {
  provider: AiProvider;
  apiKey?: string;
  mode: AiTaskMode;
  layers: Layer[];
  imageDataUrl?: string | null;
  locale?: "vi" | "en";
}): Promise<AiOptimizeResult | AiTraceSvgResult> {
  const resolvedKey =
    params.apiKey?.trim() ||
    (params.provider === "gemini"
      ? process.env.GEMINI_API_KEY
      : process.env.OPENAI_API_KEY) ||
    "";

  const locale = params.locale ?? "vi";

  if (!resolvedKey) {
    throw new Error(
      locale === "vi"
        ? `Chưa có API Key cho ${params.provider === "gemini" ? "Gemini" : "ChatGPT"}. Vui lòng nhập và bấm Lưu Key trước.`
        : `Missing ${params.provider === "gemini" ? "Gemini" : "OpenAI"} API Key. Please enter and save your key first.`
    );
  }

  if (params.mode === "trace_svg" && !params.imageDataUrl) {
    throw new Error(
      locale === "vi"
        ? "Vui lòng nhập một ảnh PNG/JPG trước khi dùng tính năng AI vẽ lại Vector."
        : "Please import a PNG/JPG image first before running AI SVG Trace."
    );
  }

  const prompt = buildPrompt(params.mode, params.layers, locale);
  const rawText =
    params.provider === "gemini"
      ? await callGemini(resolvedKey, prompt, params.imageDataUrl, locale)
      : await callOpenAI(resolvedKey, prompt, params.imageDataUrl, locale);

  return extractJsonFromAiText<AiOptimizeResult | AiTraceSvgResult>(rawText);
}
