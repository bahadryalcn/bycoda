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
import { darkLayerBase } from "../../../model/textInk";
import { resolveFontFamily } from "../../../model/fontPreference";
import { interactionStepPercent, loadInteractionTint } from "../../../model/interactionTint";
import { EDGE_SCENES } from "../../../model/themeRanges";
import { THEME_IMAGE_DEFAULTS } from "../../../model/themeSuggestionFields";
import {
  ensureAccentContrast,
  hslToHex,
  type ThemeSuggestion,
} from "../../../model/themeSuggestions";
import { drawEdgePattern } from "../../live-background/edgeScenes";
import { loadLiveBackgroundColor } from "../../../model/liveBackground";
import type { AppearanceSettings } from "../../useAppearanceSettings";

export const COMPOSITE_WIDTH = 1280;
export const COMPOSITE_HEIGHT = 720;
const MAX_PREVIEW_BASE64_CHARS = 175_000;

type ImageLike = HTMLImageElement | ImageBitmap;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function parseHex(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function rgbaOf(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(4)})`;
}

function mixSrgb(fromHex: string, towardHex: string, amount: number): string {
  const factor = clamp(amount, 0, 1);
  const a = parseHex(fromHex);
  const b = parseHex(towardHex);
  return `#${a
    .map((v, i) =>
      clamp(Math.round(v + (b[i]! - v) * factor), 0, 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function resolvePreviewFonts(look: ThemeSuggestion, prefs: Readonly<AppearancePreferences>) {
  const codeId = look.codeFont ?? prefs.codeFont;
  const terminal = look.typography;
  const source =
    terminal?.terminalFontSource ?? (terminal?.terminalFont ? "custom" : prefs.terminalFontSource);
  return {
    regular: resolveFontFamily(look.interfaceFont ?? prefs.interfaceFont),
    code: resolveFontFamily(codeId),
    terminal: resolveFontFamily(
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

function imageDimensions(img: ImageLike): { w: number; h: number } {
  if ("naturalWidth" in img) {
    return { w: img.naturalWidth || img.width, h: img.naturalHeight || img.height };
  }
  return { w: img.width, h: img.height };
}

/** Cover-fit draw with optional downscale/upscale blur (portable across WKWebView and WebView2). */
function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: ImageLike,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  blurPx: number,
  opacity: number,
) {
  const { w: sw, h: sh } = imageDimensions(img);
  if (sw <= 0 || sh <= 0 || opacity <= 0) return;
  const scale = Math.max(dw / sw, dh / sh);
  const cropW = dw / scale;
  const cropH = dh / scale;
  const sx = (sw - cropW) / 2;
  const sy = (sh - cropH) / 2;

  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.globalAlpha = clamp(opacity, 0, 1);

  if (blurPx > 0.5 && typeof document !== "undefined") {
    // Downscaling by a factor proportional to blurPx approximates Gaussian blur cleanly everywhere.
    const factor = clamp(1 + blurPx * 0.45, 1.5, 14);
    const tmpW = Math.max(12, Math.round(dw / factor));
    const tmpH = Math.max(8, Math.round(dh / factor));
    const off = document.createElement("canvas");
    off.width = tmpW;
    off.height = tmpH;
    const offCtx = off.getContext("2d");
    if (offCtx) {
      offCtx.imageSmoothingEnabled = true;
      offCtx.imageSmoothingQuality = "high";
      offCtx.drawImage(img, sx, sy, cropW, cropH, 0, 0, tmpW, tmpH);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(off, 0, 0, tmpW, tmpH, dx, dy, dw, dh);
      ctx.restore();
      return;
    }
  }

  ctx.drawImage(img, sx, sy, cropW, cropH, dx, dy, dw, dh);
  ctx.restore();
}

/** Simulates CSS backdrop-filter blur on a rounded rect by downscaling and redrawing the pane region. */
function drawBackdropBlurRect(
  ctx: CanvasRenderingContext2D,
  sourceCanvas: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  blurPx: number,
) {
  if (blurPx <= 0.5 || typeof document === "undefined") return;
  const factor = clamp(1 + blurPx * 0.5, 1.5, 12);
  const tmpW = Math.max(8, Math.round(w / factor));
  const tmpH = Math.max(8, Math.round(h / factor));
  const off = document.createElement("canvas");
  off.width = tmpW;
  off.height = tmpH;
  const offCtx = off.getContext("2d");
  if (!offCtx) return;
  offCtx.imageSmoothingEnabled = true;
  offCtx.imageSmoothingQuality = "high";
  offCtx.drawImage(sourceCanvas, x, y, w, h, 0, 0, tmpW, tmpH);

  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.clip();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(off, 0, 0, tmpW, tmpH, x, y, w, h);
  ctx.restore();
}

/** Draws a subtle static representation of a built-in live scene so preview and vision see its density. */
function drawLiveSceneBackdrop(
  ctx: CanvasRenderingContext2D,
  scene: string,
  intensityPercent: number,
  accent: string,
  ink: string,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const alpha = clamp(intensityPercent / 100, 0.05, 0.8);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  const edge = EDGE_SCENES.find((name) => name === scene);
  if (edge) {
    ctx.translate(x, y);
    drawEdgePattern(ctx, edge, w, h, 1.4, ink, accent, alpha);
    ctx.restore();
    return;
  }

  const grad = ctx.createRadialGradient(
    x + w * 0.55,
    y + h * 0.4,
    20,
    x + w * 0.5,
    y + h * 0.5,
    w * 0.65,
  );
  grad.addColorStop(0, rgbaOf(accent, alpha * 0.42));
  grad.addColorStop(0.55, rgbaOf(accent, alpha * 0.16));
  grad.addColorStop(1, "transparent");
  ctx.fillStyle = grad;
  ctx.fillRect(x, y, w, h);

  if (
    scene === "code-rain" ||
    scene === "latent-face" ||
    scene === "code-visage" ||
    scene === "ascii-mask"
  ) {
    ctx.fillStyle = rgbaOf(accent, alpha * 0.55);
    ctx.font = "400 13px monospace";
    for (let col = 0; col < 24; col++) {
      const cx = x + 28 + col * ((w - 56) / 24);
      const rows = 8 + ((col * 7) % 10);
      for (let row = 0; row < rows; row++) {
        const ch = (col + row) % 3 === 0 ? "1" : (col + row) % 3 === 1 ? "0" : ":";
        ctx.fillText(ch, cx, y + 36 + row * 28);
      }
    }
  } else if (scene === "dot-grid") {
    ctx.fillStyle = rgbaOf(ink, alpha * 0.35);
    for (let gx = x + 24; gx < x + w; gx += 32) {
      for (let gy = y + 24; gy < y + h; gy += 32) {
        ctx.beginPath();
        ctx.arc(gx, gy, 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else {
    ctx.strokeStyle = rgbaOf(accent, alpha * 0.4);
    ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      const baseY = y + h * (0.2 + i * 0.12);
      ctx.moveTo(x, baseY);
      ctx.bezierCurveTo(
        x + w * 0.3,
        baseY - 60 + i * 16,
        x + w * 0.7,
        baseY + 60 - i * 14,
        x + w,
        baseY - 12,
      );
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Draws a faithful 1280x720 sample of a candidate look mirroring `styles/transcript-surface.css`
 * and `styles/index.css`: real background image (with opacity, layer veil, blur), workspace gradient
 * (including mesh), live scene representation, reading surface + glass blur, user bubble, cards,
 * ink roles, colored file references, code card, and composer.
 */
export function drawLookComposite(
  ctx: CanvasRenderingContext2D,
  look: ThemeSuggestion,
  appearance: Pick<AppearanceSettings, "preferences">,
  image?: ImageLike | null,
) {
  const W = ctx.canvas.width || COMPOSITE_WIDTH;
  const H = ctx.canvas.height || COMPOSITE_HEIGHT;
  const sx = W / COMPOSITE_WIDTH;
  const sy = H / COMPOSITE_HEIGHT;

  ctx.save();
  ctx.scale(sx, sy);

  const prefs = appearance.preferences ?? APPEARANCE_DEFAULTS;
  const light = look.scheme ? resolveColorScheme(look.scheme) === "light" : isLightScheme();
  const pure = (look.canvas ?? prefs.canvasBackground) === "pure";
  const darkL = look.darkLightness ?? loadThemeDarkLightness();
  const tintBase = hslToHex(look.hue, look.saturation * (light ? 0.2 : 1), light ? 98.6 : darkL);
  const canvasColor = pure ? themePalette[light ? "canvasPureLight" : "canvasPureDark"] : tintBase;
  const ink = hslToHex(look.hue, look.saturation * (light ? 0.35 : 1), light ? 13 : 92);
  const elevation = (look.interface?.surfaceContrast ?? prefs.surfaceContrast) / 100;
  const contrast = (look.interface?.contrast ?? prefs.contrast) / 100;
  const layerBase = light ? tintBase : darkLayerBase(look.hue, look.saturation, pure ? 0 : darkL);
  const surface = mixInOklab(layerBase, ink, (light ? 0.03 : 0.09) * elevation);
  const edge = mixInOklab(layerBase, ink, 0.08 * contrast);
  const accent = ensureAccentContrast(look.accent);
  const accentInk = solidAccentPair(
    accent,
    look.interface?.accentReadability ?? prefs.accentReadability,
  ).foreground;

  const { regular, code, terminal, terminalWeight } = resolvePreviewFonts(look, prefs);
  const uiFont = regular ? `${JSON.stringify(regular)}, system-ui` : "system-ui";
  const mono = code ? `${JSON.stringify(code)}, monospace` : "monospace";
  const termFont = terminal ? `${JSON.stringify(terminal)}, monospace` : mono;

  const chat = look.chat;
  const themeInk = hslToHex(look.hue, Math.max(40, look.saturation), 60);
  const existingTint = loadInteractionTint();
  const tint = look.interface?.tintSource ?? existingTint.source;
  const customTint = look.interface?.tintColor ?? existingTint.customColor;
  const tintInk =
    tint === "accent"
      ? accent
      : tint === "custom" && customTint
        ? customTint
        : tint === "theme"
          ? themeInk
          : ink;
  const steps = interactionStepPercent(
    light,
    look.interface?.interactionStrength ?? existingTint.strength,
  );

  const hasImage = Boolean(image);
  const liveScene = !hasImage ? look.background?.liveScene : "none";
  const hasLive = Boolean(liveScene && liveScene !== "none");
  const hasArt = hasImage || hasLive;

  // Mirror transcript-surface.css ink hierarchy: emphasis >= body >= chrome (90% floor over art).
  const bodyPct = Math.min(100, (chat?.bodyInk ?? prefs.transcriptBodyInk) * contrast);
  const body = mixSrgb(tintBase, ink, bodyPct / 100);
  const chromePct = Math.max(chat?.chromeInk ?? prefs.transcriptChromeInk, hasArt ? 90 : 0);
  const softInk = mixSrgb(tintBase, body, chromePct / 100);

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
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  };
  const text = (
    value: string,
    x: number,
    y: number,
    color: string,
    size = 16,
    family = uiFont,
    weight = 400,
    maxWidth = 860,
  ) => {
    ctx.fillStyle = color;
    ctx.font = `${weight} ${size}px ${family}`;
    ctx.fillText(value, x, y, maxWidth);
  };

  const sidebarW = 290;
  const topBarH = 56;
  const paneX = sidebarW + 1;
  const paneY = topBarH + 1;
  const paneW = COMPOSITE_WIDTH - paneX;
  const paneH = COMPOSITE_HEIGHT - paneY;

  // 1. Base canvas fill
  rect(0, 0, COMPOSITE_WIDTH, COMPOSITE_HEIGHT, canvasColor);

  // 2. Workspace artwork gradient (linear, radial, mesh, solid)
  if (look.gradient && look.background?.workspaceArtworkEnabled !== false) {
    const strength = clamp((look.background?.workspaceArtworkStrength ?? 45) / 100, 0, 1);
    const [a, b, c] = look.gradient.stops;
    ctx.save();
    ctx.beginPath();
    ctx.rect(paneX, paneY, paneW, paneH);
    ctx.clip();
    if (look.gradient.type === "solid") {
      ctx.fillStyle = mixInOklab(canvasColor, a, strength * 0.65);
      ctx.fillRect(paneX, paneY, paneW, paneH);
    } else if (look.gradient.type === "mesh") {
      const radians = ((look.gradient.angle - 90) * Math.PI) / 180;
      const lin = ctx.createLinearGradient(
        paneX + paneW / 2 - Math.cos(radians) * paneW * 0.5,
        paneY + paneH / 2 - Math.sin(radians) * paneH * 0.5,
        paneX + paneW / 2 + Math.cos(radians) * paneW * 0.5,
        paneY + paneH / 2 + Math.sin(radians) * paneH * 0.5,
      );
      lin.addColorStop(0, mixInOklab(canvasColor, c, strength * 0.55));
      lin.addColorStop(1, mixInOklab(canvasColor, a, strength * 0.55));
      ctx.fillStyle = lin;
      ctx.fillRect(paneX, paneY, paneW, paneH);
      const r1 = ctx.createRadialGradient(
        paneX + paneW * 0.15,
        paneY + paneH * 0.2,
        10,
        paneX + paneW * 0.15,
        paneY + paneH * 0.2,
        paneW * 0.65,
      );
      r1.addColorStop(0, rgbaOf(a, strength * 0.45));
      r1.addColorStop(1, "transparent");
      ctx.fillStyle = r1;
      ctx.fillRect(paneX, paneY, paneW, paneH);
      const r2 = ctx.createRadialGradient(
        paneX + paneW * 0.85,
        paneY + paneH * 0.8,
        10,
        paneX + paneW * 0.85,
        paneY + paneH * 0.8,
        paneW * 0.65,
      );
      r2.addColorStop(0, rgbaOf(b, strength * 0.45));
      r2.addColorStop(1, "transparent");
      ctx.fillStyle = r2;
      ctx.fillRect(paneX, paneY, paneW, paneH);
    } else {
      const centerX = paneX + paneW / 2;
      const centerY = paneY + paneH / 2;
      const radius = Math.max(paneW, paneH) * 0.6;
      const radians = ((look.gradient.angle - 90) * Math.PI) / 180;
      const gradient =
        look.gradient.type === "radial"
          ? ctx.createRadialGradient(centerX, centerY, 0, centerX, centerY, radius)
          : ctx.createLinearGradient(
              centerX - Math.cos(radians) * radius,
              centerY - Math.sin(radians) * radius,
              centerX + Math.cos(radians) * radius,
              centerY + Math.sin(radians) * radius,
            );
      look.gradient.stops.forEach((stop, index, all) =>
        gradient.addColorStop(
          index / Math.max(1, all.length - 1),
          mixInOklab(canvasColor, stop, strength * 0.6),
        ),
      );
      ctx.fillStyle = gradient;
      ctx.fillRect(paneX, paneY, paneW, paneH);
    }
    ctx.restore();
  }

  // 3. Real background image or live scene layer
  if (image) {
    const imgSettings = { ...THEME_IMAGE_DEFAULTS, ...look.image };
    const effectiveOpacity =
      imgSettings.layer === false ? 1 : clamp((imgSettings.sessionOpacity ?? 18) / 100, 0.05, 1);
    drawCoverImage(ctx, image, paneX, paneY, paneW, paneH, imgSettings.blur ?? 0, effectiveOpacity);
  } else if (hasLive && liveScene) {
    drawLiveSceneBackdrop(
      ctx,
      liveScene,
      look.background?.liveIntensity ?? 35,
      { neutral: ink, theme: themeInk, accent }[
        look.background?.liveColor ?? loadLiveBackgroundColor()
      ],
      ink,
      paneX,
      paneY,
      paneW,
      paneH,
    );
  }

  // 4. Chrome: top bar + sidebar + hairline borders
  rect(0, 0, COMPOSITE_WIDTH, topBarH, surface);
  rect(0, topBarH, COMPOSITE_WIDTH, 1, edge);
  rect(sidebarW, topBarH + 1, 1, COMPOSITE_HEIGHT - topBarH - 1, edge);
  text("bycoda", 24, 35, ink, 20, uiFont, 600);
  text(t("Sessions"), 24, 96, softInk, 15, uiFont, 500);
  rect(16, 114, sidebarW - 32, 46, mixInOklab(canvasColor, tintInk, steps.selected / 100), 9);
  text(t("Selected"), 32, 143, ink, 17, uiFont, 500, sidebarW - 64);
  rect(16, 168, sidebarW - 32, 46, mixInOklab(canvasColor, tintInk, steps.hover / 100), 9);
  text(t("Hover"), 32, 197, ink, 17, uiFont, 400, sidebarW - 64);
  text(t("Rest"), 32, 249, softInk, 17, uiFont, 400, sidebarW - 64);

  // Terminal panel in sidebar
  const terminalSize = Math.round((look.typography?.terminalSize ?? prefs.terminalSize) * 1.15);
  const terminalLine = Math.round(
    terminalSize * (look.typography?.terminalLineHeight ?? prefs.terminalLineHeight) * 1.35,
  );
  rect(16, 520, sidebarW - 32, 170, surface, 10, edge);
  text(t("Terminal"), 32, 550, softInk, 14, uiFont, 500, sidebarW - 64);
  text(
    "$ pnpm test",
    32,
    558 + terminalLine,
    body,
    terminalSize,
    termFont,
    terminalWeight,
    sidebarW - 64,
  );
  text(
    "✓  24 passed",
    32,
    558 + terminalLine * 2,
    themePalette[light ? "successLight" : "successDark"],
    terminalSize,
    termFont,
    terminalWeight,
    sidebarW - 64,
  );

  // 5. Chat column geometry
  const widthMode = chat?.width ?? prefs.chatWidth;
  const padX = widthMode === "comfortable" ? 96 : widthMode === "wide" ? 48 : 24;
  const colX = paneX + padX;
  const colW = paneW - padX * 2;
  const bubbleW = Math.min(460, colW - 40);

  // Surface color mirrors transcript-surface.css:13 and :84-90
  const surfaceBaseColor =
    (chat?.messageColor ?? prefs.messageColor) === "neutral"
      ? themePalette[light ? "canvasPureLight" : "canvasPureDark"]
      : canvasColor;
  const readingMode = chat?.surface ?? prefs.transcriptSurface;
  const surfaceAlpha = clamp((chat?.surfaceOpacity ?? prefs.transcriptSurfaceOpacity) / 100, 0, 1);
  const surfaceBlur = hasImage ? (chat?.surfaceBlur ?? prefs.transcriptSurfaceBlur) : 0;
  const surfaceFill = rgbaOf(surfaceBaseColor, surfaceAlpha);

  if (readingMode === "column") {
    if (surfaceBlur > 0) {
      drawBackdropBlurRect(ctx, ctx.canvas, colX - 16, 84, colW + 32, 504, 14, surfaceBlur);
    }
    rect(colX - 16, 84, colW + 32, 504, surfaceFill, 14);
  }

  // User message bubble: mirrors transcript-surface.css:67-71
  const bubbleX =
    (chat?.layout ?? loadTranscriptLayout()) === "full" ? colX : colX + colW - bubbleW;
  const userOpacity = chat?.userMessageOpacity ?? prefs.userMessageOpacity;
  if (userOpacity > 0) {
    if (surfaceBlur > 0) {
      drawBackdropBlurRect(ctx, ctx.canvas, bubbleX, 102, bubbleW, 56, 12, surfaceBlur);
    }
    rect(bubbleX, 102, bubbleW, 56, rgbaOf(ink, (userOpacity * 0.1786) / 100), 12);
  }
  text(
    t("Run the tests and fix what fails."),
    bubbleX + 18,
    136,
    ink,
    17,
    uiFont,
    400,
    bubbleW - 36,
  );

  // Assistant reply reading surface
  const replyY = 186;
  const replyH = 382;
  if (readingMode === "reply") {
    if (surfaceBlur > 0) {
      drawBackdropBlurRect(ctx, ctx.canvas, colX, replyY, colW, replyH, 14, surfaceBlur);
    }
    rect(colX, replyY, colW, replyH, surfaceFill, 14);
  }

  const innerX = colX + 24;
  const innerW = colW - 48;
  text(t("Worked for 14s"), innerX, replyY + 38, softInk, 16, uiFont, 400, innerW);
  text(t("All tests pass now."), innerX, replyY + 84, body, 24, uiFont, 600, innerW);
  text(
    t("I also added a regression test so it stays fixed."),
    innerX,
    replyY + 118,
    body,
    17,
    uiFont,
    400,
    innerW,
  );

  // File reference chip
  const fileRefColor =
    (chat?.fileRefs ?? prefs.transcriptFileRefs) === "plain"
      ? ink
      : mixInOklab(
          ink,
          fileTone(chat?.fileToneCode ?? prefs.fileToneCode, light, accent, ink),
          0.78,
        );
  text("math.ts, L14", innerX, replyY + 158, fileRefColor, 16, mono, 400, innerW);

  // Code card: mirrors transcript-surface.css:20-25 and :127-139
  const cardsMode = chat?.cards ?? prefs.transcriptCards;
  const cardFill =
    cardsMode === "outline"
      ? "transparent"
      : cardsMode === "solid"
        ? surface
        : readingMode === "off"
          ? rgbaOf(surfaceBaseColor, 0.72)
          : rgbaOf(ink, 0.05 * elevation);
  const cardBorder = rgbaOf(ink, 0.12);
  rect(innerX, replyY + 184, innerW, 96, cardFill, 10, cardBorder);
  const codeColor =
    (look.codeTheme ?? prefs.codeTheme) === "dracula" && !light ? themePalette.successDark : body;
  const codeSize = Math.round((look.typography?.codeSize ?? prefs.codeSize) * 1.25);
  text(
    "const sum = (a: number, b: number) => a + b;",
    innerX + 20,
    replyY + 226,
    codeColor,
    codeSize,
    mono,
    400,
    innerW - 40,
  );
  text(
    "expect(sum(2, 3)).toBe(5);",
    innerX + 20,
    replyY + 256,
    softInk,
    codeSize,
    mono,
    400,
    innerW - 40,
  );

  // Changed files summary card
  rect(innerX, replyY + 298, innerW, 56, cardFill, 10, cardBorder);
  text(t("Changed 2 files"), innerX + 20, replyY + 332, softInk, 16, uiFont, 400, innerW - 40);

  // Composer dock
  rect(colX, 608, colW, 74, surface, 12, edge);
  text(t("Write a message"), colX + 22, 652, softInk, 17, uiFont, 400, colW - 180);
  rect(colX + colW - 134, 620, 120, 50, accent, 10);
  text(t("Send"), colX + colW - 98, 652, accentInk, 17, uiFont, 600, 96);

  ctx.restore();
}

/** Loads a browser-accessible image URL for composite canvas drawing. */
export async function loadCompositeImage(
  src: string | null | undefined,
): Promise<ImageLike | null> {
  if (!src || typeof window === "undefined" || !/^(?:https?:|asset:|data:|blob:|tauri:)/i.test(src))
    return null;
  try {
    const response = await fetch(src);
    if (!response.ok) return null;
    const blob = await response.blob();
    if (typeof createImageBitmap === "function") {
      return await createImageBitmap(blob);
    }
    const url = URL.createObjectURL(blob);
    try {
      return await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Could not load image"));
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/**
 * Renders the candidate look + real background image onto an offscreen canvas and encodes a
 * base64 JPEG sized within `AppearanceThemeReviewSchema.preview`'s limit.
 */
export function renderLookCompositeJpeg(
  look: ThemeSuggestion,
  appearance: Pick<AppearanceSettings, "preferences">,
  imageSrc?: string | null,
): Promise<string | undefined> {
  return encodeJpeg(imageSrc, (ctx, loaded) => drawLookComposite(ctx, look, appearance, loaded));
}

/** A stored picture as a 16:9 JPEG within the same limit, for a model that changes it. */
export function renderImageJpeg(src: string): Promise<string | undefined> {
  return encodeJpeg(src, (ctx, loaded) => {
    if (!loaded) throw new Error("The picture could not be read");
    const { width, height } = ctx.canvas;
    const scale = Math.max(width / loaded.width, height / loaded.height);
    const [w, h] = [loaded.width * scale, loaded.height * scale];
    ctx.drawImage(loaded, (width - w) / 2, (height - h) / 2, w, h);
  });
}

async function encodeJpeg(
  imageSrc: string | null | undefined,
  draw: (ctx: CanvasRenderingContext2D, loaded: ImageLike | null) => void,
): Promise<string | undefined> {
  if (typeof document === "undefined") return undefined;
  const loaded = await loadCompositeImage(imageSrc);
  try {
    for (const [w, h, quality] of [
      [COMPOSITE_WIDTH, COMPOSITE_HEIGHT, 0.8],
      [COMPOSITE_WIDTH, COMPOSITE_HEIGHT, 0.68],
      [960, 540, 0.72],
      [960, 540, 0.5],
    ] as const) {
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return undefined;
      draw(ctx, loaded);
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      if (!dataUrl?.startsWith("data:image/jpeg;base64,")) return undefined;
      const base64 = dataUrl.slice("data:image/jpeg;base64,".length);
      if (base64.length <= MAX_PREVIEW_BASE64_CHARS) return base64;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (loaded && "close" in loaded) loaded.close();
  }
}
