"use client";

import React, { useEffect, useState } from "react";
import {
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
  ChevronDown,
  ChevronRight,
  Sparkles,
  AlertTriangle,
  Copy,
  Wand2,
} from "lucide-react";
import type {
  Layer,
  ObjectRole,
  SequenceMode,
  StitchIssue,
  StitchStyle,
  VectorObject,
} from "@/types/embroidery";
import { matchThreadSpools } from "@/lib/threadCatalog";

import { TRANSLATIONS, type Locale } from "@/lib/i18n";

interface LayersPanelProps {
  locale: Locale;
  layers: Layer[];
  objects: VectorObject[];
  selectedObjectIds: string[];
  activeLayerId: string;
  threadThicknessMm: number;
  onThreadThicknessChange: (mm: number) => void;
  onApplyBlockColor: (layerId: string, hex: string) => void;
  onSelectLayer: (layerId: string) => void;
  onAddLayer: () => void;
  onUpdateLayer: (layer: Layer) => void;
  onMoveLayer: (layerId: string, dir: -1 | 1) => void;
  onDeleteLayer: (layerId: string) => void;
  onUpdateObject: (obj: VectorObject) => void;
  onUpdateObjects?: (updater: (prev: VectorObject[]) => VectorObject[]) => void;
  onSelectObjects?: (ids: string[]) => void;
  onExtractHole: (objectId: string, holeIndex: number) => void;
  onDigitize?: () => void;
  sequenceMode?: SequenceMode;
  onSequenceModeChange?: (mode: SequenceMode) => void;
  onOptimiseDesign?: () => void;
  onMergeSimilarLayers?: () => void;
  issues?: StitchIssue[];
}

const PRESET_THREAD_COLORS = [
  "#000000",
  "#ffffff",
  "#dc2626",
  "#ea580c",
  "#eab308",
  "#16a34a",
  "#2563eb",
  "#9333ea",
  "#92400e",
  "#ec4899",
];

