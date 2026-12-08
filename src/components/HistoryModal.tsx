"use client";

import React from "react";
import { History, RotateCcw, Save, Trash2, X } from "lucide-react";
import { TRANSLATIONS, type Locale } from "@/lib/i18n";
import type { DesignHistoryItem } from "@/lib/client/historyStorage";

interface HistoryModalProps {
  open: boolean;
  locale: Locale;
  items: DesignHistoryItem[];
  canSaveCurrent: boolean;
  onClose: () => void;
  onSaveCurrent: () => void;
  onLoadItem: (item: DesignHistoryItem) => void;
  onDeleteItem: (id: string) => void;
  onClearAll: () => void;
}

export default function HistoryModal({
  open,
  locale,
  items,
  canSaveCurrent,
  onClose,
  onSaveCurrent,
  onLoadItem,
  onDeleteItem,
  onClearAll,
}: HistoryModalProps) {
  if (!open) return null;
  const t = TRANSLATIONS[locale].history;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[82vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center">
              <History className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">{t.title}</h2>
              <p className="text-[11px] text-slate-500">{t.subtitle}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              disabled={!canSaveCurrent}
              onClick={onSaveCurrent}
              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {t.saveCurrent}
            </button>
            {items.length > 0 && (
              <button
                onClick={onClearAll}
                className="px-2.5 py-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-xs font-medium cursor-pointer"
              >
                {t.clearAll}
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* List */}
        <div className="p-5 overflow-y-auto flex-1">
          {items.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              {t.empty}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="border border-slate-200 rounded-xl overflow-hidden bg-white hover:border-blue-400 transition-colors flex flex-col"
                >
                  <div className="h-28 bg-slate-800 flex items-center justify-center overflow-hidden p-2">
                    {item.thumbnailDataUrl ? (
                      <img
                        src={item.thumbnailDataUrl}
                        alt={item.name}
                        className="max-h-full max-w-full object-contain"
                      />
                    ) : (
                      <span className="text-[11px] text-slate-400">No preview</span>
                    )}
                  </div>
                  <div className="p-2.5 flex-1 flex flex-col justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-slate-800 truncate">
                        {item.name}
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {item.layers.length} {t.layers} •{" "}
                        {item.totalStitches > 0
                          ? `${item.totalStitches.toLocaleString()} ${t.stitches}`
                          : `${item.objects.length} ${t.shapes}`}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {new Date(item.createdAt).toLocaleString()}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 pt-1 border-t border-slate-100">
                      <button
                        onClick={() => onLoadItem(item)}
                        className="flex-1 py-1 px-2 rounded-md bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" /> {t.load}
                      </button>
                      <button
                        title={t.delete}
                        onClick={() => onDeleteItem(item.id)}
                        className="p-1 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
