"use client";

import React from "react";
import {
  Eye,
  EyeOff,
  Lock,
  Unlock,
  Plus,
  ArrowUp,
  ArrowDown,
  Trash2,
} from "lucide-react";
import type { Layer, StitchStyle, VectorObject } from "@/types/embroidery";

import { TRANSLATIONS, type Locale } from "@/lib/i18n";

interface LayersPanelProps {
  locale: Locale;
  layers: Layer[];
  objects: VectorObject[];
  activeLayerId: string;
  onSelectLayer: (layerId: string) => void;
  onAddLayer: () => void;
  onUpdateLayer: (layer: Layer) => void;
  onMoveLayer: (layerId: string, dir: -1 | 1) => void;
  onDeleteLayer: (layerId: string) => void;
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
  activeLayerId,
  onSelectLayer,
  onAddLayer,
  onUpdateLayer,
  onMoveLayer,
  onDeleteLayer,
}: LayersPanelProps) {
  const sortedLayers = [...layers].sort((a, b) => a.order - b.order);
  const activeLayer = layers.find((l) => l.id === activeLayerId);
  const t = TRANSLATIONS[locale].layers;

  return (
    <aside className="w-76 bg-white border-l border-slate-200 flex flex-col h-full overflow-hidden shrink-0">
      {/* Header */}
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
          {t.title}
        </h2>
        <button
          onClick={onAddLayer}
          className="text-xs px-2 py-1 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 font-medium flex items-center gap-1"
        >
          <Plus className="w-3.5 h-3.5" /> {t.add}
        </button>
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
                </div>
              </div>
            </div>
          );
        })}
      </div>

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
