export interface RGBColor {
  r: number;
  g: number;
  b: number;
}

export interface LabColor {
  L: number;
  a: number;
  b: number;
}

export interface ThreadSpool {
  brand: "Madeira" | "Isacord" | "Brother";
  code: string;
  name: string;
  hex: string;
}

export interface MatchedThreadSet {
  primary: ThreadSpool;
  alternatives: ThreadSpool[];
  deltaE: number;
}

export function hexToRgb(hex: string): RGBColor {
  const clean = hex.replace("#", "").trim();
  if (clean.length !== 6) return { r: 0, g: 0, b: 0 };
  return {
    r: parseInt(clean.slice(0, 2), 16) || 0,
    g: parseInt(clean.slice(2, 4), 16) || 0,
    b: parseInt(clean.slice(4, 6), 16) || 0,
  };
}

export function rgbToLab({ r, g, b }: RGBColor): LabColor {
  const linearize = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lr = linearize(r);
  const lg = linearize(g);
  const lb = linearize(b);

  // sRGB D65 -> XYZ (scaled 0..100)
  const x = (lr * 0.4124564 + lg * 0.3575761 + lb * 0.1804375) / 0.95047;
  const y = (lr * 0.2126729 + lg * 0.7151522 + lb * 0.0721750) / 1.0;
  const z = (lr * 0.0193339 + lg * 0.1191920 + lb * 0.9503041) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  return {
    L: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

/**
 * Perceptual color difference using CIEDE2000 (ΔE2000).
 */
export function deltaE2000(c1: RGBColor, c2: RGBColor): number {
  const lab1 = rgbToLab(c1);
  const lab2 = rgbToLab(c2);

  const deg2rad = (d: number) => (d * Math.PI) / 180;
  const rad2deg = (r: number) => (r * 180) / Math.PI;

  const C1 = Math.hypot(lab1.a, lab1.b);
  const C2 = Math.hypot(lab2.a, lab2.b);
  const Cbar = (C1 + C2) * 0.5;
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + Math.pow(25, 7))));

  const a1p = (1 + G) * lab1.a;
  const a2p = (1 + G) * lab2.a;
  const C1p = Math.hypot(a1p, lab1.b);
  const C2p = Math.hypot(a2p, lab2.b);

  const hAngle = (b: number, ap: number) => {
    if (b === 0 && ap === 0) return 0;
    const h = rad2deg(Math.atan2(b, ap));
    return h >= 0 ? h : h + 360;
  };
  const h1p = hAngle(lab1.b, a1p);
  const h2p = hAngle(lab2.b, a2p);

  const dLp = lab2.L - lab1.L;
  const dCp = C2p - C1p;

  let dhp = 0;
  if (C1p * C2p !== 0) {
    if (Math.abs(h2p - h1p) <= 180) dhp = h2p - h1p;
    else if (h2p - h1p > 180) dhp = h2p - h1p - 360;
    else dhp = h2p - h1p + 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(deg2rad(dhp * 0.5));

  const Lbarp = (lab1.L + lab2.L) * 0.5;
  const Cbarp = (C1p + C2p) * 0.5;

  let hbarp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = (h1p + h2p) * 0.5;
    else if (h1p + h2p < 360) hbarp = (h1p + h2p + 360) * 0.5;
    else hbarp = (h1p + h2p - 360) * 0.5;
  }

  const T =
    1 -
    0.17 * Math.cos(deg2rad(hbarp - 30)) +
    0.24 * Math.cos(deg2rad(2 * hbarp)) +
    0.32 * Math.cos(deg2rad(3 * hbarp + 6)) -
    0.2 * Math.cos(deg2rad(4 * hbarp - 63));

  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + Math.pow(25, 7)));
  const Lbarp50Sq = Math.pow(Lbarp - 50, 2);
  const SL = 1 + (0.015 * Lbarp50Sq) / Math.sqrt(20 + Lbarp50Sq);
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(deg2rad(2 * dTheta)) * RC;

  return Math.sqrt(
    Math.pow(dLp / SL, 2) +
      Math.pow(dCp / SC, 2) +
      Math.pow(dHp / SH, 2) +
      RT * (dCp / SC) * (dHp / SH)
  );
}

