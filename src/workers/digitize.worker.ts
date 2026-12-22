import { digitizeDesign } from "@/lib/server/digitizer";
import type { DigitizingGlobalConfig, Layer, VectorObject } from "@/types/embroidery";

type Request = {
  layers: Layer[];
  objects: VectorObject[];
  config: DigitizingGlobalConfig;
  name: string;
};

self.onmessage = (event: MessageEvent<Request>) => {
  try {
    const { layers, objects, config, name } = event.data;
    const design = digitizeDesign(layers, objects, config, name, (progress) => {
      self.postMessage({ type: "progress", progress });
    });
    self.postMessage({ type: "done", design });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "Digitizing failed",
    });
  }
};

export {};
