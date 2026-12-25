import type { GraphPalette, Rgb, ThemeName } from "./types";

/**
 * Flat RGB helpers. The graph deliberately paints opaque pixels only (no
 * translucent nodes, edges, rings or halos), mirroring the latest design.
 */

export function parseCssColor(value: string | null | undefined, fallback: Rgb): Rgb {
  const raw = String(value || "").trim();
  const hex = raw.match(/^#([0-9a-f]{6})$/i);
  if (hex) {
    const digits = hex[1];
    return [
      parseInt(digits.slice(0, 2), 16),
      parseInt(digits.slice(2, 4), 16),
      parseInt(digits.slice(4, 6), 16),
    ];
  }
  const short = raw.match(/^#([0-9a-f]{3})$/i);
  if (short) {
    const digits = short[1];
    return [
      parseInt(digits[0] + digits[0], 16),
      parseInt(digits[1] + digits[1], 16),
      parseInt(digits[2] + digits[2], 16),
    ];
  }
  const parts = (raw.match(/[\d.]+/g) || []).map(Number);
  if (parts.length >= 3 && parts.slice(0, 3).every((part) => Number.isFinite(part))) {
    return [parts[0], parts[1], parts[2]];
  }
  return fallback;
}

export function mixRgb(from: Rgb, to: Rgb, amount: number): Rgb {
  const t = Math.max(0, Math.min(1, amount));
  return [
    Math.round(from[0] + (to[0] - from[0]) * t),
    Math.round(from[1] + (to[1] - from[1]) * t),
    Math.round(from[2] + (to[2] - from[2]) * t),
  ];
}

export function rgb(color: Rgb): string {
  return `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
}

export interface PaletteTokens {
  textSoft?: string;
  background?: string;
  fontUi?: string;
  text2xs?: string;
}

export function buildGraphPalette(theme: ThemeName, tokens: PaletteTokens): GraphPalette {
  const light = theme === "light";
  const labelFont = tokens.fontUi?.trim() || "system-ui, sans-serif";
  const labelSize = parseFloat(tokens.text2xs || "") || 11;
  const labelSoft = parseCssColor(tokens.textSoft, light ? [23, 24, 26] : [254, 255, 255]);
  const background = parseCssColor(tokens.background, light ? [254, 255, 255] : [23, 24, 26]);
  const base = light
    ? {
        light: true,
        ink: [23, 24, 26] as Rgb,
        text: [23, 24, 26] as Rgb,
        edge: [23, 24, 26] as Rgb,
        dotIdle: [23, 24, 26] as Rgb,
        dotActive: [23, 24, 26] as Rgb,
        dotIsolated: [23, 24, 26] as Rgb,
        glow: [65, 118, 230] as Rgb,
        glowScale: 0.8,
      }
    : {
        light: false,
        ink: [254, 255, 255] as Rgb,
        text: [254, 255, 255] as Rgb,
        edge: [254, 255, 255] as Rgb,
        dotIdle: [254, 255, 255] as Rgb,
        dotActive: [254, 255, 255] as Rgb,
        dotIsolated: [254, 255, 255] as Rgb,
        glow: [122, 170, 255] as Rgb,
        glowScale: 0.7,
      };
  return {
    ...base,
    labelFont,
    labelSize,
    labelSoft,
    background,
    ringMuted: mixRgb(background, base.ink, 0.24),
    ringSelected: mixRgb(background, base.ink, 0.66),
    ringFocus: mixRgb(background, base.ink, 0.46),
  };
}

const TAU = Math.PI * 2;

/**
 * 128px circular-clipped, opaque glow sprite. Outside the circle stays
 * transparent so no square patch ever shows over the blurred backdrop.
 */
export function createGlowSprite(palette: GraphPalette): HTMLCanvasElement | null {
  const size = 128;
  const sprite = document.createElement("canvas");
  sprite.width = size;
  sprite.height = size;
  const ctx = sprite.getContext("2d");
  if (!ctx) return null;
  const center = size / 2;
  const strength = 0.46 * palette.glowScale;
  const glowCenter = mixRgb(palette.background, palette.glow, strength);
  const glowMiddle = mixRgb(palette.background, palette.glow, strength * 0.3);
  ctx.save();
  ctx.beginPath();
  ctx.arc(center, center, center - 0.5, 0, TAU);
  ctx.clip();
  ctx.fillStyle = rgb(palette.background);
  ctx.fillRect(0, 0, size, size);
  const glow = ctx.createRadialGradient(center, center, 0, center, center, center);
  glow.addColorStop(0, rgb(glowCenter));
  glow.addColorStop(0.36, rgb(glowMiddle));
  glow.addColorStop(1, rgb(palette.background));
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();
  return sprite;
}
