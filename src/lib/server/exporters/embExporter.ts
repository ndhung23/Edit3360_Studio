import type { DigitizedDesign } from "@/types/embroidery";
import { exportEmbViaCom } from "@/lib/server/emb/wilcomComBridge";
import { exportEmbViaEwa } from "@/lib/server/emb/wilcomEwaClient";

export class EmbExportNotAvailableError extends Error {
  constructor(message?: string) {
    super(
      message ??
        "Native .EMB export requires EMB_PROVIDER=wilcom_com (Windows with Wilcom installed) or EMB_PROVIDER=wilcom_ewa (Wilcom Web API credentials in .env)."
    );
    this.name = "EmbExportNotAvailableError";
  }
}

export async function exportEmbBufferAsync(design: DigitizedDesign): Promise<Buffer> {
  const provider = (process.env.EMB_PROVIDER || "ole2_preview").toLowerCase();

  if (provider === "wilcom_com") {
    return await exportEmbViaCom(design);
  }
  if (provider === "wilcom_ewa") {
    return await exportEmbViaEwa(design);
  }

  throw new EmbExportNotAvailableError();
}
