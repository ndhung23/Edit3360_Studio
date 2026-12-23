"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  MousePointer2,
  Spline,
  Pentagon,
  Minus,
  Square,
  Circle,
  Hand,
  Download,
  Trash2,
  Globe,
  Undo2,
  Redo2,
  Bot,
  History,
  SlidersHorizontal,
  Layers as LayersIcon,
  Sparkles,
  PencilRuler,
} from "lucide-react";
import { TRANSLATIONS, type Locale } from "@/lib/i18n";
import { toFriendlyErrorMessage } from "@/lib/friendlyErrors";
import { deltaE2000, hexToRgb } from "@/lib/threadCatalog";
import { auditDesignIssues, computeProductionStats } from "@/lib/server/stitchOptimizer";
import AiStudioModal, { type AiProvider, type AiTaskMode } from "@/components/AiStudioModal";
import HistoryModal from "@/components/HistoryModal";
import {
  buildVectorThumbnailDataUrl,
  clearDesignHistory,
  deleteHistoryItem,
  loadDesignHistory,
  saveDesignToHistory,
  type DesignHistoryItem,
} from "@/lib/client/historyStorage";
import type {
  ClipperBooleanOp,
  DigitizedDesign,
  DigitizingGlobalConfig,
  EditorTool,
  Layer,
  VectorObject,
  ViewMode,
} from "@/types/embroidery";
import {
  autoSplitComplexPolygon,
  booleanOp,
  inflateShape,
} from "@/lib/clipperService";
import { importSvgString } from "@/lib/client/svgImporter";
import CanvasWorkspace from "@/components/CanvasWorkspace";
import DigitizingSidebar from "@/components/DigitizingSidebar";
import LayersPanel from "@/components/LayersPanel";

const INITIAL_LAYER: Layer = {
  id: "layer-1",
  name: "Layer 1 (Blue)",
  visible: true,
  locked: false,
  order: 0,
  threadColor: { hex: "#2563eb", name: "Royal Blue" },
  stitchConfig: {
    style: "auto",
    angleDeg: 45,
    densityMm: 0.4,
    stitchLengthMm: 3.8,
    pullCompMm: 0.4,
    underlay: true,
  },
};

