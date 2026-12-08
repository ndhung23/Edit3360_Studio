import type { DigitizedDesign } from "@/types/embroidery";

export class EmbExportNotAvailableError extends Error {
  constructor() {
    super(
      "Native .EMB export is scheduled for Phase 2 (Wilcom OLE2 / COM bridge). Use .DST or .PES for immediate machine-ready output."
    );
    this.name = "EmbExportNotAvailableError";
  }
}

export function exportEmbBuffer(_design: DigitizedDesign): Buffer {
  throw new EmbExportNotAvailableError();
}
