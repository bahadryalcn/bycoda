import { SharedAppearanceReadPayloadSchema, type SharedAppearancePayload } from "./appearances.ts";

export interface AppearanceMiniaturePalette {
  canvas: string;
  sidebar: string;
  card: string;
  cardBorder: string;
  text: string;
  textMuted: string;
  accent: string;
  accentText: string;
  selection: string;
  messageBg: string;
  gradientCss: string | null;
  swatches: string[];
}

const BLACK = "#000000";
const WHITE = "#ffffff";
const DEFAULT_ACCENT = "#a3acb8";

function hex(channels: number[]): string {
  return (
    "#" + channels.map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")
  );
}

function rgb(color: string): number[] {
  return [1, 3, 5].map((offset) => Number.parseInt(color.slice(offset, offset + 2), 16));
}

function mix(base: string, tint: string, amount: number): string {
  const tinted = rgb(tint);
  return hex(rgb(base).map((channel, index) => channel + (tinted[index]! - channel) * amount));
}

function hsl(hue: number, saturation: number, lightness: number): string {
  const light = lightness / 100;
  const amplitude = (saturation / 100) * Math.min(light, 1 - light);
  return hex(
    [0, 8, 4].map((offset) => {
      const sector = (offset + hue / 30) % 12;
      return 255 * (light - amplitude * Math.max(-1, Math.min(sector - 3, 9 - sector, 1)));
    }),
  );
}

function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function accentColors(raw: string, strong: boolean): { accent: string; accentText: string } {
  let accent = raw;
  const light = luminance(accent);
  const darkInkRatio = (light + 0.05) / 0.05;
  const lightInkRatio = 1.05 / (light + 0.05);
  const accentText = darkInkRatio >= lightInkRatio ? BLACK : WHITE;
  if (strong && Math.max(darkInkRatio, lightInkRatio) < 7) {
    const target = accentText === BLACK ? WHITE : BLACK;
    for (let step = 1; step <= 20; step++) {
      accent = mix(raw, target, step / 20);
      const fill = luminance(accent) + 0.05;
      if ((accentText === BLACK ? fill / 0.05 : 1.05 / fill) >= 7) break;
    }
  }
  return { accent, accentText };
}

function gradientImage(
  gradient: SharedAppearancePayload["gradient"],
  canvas: string,
): string | null {
  if (!gradient || gradient.enabled === false || gradient.strength === 0) return null;
  const stops = [...gradient.stops]
    .sort((a, b) => a.position - b.position)
    .map((stop) => ({
      color: mix(canvas, stop.color, gradient.strength / 100),
      position: stop.position,
    }));
  const first = stops[0]!;
  if (gradient.style === "solid" || stops.length === 1) {
    return `linear-gradient(${first.color}, ${first.color})`;
  }
  if (gradient.style === "mesh") {
    const base = stops[stops.length - 1]!;
    const layers = stops
      .slice(0, -1)
      .map(
        ({ color, position }, index) =>
          `radial-gradient(ellipse at ${15 + position * 0.7}% ${index % 2 === 0 ? 20 : 80}%, ${color}, transparent 65%)`,
      );
    return [...layers, `linear-gradient(${gradient.angle}deg, ${base.color}, ${first.color})`].join(
      ", ",
    );
  }
  const colors = stops.map(({ color, position }) => `${color} ${position}%`).join(", ");
  return gradient.style === "radial"
    ? `radial-gradient(ellipse at center, ${colors})`
    : `linear-gradient(${gradient.angle}deg, ${colors})`;
}

/** Resolves system to light by default, so the same payload renders identically on any host. */
export function appearanceMiniature(
  payload: SharedAppearancePayload,
  schemeOverride?: "light" | "dark",
): AppearanceMiniaturePalette {
  const safe = SharedAppearanceReadPayloadSchema.parse(payload);
  const light = (schemeOverride ?? safe.scheme) !== "dark";
  const { hue, saturation } = safe;
  const ground = hsl(hue, saturation * (light ? 0.2 : 1), light ? 98.6 : safe.darkLightness);
  const canvas = safe.canvasBackground === "tinted" ? ground : light ? WHITE : BLACK;
  const layerBase = light ? ground : hsl(hue, saturation, Math.max(safe.darkLightness, 4));
  const neutral = hsl(0, 0, light ? 13 : 92);
  const themeInk = hsl(hue, saturation * (light ? 0.35 : 1), light ? 13 : 92);
  const textColor = safe.textColor;
  const text =
    textColor?.source === "custom" && textColor.customColor
      ? textColor.customColor
      : textColor?.source === "neutral"
        ? neutral
        : themeInk;
  const layerStrength = (safe.surfaceContrast ?? 100) / 100;
  const sidebar = mix(layerBase, themeInk, (light ? 0.025 : 0.045) * layerStrength);
  const card = mix(layerBase, light ? WHITE : themeInk, 0.1 * layerStrength);
  const cardBorder = mix(card, themeInk, 0.12 * layerStrength);
  const contrast = (safe.contrast ?? 100) / 100;
  const textMuted = mix(card, text, Math.min(1, 0.65 * contrast));
  const { accent, accentText } = accentColors(
    safe.accent ?? DEFAULT_ACCENT,
    safe.accentReadability === "strong",
  );
  const tint = safe.interactionTint;
  const selectionTint =
    tint?.source === "theme"
      ? hsl(hue, Math.max(saturation, 40), 60)
      : tint?.source === "accent"
        ? (safe.accent ?? themeInk)
        : tint?.source === "custom"
          ? (tint.customColor ?? themeInk)
          : themeInk;
  const selection = mix(
    sidebar,
    selectionTint,
    ((light ? 0.12 : 0.08) * (tint?.strength ?? 100)) / 100,
  );
  const messageTint = safe.transcript?.messageColor === "neutral" ? neutral : accent;
  const messageBg = mix(card, messageTint, (safe.transcript?.userMessageOpacity ?? 42) / 400);

  return {
    canvas,
    sidebar,
    card,
    cardBorder,
    text,
    textMuted,
    accent,
    accentText,
    selection,
    messageBg,
    gradientCss: gradientImage(safe.gradient, canvas),
    swatches: [...new Set([canvas, sidebar, card, accent, text])],
  };
}
