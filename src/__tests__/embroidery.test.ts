import { describe, it, expect } from "vitest";
import sharp from "sharp";
import CFB from "cfb";
import {
  inspectEmbBuffer,
  stitchCommandsToStudioData,
} from "@/lib/server/emb/ole2Inspector";
import { extractJsonFromAiText } from "@/lib/server/aiService";
import {
  applyDirectionalPullPush,
  autoSplitComplexPolygon,
  booleanOp,
  createEllipsePolygon,
  createRectPolygon,
  decomposePolygonWithAngles,
  inflateShape,
  polygonAreaMm2,
  removeUnderlyingOverlaps,
} from "@/lib/clipperService";
import { digitizeDesign, OPTIMAL_MAX_STITCH_MM } from "@/lib/server/digitizer";
import {
  decodeDstBuffer,
  exportDstBuffer,
} from "@/lib/server/exporters/dstExporter";
import { exportPesBuffer } from "@/lib/server/exporters/pesExporter";
import { traceRasterToVectors } from "@/lib/server/rasterTracer";
import type { Layer, VectorObject } from "@/types/embroidery";

describe("Clipper2 Operations", () => {
  it("computes Difference (punching a hole) and Union accurately in mm", () => {
    const outer = createRectPolygon(-10, -10, 20, 20); // 400 mm^2
    const inner = createRectPolygon(-5, -5, 10, 10);  // 100 mm^2

    const diff = booleanOp("difference", [outer], [inner]);
    expect(diff).toHaveLength(1);
    expect(diff[0].holes).toHaveLength(1);
    expect(polygonAreaMm2(diff[0].outer)).toBeCloseTo(400, 1);
    expect(polygonAreaMm2(diff[0].holes[0])).toBeCloseTo(100, 1);

    const inflated = inflateShape(outer, 1.0);
    expect(inflated).toHaveLength(1);
    expect(polygonAreaMm2(inflated[0].outer)).toBeGreaterThan(440);
  });
});

describe("Digitizing Engine & Binary Exporters (.DST / .PES)", () => {
  const layer1: Layer = {
    id: "l1",
    name: "Square Tatami",
    visible: true,
    locked: false,
    order: 0,
    threadColor: { hex: "#2563eb", name: "Blue" },
    stitchConfig: {
      style: "tatami",
      angleDeg: 45,
      densityMm: 0.4,
      stitchLengthMm: 3.8,
      pullCompMm: 0.4,
      underlay: true,
    },
  };

  const layer2: Layer = {
    id: "l2",
    name: "Narrow Satin",
    visible: true,
    locked: false,
    order: 1,
    threadColor: { hex: "#dc2626", name: "Red" },
    stitchConfig: {
      style: "satin",
      angleDeg: 0,
      densityMm: 0.35,
      stitchLengthMm: 3.5,
      pullCompMm: 0.2,
      underlay: false,
    },
  };

  const objects: VectorObject[] = [
    {
      id: "o1",
      name: "Box",
      layerId: "l1",
      type: "polygon",
      geometry: createRectPolygon(-10, -10, 20, 20),
      fillColor: "#2563eb",
    },
    {
      id: "o2",
      name: "Stripe",
      layerId: "l2",
      type: "polygon",
      geometry: createRectPolygon(12, -10, 3, 20),
      fillColor: "#dc2626",
    },
  ];

  it("digitizes Tatami and Satin layers and round-trips through .DST", () => {
    const design = digitizeDesign(
      [layer1, layer2],
      objects,
      { targetWidthMm: 90, defaultStyle: "auto", fullnessMm: 1.0 },
      "Unit Test Design"
    );

    expect(design.layers).toHaveLength(2);
    expect(design.totalStitches).toBeGreaterThan(200);
    expect(design.colorChanges).toBe(1);

    const dstBuf = exportDstBuffer(design);
    expect(dstBuf.length).toBeGreaterThan(515);
    // Ends with 00 00 F3
    expect(dstBuf[dstBuf.length - 3]).toBe(0x00);
    expect(dstBuf[dstBuf.length - 2]).toBe(0x00);
    expect(dstBuf[dstBuf.length - 1]).toBe(0xf3);

    const decoded = decodeDstBuffer(dstBuf);
    expect(decoded.header.LA).toContain("Unit Test Design");
    expect(decoded.header.CO).toBe("1");
    expect(decoded.commands.some((c) => c.type === "color_change")).toBe(true);
    expect(decoded.commands[decoded.commands.length - 1].type).toBe("end");
  });

  it("exports valid #PES0001 binary buffer", () => {
    const design = digitizeDesign(
      [layer1],
      [objects[0]],
      { targetWidthMm: 90, defaultStyle: "tatami", fullnessMm: 1.0 },
      "PES Test"
    );
    const pesBuf = exportPesBuffer(design);
    expect(pesBuf.subarray(0, 8).toString("ascii")).toBe("#PES0001");
    const pecOffset = pesBuf.readUInt32LE(8);
    expect(pecOffset).toBe(48);
    expect(pesBuf.subarray(pecOffset, pecOffset + 3).toString("ascii")).toBe("LA:");
  });
});