export default function StudioPage() {
  const [locale, setLocale] = useState<Locale>("vi");
  const t = TRANSLATIONS[locale];

  const [layers, setLayers] = useState<Layer[]>([INITIAL_LAYER]);
  const [objects, setObjects] = useState<VectorObject[]>([]);
  const [activeLayerId, setActiveLayerId] = useState<string>(INITIAL_LAYER.id);
  const [selectedObjectIds, setSelectedObjectIds] = useState<string[]>([]);

  const [tool, setTool] = useState<EditorTool>("select");
  const [viewMode, setViewMode] = useState<ViewMode>("vector");
  const [config, setConfig] = useState<DigitizingGlobalConfig>({
    targetWidthMm: 90,
    defaultStyle: "auto",
    fullnessMm: 1.0,
  });

  const [designName, setDesignName] = useState("Untitled Design");
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const [digitizedDesign, setDigitizedDesign] = useState<DigitizedDesign | null>(null);
  const [isTracing, setIsTracing] = useState(false);
  const [isDigitizing, setIsDigitizing] = useState(false);
  const [digitizeProgress, setDigitizeProgress] = useState(0);
  const [isAiOpen, setIsAiOpen] = useState(false);
  const [isAiRunning, setIsAiRunning] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [threadThicknessMm, setThreadThicknessMm] = useState(0.36);
  const [maxThreadColors, setMaxThreadColors] = useState(8);
  const lastRasterFileRef = useRef<File | null>(null);
  const [historyItems, setHistoryItems] = useState<DesignHistoryItem[]>([]);
  const [mobileTab, setMobileTab] = useState<"canvas" | "setup" | "layers">("canvas");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  useEffect(() => {
    setHistoryItems(loadDesignHistory());
  }, []);

  // Undo / Redo history & Clipboard
  interface HistorySnapshot {
    layers: Layer[];
    objects: VectorObject[];
  }
  const [historyPast, setHistoryPast] = useState<HistorySnapshot[]>([]);
  const [historyFuture, setHistoryFuture] = useState<HistorySnapshot[]>([]);
  const clipboardRef = useRef<VectorObject[]>([]);

  const pushHistory = useCallback(() => {
    setHistoryPast((prev) => [
      ...prev.slice(-49),
      {
        layers: structuredClone(layers),
        objects: structuredClone(objects),
      },
    ]);
    setHistoryFuture([]);
  }, [layers, objects]);

  const handleUndo = useCallback(() => {
    if (historyPast.length === 0) return;
    const previous = historyPast[historyPast.length - 1];
    const currentSnapshot: HistorySnapshot = {
      layers: structuredClone(layers),
      objects: structuredClone(objects),
    };
    setHistoryPast((prev) => prev.slice(0, -1));
    setHistoryFuture((prev) => [...prev, currentSnapshot]);
    setLayers(previous.layers);
    setObjects(previous.objects);
    setSelectedObjectIds((prev) =>
      prev.filter((id) => previous.objects.some((o) => o.id === id))
    );
  }, [historyPast, layers, objects]);

  const handleRedo = useCallback(() => {
    if (historyFuture.length === 0) return;
    const next = historyFuture[historyFuture.length - 1];
    const currentSnapshot: HistorySnapshot = {
      layers: structuredClone(layers),
      objects: structuredClone(objects),
    };
    setHistoryFuture((prev) => prev.slice(0, -1));
    setHistoryPast((prev) => [...prev, currentSnapshot]);
    setLayers(next.layers);
    setObjects(next.objects);
    setSelectedObjectIds((prev) =>
      prev.filter((id) => next.objects.some((o) => o.id === id))
    );
  }, [historyFuture, layers, objects]);

  const handleDuplicateObjects = useCallback(
    (sourceObjs: VectorObject[]) => {
      if (sourceObjs.length === 0) return;
      pushHistory();
      const offsetMm = 5;
      const cloned: VectorObject[] = sourceObjs.map((o, idx) => ({
        ...structuredClone(o),
        id: `obj-dup-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`,
        name: `${o.name} (Copy)`,
        geometry: {
          outer: o.geometry.outer.map((p) => ({ x: p.x + offsetMm, y: p.y + offsetMm })),
          holes: o.geometry.holes.map((h) =>
            h.map((p) => ({ x: p.x + offsetMm, y: p.y + offsetMm }))
          ),
        },
      }));
      setObjects((prev) => [...prev, ...cloned]);
      setSelectedObjectIds(cloned.map((c) => c.id));
    },
    [pushHistory]
  );

  // Global Edit & Tool Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      // Undo: Ctrl+Z
      if (mod && !e.shiftKey && key === "z") {
        e.preventDefault();
        handleUndo();
        return;
      }
      // Redo: Ctrl+Y or Ctrl+Shift+Z
      if ((mod && key === "y") || (mod && e.shiftKey && key === "z")) {
        e.preventDefault();
        handleRedo();
        return;
      }
      // Select All: Ctrl+A
      if (mod && key === "a") {
        e.preventDefault();
        const layerMap = new Map(layers.map((l) => [l.id, l]));
        const selectableIds = objects
          .filter((o) => {
            const l = layerMap.get(o.layerId);
            return !l || (l.visible && !l.locked);
          })
          .map((o) => o.id);
        setSelectedObjectIds(selectableIds);
        return;
      }
      // Copy: Ctrl+C
      if (mod && key === "c") {
        if (selectedObjectIds.length > 0) {
          e.preventDefault();
          clipboardRef.current = structuredClone(
            objects.filter((o) => selectedObjectIds.includes(o.id))
          );
        }
        return;
      }
      // Paste: Ctrl+V
      if (mod && key === "v") {
        if (clipboardRef.current.length > 0) {
          e.preventDefault();
          handleDuplicateObjects(clipboardRef.current);
        }
        return;
      }
      // Duplicate: Ctrl+D
      if (mod && key === "d") {
        if (selectedObjectIds.length > 0) {
          e.preventDefault();
          handleDuplicateObjects(
            objects.filter((o) => selectedObjectIds.includes(o.id))
          );
        }
        return;
      }

      // Arrow keys: Nudge selected objects (0.5mm, Shift = 2mm)
      if (
        !mod &&
        !e.altKey &&
        selectedObjectIds.length > 0 &&
        (e.key === "ArrowUp" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowLeft" ||
          e.key === "ArrowRight")
      ) {
        e.preventDefault();
        if (!e.repeat) {
          pushHistory();
        }
        const step = e.shiftKey ? 2 : 0.5;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        setObjects((prev) =>
          prev.map((o) =>
            selectedObjectIds.includes(o.id)
              ? {
                  ...o,
                  geometry: {
                    outer: o.geometry.outer.map((p) => ({ x: p.x + dx, y: p.y + dy })),
                    holes: o.geometry.holes.map((h) =>
                      h.map((p) => ({ x: p.x + dx, y: p.y + dy }))
                    ),
                  },
                }
              : o
          )
        );
        return;
      }

      // Single-key tool shortcuts (when no modifier key is held)
      if (!mod && !e.altKey && !e.shiftKey) {
        const toolMap: Record<string, EditorTool> = {
          v: "select",
          a: "node_edit",
          n: "node_edit",
          p: "draw_polygon",
          l: "draw_polyline",
          r: "draw_rect",
          e: "draw_ellipse",
          o: "draw_ellipse",
          h: "pan",
        };
        const mapped = toolMap[key];
        if (mapped) {
          e.preventDefault();
          setTool(mapped);
          if (viewMode !== "vector") setViewMode("vector");
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    handleDuplicateObjects,
    pushHistory,
    layers,
    objects,
    selectedObjectIds,
    viewMode,
  ]);

  const handleImportFile = async (file: File) => {
    setStatusMessage(null);
    const baseName = file.name.replace(/\.[^.]+$/, "");
    setDesignName(baseName);

    if (file.name.toLowerCase().endsWith(".emb")) {
      setIsTracing(true);
      try {
        const form = new FormData();
        form.append("file", file);

        const res = await fetch("/api/import/emb", {
          method: "POST",
          body: form,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "EMB import failed");

        if (data.previewDataUrl) {
          setPreviewImageUrl(data.previewDataUrl);
        }
        if (Array.isArray(data.layers) && data.layers.length > 0) {
          setLayers(data.layers);
          setObjects(data.objects ?? []);
          setActiveLayerId(data.layers[0].id);
          setSelectedObjectIds([]);
          setDigitizedDesign(data.digitizedDesign ?? null);
          setViewMode(data.digitizedDesign ? "3d_trueview" : "vector");
          setStatusMessage(
            `EMB (${data.mode}): ${data.digitizedDesign?.totalStitches?.toLocaleString() ?? 0} stitches • ${data.layers.length} layers`
          );
        } else {
          setViewMode(data.previewDataUrl ? "original" : "vector");
          setStatusMessage(data.message || "EMB OLE2 inspected.");
        }
      } catch (err) {
        setStatusMessage(toFriendlyErrorMessage(err, "import_emb", locale));
      } finally {
        setIsTracing(false);
      }
      return;
    }

    if (file.name.toLowerCase().endsWith(".dst")) {
      setIsTracing(true);
      try {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch("/api/import/dst", { method: "POST", body: form });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "DST import failed");

        setLayers(data.layers ?? []);
        setObjects(data.objects ?? []);
        setActiveLayerId(data.layers?.[0]?.id ?? "");
        setSelectedObjectIds([]);
        setDigitizedDesign(data.digitizedDesign ?? null);
        setViewMode(data.digitizedDesign ? "3d_trueview" : "vector");
        setStatusMessage(
          `DST: ${data.digitizedDesign?.totalStitches?.toLocaleString() ?? 0} stitches • ${data.layers?.length ?? 0} colors`
        );
      } catch (err) {
        setStatusMessage(toFriendlyErrorMessage(err, "import_emb", locale));
      } finally {
        setIsTracing(false);
      }
      return;
    }

    if (file.name.toLowerCase().endsWith(".svg") || file.type === "image/svg+xml") {
      try {
        const text = await file.text();
        const { layers: newLayers, objects: newObjs } = importSvgString(
          text,
          config.targetWidthMm
        );
        if (newLayers.length > 0) {
          setLayers(newLayers);
          setObjects(newObjs);
          setActiveLayerId(newLayers[0].id);
          setSelectedObjectIds([]);
          setDigitizedDesign(null);
          setViewMode("vector");
          setStatusMessage(t.status.importedSvg(newObjs.length, newLayers.length));
        }
      } catch (err) {
        setStatusMessage(toFriendlyErrorMessage(err, "import_svg", locale));
      }
      return;
    }

    // Raster import (PNG/JPG/WebP) via Node.js sharp + K-Means + Clipper2
    lastRasterFileRef.current = file;
    setIsTracing(true);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("targetWidthMm", String(config.targetWidthMm));
      form.append("maxColors", String(maxThreadColors));
      form.append("ignoreWhiteBg", "true");
      // The supplied DST gold reference treats the large enclosed white face
      // as fabric, not thread. Keep small white details, but omit only the
      // dominant enclosed white region identified by the raster tracer.
      form.append("omitLargeEnclosedWhite", "false");

      const res = await fetch("/api/import/raster", {
        method: "POST",
        body: form,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Raster trace failed");

      setLayers(data.layers);
      setObjects(data.objects);
      if (data.layers.length > 0) {
        setActiveLayerId(data.layers[0].id);
      }
      setPreviewImageUrl(data.previewDataUrl);
      setSelectedObjectIds([]);
      setDigitizedDesign(null);
      setViewMode("vector");
      setStatusMessage(
        t.status.tracedRaster(file.name, data.objects.length, data.layers.length)
      );
    } catch (err) {
      setStatusMessage(toFriendlyErrorMessage(err, "import_raster", locale));
    } finally {
      setIsTracing(false);
    }
  };

  const handleDigitize = async () => {
    if (objects.length === 0) return;
    setIsDigitizing(true);
    setDigitizeProgress(0);
    setStatusMessage(null);
    try {
      const data = await new Promise<DigitizedDesign>((resolve, reject) => {
        const worker = new Worker(new URL("../workers/digitize.worker.ts", import.meta.url));
        worker.onmessage = (event: MessageEvent) => {
          const message = event.data;
          if (message.type === "progress") {
            setDigitizeProgress(message.progress);
          } else if (message.type === "done") {
            setDigitizeProgress(100);
            worker.terminate();
            resolve(message.design as DigitizedDesign);
          } else if (message.type === "error") {
            worker.terminate();
            reject(new Error(message.message));
          }
        };
        worker.onerror = (event) => {
          worker.terminate();
          reject(new Error(event.message || "Digitizing worker failed"));
        };
        worker.postMessage({
          layers,
          objects,
          config: { ...config, scaleToTarget: true },
          name: designName,
        });
      });

      setDigitizedDesign(data);
      if (viewMode === "vector" || viewMode === "original") {
        setViewMode("3d_trueview");
      }
      const thumb = buildVectorThumbnailDataUrl(layers, objects);
      setHistoryItems(
        saveDesignToHistory({
          name: designName,
          thumbnailDataUrl: thumb,
          layers,
          objects,
          config,
          totalStitches: data.totalStitches ?? 0,
          digitizedDesign: data,
        })
      );
      setStatusMessage(
        t.status.digitized(data.totalStitches, data.widthMm, data.heightMm)
      );
    } catch (err) {
      setStatusMessage(toFriendlyErrorMessage(err, "digitize", locale));
    } finally {
      window.setTimeout(() => setDigitizeProgress(0), 700);
      setIsDigitizing(false);
    }
  };

  const handleRunAi = async (
    provider: AiProvider,
    apiKey: string,
    mode: AiTaskMode
  ) => {
    setIsAiRunning(true);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/ai/process", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          apiKey,
          mode,
          layers,
          imageDataUrl: previewImageUrl,
          locale,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "AI processing failed");

      if (mode === "optimize_layers") {
        if (typeof data.recommendedFullnessMm === "number") {
          setConfig((prev) => ({
            ...prev,
            fullnessMm: data.recommendedFullnessMm,
          }));
        }
        if (Array.isArray(data.layerRecommendations)) {
          const recMap = new Map<string, Record<string, unknown>>(
            data.layerRecommendations.map((r: { layerId: string }) => [r.layerId, r])
          );
          setLayers((prev) =>
            prev.map((l) => {
              const rec = recMap.get(l.id);
              if (!rec) return l;
              return {
                ...l,
                name: typeof rec.name === "string" ? rec.name : l.name,
                stitchConfig: {
                  ...l.stitchConfig,
                  style: (rec.style as Layer["stitchConfig"]["style"]) ?? l.stitchConfig.style,
                  angleDeg: typeof rec.angleDeg === "number" ? rec.angleDeg : l.stitchConfig.angleDeg,
                  densityMm: typeof rec.densityMm === "number" ? rec.densityMm : l.stitchConfig.densityMm,
                  underlay: typeof rec.underlay === "boolean" ? rec.underlay : l.stitchConfig.underlay,
                },
              };
            })
          );
        }
        setStatusMessage(`AI (${provider}): ${data.summary || "Optimized layers!"}`);
        setIsAiOpen(false);
      } else if (mode === "trace_svg" && typeof data.svg === "string") {
        const { layers: newLayers, objects: newObjs } = importSvgString(
          data.svg,
          config.targetWidthMm
        );
        if (newLayers.length > 0) {
          setLayers(newLayers);
          setObjects(newObjs);
          setActiveLayerId(newLayers[0].id);
          setSelectedObjectIds([]);
          setDigitizedDesign(null);
          setViewMode("vector");
        }
        setStatusMessage(
          `AI SVG (${provider}): ${newObjs.length} objects • ${data.summary || ""}`
        );
        setIsAiOpen(false);
      }
    } catch (err) {
      setStatusMessage(toFriendlyErrorMessage(err, "ai", locale));
    } finally {
      setIsAiRunning(false);
    }
  };

  const handleExport = async (format: "dst" | "pes" | "emb") => {
    if (!digitizedDesign) {
      setStatusMessage(t.digitizeFirstWarning);
      return;
    }
    try {
      const res = await fetch(`/api/export/${format}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(digitizedDesign),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Export .${format.toUpperCase()} failed`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${designName.replace(/[^a-zA-Z0-9_-]/g, "_")}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setStatusMessage(toFriendlyErrorMessage(err, "export", locale));
    }
  };

  const handleClipperBoolean = (op: ClipperBooleanOp) => {
    const selectedPolys = objects.filter(
      (o) => selectedObjectIds.includes(o.id) && o.type === "polygon"
    );
    if (selectedPolys.length < 2) return;
    pushHistory();

    const [first, ...rest] = selectedPolys;
    const resultShapes = booleanOp(
      op,
      [first.geometry],
      rest.map((r) => r.geometry)
    );

    const remaining = objects.filter((o) => !selectedObjectIds.includes(o.id));
    const created: VectorObject[] = resultShapes.map((geom, idx) => ({
      id: `obj-bool-${Date.now()}-${idx}`,
      name: `${op.toUpperCase()} ${idx + 1}`,
      layerId: first.layerId,
      type: "polygon",
      geometry: geom,
      fillColor: first.fillColor,
    }));

    setObjects([...remaining, ...created]);
    setSelectedObjectIds(created.map((c) => c.id));
  };

  const handleClipperOffset = (deltaMm: number) => {
    pushHistory();
    const nextObjects: VectorObject[] = [];
    const nextSelected: string[] = [];

    for (const obj of objects) {
      if (!selectedObjectIds.includes(obj.id) || obj.type !== "polygon") {
        nextObjects.push(obj);
        continue;
      }
      const offsetShapes = inflateShape(obj.geometry, deltaMm);
      offsetShapes.forEach((geom, idx) => {
        const newId = idx === 0 ? obj.id : `obj-off-${Date.now()}-${idx}`;
        nextObjects.push({ ...obj, id: newId, geometry: geom });
        nextSelected.push(newId);
      });
    }

    setObjects(nextObjects);
    setSelectedObjectIds(nextSelected);
  };

  const handleAutoSplitBlocks = () => {
    const nextObjects: VectorObject[] = [];
    const nextSelected: string[] = [];

    for (const obj of objects) {
      if (!selectedObjectIds.includes(obj.id) || obj.type !== "polygon") {
        nextObjects.push(obj);
        continue;
      }
      const blocks = autoSplitComplexPolygon(obj.geometry);
      blocks.forEach((geom, idx) => {
        const newId = idx === 0 ? obj.id : `obj-split-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 5)}`;
        nextObjects.push({
          ...obj,
          id: newId,
          name: `${obj.name} #${idx + 1}`,
          geometry: geom,
        });
        nextSelected.push(newId);
      });
    }

    setObjects(nextObjects);
    setSelectedObjectIds(nextSelected);
  };

  const handleAddLayer = () => {
    pushHistory();
    const idx = layers.length + 1;
    const newLayer: Layer = {
      id: `layer-${idx}-${Date.now()}`,
      name: `Layer ${idx}`,
      visible: true,
      locked: false,
      order: layers.length,
      threadColor: { hex: "#dc2626", name: "Red" },
      stitchConfig: {
        style: "auto",
        angleDeg: 45,
        densityMm: 0.4,
        stitchLengthMm: 3.8,
        pullCompMm: 0.4,
        underlay: true,
      },
    };
    setLayers((prev) => [...prev, newLayer]);
    setActiveLayerId(newLayer.id);
  };

  const handleMoveLayer = (layerId: string, dir: -1 | 1) => {
    const sorted = [...layers].sort((a, b) => a.order - b.order);
    const idx = sorted.findIndex((l) => l.id === layerId);
    const targetIdx = idx + dir;
    if (idx < 0 || targetIdx < 0 || targetIdx >= sorted.length) return;
    pushHistory();
    [sorted[idx], sorted[targetIdx]] = [sorted[targetIdx], sorted[idx]];
    setLayers(sorted.map((l, i) => ({ ...l, order: i })));
  };

  const handleDeleteLayer = (layerId: string) => {
    if (layers.length <= 1) return;
    pushHistory();
    const nextLayers = layers.filter((l) => l.id !== layerId);
    setLayers(nextLayers);
    setObjects((prev) => prev.filter((o) => o.layerId !== layerId));
    if (activeLayerId === layerId) {
      setActiveLayerId(nextLayers[0].id);
    }
  };

  const tools: { id: EditorTool; label: string; shortcut: string; icon: React.ReactNode }[] = [
    { id: "select", label: t.tools.select, shortcut: "V", icon: <MousePointer2 className="w-4 h-4" /> },
    { id: "node_edit", label: t.tools.node_edit, shortcut: "A", icon: <Spline className="w-4 h-4" /> },
    { id: "draw_polygon", label: t.tools.draw_polygon, shortcut: "P", icon: <Pentagon className="w-4 h-4" /> },
    { id: "draw_polyline", label: t.tools.draw_polyline, shortcut: "L", icon: <Minus className="w-4 h-4" /> },
    { id: "draw_rect", label: t.tools.draw_rect, shortcut: "R", icon: <Square className="w-4 h-4" /> },
    { id: "draw_ellipse", label: t.tools.draw_ellipse, shortcut: "E", icon: <Circle className="w-4 h-4" /> },
    { id: "pan", label: t.tools.pan, shortcut: "H", icon: <Hand className="w-4 h-4" /> },
  ];

  return (
    <div className="h-dvh w-screen flex flex-col bg-slate-50 overflow-hidden">
      {/* Top Studio Header */}
      <header className="h-14 bg-white border-b border-slate-200 px-2.5 md:px-4 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 md:gap-3 min-w-0">
          <img
            src="/logo.png"
            alt="Edit3360 Studio"
            className="w-8 h-8 md:w-9 md:h-9 rounded-lg object-contain border border-slate-200 bg-white shadow-sm shrink-0"
          />
          <div className="min-w-0">
            <h1 className="text-xs md:text-sm font-bold text-slate-900 leading-tight tracking-tight truncate">
              Edit3360 Studio
            </h1>
            <p className="hidden lg:block text-[11px] text-slate-500">
              {t.brandSubtitle}
            </p>
          </div>
          <span className="hidden sm:inline text-slate-300 mx-1">|</span>
          <input
            type="text"
            value={designName}
            placeholder={t.untitledDesign}
            onChange={(e) => setDesignName(e.target.value)}
            className="hidden sm:block w-32 md:w-44 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/70 focus:bg-white px-2.5 py-1 rounded-md border border-transparent focus:border-blue-500 outline-none truncate"
          />
        </div>

        {/* Desktop View Mode Switcher */}
        <div className="hidden md:flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200">
          {(
            [
              { id: "vector", label: t.viewModes.vector },
              { id: "2d_stitch", label: t.viewModes["2d_stitch"] },
              { id: "3d_trueview", label: t.viewModes["3d_trueview"] },
              { id: "original", label: t.viewModes.original },
            ] as { id: ViewMode; label: string }[]
          ).map((vm) => (
            <button
              key={vm.id}
              onClick={() => setViewMode(vm.id)}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                viewMode === vm.id
                  ? "bg-white text-slate-900 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {vm.label}
            </button>
          ))}
        </div>

        {/* Language Switcher, History, AI Studio & Export Controls */}
        <div className="flex items-center gap-1 md:gap-2 shrink-0">
          <button
            onClick={() => setIsHistoryOpen(true)}
            title={t.history.buttonLabel}
            className="px-2 md:px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <History className="w-3.5 h-3.5 text-blue-600" />
            <span className="hidden sm:inline">{t.history.buttonLabel}</span>
            {historyItems.length > 0 && (
              <span className="text-[10px] bg-slate-200 text-slate-700 px-1 rounded-full">
                {historyItems.length}
              </span>
            )}
          </button>

          <button
            onClick={() => setIsAiOpen(true)}
            title={t.ai.buttonLabel}
            className="px-2 md:px-2.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white text-xs font-semibold flex items-center gap-1 shadow-xs cursor-pointer"
          >
            <Bot className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t.ai.buttonLabel}</span>
          </button>

          <button
            onClick={() => setLocale((l) => (l === "vi" ? "en" : "vi"))}
            title="Switch Language (VI / EN)"
            className="px-2 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-100 text-slate-700 text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-blue-600" />
            <span>{locale === "vi" ? "VI" : "EN"}</span>
          </button>

          {digitizedDesign && (() => {
            const pStats = computeProductionStats(digitizedDesign);
            return (
              <span className="hidden lg:inline text-xs bg-emerald-50 border border-emerald-200 text-emerald-700 px-2.5 py-1 rounded-full font-medium">
                {digitizedDesign.totalStitches.toLocaleString()} {t.stitchesBadge} · ~{pStats.estMinutes}p · {pStats.threadMeters}m
              </span>
            );
          })()}
          <button
            disabled={!digitizedDesign}
            onClick={() => handleExport("dst")}
            className="px-2 md:px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white text-[11px] md:text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3 h-3 md:w-3.5 md:h-3.5" /> .DST
          </button>
          <button
            disabled={!digitizedDesign}
            onClick={() => handleExport("pes")}
            className="px-2 md:px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-[11px] md:text-xs font-semibold flex items-center gap-1 cursor-pointer"
          >
            <Download className="w-3 h-3 md:w-3.5 md:h-3.5" /> .PES
          </button>
          <button
            title={t.embPhase2Tooltip}
            onClick={() => handleExport("emb")}
            className="hidden sm:inline-flex px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-500 hover:bg-slate-100 text-xs font-medium cursor-pointer"
          >
            .EMB
          </button>
        </div>
      </header>

      {/* Mobile View Mode Strip */}
      <div className="md:hidden bg-white border-b border-slate-200 px-2 py-1.5 flex items-center gap-1 overflow-x-auto shrink-0">
        {(
          [
            { id: "vector", label: t.viewModes.vector },
            { id: "2d_stitch", label: t.viewModes["2d_stitch"] },
            { id: "3d_trueview", label: t.viewModes["3d_trueview"] },
            { id: "original", label: t.viewModes.original },
          ] as { id: ViewMode; label: string }[]
        ).map((vm) => (
          <button
            key={vm.id}
            onClick={() => {
              setViewMode(vm.id);
              setMobileTab("canvas");
            }}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium whitespace-nowrap shrink-0 ${
              viewMode === vm.id
                ? "bg-blue-600 text-white"
                : "bg-slate-100 text-slate-600"
            }`}
          >
            {vm.label}
          </button>
        ))}
      </div>

      {/* Status Toast */}
      {statusMessage && (
        <div className="bg-slate-800 text-white text-xs px-4 py-1.5 flex items-center justify-between shrink-0">
          <span className="truncate">{statusMessage}</span>
          <button
            onClick={() => setStatusMessage(null)}
            className="text-slate-400 hover:text-white ml-4 shrink-0"
          >
            ✕
          </button>
        </div>
      )}

      {/* Main Studio Body */}
      <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
        {/* Left Digitizing Config Sidebar */}
        <div
          className={`${
            mobileTab === "setup" ? "flex-1 flex overflow-hidden" : "hidden"
          } md:flex md:flex-none md:h-full`}
        >
          <DigitizingSidebar
            locale={locale}
            config={config}
            isTracing={isTracing}
            isDigitizing={isDigitizing}
            digitizeProgress={digitizeProgress}
            selectedCount={selectedObjectIds.length}
            objectCount={objects.length}
            onConfigChange={setConfig}
            maxThreadColors={maxThreadColors}
            onMaxThreadColorsChange={setMaxThreadColors}
            onRedetectColors={() => {
              if (lastRasterFileRef.current) void handleImportFile(lastRasterFileRef.current);
            }}
            onImportFile={handleImportFile}
            onDigitize={() => {
              handleDigitize();
              setMobileTab("canvas");
            }}
            onClipperBoolean={handleClipperBoolean}
            onClipperOffset={handleClipperOffset}
            onAutoSplitBlocks={handleAutoSplitBlocks}
          />
        </div>

        {/* Drawing Tool Rail (Horizontal on mobile Canvas, Vertical on desktop) */}
        <div
          className={`${
            mobileTab === "canvas" ? "flex" : "hidden"
          } md:flex flex-row md:flex-col items-center justify-start px-2 py-1.5 md:py-3 gap-1 md:gap-1.5 bg-white border-b md:border-b-0 md:border-r border-slate-200 overflow-x-auto md:w-12 shrink-0`}
        >
          {tools.map((tItem) => (
            <button
              key={tItem.id}
              title={`${tItem.label} (${tItem.shortcut})`}
              onClick={() => {
                setTool(tItem.id);
                if (viewMode !== "vector") setViewMode("vector");
              }}
              className={`w-8 h-8 md:w-9 md:h-9 rounded-lg flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                tool === tItem.id
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {tItem.icon}
            </button>
          ))}
          <div className="w-px h-5 md:w-6 md:h-px bg-slate-200 mx-0.5 md:my-1 shrink-0" />
          <button
            title="Undo (Ctrl+Z)"
            disabled={historyPast.length === 0}
            onClick={handleUndo}
            className="w-8 h-8 md:w-9 md:h-9 rounded-lg flex items-center justify-center shrink-0 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            title="Redo (Ctrl+Y)"
            disabled={historyFuture.length === 0}
            onClick={handleRedo}
            className="w-8 h-8 md:w-9 md:h-9 rounded-lg flex items-center justify-center shrink-0 text-slate-600 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
          >
            <Redo2 className="w-4 h-4" />
          </button>
          <button
            title={t.tools.deleteSelected}
            disabled={selectedObjectIds.length === 0}
            onClick={() => {
              pushHistory();
              setObjects((prev) =>
                prev.filter((o) => !selectedObjectIds.includes(o.id))
              );
              setSelectedObjectIds([]);
            }}
            className="w-8 h-8 md:w-9 md:h-9 rounded-lg flex items-center justify-center shrink-0 text-slate-500 hover:text-red-600 hover:bg-red-50 disabled:opacity-30 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>

        {/* Center Interactive Canvas */}
        <div
          className={`${
            mobileTab === "canvas" ? "flex-1 flex overflow-hidden" : "hidden"
          } md:flex md:flex-1 md:h-full`}
        >
          <CanvasWorkspace
            locale={locale}
            layers={layers}
            objects={objects}
            selectedObjectIds={selectedObjectIds}
            activeLayerId={activeLayerId}
            tool={tool}
            viewMode={viewMode}
            targetWidthMm={config.targetWidthMm}
            targetHeightMm={config.targetHeightMm}
            threadThicknessMm={threadThicknessMm}
            digitizedDesign={digitizedDesign}
            previewImageUrl={previewImageUrl}
            onSelectObjects={setSelectedObjectIds}
            onInteractionStart={pushHistory}
            onUpdateObject={(updated) =>
              setObjects((prev) =>
                prev.map((o) => (o.id === updated.id ? updated : o))
              )
            }
            onAddObject={(newObj) => {
              pushHistory();
              setObjects((prev) => [...prev, newObj]);
              setSelectedObjectIds([newObj.id]);
            }}
            onDeleteSelected={() => {
              pushHistory();
              setObjects((prev) =>
                prev.filter((o) => !selectedObjectIds.includes(o.id))
              );
              setSelectedObjectIds([]);
            }}
          />
        </div>

        {/* Right Layers & Thread Color Panel */}
        <div
          className={`${
            mobileTab === "layers" ? "flex-1 flex overflow-hidden" : "hidden"
          } md:flex md:flex-none md:h-full`}
        >
          <LayersPanel
            locale={locale}
            layers={layers}
            objects={objects}
            selectedObjectIds={selectedObjectIds}
            activeLayerId={activeLayerId}
            threadThicknessMm={threadThicknessMm}
            onThreadThicknessChange={setThreadThicknessMm}
            onApplyBlockColor={(layerId, hex) => {
              setLayers((prev) =>
                prev.map((l) =>
                  l.id === layerId
                    ? { ...l, threadColor: { ...l.threadColor, hex, name: hex } }
                    : l
                )
              );
              setObjects((prev) =>
                prev.map((o) => (o.layerId === layerId ? { ...o, fillColor: hex } : o))
              );
              setDigitizedDesign((prev) =>
                prev
                  ? {
                      ...prev,
                      layers: prev.layers.map((dl) =>
                        dl.layerId === layerId ? { ...dl, colorHex: hex } : dl
                      ),
                    }
                  : prev
              );
            }}
            onSelectLayer={setActiveLayerId}
            onAddLayer={handleAddLayer}
            onUpdateLayer={(updated) => {
              setLayers((prev) =>
                prev.map((l) => (l.id === updated.id ? updated : l))
              );
              setObjects((prev) =>
                prev.map((o) =>
                  o.layerId === updated.id
                    ? { ...o, fillColor: updated.threadColor.hex }
                    : o
                )
              );
            }}
            onMoveLayer={handleMoveLayer}
            onDeleteLayer={handleDeleteLayer}
            onUpdateObject={(updated) =>
              setObjects((prev) =>
                prev.map((o) => (o.id === updated.id ? updated : o))
              )
            }
            onUpdateObjects={setObjects}
            onSelectObjects={setSelectedObjectIds}
            onDigitize={handleDigitize}
            sequenceMode={config.sequenceMode ?? "closest_join"}
            onSequenceModeChange={(mode) =>
              setConfig((prev) => ({ ...prev, sequenceMode: mode }))
            }
            onOptimiseDesign={() => {
              setConfig((prev) => ({
                ...prev,
                sequenceMode: "closest_join",
                tieIn: true,
                tieOff: true,
              }));
              handleDigitize();
            }}
            onMergeSimilarLayers={() => {
              if (layers.length < 2) return;
              pushHistory();
              const sorted = [...layers].sort((a, b) => a.order - b.order);
              const kept: Layer[] = [];
              const remap = new Map<string, Layer>();
              for (const l of sorted) {
                const rgb = hexToRgb(l.threadColor.hex);
                const match = kept.find((k) => deltaE2000(rgb, hexToRgb(k.threadColor.hex)) < 6.0);
                if (match) {
                  remap.set(l.id, match);
                } else {
                  kept.push(l);
                  remap.set(l.id, l);
                }
              }
              if (kept.length === sorted.length) {
                setStatusMessage(locale === "vi" ? "Không có màu nào trùng nhau (ΔE < 6)." : "No similar colors found (ΔE < 6).");
                return;
              }
              setLayers(kept.map((l, idx) => ({ ...l, order: idx })));
              setObjects((prev) =>
                prev.map((o) => {
                  const target = remap.get(o.layerId);
                  return target ? { ...o, layerId: target.id, fillColor: target.threadColor.hex } : o;
                })
              );
              setActiveLayerId(kept[0].id);
              setStatusMessage(
                locale === "vi"
                  ? `Đã gộp từ ${sorted.length} xuống ${kept.length} màu chỉ (ΔE < 6).`
                  : `Merged ${sorted.length} layers down to ${kept.length} (ΔE < 6).`
              );
            }}
            issues={digitizedDesign ? auditDesignIssues(digitizedDesign) : []}
            onExtractHole={(objectId, holeIndex) => {
              const target = objects.find((o) => o.id === objectId);
              if (!target) return;
              const holePts = target.geometry.holes[holeIndex];
              if (!holePts || holePts.length < 3) return;
              const nextHoles = target.geometry.holes.filter((_, i) => i !== holeIndex);
              const extracted: VectorObject = {
                id: `obj-hole-${Date.now()}`,
                name: `${target.name} Hole ${holeIndex + 1}`,
                layerId: target.layerId,
                type: "polygon",
                geometry: { outer: [...holePts].reverse(), holes: [] },
                fillColor: target.fillColor,
              };
              setObjects((prev) => [
                ...prev.map((o) =>
                  o.id === objectId
                    ? { ...o, geometry: { ...o.geometry, holes: nextHoles } }
                    : o
                ),
                extracted,
              ]);
              setSelectedObjectIds([extracted.id]);
            }}
          />
        </div>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav className="md:hidden h-14 bg-white border-t border-slate-200 grid grid-cols-4 shrink-0">
        <button
          onClick={() => setMobileTab("canvas")}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            mobileTab === "canvas" ? "text-blue-600" : "text-slate-500"
          }`}
        >
          <PencilRuler className="w-4 h-4" />
          <span>{t.mobileTabs.canvas}</span>
        </button>
        <button
          onClick={() => setMobileTab("setup")}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            mobileTab === "setup" ? "text-blue-600" : "text-slate-500"
          }`}
        >
          <SlidersHorizontal className="w-4 h-4" />
          <span>{t.mobileTabs.importConfig}</span>
        </button>
        <button
          onClick={() => setMobileTab("layers")}
          className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
            mobileTab === "layers" ? "text-blue-600" : "text-slate-500"
          }`}
        >
          <LayersIcon className="w-4 h-4" />
          <span>{t.mobileTabs.layers}</span>
        </button>
        <button
          disabled={objects.length === 0 || isDigitizing}
          onClick={() => {
            handleDigitize();
            setMobileTab("canvas");
          }}
          className="flex flex-col items-center justify-center gap-0.5 text-[11px] font-semibold text-white bg-blue-600 disabled:bg-slate-300"
        >
          <Sparkles className="w-4 h-4" />
          <span>{t.mobileTabs.digitize}</span>
        </button>
      </nav>
      <AiStudioModal
        open={isAiOpen}
        locale={locale}
        hasImage={Boolean(previewImageUrl)}
        hasLayers={layers.length > 0}
        isRunning={isAiRunning}
        onClose={() => setIsAiOpen(false)}
        onRunAi={handleRunAi}
      />

      <HistoryModal
        open={isHistoryOpen}
        locale={locale}
        items={historyItems}
        canSaveCurrent={objects.length > 0}
        onClose={() => setIsHistoryOpen(false)}
        onSaveCurrent={() => {
          const thumb = buildVectorThumbnailDataUrl(layers, objects);
          setHistoryItems(
            saveDesignToHistory({
              name: designName,
              thumbnailDataUrl: thumb,
              layers,
              objects,
              config,
              totalStitches: digitizedDesign?.totalStitches ?? 0,
              digitizedDesign,
            })
          );
          setStatusMessage(t.history.savedToast);
        }}
        onLoadItem={(item) => {
          setDesignName(item.name);
          setLayers(item.layers);
          setObjects(item.objects);
          setConfig(item.config);
          if (item.layers.length > 0) {
            setActiveLayerId(item.layers[0].id);
          }
          setSelectedObjectIds([]);
          setDigitizedDesign(item.digitizedDesign ?? null);
          setViewMode(item.digitizedDesign ? "3d_trueview" : "vector");
          setIsHistoryOpen(false);
          setStatusMessage(t.history.loadedToast(item.name));
        }}
        onDeleteItem={(id) => setHistoryItems(deleteHistoryItem(id))}
        onClearAll={() => setHistoryItems(clearDesignHistory())}
      />
    </div>
  );
}
