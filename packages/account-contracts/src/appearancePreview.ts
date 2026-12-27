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

type PreviewScheme = "light" | "dark";
type Transcript = NonNullable<SharedAppearancePayload["transcript"]>;
type LiveScene = NonNullable<SharedAppearancePayload["live"]>["scene"];
type ControlDensity = NonNullable<NonNullable<SharedAppearancePayload["layout"]>["controlDensity"]>;

export interface AppearanceWorkbenchPreview extends Pick<
  AppearanceMiniaturePalette,
  "canvas" | "sidebar" | "card" | "text" | "accent" | "accentText" | "gradientCss" | "swatches"
> {
  border: string;
  muted: string;
  resolvedScheme: PreviewScheme;
  sidebarAlpha: number;
  mainAlpha: number;
  panelBlurPx: number;
  selectionFill: string;
  hoverFill: string;
  stripeFill: string | null;
  diffAdded: string;
  diffRemoved: string;
  fileToneColor: string;
  replySurfaceMode: NonNullable<Transcript["transcriptSurface"]>;
  replySurfaceBg: string;
  replySurfaceBlurPx: number;
  userBubbleBg: string;
  bodyInk: string;
  imageOpacity: number;
  imageBlurPx: number;
  imageVeil: boolean;
  liveScene: LiveScene;
  liveIntensity: number;
  liveTintCss: string | null;
  interfaceFontFamily: string | null;
  codeFontFamily: string | null;
  scaleFactor: number;
  density: ControlDensity;
  workingColor: string;
}

export const PREVIEW_SAMPLE = {
  windowTitle: "bycoda",
  search: "Search",
  sessions: [
    {
      title: "Polish appearance preview",
      active: true,
      branch: "main",
      added: "+26",
      removed: "−4",
    },
    { title: "Review workspace shortcuts", active: false },
    { title: "Update editor defaults", active: false },
  ],
  userMessage: "Can you tune the colors for a calmer workspace?",
  assistantHeader: "Opus 5.5",
  assistantReply:
    "The updated palette softens the sidebar and keeps the conversation easy to read.",
  inlineCode: "check:locales",
  fileChip: "theme.ts",
  composerPlaceholder: "Ask anything…",
} as const;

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
  schemeOverride?: PreviewScheme,
): AppearanceMiniaturePalette {
  const safe = SharedAppearanceReadPayloadSchema.parse(payload);
  return miniaturePalette(safe, (schemeOverride ?? safe.scheme) !== "dark");
}

