"use client";

import React, { useRef } from "react";
import { Upload, Sparkles, Scissors, Layers as LayersIcon } from "lucide-react";
import type {
  ClipperBooleanOp,
  DigitizingGlobalConfig,
  FabricPreset,
  GarmentPreset,
  StitchStyle,
} from "@/types/embroidery";
import { GARMENT_PRESET_DEFAULTS } from "@/types/embroidery";

import { TRANSLATIONS, type Locale } from "@/lib/i18n";

interface DigitizingSidebarProps {
  locale: Locale;
  config: DigitizingGlobalConfig;
  isTracing: boolean;
  isDigitizing: boolean;
  digitizeProgress: number;
  selectedCount: number;
  objectCount: number;
  maxThreadColors: number;
  onMaxThreadColorsChange: (count: number) => void;
  onRedetectColors: () => void;
  onConfigChange: (next: DigitizingGlobalConfig) => void;
  onImportFile: (file: File) => void;
  onDigitize: () => void;
  onClipperBoolean: (op: ClipperBooleanOp) => void;
  onClipperOffset: (deltaMm: number) => void;
  onAutoSplitBlocks: () => void;
}

const SIZE_PRESETS = [
  { label: "Cap / Hat (55 mm)", width: 55 },
  { label: "Left Chest (90 mm)", width: 90 },
  { label: "Large Chest (120 mm)", width: 120 },
  { label: "Jacket Back (200 mm)", width: 200 },
];

const STITCH_STYLES: { id: StitchStyle; title: string; desc: string }[] = [
  {
    id: "auto",
    title: "Auto",
    desc: "Satin cho nét hẹp, Tatami cho mảng rộng",
  },
  {
    id: "satin",
    title: "Satin",
    desc: "Mũi chỉ bóng, nổi khối",
  },
  {
    id: "tatami",
    title: "Tatami",
    desc: "Mũi điền phẳng, bền chắc",
  },
];

const FULLNESS_PRESETS = [
  { label: "Light (0.4 mm)", val: 0.4 },
  { label: "Standard (1.0 mm)", val: 1.0 },
  { label: "Stretch (1.4 mm)", val: 1.4 },
];

