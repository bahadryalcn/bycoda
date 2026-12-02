import { useEffect } from "react";
import { t } from "../../../../../shared/i18n";
import type { FileRefTone } from "../../../../../shared/lib/fileReferenceKind";
import { themePalette } from "../../../../../shared/theme/palette";
import { mixInOklab, solidAccentPair } from "../../../model/accentContrast";
import {
  isLightScheme,
  loadThemeDarkLightness,
  loadTranscriptLayout,
  resolveColorScheme,
} from "../../../model/appearance";
import {
  APPEARANCE_DEFAULTS,
  type AppearancePreferences,
} from "../../../model/appearancePreferences";
import {
  CODE_FONT_CATALOG,
  INTERFACE_FONT_CATALOG,
  fontFamilyValue,
} from "../../../model/fontCatalog";
import { registerBundledFont } from "../../../model/fontFaceLoader";
import { interactionStepPercent, loadInteractionTint } from "../../../model/interactionTint";
import {
  ensureAccentContrast,
  hslToHex,
  type ThemeSuggestion,
} from "../../../model/themeSuggestions";
import type { AppearanceSettings } from "../../useAppearanceSettings";

const width = 640;
const height = 320;

function previewFonts(look: ThemeSuggestion, prefs: Readonly<AppearancePreferences>) {
  const codeId = look.codeFont ?? prefs.codeFont;
  const terminal = look.typography;
  const source =
    terminal?.terminalFontSource ?? (terminal?.terminalFont ? "custom" : prefs.terminalFontSource);
  return {
    regular: fontFamilyValue(INTERFACE_FONT_CATALOG, look.interfaceFont ?? prefs.interfaceFont),
    code: fontFamilyValue(CODE_FONT_CATALOG, codeId),
    terminal: fontFamilyValue(
      CODE_FONT_CATALOG,
      source === "custom" ? terminal?.terminalFont || prefs.terminalFont || codeId : codeId,
    ),
    terminalWeight: terminal?.terminalWeight ?? prefs.terminalWeight,
  };
}

function fileTone(tone: FileRefTone, light: boolean, accent: string, ink: string) {
  if (tone === "accent") return accent;
  if (tone === "neutral") return ink;
  return themePalette[`${tone}${light ? "Light" : "Dark"}`];
}