function miniaturePalette(
  safe: SharedAppearancePayload,
  light: boolean,
): AppearanceMiniaturePalette {
  const { hue, saturation } = safe;
  const ground = hsl(hue, saturation * (light ? 0.2 : 1), light ? 98.6 : safe.darkLightness);
  const canvas = safe.canvasBackground === "tinted" ? ground : light ? WHITE : BLACK;
  const depth = safe.canvasBackground === "tinted" ? safe.darkLightness : 0;
  const layerBase = light
    ? ground
    : hsl(hue, saturation * Math.min(1, depth / 4), Math.max(depth, 4));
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

const diffColors = {
  default: { light: ["#1a7f37", "#cf222e"], dark: ["#3fb950", "#f85149"] },
  colorblind: { light: ["#0550ae", "#953800"], dark: ["#79c0ff", "#ffa657"] },
  "high-contrast": { light: ["#032563", "#471700"], dark: ["#cae8ff", "#ffdfb6"] },
} as const;

const fileToneColors = {
  info: { light: "#0969da", dark: "#79c0ff" },
  success: { light: "#1a7f37", dark: "#56d364" },
  teal: { light: "#087e83", dark: "#56d4dd" },
  warning: { light: "#8a5900", dark: "#e3b341" },
  danger: { light: "#cf222e", dark: "#ff7b72" },
  feature: { light: "#8250df", dark: "#d2a8ff" },
  orchestration: { light: "#a54500", dark: "#ffa657" },
} as const;

function rgba(color: string, alpha: number): string {
  const opacity = Math.round(alpha * 1000) / 1000;
  return `rgba(${rgb(color).join(", ")}, ${opacity})`;
}

function fileToneColor(
  transcript: SharedAppearancePayload["transcript"],
  palette: AppearanceMiniaturePalette,
  scheme: PreviewScheme,
): string {
  const tone = transcript?.fileToneCode ?? "info";
  if (transcript?.transcriptFileRefs === "plain" || tone === "neutral") return palette.textMuted;
  if (tone === "accent") return palette.accent;
  return fileToneColors[tone][scheme];
}

function previewFont(value: string | undefined, fallback: string): string | null {
  if (!value || value.trim().toLowerCase() === "system") return null;
  const generic = new Set(fallback.split(", "));
  const families = value
    .split(",")
    .map((family, index) => {
      const name = family.replace(/["']/g, "").trim();
      if (!name || (index === 0 && name.toLowerCase() === "system")) return "";
      return generic.has(name.toLowerCase()) ? "" : `"${name}"`;
    })
    .filter(Boolean);
  return families.length ? [...families, fallback].join(", ") : fallback;
}

function liveTint(
  scene: LiveScene,
  intensity: number,
  accent: string,
  canvas: string,
): string | null {
  if (scene === "none") return null;
  const glow = rgba(accent, intensity * 0.35);
  const shade = rgba(mix(accent, canvas, 0.45), intensity * 0.24);
  const tints = {
    threads: `linear-gradient(115deg, transparent 15%, ${glow} 48%, transparent 70%)`,
    silk: `radial-gradient(ellipse at 25% 80%, ${glow}, transparent 75%)`,
    "dark-veil": `linear-gradient(170deg, ${rgba(BLACK, intensity * 0.4)}, ${shade}, transparent)`,
    "soft-aurora": `radial-gradient(ellipse at 20% 0%, ${glow}, transparent 70%), radial-gradient(ellipse at 90% 35%, ${shade}, transparent 60%)`,
    "floating-lines": `linear-gradient(150deg, transparent 20%, ${shade} 32%, transparent 42%, ${glow} 62%, transparent 77%)`,
    "neural-tree": `radial-gradient(ellipse at 50% 100%, ${glow}, transparent 69%)`,
    "latent-face": `radial-gradient(ellipse at 50% 48%, ${shade}, transparent 62%)`,
    "code-visage": `radial-gradient(ellipse at 68% 45%, ${glow}, transparent 55%)`,
    "serene-face": `radial-gradient(ellipse at 57% 37%, ${shade}, transparent 72%)`,
    "dot-mask": `radial-gradient(ellipse at 50% 46%, ${glow}, ${shade} 24%, transparent 42%)`,
    "thought-weaver": `radial-gradient(ellipse at 35% 35%, ${glow}, transparent 56%), radial-gradient(ellipse at 75% 70%, ${shade}, transparent 59%)`,
    "ascii-mask": `radial-gradient(ellipse at 45% 55%, ${glow}, transparent 50%)`,
    "dot-grid": `radial-gradient(circle at 22% 24%, ${shade}, transparent 58%)`,
    "code-rain": `linear-gradient(180deg, ${glow}, ${shade} 35%, transparent 90%)`,
    trace: `linear-gradient(90deg, ${glow}, transparent 25%, transparent 75%, ${shade})`,
    contour: `radial-gradient(ellipse at 0% 100%, ${glow}, transparent 32%), radial-gradient(ellipse at 100% 0%, ${shade}, transparent 32%)`,
    flux: `radial-gradient(ellipse at 8% 60%, ${shade}, transparent 26%), radial-gradient(ellipse at 92% 40%, ${glow}, transparent 26%)`,
    orbit: `radial-gradient(ellipse at 0% 100%, transparent 8%, ${glow} 18%, transparent 30%)`,
    hive: `radial-gradient(circle at 90% 20%, ${glow}, transparent 24%), radial-gradient(circle at 5% 70%, ${shade}, transparent 22%)`,
    helix: `linear-gradient(80deg, transparent, ${glow} 12%, transparent 28%, transparent 72%, ${shade} 88%, transparent)`,
    starmap: `radial-gradient(circle at 13% 32%, ${glow}, transparent 18%), radial-gradient(circle at 87% 68%, ${shade}, transparent 20%)`,
    spectrum: `linear-gradient(90deg, ${shade}, ${glow} 8%, transparent 23%, transparent 77%, ${glow} 92%, ${shade})`,
    ripples: `radial-gradient(ellipse at 9% 65%, transparent 5%, ${glow} 9%, transparent 12%, ${shade} 15%, transparent 19%)`,
    bloom: `radial-gradient(circle at 6% 62%, ${glow}, ${shade} 13%, transparent 25%)`,
    cubes: `linear-gradient(120deg, ${glow}, transparent 29%, transparent 71%, ${shade})`,
    meteor: `linear-gradient(135deg, transparent 8%, ${glow} 10%, transparent 16%, transparent 80%, ${shade} 84%, transparent 90%)`,
    tide: `radial-gradient(ellipse at 0% 110%, ${glow}, transparent 36%), radial-gradient(ellipse at 100% -10%, ${shade}, transparent 36%)`,
    eclipse: `radial-gradient(circle at 10% 50%, transparent 7%, ${glow} 8%, ${shade} 11%, transparent 20%)`,
    skyline: `linear-gradient(0deg, ${glow}, ${shade} 22%, transparent 48%)`,
    peaks: `linear-gradient(155deg, transparent 58%, ${shade} 70%, ${glow}), linear-gradient(205deg, transparent 62%, ${shade} 78%)`,
    pines: `linear-gradient(90deg, ${shade}, transparent 30%, transparent 70%, ${shade}), linear-gradient(0deg, ${glow}, transparent 30%)`,
    flock: `radial-gradient(ellipse at 86% 24%, ${glow}, transparent 22%), radial-gradient(ellipse at 12% 46%, ${shade}, transparent 18%)`,
    crosses: `linear-gradient(45deg, ${shade}, transparent 34%, transparent 66%, ${glow})`,
    halftone: `radial-gradient(circle at 92% 88%, ${glow}, ${shade} 24%, transparent 34%)`,
    facets: `conic-gradient(from 40deg at 8% 50%, ${glow}, transparent 25%, ${shade} 50%, transparent 75%)`,
  } satisfies Record<Exclude<LiveScene, "none">, string>;
  return tints[scene];
}

/** Resolves CSS values for the same static workbench in each account client. */
export function appearanceWorkbenchPreview(
  payload: SharedAppearancePayload,
  schemeOverride?: PreviewScheme,
): AppearanceWorkbenchPreview {
  const safe = SharedAppearanceReadPayloadSchema.parse(payload);
  const resolvedScheme = (schemeOverride ?? safe.scheme) === "dark" ? "dark" : "light";
  const light = resolvedScheme === "light";
  const palette = miniaturePalette(safe, light);
  const { cardBorder, textMuted, selection, messageBg, ...colors } = palette;
  const { accent, canvas, card, sidebar, text } = colors;
  const { glass, layout, background, transcript, working } = safe;
  const [diffAdded, diffRemoved] = diffColors[safe.diffPalette ?? "default"][resolvedScheme];
  const stripes = layout?.stripes;
  const stripeTone = stripes?.tone ?? "subtle";
  const stripeFill = stripes?.sessions
    ? { subtle: mix(sidebar, text, 0.22), medium: mix(sidebar, text, 0.45), accent }[stripeTone]
    : null;
  const replySurfaceMode = transcript?.transcriptSurface ?? "reply";
  const liveScene = safe.live?.scene ?? "none";
  const liveIntensity = safe.live?.intensity ?? 0;
  const liveInk = {
    neutral: hsl(0, 0, light ? 13 : 92),
    theme: hsl(safe.hue, Math.max(safe.saturation, 40), 60),
    accent,
  }[safe.live?.color ?? "accent"];
  const workingColor =
    working?.color === "custom"
      ? (working.customColor ?? accent)
      : working?.color === "theme"
        ? accent
        : fileToneColors.info[resolvedScheme];

  return {
    ...colors,
    border: cardBorder,
    muted: textMuted,
    resolvedScheme,
    sidebarAlpha: Math.max(0.7, glass?.sidebarOpacity ?? 1),
    mainAlpha: Math.max(0.7, glass?.mainOpacity ?? 1),
    panelBlurPx: safe.panelBlur ?? 0,
    selectionFill: selection,
    hoverFill: safe.interactionTint
      ? mix(sidebar, selection, 0.55)
      : mix(sidebar, mix(text, accent, 0.5), light ? 0.07 : 0.05),
    stripeFill,
    diffAdded,
    diffRemoved,
    fileToneColor: fileToneColor(transcript, palette, resolvedScheme),
    replySurfaceMode,
    replySurfaceBg: rgba(
      card,
      replySurfaceMode === "off" ? 0 : (transcript?.transcriptSurfaceOpacity ?? 36) / 100,
    ),
    replySurfaceBlurPx:
      replySurfaceMode === "off" ? 0 : (transcript?.transcriptSurfaceBlur ?? 0) / 2,
    userBubbleBg: (transcript?.userMessageOpacity ?? 42) === 0 ? "transparent" : messageBg,
    bodyInk: mix(
      card,
      text,
      Math.min(1, ((transcript?.transcriptBodyInk ?? 92) * (safe.contrast ?? 100)) / 10_000),
    ),
    imageOpacity: background?.sessionOpacity ?? 0.28,
    imageBlurPx: background?.blur ?? 0,
    imageVeil: background?.veil ?? true,
    liveScene,
    liveIntensity,
    liveTintCss: liveTint(liveScene, liveIntensity, liveInk, canvas),
    interfaceFontFamily: previewFont(safe.interfaceFont, "system-ui, sans-serif"),
    codeFontFamily: previewFont(safe.codeFont, "ui-monospace, monospace"),
    scaleFactor: Math.min(1.15, Math.max(0.85, layout?.uiScale ?? 1)),
    density: layout?.controlDensity ?? "comfortable",
    workingColor,
  };
}