export default function DigitizingSidebar({
  locale,
  config,
  isTracing,
  isDigitizing,
  digitizeProgress,
  selectedCount,
  objectCount,
  maxThreadColors,
  onMaxThreadColorsChange,
  onRedetectColors,
  onConfigChange,
  onImportFile,
  onDigitize,
  onClipperBoolean,
  onClipperOffset,
  onAutoSplitBlocks,
}: DigitizingSidebarProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const t = TRANSLATIONS[locale].sidebar;

  const sizePresets = [
    { label: t.presets.cap, width: 55 },
    { label: t.presets.leftChest, width: 90 },
    { label: t.presets.largeChest, width: 120 },
    { label: t.presets.jacketBack, width: 200 },
  ];

  const stitchStyles: { id: StitchStyle; title: string; desc: string }[] = [
    { id: "auto", title: t.styles.autoTitle, desc: t.styles.autoDesc },
    { id: "satin", title: t.styles.satinTitle, desc: t.styles.satinDesc },
    { id: "tatami", title: t.styles.tatamiTitle, desc: t.styles.tatamiDesc },
  ];

  const fullnessPresets: { label: string; val: number; preset: FabricPreset }[] = [
    { label: t.fullnessPresets.light, val: 0.4, preset: "standard" },
    { label: t.fullnessPresets.standard, val: 1.0, preset: "heavy" },
    { label: t.fullnessPresets.stretch, val: 1.4, preset: "stretch" },
  ];

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) onImportFile(file);
  };

  return (
    <aside className="w-full md:w-80 bg-white md:border-r border-slate-200 flex flex-col h-full overflow-y-auto shrink-0">
      <div className="p-4 space-y-5">
        {/* 1. Import Artwork */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              {t.importTitle}
            </h2>
            <span className="text-[11px] bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full">
              {objectCount} {t.objectsCount}
            </span>
          </div>

          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-slate-200 hover:border-blue-400 hover:bg-blue-50/40 transition-colors rounded-xl p-4 text-center cursor-pointer"
          >
            <Upload className="w-6 h-6 mx-auto text-blue-600 mb-1.5" />
            <p className="text-xs font-medium text-slate-700">
              {isTracing ? t.tracing : t.dropzoneTitle}
            </p>
            <p className="text-[11px] text-slate-400 mt-0.5">
              {t.dropzoneSub}
            </p>
            <input
              ref={fileInputRef}
              type="file"
              accept=".svg,.png,.jpg,.jpeg,.webp,.emb,.dst,image/svg+xml,image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportFile(file);
                e.target.value = "";
              }}
            />
          </div>
        </section>

        {/* 2. Target Size (mm) */}
        <section>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700 mb-2">
            {t.targetSize}
          </h2>
          <div className="grid grid-cols-2 gap-1.5 mb-2.5">
            {sizePresets.map((p) => {
              const active = config.targetWidthMm === p.width;
              return (
                <button
                  key={p.width}
                  onClick={() =>
                    onConfigChange({ ...config, targetWidthMm: p.width })
                  }
                  className={`text-[11px] py-1.5 px-2 rounded-lg border font-medium transition-colors ${
                    active
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-slate-500 block mb-1">
                {t.widthMm}
              </label>
              <input
                type="number"
                min={10}
                max={400}
                value={config.targetWidthMm}
                onChange={(e) =>
                  onConfigChange({
                    ...config,
                    targetWidthMm: Math.max(10, Number(e.target.value) || 90),
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-500 block mb-1">
                {t.heightMm}
              </label>
              <input
                type="number"
                min={10}
                max={400}
                placeholder={t.auto}
                value={config.targetHeightMm ?? ""}
                onChange={(e) =>
                  onConfigChange({
                    ...config,
                    targetHeightMm: e.target.value
                      ? Number(e.target.value)
                      : undefined,
                  })
                }
                className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>
          <div className="mt-3 border-t border-slate-100 pt-2.5">
            <div className="flex items-center justify-between">
              <label htmlFor="thread-colors" className="text-[11px] text-slate-500">
                {locale === "vi" ? "Số màu chỉ tối đa" : "Maximum thread colors"}
              </label>
              <span className="text-[11px] font-mono text-slate-600">{maxThreadColors}</span>
            </div>
            <input
              id="thread-colors"
              type="range"
              min={2}
              max={15}
              step={1}
              value={maxThreadColors}
              onChange={(event) => onMaxThreadColorsChange(Number(event.target.value))}
              className="mt-1 w-full accent-blue-600"
            />
            <button
              type="button"
              onClick={onRedetectColors}
              disabled={isTracing || isDigitizing}
              className="mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              {locale === "vi" ? "Áp dụng và tách lại màu" : "Apply and re-detect colors"}
            </button>
          </div>
        </section>

        {/* 3. Stitch Style */}
        <section>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700 mb-2">
            {t.stitchStyle}
          </h2>
          <div className="grid grid-cols-3 gap-1.5">
            {stitchStyles.map((s) => {
              const active = config.defaultStyle === s.id;
              return (
                <button
                  key={s.id}
                  onClick={() =>
                    onConfigChange({ ...config, defaultStyle: s.id })
                  }
                  className={`p-2 rounded-lg border text-left transition-colors ${
                    active
                      ? "border-blue-600 bg-blue-50/70"
                      : "border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-800">
                    {s.title}
                  </div>
                  <div className="text-[10px] text-slate-500 leading-tight mt-0.5">
                    {s.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* 4. Stitch Fullness (Pull Compensation) */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
              {t.pullComp}
            </h2>
            <span className="text-[11px] font-mono text-slate-500">
              {config.fullnessMm.toFixed(1)} mm
            </span>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {fullnessPresets.map((f) => {
              const active = Math.abs(config.fullnessMm - f.val) < 0.05;
              return (
                <button
                  key={f.val}
                  onClick={() =>
                    onConfigChange({
                      ...config,
                      fullnessMm: f.val,
                      fabricPreset: f.preset,
                    })
                  }
                  className={`text-[11px] py-1.5 px-1.5 rounded-lg border font-medium ${
                    active
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
        </section>

        {/* 4b. Garment Presets & Stitch Texture */}
        <section className="pt-2 border-t border-slate-100 space-y-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700">
            {locale === "vi" ? "Preset sản phẩm & Khóa mũi" : "Garment Preset & Tie-In"}
          </h2>
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                { id: "tshirt", label: locale === "vi" ? "Áo thun" : "T-Shirt" },
                { id: "cap", label: locale === "vi" ? "Mũ / Vải dày" : "Cap / Heavy" },
                { id: "patch", label: locale === "vi" ? "Patch / Huy hiệu" : "Patch" },
                { id: "terry", label: locale === "vi" ? "Khăn lông" : "Terry / Towel" },
              ] as { id: GarmentPreset; label: string }[]
            ).map((gp) => {
              const active = config.garmentPreset === gp.id;
              const def = GARMENT_PRESET_DEFAULTS[gp.id];
              return (
                <button
                  key={gp.id}
                  onClick={() =>
                    onConfigChange({
                      ...config,
                      garmentPreset: active ? undefined : gp.id,
                      fabricPreset: def.fabricPreset,
                      fullnessMm: def.pullCompMm,
                    })
                  }
                  className={`text-[11px] py-1.5 px-2 rounded-lg border font-medium ${
                    active
                      ? "bg-emerald-600 text-white border-emerald-600"
                      : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  {gp.label}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div>
              <label className="text-slate-500 block mb-0.5">
                {locale === "vi" ? "Bước lệch Tatami" : "Row Offset"}
              </label>
              <input
                type="number"
                step={0.05}
                min={0.05}
                max={0.95}
                value={config.rowOffset ?? 0.33}
                onChange={(e) =>
                  onConfigChange({
                    ...config,
                    rowOffset: Math.max(0.05, Math.min(0.95, Number(e.target.value) || 0.33)),
                  })
                }
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="text-slate-500 block mb-0.5">
                {locale === "vi" ? "Độ tự nhiên" : "Randomize"}
              </label>
              <input
                type="number"
                step={0.02}
                min={0}
                max={0.5}
                value={config.randomize ?? 0.08}
                onChange={(e) =>
                  onConfigChange({
                    ...config,
                    randomize: Math.max(0, Math.min(0.5, Number(e.target.value) || 0)),
                  })
                }
                className="w-full px-2 py-1 rounded border border-slate-200 bg-white text-xs"
              />
            </div>
          </div>
          <label className="flex items-center gap-1.5 text-[11px] text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={config.tieIn !== false}
              onChange={(e) =>
                onConfigChange({
                  ...config,
                  tieIn: e.target.checked,
                  tieOff: e.target.checked,
                })
              }
              className="rounded border-slate-300"
            />
            {locale === "vi" ? "Khóa mũi đầu/cuối (Tie-In / Tie-Off)" : "Lock Stitches (Tie-In / Tie-Off)"}
          </label>
        </section>

        {/* 5. Clipper2 Vector Tools */}
        <section className="pt-2 border-t border-slate-100">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Scissors className="w-3.5 h-3.5 text-blue-600" />
              {t.clipperOps}
            </h2>
            <span className="text-[11px] text-slate-400">
              {selectedCount} {t.selected}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 mb-2">
            <button
              disabled={selectedCount < 2}
              onClick={() => onClipperBoolean("union")}
              className="text-xs py-1.5 px-2 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-medium text-slate-700"
            >
              {t.union}
            </button>
            <button
              disabled={selectedCount < 2}
              onClick={() => onClipperBoolean("difference")}
              className="text-xs py-1.5 px-2 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-medium text-slate-700"
            >
              {t.subtract}
            </button>
            <button
              disabled={selectedCount < 2}
              onClick={() => onClipperBoolean("intersection")}
              className="text-xs py-1.5 px-2 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-medium text-slate-700"
            >
              {t.intersect}
            </button>
            <button
              disabled={selectedCount < 2}
              onClick={() => onClipperBoolean("xor")}
              className="text-xs py-1.5 px-2 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-medium text-slate-700"
            >
              {t.xor}
            </button>
          </div>
          <div className="grid grid-cols-2 gap-1.5 mb-2">
            <button
              disabled={selectedCount < 1}
              onClick={() => onClipperOffset(0.5)}
              className="text-xs py-1.5 px-2 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-medium text-slate-700"
            >
              {t.offsetPlus}
            </button>
            <button
              disabled={selectedCount < 1}
              onClick={() => onClipperOffset(-0.5)}
              className="text-xs py-1.5 px-2 rounded-lg border border-slate-200 hover:bg-slate-50 disabled:opacity-40 font-medium text-slate-700"
            >
              {t.offsetMinus}
            </button>
          </div>
          <button
            disabled={selectedCount < 1}
            onClick={onAutoSplitBlocks}
            className="w-full text-xs py-1.5 px-2 rounded-lg border border-blue-200 bg-blue-50/60 hover:bg-blue-100/70 disabled:opacity-40 font-semibold text-blue-800"
          >
            {t.autoSplitBlocks}
          </button>
          <p className="text-[10px] text-slate-400 mt-1.5 flex items-center gap-1">
            <LayersIcon className="w-3 h-3" /> {t.multiSelectHint}
          </p>
        </section>

        {/* Start Digitizing Button */}
        <button
          disabled={objectCount === 0 || isDigitizing}
          onClick={onDigitize}
          className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
        >
          <Sparkles className="w-4 h-4" />
          {isDigitizing ? `${t.digitizing} ${digitizeProgress}%` : t.startDigitizing}
        </button>
      </div>
    </aside>
  );
}