/** Draws the same neutral sample that the model receives, with no conversation or desktop capture. */
function drawPreview(
  ctx: CanvasRenderingContext2D,
  look: ThemeSuggestion,
  appearance: AppearanceSettings,
) {
  const prefs = appearance.preferences ?? APPEARANCE_DEFAULTS;
  const light = look.scheme ? resolveColorScheme(look.scheme) === "light" : isLightScheme();
  const pure = (look.canvas ?? prefs.canvasBackground) === "pure";
  const base = hslToHex(
    look.hue,
    look.saturation * (light ? 0.2 : 1),
    light ? 98.6 : (look.darkLightness ?? loadThemeDarkLightness()),
  );
  const canvas = pure ? themePalette[light ? "canvasPureLight" : "canvasPureDark"] : base;
  const ink = hslToHex(look.hue, look.saturation * (light ? 0.35 : 1), light ? 13 : 92);
  const elevation = (look.interface?.surfaceContrast ?? prefs.surfaceContrast) / 100;
  const contrast = (look.interface?.contrast ?? prefs.contrast) / 100;
  const layerBase = light
    ? base
    : hslToHex(
        look.hue,
        look.saturation,
        Math.max(4, look.darkLightness ?? loadThemeDarkLightness()),
      );
  const surface = mixInOklab(layerBase, ink, (light ? 0.03 : 0.1) * elevation);
  const edge = mixInOklab(layerBase, ink, 0.08 * contrast);
  const accent = ensureAccentContrast(look.accent);
  const accentInk = solidAccentPair(
    accent,
    look.interface?.accentReadability ?? prefs.accentReadability,
  ).foreground;
  const { regular, code, terminal, terminalWeight } = previewFonts(look, prefs);
  const uiFont = regular ? `${JSON.stringify(regular)}, system-ui` : "system-ui";
  const mono = code ? `${JSON.stringify(code)}, monospace` : "monospace";
  const termFont = terminal ? `${JSON.stringify(terminal)}, monospace` : mono;
  const rect = (
    x: number,
    y: number,
    w: number,
    h: number,
    fill: string,
    r = 0,
    stroke?: string,
  ) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.stroke();
    }
  };
  const text = (
    value: string,
    x: number,
    y: number,
    color: string,
    size = 14,
    family = uiFont,
    weight = 400,
    maxWidth = 415,
  ) => {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px ${family}`;
    ctx.fillText(value, x, y, maxWidth);
  };
  const chat = look.chat;
  const existingTint = loadInteractionTint();
  const tint = look.interface?.tintSource ?? existingTint.source;
  const customTint = look.interface?.tintColor ?? existingTint.customColor;
  const tintInk =
    tint === "accent"
      ? accent
      : tint === "custom" && customTint
        ? customTint
        : tint === "theme"
          ? hslToHex(look.hue, Math.max(40, look.saturation), 60)
          : ink;
  const steps = interactionStepPercent(
    light,
    look.interface?.interactionStrength ?? existingTint.strength,
  );
  const softInk = mixInOklab(canvas, ink, (chat?.chromeInk ?? prefs.transcriptChromeInk) / 100);
  const body = mixInOklab(canvas, ink, (chat?.bodyInk ?? prefs.transcriptBodyInk) / 100);

  rect(0, 0, width, height, canvas);
  if (look.gradient && look.background?.workspaceArtworkEnabled !== false) {
    const radians = ((look.gradient.angle - 90) * Math.PI) / 180;
    const center = 400;
    const radius = 280;
    const gradient =
      look.gradient.type === "radial"
        ? ctx.createRadialGradient(center, height / 2, 0, center, height / 2, radius)
        : ctx.createLinearGradient(
            center - Math.cos(radians) * radius,
            height / 2 - Math.sin(radians) * radius,
            center + Math.cos(radians) * radius,
            height / 2 + Math.sin(radians) * radius,
          );
    const artworkStrength = (look.background?.workspaceArtworkStrength ?? 45) / 200;
    look.gradient.stops.forEach((stop, index, all) =>
      gradient.addColorStop(index / (all.length - 1), mixInOklab(canvas, stop, artworkStrength)),
    );
    ctx.fillStyle =
      look.gradient.type === "solid"
        ? mixInOklab(canvas, look.gradient.stops[0]!, artworkStrength)
        : gradient;
    ctx.fillRect(160, 38, width - 160, height - 38);
  }
  rect(0, 0, width, 38, surface);
  rect(0, 38, width, 1, edge);
  rect(160, 39, 1, height - 39, edge);
  text("bycoda", 16, 25, ink, 15, uiFont, 600);
  text(t("Sessions"), 16, 64, softInk, 13);
  rect(10, 75, 140, 31, mixInOklab(canvas, tintInk, steps.selected / 100), 6);
  text(t("Selected"), 20, 95, ink, 14, uiFont, 500, 125);
  rect(10, 111, 140, 31, mixInOklab(canvas, tintInk, steps.hover / 100), 6);
  text(t("Hover"), 20, 131, ink, 14, uiFont, 400, 125);
  text(t("Rest"), 20, 167, softInk, 14, uiFont, 400, 125);
  const terminalSize = look.typography?.terminalSize ?? prefs.terminalSize;
  const terminalLine =
    terminalSize * (look.typography?.terminalLineHeight ?? prefs.terminalLineHeight);
  rect(10, 224, 140, 77, surface, 6, edge);
  text(t("Terminal"), 20, 242, softInk, 12, uiFont, 500, 120);
  text("$ pnpm test", 20, 244 + terminalLine, body, terminalSize, termFont, terminalWeight, 120);
  text(
    "✓  24 passed",
    20,
    244 + terminalLine * 2,
    themePalette[light ? "successLight" : "successDark"],
    terminalSize,
    termFont,
    terminalWeight,
    120,
  );
  const columnX = (chat?.width ?? prefs.chatWidth) === "comfortable" ? 193 : 175;
  const columnW = width - columnX - 18;
  const bubbleW = Math.min(232, columnW - 20);
  const bubbleInk = (chat?.messageColor ?? prefs.messageColor) === "theme" ? tintInk : ink;
  const reading = chat?.surface ?? prefs.transcriptSurface;
  const readingFill = mixInOklab(
    canvas,
    surface,
    (chat?.surfaceOpacity ?? prefs.transcriptSurfaceOpacity) / 100,
  );
  if (reading === "column") rect(columnX - 6, 55, columnW + 5, 199, readingFill, 8);
  const bubbleX =
    (chat?.layout ?? loadTranscriptLayout()) === "full" ? columnX : columnX + columnW - bubbleW;
  rect(
    bubbleX,
    63,
    bubbleW,
    30,
    mixInOklab(canvas, bubbleInk, (chat?.userMessageOpacity ?? prefs.userMessageOpacity) / 430),
    7,
  );
  text(t("Message"), bubbleX + 10, 83, ink, 14, uiFont, 400, bubbleW - 20);
  if (reading === "reply") rect(columnX, 107, columnW, 137, readingFill, 8);
  text(t("Worked for 14s"), columnX + 12, 130, softInk, 13);
  text(t("All tests pass now."), columnX + 12, 156, body, 17, uiFont, 600, columnW - 22);
  text(
    "math.ts · L14",
    columnX + 12,
    179,
    (chat?.fileRefs ?? prefs.transcriptFileRefs) === "plain"
      ? ink
      : mixInOklab(
          ink,
          fileTone(chat?.fileToneCode ?? prefs.fileToneCode, light, accent, ink),
          0.78,
        ),
    13,
    mono,
  );
  const cards = chat?.cards ?? prefs.transcriptCards;
  rect(
    columnX + 10,
    191,
    columnW - 20,
    40,
    cards === "outline" ? canvas : surface,
    5,
    cards === "inset" ? undefined : edge,
  );
  text(
    "const sum = (a, b) => a + b;",
    columnX + 19,
    216,
    body,
    look.typography?.codeSize ?? prefs.codeSize,
    mono,
  );
  rect(columnX, 264, columnW, 37, surface, 7, edge);
  text(t("Write a message"), columnX + 10, 287, softInk, 13, uiFont, 400, columnW - 105);
  rect(columnX + columnW - 76, 269, 71, 27, accent, 5);
  text(t("Send"), columnX + columnW - 67, 287, accentInk, 13, uiFont, 600, 54);
}

export function ThemeReviewPreview({
  appearance,
  look,
  canvas,
}: {
  appearance: AppearanceSettings;
  look: ThemeSuggestion;
  canvas: React.RefObject<HTMLCanvasElement | null>;
}) {
  // Render the sample again when the selected design or its requested fonts load.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- draws into the canvas DOM node and redraws once its fonts finish loading
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    // A newer design replaces this one; its late font load must not draw over it.
    let current = true;
    drawPreview(ctx, look, appearance);
    const { regular, code, terminal, terminalWeight } = previewFonts(
      look,
      appearance.preferences ?? APPEARANCE_DEFAULTS,
    );
    const faces = [
      { family: regular, weight: 400 },
      { family: regular, weight: 600 },
      { family: code, weight: 400 },
      { family: terminal, weight: terminalWeight },
    ];
    const pending = faces.flatMap(({ family, weight }) => {
      if (!family || !document.fonts) return [];
      registerBundledFont(family);
      return [document.fonts.load(`${weight} 14px ${JSON.stringify(family)}`)];
    });
    void Promise.allSettled(pending)
      .then(() => {
        if (current) drawPreview(ctx, look, appearance);
      })
      .catch(console.error);
    return () => {
      current = false;
    };
  }, [appearance, canvas, look]);
  return (
    <canvas
      ref={canvas}
      width={width}
      height={height}
      className="theme-review-canvas"
      role="img"
      aria-label={t("Conversation preview for {p0}", { p0: look.name })}
    />
  );
}
