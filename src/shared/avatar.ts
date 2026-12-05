// Agent identity: deterministic shape + color from a name, avatar geometry and the "made of code" texture.
import { AVATAR_SHAPES, type AgentVisual, type AvatarShape } from "./types.ts";

/** 16 colors of one saturation family (Grok Bot samples + harmonic additions). */
export const AGENT_PALETTE = [
  "#f0a13a", "#ec712e", "#e4573f", "#e2537a",
  "#c255d6", "#895cf5", "#6564ee", "#3c81f6",
  "#2f9fe6", "#2fb3c4", "#53baa7", "#43b56d",
  "#8db83e", "#b39a2e",
] as const;

export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Small deterministic PRNG so the same agent always shows the same texture. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DEFAULT_SHAPES: readonly AvatarShape[] = ["circle", "triangle", "circle", "triangle", "squircle", "diamond"];

export function identityFromName(name: string): { shape: AvatarShape; color: string; seed: number } {
  const h = hashString(name.trim().toLowerCase() || "agent");
  const shape = DEFAULT_SHAPES[h % DEFAULT_SHAPES.length]!;
  const color = AGENT_PALETTE[Math.floor(h / DEFAULT_SHAPES.length) % AGENT_PALETTE.length]!;
  return { shape, color, seed: h };
}

export function randomVisual(): AgentVisual {
  const buf = new Uint8Array(2);
  crypto.getRandomValues(buf);
  return {
    shape: DEFAULT_SHAPES[buf[0]! % DEFAULT_SHAPES.length]!,
    color: AGENT_PALETTE[buf[1]! % AGENT_PALETTE.length]!,
  };
}

export function isAvatarShape(v: unknown): v is AvatarShape {
  return typeof v === "string" && (AVATAR_SHAPES as readonly string[]).includes(v);
}

export function isPaletteColor(v: unknown): v is string {
  return typeof v === "string" && (AGENT_PALETTE as readonly string[]).includes(v);
}

/* ── Geometry (viewBox 48×48) ── */

export function normalizeAvatarShape(value: unknown): AvatarShape | undefined {
  if (isAvatarShape(value)) return value;
  switch (value) {
    case "star":
    case "hexagon":
      return "triangle";
    case "flower":
      return "circle";
  }
}

export const SHAPE_PATHS: Record<AvatarShape, string> = {
  circle: "M24 1a23 23 0 1 0 0 46a23 23 0 1 0 0-46Z",
  triangle: "M18.6 7.7C21.5 2.5 27.1 2.8 30.1 8C33.6 14 40.6 25 44.1 33.4C46.7 39.6 43.2 43.4 36.3 44.1C29 44.9 17.5 44.7 10.8 43.7C4.4 42.7 1.7 38 4.6 32.5C8.5 25 14.5 14.5 18.6 7.7Z",
  squircle: "M24 2C42 2 46 6 46 24C46 42 42 46 24 46C6 46 2 42 2 24C2 6 6 2 24 2Z",
  diamond: "M18.4 6.4C22.1 2.8 25.9 2.8 29.6 6.4L41.6 18.4C45.2 22.1 45.2 25.9 41.6 29.6L29.6 41.6C25.9 45.2 22.1 45.2 18.4 41.6L6.4 29.6C2.8 25.9 2.8 22.1 6.4 18.4Z",
};

const FACE_ANCHORS: Record<AvatarShape, { y: number; offset: number }> = {
  circle: { y: 23, offset: 8.6 },
  triangle: { y: 30, offset: 6.2 },
  squircle: { y: 22.5, offset: 8.2 },
  diamond: { y: 23, offset: 6.8 },
};

const GAZES = [
  { direction: 1, rise: -4 },
  { direction: -1, rise: -3 },
  { direction: 1, rise: 3 },
  { direction: -1, rise: 4 },
] as const;

/** Two offset, tilted capsules stay in the same rest pose across surfaces and with motion off. */
export function avatarEyes(shape: AvatarShape, seed: number) {
  const { y, offset } = FACE_ANCHORS[shape];
  const { direction, rise } = GAZES[(seed >>> 6) % GAZES.length]!;
  const center = 24 + direction * offset;
  return [
    { x: center - direction * 3.9, y: y + rise + 0.65, width: 4.7, height: 9.4, angle: -direction * 18 },
    { x: center + direction * 3.2, y: y + rise - 0.9, width: 3.6, height: 7.7, angle: -direction * 23 },
  ];
}

/* ── Color helpers ── */

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function relativeLuminance(hex: string): number {
  const lin = (v: number): number => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Contrasting ink for overlay text. */
export function inkOn(hex: string): string {
  return relativeLuminance(hex) > 0.2 ? "#15151f" : "#ffffff";
}

/** Soft tinted background for chips and hover states: `rgba(r, g, b, a)`. */
export function tint(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/* ── "Made of code" texture ── */

const TOKENS = [
  "fn", "{}", "01", "=>", "let", "git", "[i]", "<>", "##", "run", "npm", "req",
  "200", "async", "try", "EOF", "a[i]", "if", "ok", "::", "|>", "0x1F", "ret", "λ",
  "cd", "ls", "api", "res", "…", "end", "use", "π", "Δt", "<=", "!=", "&&", "||",
];

/** Deterministic grid of code tokens. Doubled vertically by the renderer for a seamless scroll. */
export function codeGrid(seed: number, cols: number, rows: number): string[][] {
  const rnd = mulberry32(seed || 1);
  const grid: string[][] = [];
  for (let c = 0; c < cols; c++) {
    const col: string[] = [];
    let blank = rnd() < 0.4;
    for (let r = 0; r < rows; r++) {
      if (blank && rnd() < 0.55) col.push("");
      else {
        col.push(TOKENS[Math.floor(rnd() * TOKENS.length)]!);
        blank = rnd() < 0.3;
      }
    }
    grid.push(col);
  }
  return grid;
}