export default function LayersPanel({
  locale,
  layers,
  objects,
  selectedObjectIds,
  activeLayerId,
  threadThicknessMm,
  onThreadThicknessChange,
  onApplyBlockColor,
  onSelectLayer,
  onAddLayer,
  onUpdateLayer,
  onMoveLayer,
  onDeleteLayer,
  onUpdateObject,
  onUpdateObjects,
  onSelectObjects,
  onExtractHole,
  onDigitize,
  sequenceMode = "closest_join",
  onSequenceModeChange,
  onOptimiseDesign,
  onMergeSimilarLayers,
  issues = [],
}: LayersPanelProps) {
  const sortedLayers = [...layers].sort((a, b) => a.order - b.order);
  const [draftColors, setDraftColors] = useState<Record<string, string>>({});
  const [showColorBlocks, setShowColorBlocks] = useState(true);
  const [showThreadsToBuy, setShowThreadsToBuy] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [copiedThreads, setCopiedThreads] = useState(false);
  const [expandedLayerIds, setExpandedLayerIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setDraftColors((prev) => {
      const next: Record<string, string> = {};
      for (const l of layers) {
        next[l.id] = prev[l.id] ?? l.threadColor.hex;
      }
      return next;
    });
  }, [layers]);

  const normalizeHex = (val: string, fallback: string) => {
    const trimmed = val.trim();
    const withHash = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
    return /^#[0-9a-fA-F]{6}$/.test(withHash) ? withHash.toLowerCase() : fallback;
  };
  const activeLayer = layers.find((l) => l.id === activeLayerId);
  const selectedObjs = objects.filter((o) => selectedObjectIds.includes(o.id));
  const selectedObj = selectedObjs.length === 1 ? selectedObjs[0] : undefined;
  const primarySelectedObj = selectedObjs[0];
  const primaryObjLayer = primarySelectedObj
    ? layers.find((l) => l.id === primarySelectedObj.layerId)
    : activeLayer;

  const updateSelectedObjs = (
    updater: (obj: VectorObject) => VectorObject
  ) => {
    if (selectedObjs.length === 0) return;
    if (onUpdateObjects) {
      const idSet = new Set(selectedObjectIds);
      onUpdateObjects((prev) => prev.map((o) => (idSet.has(o.id) ? updater(o) : o)));
    } else if (selectedObj) {
      onUpdateObject(updater(selectedObj));
    }
  };
  const t = TRANSLATIONS[locale].layers;

  return (
    <aside className="w-full md:w-76 bg-white md:border-l border-slate-200 flex flex-col h-full overflow-hidden shrink-0">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-1">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700 truncate">
          {t.title}
        </h2>
        <div className="flex items-center gap-1 shrink-0">
          {onMergeSimilarLayers && layers.length > 1 && (
            <button
              title={locale === "vi" ? "Gộp các màu chỉ gần giống nhau (ΔE < 6)" : "Merge similar colors (ΔE < 6)"}
              onClick={onMergeSimilarLayers}
              className="text-[11px] px-1.5 py-1 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-50 font-medium"
            >
              ΔE Merge
            </button>
          )}
          <button
            onClick={onAddLayer}
            className="text-xs px-2 py-1 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 font-medium flex items-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" /> {t.add}
          </button>
        </div>
      </div>

      {/* Auto-Sequence, Optimise & Issues Bar */}
      {(onOptimiseDesign || onSequenceModeChange || issues.length > 0) && (
        <div className="px-4 py-2 border-b border-slate-200 bg-amber-50/40 space-y-1.5">
          <div className="flex items-center gap-1.5">
            {onSequenceModeChange && (
              <select
                value={sequenceMode}
                onChange={(e) => onSequenceModeChange(e.target.value as SequenceMode)}
                className="flex-1 px-2 py-1 rounded border border-slate-200 bg-white text-[11px] text-slate-700"
                title={locale === "vi" ? "Thứ tự chạy kim" : "Auto-Sequence mode"}
              >
                <option value="closest_join">{locale === "vi" ? "Thứ tự: Gần nhất" : "Seq: Closest Join"}</option>
                <option value="inside_out">{locale === "vi" ? "Thứ tự: Trong → Ngoài" : "Seq: Inside → Out"}</option>
                <option value="by_color">{locale === "vi" ? "Thứ tự: Theo màu" : "Seq: By Color"}</option>
              </select>
            )}
            {onOptimiseDesign && (
              <button
                onClick={onOptimiseDesign}
                className="px-2 py-1 rounded bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-semibold flex items-center gap-1 shrink-0"
              >
                <Wand2 className="w-3 h-3" />
                {locale === "vi" ? "Tối ưu" : "Optimise"}
              </button>
            )}
          </div>

          <div className="flex items-center justify-between text-[11px]">
            <button
              type="button"
              onClick={() => setShowThreadsToBuy((v) => !v)}
              className="text-blue-700 hover:underline font-medium"
            >
              {locale === "vi" ? `Chỉ cần mua (${sortedLayers.length})` : `Threads (${sortedLayers.length})`}
            </button>
            <button
              type="button"
              onClick={() => setShowIssues((v) => !v)}
              className={`flex items-center gap-1 font-medium ${
                issues.length > 0 ? "text-amber-700" : "text-emerald-700"
              }`}
            >
              <AlertTriangle className="w-3 h-3" />
              {issues.length > 0
                ? `${issues.length} ${locale === "vi" ? "cảnh báo" : "issues"}`
                : locale === "vi"
                  ? "0 lỗi"
                  : "0 issues"}
            </button>
          </div>

          {showThreadsToBuy && sortedLayers.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg p-2 space-y-1 max-h-32 overflow-y-auto">
              <div className="flex items-center justify-between pb-1 border-b border-slate-100">
                <span className="text-[10px] font-semibold text-slate-600">
                  Madeira / Isacord / Brother
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const text = sortedLayers
                      .map((l, i) => {
                        const m = matchThreadSpools(l.threadColor.hex);
                        const alts = m.alternatives.map((a) => `${a.brand} ${a.code}`).join(" · ");
                        return `${i + 1}. ${m.primary.name} — ${m.primary.brand} ${m.primary.code} (${alts})`;
                      })
                      .join("\n");
                    navigator.clipboard?.writeText(text);
                    setCopiedThreads(true);
                    setTimeout(() => setCopiedThreads(false), 1500);
                  }}
                  className="text-[10px] text-blue-600 hover:underline flex items-center gap-0.5"
                >
                  <Copy className="w-2.5 h-2.5" />
                  {copiedThreads ? "Copied" : "Copy"}
                </button>
              </div>
              {sortedLayers.map((l, i) => {
                const m = matchThreadSpools(l.threadColor.hex);
                return (
                  <div key={l.id} className="flex items-center gap-1.5 text-[10px]">
                    <span
                      className="w-2.5 h-2.5 rounded-sm border border-slate-300 shrink-0"
                      style={{ backgroundColor: l.threadColor.hex }}
                    />
                    <span className="font-medium text-slate-800 truncate">
                      {i + 1}. {m.primary.name}
                    </span>
                    <span className="text-slate-500 font-mono ml-auto shrink-0">
                      {m.primary.brand} {m.primary.code}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {showIssues && (
            <div className="bg-white border border-amber-200 rounded-lg p-2 space-y-1 max-h-28 overflow-y-auto text-[10px]">
              {issues.length === 0 ? (
                <div className="text-emerald-700">
                  {locale === "vi" ? "Không phát hiện jump dài (>12mm)." : "No long jumps (>12mm) detected."}
                </div>
              ) : (
                issues.slice(0, 15).map((iss) => (
                  <div key={iss.id} className="text-amber-800 flex items-center justify-between gap-1">
                    <span className="truncate">{iss.layerName}</span>
                    <span className="font-mono shrink-0">{iss.distanceMm}mm jump</span>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}

      {/* Thread Thickness & Color Blocks */}
      <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/80 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-slate-700 shrink-0">
            Thread thickness
          </span>
          <input
            type="range"
            min={0.2}
            max={0.8}
            step={0.02}
            value={threadThicknessMm}
            onChange={(e) => onThreadThicknessChange(Number(e.target.value))}
            className="flex-1 accent-blue-600 h-1.5 cursor-pointer"
          />
          <span className="text-[10px] font-mono text-slate-500 w-11 text-right">
            {threadThicknessMm.toFixed(2)}mm
          </span>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowColorBlocks((v) => !v)}
            className="w-full flex items-center justify-between text-left"
          >
            <div>
              <div className="text-xs font-semibold text-slate-800">
                Color blocks
              </div>
              <div className="text-[10px] text-slate-500">
                Pick a color for each block.
              </div>
            </div>
            <span className="text-[10px] text-blue-600 font-medium">
              {showColorBlocks ? "Thu gọn" : "Mở"}
            </span>
          </button>

          {showColorBlocks && (
            <div className="mt-2 max-h-48 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
              {sortedLayers.map((layer, idx) => {
                const draft = draftColors[layer.id] ?? layer.threadColor.hex;
                const validPickerHex = normalizeHex(draft, layer.threadColor.hex);
                return (
                  <div key={layer.id} className="p-2 space-y-1.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-medium text-slate-700 w-14 shrink-0">
                        Block {idx + 1}
                      </span>
                      <input
                        type="color"
                        value={validPickerHex}
                        onChange={(e) =>
                          setDraftColors((prev) => ({
                            ...prev,
                            [layer.id]: e.target.value,
                          }))
                        }
                        className="w-8 h-6 rounded border border-slate-200 cursor-pointer bg-transparent p-0 shrink-0"
                      />
                      <input
                        type="text"
                        value={draft}
                        onChange={(e) =>
                          setDraftColors((prev) => ({
                            ...prev,
                            [layer.id]: e.target.value,
                          }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            const finalHex = normalizeHex(draft, layer.threadColor.hex);
                            setDraftColors((prev) => ({ ...prev, [layer.id]: finalHex }));
                            onApplyBlockColor(layer.id, finalHex);
                          }
                        }}
                        className="flex-1 min-w-0 px-2 py-1 text-[11px] font-mono border border-slate-200 rounded-md bg-slate-50 text-slate-800 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const finalHex = normalizeHex(draft, layer.threadColor.hex);
                        setDraftColors((prev) => ({ ...prev, [layer.id]: finalHex }));
                        onApplyBlockColor(layer.id, finalHex);
                      }}
                      className="px-2.5 py-0.5 text-[11px] font-medium rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-slate-700"
                    >
                      Apply
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Thread Palette Quick Swatches */}
      <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/70">
        <div className="text-[11px] font-medium text-slate-500 mb-1.5">
          {t.palette} ({layers.length}/15 {t.colors})
        </div>
        <div className="flex flex-wrap gap-1.5">
          {sortedLayers.map((l) => (
            <button
              key={l.id}
              title={l.name}
              onClick={() => onSelectLayer(l.id)}
              className={`w-6 h-6 rounded-full border-2 transition-transform ${
                l.id === activeLayerId
                  ? "border-blue-600 scale-110"
                  : "border-slate-300"
              }`}
              style={{ backgroundColor: l.threadColor.hex }}
            />
          ))}
        </div>
      </div>

      {/* Layer List */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {sortedLayers.map((layer, idx) => {
          const isActive = layer.id === activeLayerId;
          const count = objects.filter((o) => o.layerId === layer.id).length;

          return (
            <div
              key={layer.id}
              onClick={() => onSelectLayer(layer.id)}
              className={`p-2.5 rounded-xl border transition-colors cursor-pointer ${
                isActive
                  ? "border-blue-500 bg-blue-50/50"
                  : "border-slate-200 hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={layer.threadColor.hex}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) =>
                    onUpdateLayer({
                      ...layer,
                      threadColor: {
                        ...layer.threadColor,
                        hex: e.target.value,
                        name: e.target.value,
                      },
                    })
                  }
                  className="w-6 h-6 rounded cursor-pointer border-0 bg-transparent p-0 shrink-0"
                />

                <div className="flex-1 min-w-0">
                  <div className="text-xs font-semibold text-slate-800 truncate">
                    {layer.name}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {count} {t.shapes} • {layer.stitchConfig.style.toUpperCase()} •{" "}
                    {layer.stitchConfig.angleDeg}°
                  </div>
                </div>

                <div className="flex items-center gap-0.5">
                  <button
                    title={t.moveUp}
                    disabled={idx === 0}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveLayer(layer.id, -1);
                    }}
                    className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                  >
                    <ArrowUp className="w-3.5 h-3.5" />
                  </button>
                  <button
                    title={t.moveDown}
                    disabled={idx === sortedLayers.length - 1}
                    onClick={(e) => {
                      e.stopPropagation();
                      onMoveLayer(layer.id, 1);
                    }}
                    className="p-1 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                  >
                    <ArrowDown className="w-3.5 h-3.5" />
                  </button>
                  <button
                    title={layer.visible ? t.hide : t.show}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateLayer({ ...layer, visible: !layer.visible });
                    }}
                    className="p-1 text-slate-500 hover:text-slate-800"
                  >
                    {layer.visible ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5 text-slate-300" />
                    )}
                  </button>
                  <button
                    title={layer.locked ? t.unlock : t.lock}
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateLayer({ ...layer, locked: !layer.locked });
                    }}
                    className="p-1 text-slate-500 hover:text-slate-800"
                  >
                    {layer.locked ? (
                      <Lock className="w-3.5 h-3.5 text-amber-600" />
                    ) : (
                      <Unlock className="w-3.5 h-3.5" />
                    )}
                  </button>
                  {layers.length > 1 && (
                    <button
                      title={t.deleteLayer}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteLayer(layer.id);
                      }}
                      className="p-1 text-slate-400 hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    title={locale === "vi" ? "Hiện/ẩn danh sách thành phần" : "Toggle shapes"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setExpandedLayerIds((prev) => ({
                        ...prev,
                        [layer.id]: !prev[layer.id],
                      }));
                    }}
                    className="p-1 text-slate-400 hover:text-slate-700"
                  >
                    {expandedLayerIds[layer.id] ? (
                      <ChevronDown className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronRight className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {expandedLayerIds[layer.id] && (
                <div className="mt-2 pt-2 border-t border-slate-100 space-y-1 max-h-36 overflow-y-auto">
                  {objects
                    .filter((o) => o.layerId === layer.id)
                    .map((obj) => {
                      const isSel = selectedObjectIds.includes(obj.id);
                      const effStyle = obj.stitchOverride?.style ?? layer.stitchConfig.style;
                      const effAngle = obj.stitchOverride?.angleDeg ?? layer.stitchConfig.angleDeg;
                      return (
                        <div
                          key={obj.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!onSelectObjects) return;
                            if (e.shiftKey) {
                              onSelectObjects(
                                isSel
                                  ? selectedObjectIds.filter((id) => id !== obj.id)
                                  : [...selectedObjectIds, obj.id]
                              );
                            } else {
                              onSelectObjects([obj.id]);
                            }
                          }}
                          className={`flex items-center justify-between px-2 py-1 rounded text-[11px] cursor-pointer ${
                            isSel
                              ? "bg-blue-600 text-white font-medium"
                              : "bg-white hover:bg-slate-100 text-slate-700 border border-slate-100"
                          }`}
                        >
                          <span className="truncate">{obj.name}</span>
                          <span
                            className={`text-[9px] font-mono px-1 rounded ${
                              isSel ? "bg-blue-500 text-white" : "bg-slate-100 text-slate-500"
                            }`}
                          >
                            {(obj.role ?? "auto").toUpperCase()} • {effStyle.toUpperCase()} • {effAngle}°
                          </span>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Selected Object(s) & Holes Inspector */}
      {primarySelectedObj && (
        <div className="p-3.5 border-t border-slate-200 bg-blue-50/40 space-y-2.5 text-xs max-h-[46%] overflow-y-auto">
          <div className="font-semibold text-blue-900 flex items-center justify-between gap-2">
            <span className="truncate">{t.objectInspector}</span>
            <span className="text-[10px] font-mono text-blue-700 bg-blue-100 px-1.5 py-0.5 rounded shrink-0">
              {selectedObjs.length === 1
                ? primarySelectedObj.name
                : `${selectedObjs.length} ${t.shapes}`}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-slate-600 block mb-0.5">
                {t.stitchType}
              </label>
              <select
                value={primarySelectedObj.stitchOverride?.style ?? ""}
                onChange={(e) => {
                  const val = e.target.value as StitchStyle | "";
                  updateSelectedObjs((obj) => {
                    const nextOverride = { ...(obj.stitchOverride ?? {}) };
                    if (val === "") delete nextOverride.style;
                    else nextOverride.style = val;
                    return { ...obj, stitchOverride: nextOverride };
                  });
                }}
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              >
                <option value="">{t.inheritLayer}</option>
                <option value="auto">{t.styleAuto}</option>
                <option value="tatami">{t.styleTatami}</option>
                <option value="satin">{t.styleSatin}</option>
                <option value="running">{t.styleRunning}</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-600 block mb-0.5">
                {locale === "vi" ? "Loại vùng (Role)" : "Region Role"}
              </label>
              <select
                value={primarySelectedObj.role ?? ""}
                onChange={(e) => {
                  const val = e.target.value as ObjectRole | "";
                  updateSelectedObjs((obj) => ({
                    ...obj,
                    role: val === "" ? undefined : val,
                  }));
                }}
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              >
                <option value="">{t.styleAuto}</option>
                <option value="fill">{locale === "vi" ? "Mảng tô (Fill)" : "Fill"}</option>
                <option value="border">{locale === "vi" ? "Viền (Border)" : "Border"}</option>
                <option value="detail">{locale === "vi" ? "Chi tiết (Detail)" : "Detail"}</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-600 block mb-0.5">
                {t.angle}
              </label>
              <input
                type="number"
                min={0}
                max={180}
                value={
                  primarySelectedObj.stitchOverride?.angleDeg ??
                  primaryObjLayer?.stitchConfig.angleDeg ??
                  45
                }
                onChange={(e) => {
                  const deg = Math.max(0, Math.min(180, Number(e.target.value) || 0));
                  updateSelectedObjs((obj) => ({
                    ...obj,
                    stitchOverride: {
                      ...(obj.stitchOverride ?? {}),
                      angleDeg: deg,
                    },
                  }));
                }}
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-600 block mb-0.5">
                {t.density}
              </label>
              <input
                type="number"
                step={0.05}
                min={0.2}
                max={2.0}
                value={
                  primarySelectedObj.stitchOverride?.densityMm ??
                  primaryObjLayer?.stitchConfig.densityMm ??
                  0.35
                }
                onChange={(e) => {
                  const val = Math.max(0.2, Math.min(2.0, Number(e.target.value) || 0.35));
                  updateSelectedObjs((obj) => ({
                    ...obj,
                    stitchOverride: {
                      ...(obj.stitchOverride ?? {}),
                      densityMm: val,
                    },
                  }));
                }}
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-600 block mb-0.5">
                {locale === "vi" ? "Độ dài mũi (mm)" : "Stitch len (mm)"}
              </label>
              <input
                type="number"
                step={0.2}
                min={1.0}
                max={12.0}
                value={
                  primarySelectedObj.stitchOverride?.stitchLengthMm ??
                  primaryObjLayer?.stitchConfig.stitchLengthMm ??
                  4.3
                }
                onChange={(e) => {
                  const val = Math.max(1.0, Math.min(12.0, Number(e.target.value) || 4.3));
                  updateSelectedObjs((obj) => ({
                    ...obj,
                    stitchOverride: {
                      ...(obj.stitchOverride ?? {}),
                      stitchLengthMm: val,
                    },
                  }));
                }}
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-600 block mb-0.5">
                {locale === "vi" ? "Bù kéo vải (mm)" : "Pull comp (mm)"}
              </label>
              <input
                type="number"
                step={0.05}
                min={0}
                max={2.0}
                value={
                  primarySelectedObj.stitchOverride?.pullCompMm ??
                  primaryObjLayer?.stitchConfig.pullCompMm ??
                  0.4
                }
                onChange={(e) => {
                  const val = Math.max(0, Math.min(2.0, Number(e.target.value) || 0));
                  updateSelectedObjs((obj) => ({
                    ...obj,
                    stitchOverride: {
                      ...(obj.stitchOverride ?? {}),
                      pullCompMm: val,
                    },
                  }));
                }}
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-600 block mb-0.5">
                {t.underlay}
              </label>
              <select
                value={
                  primarySelectedObj.stitchOverride?.underlay === undefined
                    ? ""
                    : primarySelectedObj.stitchOverride.underlay
                      ? "on"
                      : "off"
                }
                onChange={(e) => {
                  const v = e.target.value;
                  updateSelectedObjs((obj) => {
                    const nextOverride = { ...(obj.stitchOverride ?? {}) };
                    if (v === "") delete nextOverride.underlay;
                    else nextOverride.underlay = v === "on";
                    return { ...obj, stitchOverride: nextOverride };
                  });
                }}
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              >
                <option value="">{t.inheritLayer}</option>
                <option value="on">{locale === "vi" ? "Bật" : "On"}</option>
                <option value="off">{locale === "vi" ? "Tắt" : "Off"}</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-600 block mb-0.5">
                {locale === "vi" ? "Chuyển Layer" : "Move to Layer"}
              </label>
              <select
                value={primarySelectedObj.layerId}
                onChange={(e) => {
                  const targetLayer = layers.find((l) => l.id === e.target.value);
                  if (!targetLayer) return;
                  updateSelectedObjs((obj) => ({
                    ...obj,
                    layerId: targetLayer.id,
                    fillColor: targetLayer.threadColor.hex,
                  }));
                }}
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              >
                {sortedLayers.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <input
            type="range"
            min={0}
            max={180}
            value={
              primarySelectedObj.stitchOverride?.angleDeg ??
              primaryObjLayer?.stitchConfig.angleDeg ??
              45
            }
            onChange={(e) => {
              const deg = Number(e.target.value) || 0;
              updateSelectedObjs((obj) => ({
                ...obj,
                stitchOverride: {
                  ...(obj.stitchOverride ?? {}),
                  angleDeg: deg,
                },
              }));
            }}
            className="w-full accent-blue-600"
          />

          <div className="flex gap-1.5">
            {onDigitize && (
              <button
                onClick={onDigitize}
                className="flex-1 py-1.5 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-semibold flex items-center justify-center gap-1"
              >
                <Sparkles className="w-3 h-3" />
                {locale === "vi" ? "Áp dụng & Số hóa lại" : "Apply & Re-digitize"}
              </button>
            )}
            <button
              onClick={() =>
                updateSelectedObjs((obj) => ({
                  ...obj,
                  stitchOverride: undefined,
                }))
              }
              className="py-1.5 px-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 text-[11px]"
            >
              {locale === "vi" ? "Reset" : "Reset"}
            </button>
          </div>

          {/* Holes Management */}
          {selectedObj && selectedObj.type === "polygon" && (
            <div className="pt-1.5 border-t border-blue-100">
              <div className="text-[11px] font-medium text-slate-700 mb-1 flex justify-between">
                <span>
                  {t.holesCount}: {selectedObj.geometry.holes.length}
                </span>
                {selectedObj.geometry.holes.length === 0 && (
                  <span className="text-slate-400">{t.noHoles}</span>
                )}
              </div>
              {selectedObj.geometry.holes.length > 0 && (
                <div className="space-y-1 max-h-24 overflow-y-auto">
                  {selectedObj.geometry.holes.map((hole, hIdx) => (
                    <div
                      key={hIdx}
                      className="flex items-center justify-between bg-white border border-slate-200 rounded px-2 py-1 text-[11px]"
                    >
                      <span className="text-slate-700">
                        Hole #{hIdx + 1} ({hole.length} pts)
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => onExtractHole(selectedObj.id, hIdx)}
                          className="text-blue-600 hover:underline font-medium"
                        >
                          {t.extractHole}
                        </button>
                        <span className="text-slate-300">|</span>
                        <button
                          onClick={() => {
                            const nextHoles = selectedObj.geometry.holes.filter(
                              (_, i) => i !== hIdx
                            );
                            onUpdateObject({
                              ...selectedObj,
                              geometry: {
                                ...selectedObj.geometry,
                                holes: nextHoles,
                              },
                            });
                          }}
                          className="text-red-600 hover:underline font-medium"
                        >
                          {t.deleteHole}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Active Layer Stitch Inspector */}
      {activeLayer && (
        <div className="p-3.5 border-t border-slate-200 bg-slate-50 space-y-2.5 text-xs">
          <div className="font-semibold text-slate-700 flex items-center justify-between">
            <span>{t.settings}</span>
            <div className="flex gap-1">
              {PRESET_THREAD_COLORS.slice(0, 5).map((hex) => (
                <button
                  key={hex}
                  onClick={() =>
                    onUpdateLayer({
                      ...activeLayer,
                      threadColor: { ...activeLayer.threadColor, hex },
                    })
                  }
                  className="w-3.5 h-3.5 rounded-full border border-slate-300"
                  style={{ backgroundColor: hex }}
                />
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-slate-500 block mb-0.5">
                {t.stitchType}
              </label>
              <select
                value={activeLayer.stitchConfig.style}
                onChange={(e) =>
                  onUpdateLayer({
                    ...activeLayer,
                    stitchConfig: {
                      ...activeLayer.stitchConfig,
                      style: e.target.value as StitchStyle,
                    },
                  })
                }
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              >
                <option value="auto">{t.styleAuto}</option>
                <option value="tatami">{t.styleTatami}</option>
                <option value="satin">{t.styleSatin}</option>
                <option value="running">{t.styleRunning}</option>
              </select>
            </div>
            <div>
              <label className="text-[11px] text-slate-500 block mb-0.5">
                {t.angle}
              </label>
              <input
                type="number"
                min={0}
                max={180}
                value={activeLayer.stitchConfig.angleDeg}
                onChange={(e) =>
                  onUpdateLayer({
                    ...activeLayer,
                    stitchConfig: {
                      ...activeLayer.stitchConfig,
                      angleDeg: Number(e.target.value) || 0,
                    },
                  })
                }
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-500 block mb-0.5">
                {t.density}
              </label>
              <input
                type="number"
                step={0.05}
                min={0.2}
                max={2.0}
                value={activeLayer.stitchConfig.densityMm}
                onChange={(e) =>
                  onUpdateLayer({
                    ...activeLayer,
                    stitchConfig: {
                      ...activeLayer.stitchConfig,
                      densityMm: Math.max(0.2, Number(e.target.value) || 0.4),
                    },
                  })
                }
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              />
            </div>
            <div className="flex items-end pb-1">
              <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeLayer.stitchConfig.underlay}
                  onChange={(e) =>
                    onUpdateLayer({
                      ...activeLayer,
                      stitchConfig: {
                        ...activeLayer.stitchConfig,
                        underlay: e.target.checked,
                      },
                    })
                  }
                  className="rounded border-slate-300"
                />
                {t.underlay}
              </label>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
