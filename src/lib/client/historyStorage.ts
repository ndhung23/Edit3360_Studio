import type {
  DigitizingGlobalConfig,
  DigitizedDesign,
  Layer,
  VectorObject,
} from "@/types/embroidery";

export interface DesignHistoryItem {
  id: string;
  name: string;
  createdAt: string;
  thumbnailDataUrl: string | null;
  layers: Layer[];
  objects: VectorObject[];
  config: DigitizingGlobalConfig;
  totalStitches: number;
  digitizedDesign?: DigitizedDesign | null;
}

const HISTORY_KEY = "edit3360_design_history";
const MAX_HISTORY_ITEMS = 12;

export function loadDesignHistory(): DesignHistoryItem[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveDesignToHistory(
  item: Omit<DesignHistoryItem, "id" | "createdAt">
): DesignHistoryItem[] {
  const existing = loadDesignHistory();
  const newItem: DesignHistoryItem = {
    ...item,
    id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: new Date().toISOString(),
  };

  const next = [newItem, ...existing].slice(0, MAX_HISTORY_ITEMS);

  // Persist with automatic oldest-item eviction if localStorage quota is tight
  let candidate = next;
  while (candidate.length > 0) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(candidate));
      return candidate;
    } catch {
      candidate = candidate.slice(0, candidate.length - 1);
    }
  }
  return existing;
}

export function deleteHistoryItem(id: string): DesignHistoryItem[] {
  const next = loadDesignHistory().filter((item) => item.id !== id);
  try {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function clearDesignHistory(): DesignHistoryItem[] {
  try {
    localStorage.removeItem(HISTORY_KEY);
  } catch {
    // ignore
  }
  return [];
}

/**
 * Generates a lightweight SVG-based data URL thumbnail from vector objects
 * so history previews render cleanly without exceeding localStorage limits.
 */
export function buildVectorThumbnailDataUrl(
  layers: Layer[],
  objects: VectorObject[]
): string | null {
  if (objects.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const obj of objects) {
    for (const p of obj.geometry.outer) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;

  const pad = Math.max(maxX - minX, maxY - minY) * 0.08;
  const vx = minX - pad;
  const vy = minY - pad;
  const vw = maxX - minX + pad * 2;
  const vh = maxY - minY + pad * 2;

  const layerMap = new Map(layers.map((l) => [l.id, l]));
  const sorted = [...objects].sort((a, b) => {
    const la = layerMap.get(a.layerId)?.order ?? 0;
    const lb = layerMap.get(b.layerId)?.order ?? 0;
    return la - lb;
  });

  const paths = sorted
    .map((obj) => {
      const layer = layerMap.get(obj.layerId);
      const color = layer?.threadColor.hex ?? obj.fillColor ?? "#2563eb";
      if (obj.geometry.outer.length < 2) return "";
      const toD = (pts: { x: number; y: number }[], close: boolean) =>
        `M${pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join("L")}${close ? "Z" : ""}`;

      if (obj.type === "polyline") {
        return `<path d="${toD(obj.geometry.outer, false)}" fill="none" stroke="${color}" stroke-width="${(vw * 0.015).toFixed(2)}"/>`;
      }
      const d = [
        toD(obj.geometry.outer, true),
        ...obj.geometry.holes.map((h) => toD(h, true)),
      ].join(" ");
      return `<path d="${d}" fill="${color}" fill-rule="evenodd" stroke="#64748b" stroke-width="${(vw * 0.004).toFixed(2)}"/>`;
    })
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}"><rect x="${vx.toFixed(1)}" y="${vy.toFixed(1)}" width="${vw.toFixed(1)}" height="${vh.toFixed(1)}" fill="#1e293b"/>${paths}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