const THREAD_CATALOG: ThreadSpool[] = [
  // Whites & Blacks & Grays
  { brand: "Madeira", code: "1001", name: "Pure White", hex: "#fcfcfc" },
  { brand: "Isacord", code: "0015", name: "White", hex: "#ffffff" },
  { brand: "Brother", code: "001", name: "White", hex: "#f8fafc" },
  { brand: "Madeira", code: "1000", name: "Black", hex: "#0b0b0b" },
  { brand: "Isacord", code: "0020", name: "Black", hex: "#111111" },
  { brand: "Brother", code: "900", name: "Black", hex: "#000000" },
  { brand: "Madeira", code: "1011", name: "Silver Gray", hex: "#9ca3af" },
  { brand: "Isacord", code: "0142", name: "Slate Gray", hex: "#64748b" },
  { brand: "Brother", code: "707", name: "Charcoal", hex: "#334155" },
  // Reds & Pinks
  { brand: "Madeira", code: "1147", name: "Christmas Red", hex: "#d60019" },
  { brand: "Isacord", code: "1902", name: "Poinsettia", hex: "#dc2626" },
  { brand: "Brother", code: "800", name: "Red", hex: "#cc0019" },
  { brand: "Madeira", code: "1037", name: "Crimson", hex: "#991b1b" },
  { brand: "Madeira", code: "1119", name: "Coral Pink", hex: "#f472b6" },
  { brand: "Brother", code: "085", name: "Pink", hex: "#ec4899" },
  // Yellows & Oranges & Golds
  { brand: "Madeira", code: "1024", name: "Gold Yellow", hex: "#fcd601" },
  { brand: "Isacord", code: "0520", name: "Daffodil", hex: "#eab308" },
  { brand: "Brother", code: "205", name: "Yellow", hex: "#facc15" },
  { brand: "Madeira", code: "1078", name: "Tangerine", hex: "#ea580c" },
  { brand: "Isacord", code: "1304", name: "Orange", hex: "#f97316" },
  { brand: "Madeira", code: "1172", name: "Antique Gold", hex: "#d97706" },
  // Greens & Teals
  { brand: "Madeira", code: "1251", name: "Emerald Green", hex: "#16a34a" },
  { brand: "Isacord", code: "5415", name: "Kelly Green", hex: "#15803d" },
  { brand: "Brother", code: "513", name: "Lime Green", hex: "#84cc16" },
  { brand: "Madeira", code: "1092", name: "Mint Teal", hex: "#2dd4bf" },
  { brand: "Isacord", code: "4625", name: "Teal", hex: "#0d9488" },
  // Blues & Navies
  { brand: "Madeira", code: "1043", name: "Royal Blue", hex: "#2563eb" },
  { brand: "Isacord", code: "3522", name: "Cobalt", hex: "#1d4ed8" },
  { brand: "Brother", code: "405", name: "Blue", hex: "#3b82f6" },
  { brand: "Madeira", code: "1242", name: "Navy", hex: "#1e293b" },
  { brand: "Isacord", code: "3355", name: "Midnight Navy", hex: "#172554" },
  { brand: "Madeira", code: "1074", name: "Sky Blue", hex: "#60a5fa" },
  // Purples & Browns
  { brand: "Madeira", code: "1122", name: "Violet", hex: "#9333ea" },
  { brand: "Isacord", code: "2920", name: "Purple", hex: "#7e22ce" },
  { brand: "Madeira", code: "1144", name: "Chocolate", hex: "#78350f" },
  { brand: "Isacord", code: "1362", name: "Chestnut", hex: "#92400e" },
  { brand: "Madeira", code: "1017", name: "Warm Beige", hex: "#f5deb3" },
];

export function matchThreadSpools(hex: string): MatchedThreadSet {
  const target = hexToRgb(hex);
  const scored = THREAD_CATALOG.map((spool) => ({
    spool,
    de: deltaE2000(target, hexToRgb(spool.hex)),
  })).sort((a, b) => a.de - b.de);

  const primary = scored[0].spool;
  const brandsSeen = new Set<string>([primary.brand]);
  const alternatives: ThreadSpool[] = [];
  for (const item of scored.slice(1)) {
    if (!brandsSeen.has(item.spool.brand)) {
      brandsSeen.add(item.spool.brand);
      alternatives.push(item.spool);
    }
    if (alternatives.length >= 2) break;
  }

  return {
    primary,
    alternatives,
    deltaE: Number(scored[0].de.toFixed(2)),
  };
}