describe("Raster Tracer", () => {
  it("traces a multi-color PNG into color layers and Clipper2 polygons", async () => {
    // Create a 120x120 synthetic PNG with red & blue blocks on white background
    const svgMock = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120">
      <rect width="120" height="120" fill="#ffffff"/>
      <rect x="15" y="15" width="45" height="90" fill="#dc2626"/>
      <circle cx="85" cy="60" r="25" fill="#2563eb"/>
    </svg>`;
    const pngBuf = await sharp(Buffer.from(svgMock)).png().toBuffer();

    const result = await traceRasterToVectors(pngBuf, {
      targetWidthMm: 90,
      maxColors: 2,
      ignoreWhiteBg: true,
    });

    expect(result.layers.length).toBe(2);
    expect(result.objects.length).toBeGreaterThanOrEqual(2);
    expect(result.widthMm).toBe(90);
    expect(result.previewDataUrl.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("preserves white foreground shapes on a transparent PNG", async () => {
    const svgMock = `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120">
      <rect x="20" y="20" width="80" height="30" fill="#ffffff"/>
      <circle cx="60" cy="85" r="20" fill="#ca5f18"/>
    </svg>`;
    const pngBuf = await sharp(Buffer.from(svgMock)).png().toBuffer();

    const result = await traceRasterToVectors(pngBuf, {
      targetWidthMm: 90,
      maxColors: 2,
      ignoreWhiteBg: true,
    });

    expect(result.layers.length).toBe(2);
    expect(result.layers.some((l) => l.threadColor.hex === "#ffffff")).toBe(true);
  });
});

describe("Wilcom .EMB OLE2 Inspector & Stitch Converter", () => {
  it("inspects OLE2 container streams and decodes DESIGN_ICON", async () => {
    const iconPng = await sharp({
      create: {
        width: 32,
        height: 32,
        channels: 4,
        background: { r: 37, g: 99, b: 235, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const container = CFB.utils.cfb_new();
    CFB.utils.cfb_add(container, "/Contents", Buffer.from([1, 2, 3, 4]));
    CFB.utils.cfb_add(container, "/DESIGN_ICON", iconPng);
    const oleBuf = Buffer.from(CFB.write(container, { type: "buffer" }));

    const inspection = await inspectEmbBuffer(oleBuf);
    expect(inspection.isValidOle2).toBe(true);
    expect(inspection.hasContents).toBe(true);
    expect(inspection.hasDesignIcon).toBe(true);
    expect(inspection.previewDataUrl?.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("converts decoded stitch commands into studio layers and objects", () => {
    const studio = stitchCommandsToStudioData(
      [
        { x: 0, y: 0, type: "jump" },
        { x: 0, y: 0, type: "stitch" },
        { x: 10, y: 0, type: "stitch" },
        { x: 10, y: 10, type: "stitch" },
        { x: 0, y: 0, type: "color_change" },
        { x: 5, y: 5, type: "stitch" },
        { x: 15, y: 5, type: "stitch" },
        { x: 15, y: 5, type: "end" },
      ],
      "EMB Sample"
    );

    expect(studio.layers).toHaveLength(2);
    expect(studio.objects).toHaveLength(2);
    expect(studio.digitizedDesign.totalStitches).toBe(5);
    expect(studio.digitizedDesign.colorChanges).toBe(1);
  });
});

describe("AI Service Helpers", () => {
  it("parses fenced JSON responses from Gemini/OpenAI cleanly", () => {
    const raw = '```json\n{"summary":"OK","recommendedFullnessMm":1.0,"layerRecommendations":[{"layerId":"l1","style":"satin","angleDeg":90}]}\n```';
    const parsed = extractJsonFromAiText<{
      summary: string;
      recommendedFullnessMm: number;
      layerRecommendations: { layerId: string; style: string; angleDeg: number }[];
    }>(raw);

    expect(parsed.summary).toBe("OK");
    expect(parsed.recommendedFullnessMm).toBe(1.0);
    expect(parsed.layerRecommendations[0].style).toBe("satin");
  });
});

describe("Embroidery Standards: Auto-Split Serif Blocks & <= 12.7mm Stitch Limit", () => {
  it("splits an I-serif polygon into clean sub-blocks", () => {
    // Construct an 'I' shape with top & bottom serifs (20mm wide serifs, 6mm stem)
    const iSerif = {
      outer: [
        { x: -10, y: -15 }, { x: 10, y: -15 }, { x: 10, y: -10 }, { x: 3, y: -10 },
        { x: 3, y: 10 }, { x: 10, y: 10 }, { x: 10, y: 15 }, { x: -10, y: 15 },
        { x: -10, y: 10 }, { x: -3, y: 10 }, { x: -3, y: -10 }, { x: -10, y: -10 },
      ],
      holes: [],
    };
    const blocks = autoSplitComplexPolygon(iSerif);
    expect(blocks.length).toBeGreaterThanOrEqual(3);
  });

  it("splits wide Satin stitches so every stitch stays within 12.7mm", () => {
    const wideBarLayer: Layer = {
      id: "l-wide",
      name: "Wide Bar",
      visible: true,
      locked: false,
      order: 0,
      threadColor: { hex: "#1e1b4b", name: "Navy" },
      stitchConfig: {
        style: "satin",
        angleDeg: 0,
        densityMm: 0.4,
        stitchLengthMm: 4.0,
        pullCompMm: 0,
        underlay: false,
      },
    };
    const wideBar: VectorObject = {
      id: "o-wide",
      name: "16mm Wide Bar",
      layerId: "l-wide",
      type: "polygon",
      geometry: createRectPolygon(-8, -15, 16, 30),
      fillColor: "#1e1b4b",
    };

    const design = digitizeDesign(
      [wideBarLayer],
      [wideBar],
      { targetWidthMm: 90, defaultStyle: "satin", fullnessMm: 0 },
      "Wide Satin Test"
    );

    const stitches = design.layers[0].stitches;
    expect(stitches.length).toBeGreaterThan(20);
    for (let i = 1; i < stitches.length; i++) {
      if (stitches[i].type === "stitch" && stitches[i - 1].type === "stitch") {
        const segLen = Math.hypot(
          stitches[i].x - stitches[i - 1].x,
          stitches[i].y - stitches[i - 1].y
        );
        expect(segLen).toBeLessThanOrEqual(OPTIMAL_MAX_STITCH_MM);
      }
    }
  });

  it("decomposes an H polygon at T-junctions with seam overlap and per-block angles", () => {
    const hShape = {
      outer: [
        { x: -10, y: -15 }, { x: -4, y: -15 }, { x: -4, y: -3 }, { x: 4, y: -3 },
        { x: 4, y: -15 }, { x: 10, y: -15 }, { x: 10, y: 15 }, { x: 4, y: 15 },
        { x: 4, y: 3 }, { x: -4, y: 3 }, { x: -4, y: 15 }, { x: -10, y: 15 },
      ],
      holes: [],
    };
    const blocks = decomposePolygonWithAngles(hShape, 0.8, 0.45);
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    // Sum of block areas should exceed parent area slightly due to 0.45mm seam overlap
    const parentArea = polygonAreaMm2(hShape.outer);
    const sumArea = blocks.reduce((acc, b) => acc + polygonAreaMm2(b.shape.outer), 0);
    expect(sumArea).toBeGreaterThan(parentArea);
  });

  it("applies directional Pull along stitch angle and Push perpendicular to stitch angle", () => {
    const rect = createRectPolygon(-10, -10, 20, 20); // [-10, 10] x [-10, 10]
    const comp = applyDirectionalPullPush(rect, 0, 0.5, -0.2);
    expect(comp).toHaveLength(1);
    const xs = comp[0].outer.map((p) => p.x);
    const ys = comp[0].outer.map((p) => p.y);
    const widthX = Math.max(...xs) - Math.min(...xs);
    const heightY = Math.max(...ys) - Math.min(...ys);
    expect(widthX).toBeCloseTo(21.0, 1);
    expect(heightY).toBeCloseTo(19.6, 1);
  });

  it("applies shortening and fractional spacing on a Satin ring with a hole", () => {
    const outer = createEllipsePolygon(0, 0, 12, 12, 48);
    const inner = createEllipsePolygon(0, 0, 7, 7, 48);
    const ringDiff = booleanOp("difference", [outer], [inner]);
    expect(ringDiff).toHaveLength(1);

    const ringLayer: Layer = {
      id: "l-ring",
      name: "Ring Satin",
      visible: true,
      locked: false,
      order: 0,
      threadColor: { hex: "#ea580c", name: "Orange" },
      stitchConfig: {
        style: "satin",
        angleDeg: 0,
        densityMm: 0.35,
        stitchLengthMm: 4.0,
        pullCompMm: 0,
        pushCompMm: 0,
        shorteningEnabled: true,
        fractionalSpacing: 0.35,
        underlay: false,
      },
    };
    const ringObj: VectorObject = {
      id: "o-ring",
      name: "Donut",
      layerId: "l-ring",
      type: "polygon",
      geometry: ringDiff[0],
      fillColor: "#ea580c",
    };

    const design = digitizeDesign(
      [ringLayer],
      [ringObj],
      { targetWidthMm: 90, defaultStyle: "satin", fullnessMm: 0 },
      "Ring Shortening Test"
    );
    const stitches = design.layers[0].stitches.filter((s) => s.type === "stitch");
    expect(stitches.length).toBeGreaterThan(50);
    // Verify shortened stitches exist inside the ring (radius between 7.5 and 11.5mm)
    const midRadiusStitches = stitches.filter((s) => {
      const r = Math.hypot(s.x, s.y);
      return r > 7.6 && r < 11.2;
    });
    expect(midRadiusStitches.length).toBeGreaterThan(5);
  });

  it("sorts Satin borders after Tatami fills and applies explicit overlap in rasterTracer", async () => {
    // 120x120 image: transparent bg, large yellow square fill (20..100), dark thin border (3px) around it
    const w = 120;
    const h = 120;
    const raw = Buffer.alloc(w * h * 4, 0);
    for (let y = 20; y < 100; y++) {
      for (let x = 20; x < 100; x++) {
        const idx = (y * w + x) * 4;
        const isBorder = x < 24 || x >= 96 || y < 24 || y >= 96;
        if (isBorder) {
          raw[idx] = 20; raw[idx + 1] = 20; raw[idx + 2] = 20; raw[idx + 3] = 255;
        } else {
          raw[idx] = 240; raw[idx + 1] = 190; raw[idx + 2] = 30; raw[idx + 3] = 255;
        }
      }
    }
    const pngBuf = await sharp(raw, { raw: { width: w, height: h, channels: 4 } }).png().toBuffer();
    const traced = await traceRasterToVectors(pngBuf, {
      targetWidthMm: 80,
      maxColors: 3,
      overlapMm: 0.6,
    });

    expect(traced.layers.length).toBe(2);
    // Layer 0 should be the yellow fill, Layer 1 should be the dark border
    const fillObj = traced.objects.find((o) => o.layerId === traced.layers[0].id);
    const borderObj = traced.objects.find((o) => o.layerId === traced.layers[1].id);
    expect(fillObj?.role).toBe("fill");
    expect(fillObj?.overlapApplied).toBe(true);
    expect(borderObj?.role).toBe("border");
  });

  it("removes underlying overlaps beneath wide upper fills while preserving thin borders", () => {
    const bgFill = createRectPolygon(-15, -15, 30, 30); // 900 mm^2
    const wideTop = createRectPolygon(-5, -5, 10, 10); // 100 mm^2 (avgWidth = 5mm >= 2mm)
    const thinBorder = createRectPolygon(-10, -10, 1.2, 20); // avgWidth ~ 1.13mm < 2mm

    const hollowed = removeUnderlyingOverlaps(bgFill, [wideTop, thinBorder], 0.55, 1.0);
    expect(hollowed).toHaveLength(1);
    // Should punch a hole for wideTop (inset by 0.55mm -> 8.9 x 8.9 = 79.21 mm^2), ignoring thinBorder
    expect(hollowed[0].holes).toHaveLength(1);
    const holeArea = polygonAreaMm2(hollowed[0].holes[0]);
    expect(holeArea).toBeCloseTo(8.9 * 8.9, 0);
  });

  it("splits an L-shaped polygon at its sharp reflex corner into 2 clean bars", () => {
    const lShape = {
      outer: [
        { x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 12 }, { x: 16, y: 12 },
        { x: 16, y: 16 }, { x: 0, y: 16 },
      ],
      holes: [],
    };
    const blocks = decomposePolygonWithAngles(lShape, 0.8, 0.45);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
  });

  it("generates true zigzag Satin (no square-wave rail-stepping)", () => {
    const barLayer: Layer = {
      id: "l-satin-bar",
      name: "Satin Bar",
      visible: true,
      locked: false,
      order: 0,
      threadColor: { hex: "#dc2626", name: "Red" },
      stitchConfig: {
        style: "satin",
        angleDeg: 0,
        densityMm: 0.4,
        stitchLengthMm: 4.0,
        pullCompMm: 0,
        pushCompMm: 0,
        underlay: false,
      },
    };
    const barObj: VectorObject = {
      id: "o-satin-bar",
      name: "Vertical Bar",
      layerId: "l-satin-bar",
      type: "polygon",
      geometry: createRectPolygon(-1.5, -10, 3.0, 20),
      fillColor: "#dc2626",
    };

    const design = digitizeDesign(
      [barLayer],
      [barObj],
      { targetWidthMm: 90, defaultStyle: "satin", fullnessMm: 0 },
      "Zigzag Satin Test"
    );
    const stitches = design.layers[0].stitches.filter((s) => s.type === "stitch");
    expect(stitches.length).toBeGreaterThan(40);

    // Every stitch after the first must cross from one rail to the opposite rail (no rail-stepping)
    let crossings = 0;
    let railSteps = 0;
    for (let i = 1; i < stitches.length; i++) {
      const prev = stitches[i - 1];
      const curr = stitches[i];
      if (Math.abs(curr.x - prev.x) > 2.0) {
        crossings++;
      } else if (Math.hypot(curr.x - prev.x, curr.y - prev.y) > 0.05) {
        railSteps++;
      }
    }
    expect(crossings).toBeGreaterThan(40);
    expect(railSteps).toBe(0);
  });

  it("keeps large multi-cornered fills as single-angle Tatami without breaking", () => {
    const fillLayer: Layer = {
      id: "l-bg-fill",
      name: "Background Fill",
      visible: true,
      locked: false,
      order: 0,
      threadColor: { hex: "#f59e0b", name: "Orange" },
      stitchConfig: {
        style: "auto",
        angleDeg: 35,
        densityMm: 0.4,
        stitchLengthMm: 4.0,
        pullCompMm: 0,
        pushCompMm: 0,
        underlay: false,
      },
    };
    // Multi-cornered polygon > 80 mm^2 with narrow protruding arms (low avgWidth)
    const multiCornerFill: VectorObject = {
      id: "o-bg-fill",
      name: "Island Fill",
      layerId: "l-bg-fill",
      type: "polygon",
      role: "fill",
      geometry: {
        outer: [
          { x: -18, y: -4 }, { x: 18, y: -4 }, { x: 22, y: -8 }, { x: 24, y: -6 },
          { x: 18, y: 2 }, { x: 6, y: 2 }, { x: 2, y: 6 }, { x: -12, y: 5 },
          { x: -18, y: 2 },
        ],
        holes: [],
      },
      fillColor: "#f59e0b",
    };

    const design = digitizeDesign(
      [fillLayer],
      [multiCornerFill],
      { targetWidthMm: 90, defaultStyle: "auto", fullnessMm: 0 },
      "Large Fill Tatami Test"
    );
    const stitches = design.layers[0].stitches;
    const stitchCmds = stitches.filter((s) => s.type === "stitch");
    expect(stitchCmds.length).toBeGreaterThan(100);
    // Verify uniform 35 deg Tatami angle on long fill segments (dy/dx ≈ tan(35°))
    const longSegs = [];
    for (let i = 1; i < stitches.length; i++) {
      if (stitches[i].type === "stitch" && stitches[i - 1].type === "stitch") {
        const dx = stitches[i].x - stitches[i - 1].x;
        const dy = stitches[i].y - stitches[i - 1].y;
        const len = Math.hypot(dx, dy);
        if (len >= 2.5) {
          let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
          deg = ((deg % 180) + 180) % 180;
          longSegs.push(deg);
        }
      }
    }
    expect(longSegs.length).toBeGreaterThan(20);
    const aligned = longSegs.filter((d) => Math.abs(d - 35) < 3 || Math.abs(d - 215) < 3);
    expect(aligned.length / longSegs.length).toBeGreaterThan(0.9);
  });
});
