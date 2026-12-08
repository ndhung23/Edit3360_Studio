import type { DigitizedDesign, StitchCommand } from "@/types/embroidery";
import { decodeDstBuffer, exportDstBuffer } from "@/lib/server/exporters/dstExporter";

function getEwaConfig() {
  const baseUrl = (process.env.WILCOM_EWA_BASE_URL || "https://ewa.wilcom.com/api").replace(/\/+$/, "");
  const appId = process.env.WILCOM_EWA_APP_ID || "";
  const appKey = process.env.WILCOM_EWA_APP_KEY || "";
  if (!appId || !appKey) {
    throw new Error(
      "Missing WILCOM_EWA_APP_ID or WILCOM_EWA_APP_KEY in .env for Wilcom Embroidery Web API."
    );
  }
  return { baseUrl, appId, appKey };
}

export async function importEmbViaEwa(embBuffer: Buffer): Promise<StitchCommand[]> {
  const { baseUrl, appId, appKey } = getEwaConfig();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(embBuffer)]), "design.emb");
  form.append("outputFormat", "dst");

  const res = await fetch(`${baseUrl}/convert`, {
    method: "POST",
    headers: {
      "X-Wilcom-AppId": appId,
      "X-Wilcom-AppKey": appKey,
    },
    body: form,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Wilcom EWA import failed (${res.status}): ${text}`);
  }

  const dstArrayBuf = await res.arrayBuffer();
  const { commands } = decodeDstBuffer(Buffer.from(dstArrayBuf));
  return commands;
}

export async function exportEmbViaEwa(design: DigitizedDesign): Promise<Buffer> {
  const { baseUrl, appId, appKey } = getEwaConfig();
  const dstBuf = exportDstBuffer(design);
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(dstBuf)]), "design.dst");
  form.append("outputFormat", "emb");

  const res = await fetch(`${baseUrl}/convert`, {
    method: "POST",
    headers: {
      "X-Wilcom-AppId": appId,
      "X-Wilcom-AppKey": appKey,
    },
    body: form,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Wilcom EWA export failed (${res.status}): ${text}`);
  }

  return Buffer.from(await res.arrayBuffer());
}
