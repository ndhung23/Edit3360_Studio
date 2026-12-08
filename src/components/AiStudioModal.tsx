"use client";

import React, { useEffect, useState } from "react";
import { Bot, Check, Eye, EyeOff, Sparkles, Wand2, X } from "lucide-react";
import { TRANSLATIONS, type Locale } from "@/lib/i18n";

export type AiProvider = "gemini" | "openai";
export type AiTaskMode = "optimize_layers" | "trace_svg";

interface AiStudioModalProps {
  open: boolean;
  locale: Locale;
  hasImage: boolean;
  hasLayers: boolean;
  isRunning: boolean;
  onClose: () => void;
  onRunAi: (provider: AiProvider, apiKey: string, mode: AiTaskMode) => Promise<void>;
}

const STORAGE_GEMINI = "edit3360_gemini_key";
const STORAGE_OPENAI = "edit3360_openai_key";

export default function AiStudioModal({
  open,
  locale,
  hasImage,
  hasLayers,
  isRunning,
  onClose,
  onRunAi,
}: AiStudioModalProps) {
  const [provider, setProvider] = useState<AiProvider>("gemini");
  const [geminiKey, setGeminiKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const t = TRANSLATIONS[locale].ai;

  useEffect(() => {
    try {
      setGeminiKey(localStorage.getItem(STORAGE_GEMINI) ?? "");
      setOpenaiKey(localStorage.getItem(STORAGE_OPENAI) ?? "");
    } catch {
      // ignore storage errors
    }
  }, []);

  if (!open) return null;

  const activeKey = provider === "gemini" ? geminiKey : openaiKey;

  const handleKeyChange = (val: string) => {
    setSavedNotice(false);
    if (provider === "gemini") {
      setGeminiKey(val);
    } else {
      setOpenaiKey(val);
    }
  };

  const handleSaveKey = () => {
    try {
      if (provider === "gemini") {
        localStorage.setItem(STORAGE_GEMINI, geminiKey.trim());
      } else {
        localStorage.setItem(STORAGE_OPENAI, openaiKey.trim());
      }
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2500);
    } catch {
      // ignore storage errors
    }
  };

  const handleClearKey = () => {
    setSavedNotice(false);
    try {
      if (provider === "gemini") {
        setGeminiKey("");
        localStorage.removeItem(STORAGE_GEMINI);
      } else {
        setOpenaiKey("");
        localStorage.removeItem(STORAGE_OPENAI);
      }
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-violet-600 text-white flex items-center justify-center">
              <Bot className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">{t.title}</h2>
              <p className="text-[11px] text-slate-500">{t.subtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 text-xs">
          {/* Provider Switcher */}
          <div>
            <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-600 block mb-1.5">
              {t.providerLabel}
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => setProvider("gemini")}
                className={`py-2 px-3 rounded-xl border font-semibold transition-colors cursor-pointer ${
                  provider === "gemini"
                    ? "bg-blue-50 border-blue-600 text-blue-700"
                    : "border-slate-200 text-slate-700 hover:bg-slate-50"
                }`}
              >
                Google Gemini
              </button>
              <button
                onClick={() => setProvider("openai")}
                className={`py-2 px-3 rounded-xl border font-semibold transition-colors cursor-pointer ${
                  provider === "openai"
                    ? "bg-emerald-50 border-emerald-600 text-emerald-700"
                    : "border-slate-200 text-slate-700 hover:bg-slate-50"
                }`}
              >
                ChatGPT (OpenAI)
              </button>
            </div>
          </div>

          {/* API Key Input + Save Key */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                {provider === "gemini" ? "Gemini API Key" : "OpenAI API Key"}
              </label>
              {savedNotice && (
                <span className="text-[11px] font-semibold text-emerald-600 flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" /> {t.savedBadge}
                </span>
              )}
            </div>
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <input
                  type={showKey ? "text" : "password"}
                  value={activeKey}
                  onChange={(e) => handleKeyChange(e.target.value)}
                  placeholder={
                    provider === "gemini" ? "AIzaSy..." : "sk-proj-..."
                  }
                  className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((s) => !s)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  {showKey ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={handleSaveKey}
                className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-xs shrink-0 cursor-pointer"
              >
                {t.saveKey}
              </button>
              {activeKey && (
                <button
                  type="button"
                  onClick={handleClearKey}
                  className="px-2.5 py-2 rounded-xl border border-slate-200 hover:bg-slate-100 text-slate-600 text-xs shrink-0 cursor-pointer"
                >
                  {t.clearKey}
                </button>
              )}
            </div>
            <p className="text-[10px] text-slate-400 mt-1">{t.keyHint}</p>
          </div>

          {/* Actions */}
          <div className="space-y-2 pt-2 border-t border-slate-100">
            <button
              disabled={isRunning || !hasLayers}
              onClick={() => onRunAi(provider, activeKey, "optimize_layers")}
              className="w-full py-2.5 px-4 rounded-xl bg-violet-600 hover:bg-violet-700 disabled:bg-slate-200 disabled:text-slate-400 text-white font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
              {isRunning ? t.running : t.optimizeBtn}
            </button>

            <button
              disabled={isRunning || !hasImage}
              onClick={() => onRunAi(provider, activeKey, "trace_svg")}
              className="w-full py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:bg-slate-200 disabled:text-slate-400 text-white font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Wand2 className="w-4 h-4" />
              {isRunning ? t.running : t.traceSvgBtn}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
