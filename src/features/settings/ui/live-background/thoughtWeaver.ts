import { tempo } from "./calmSignal";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";
import { themePalette } from "../../../../shared/theme/palette";

/**
 * Woven satin ribbons cross the pane. Each ribbon is made of a few fine warp threads
 * with open weft between them, wide enough apart that the weave never shimmers behind
 * text. The ribbons turn smoothly along an aspect-invariant
 * coordinate so waves, twist pitch and ribbon thickness keep 1:1 proportions
 * from square tiles to ultrawide chat panes. On wide panes the cloth opens
 * richly along the left and right flanks while settling calmly behind the
 * central reading column. Resting artwork is painted once into an offscreen
 * layer; soft light shuttles glide along the ribbons and draw a thread through
 * them, faster while the AI replies. The clock is integrated from
 * presence, so pausing never makes the shuttles jump.
 */

type Rgb = readonly [number, number, number];

type Ribbon = {
  /** Vertical baseline as a fraction of pane height (compact/square framing). */
  y: number;
  /** Wide-pane vertical shift in the central reading column (fraction of height). */
  wideCenterDip: number;
  /** Wide-pane vertical lift on the left/right flanks (fraction of height). */
  wideFlankLift: number;
  /** Gentle waves in isotropic unit space: [amplitude in unit, cycles per unit, phase]. */
  waves: readonly (readonly [amplitude: number, frequency: number, offset: number])[];
  /** Half-width as a fraction of the isotropic unit min(width, height). */
  width: number;
  /** Twist angle at horizontal center (u = 0) and radians of twist per unit u. */
  twist: number;
  turn: number;
  alpha: number;
  accentEvery: number;
};

const RIBBONS: readonly Ribbon[] = [
  // Upper-back veil ribbon: arches across the upper third and lifts into the flanks.
  {
    y: 0.34,
    wideCenterDip: 0.05,
    wideFlankLift: -0.06,
    waves: [
      [0.085, 0.52, 2.3],
      [0.022, 1.18, 0.9],
    ],
    width: 0.068,
    twist: 1.9,
    turn: -3.2,
    alpha: 0.58,
    accentEvery: 14,
  },
  // Lower-counter ribbon: weaves in counter-phase through the lower half.
  {
    y: 0.66,
    wideCenterDip: 0.08,
    wideFlankLift: -0.05,
    waves: [
      [-0.092, 0.58, 0.9],
      [0.024, 1.25, 2.1],
    ],
    width: 0.082,
    twist: 2.35,
    turn: -3.8,
    alpha: 0.55,
    accentEvery: 11,
  },
  // Front hero satin ribbon: braids across the middle with woven accent stripes.
  {
    y: 0.51,
    wideCenterDip: 0.09,
    wideFlankLift: -0.06,
    waves: [
      [0.105, 0.62, 0.2],
      [0.024, 1.32, 2.25],
    ],
    width: 0.112,
    twist: 0.55,
    turn: 4.2,
    alpha: 1,
    accentEvery: 7,
  },
];
const FRONT = RIBBONS.length - 1;

type Shuttle = { ribbon: number; start: number; rate: number; sway: number; level: number };

/** Shuttles rest in balanced left and right flank positions with trails inside the frame. */
const SHUTTLES: readonly Shuttle[] = [
  { ribbon: 0, start: 0.88, rate: -0.052, sway: 0.7, level: 0.75 },
  { ribbon: 0, start: 0.36, rate: -0.046, sway: 0.9, level: 0.6 },
  { ribbon: 1, start: 0.1, rate: 0.044, sway: 0.75, level: 0.6 },
  { ribbon: 1, start: 0.72, rate: 0.05, sway: 0.65, level: 0.7 },
  { ribbon: FRONT, start: 0.2, rate: 0.058, sway: 0.8, level: 0.9 },
  { ribbon: FRONT, start: 0.78, rate: 0.052, sway: 1, level: 0.75 },
];

/** Fixed thread counts when drawn directly every frame (strictly bounded work). */
const DIRECT = { warp: 8, samples: 48, weftStep: 1 };
const BINS = 8;
const TRAIL = 48;
const TRAIL_SECONDS = 4;
const MAX_CACHE_PIXELS = 4_200_000;
const CENTER_BELL_SPREAD = 0.28;

function readRgb(color: string): Rgb | null {
  if (typeof document === "undefined") return null;
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.fillStyle = themePalette.scrim;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  return [data[0]!, data[1]!, data[2]!];
}

const rgba = ([r, g, b]: Rgb, alpha: number) => `rgba(${r},${g},${b},${alpha})`;
const linear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};
const relativeLuminance = ([r, g, b]: Rgb) =>
  0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/** A pale accent on a light theme falls back to content ink for the shuttle. */
function readableAgainstBackground(accent: Rgb | null, content: Rgb | null | undefined) {
  if (!accent || !content) return true;
  const background = relativeLuminance(content) > 0.4 ? 0.012 : 0.98;
  const own = relativeLuminance(accent);
  return (Math.max(own, background) + 0.05) / (Math.min(own, background) + 0.05) >= 3;
}

function createGlow(rgb: Rgb): HTMLCanvasElement | null {
  const size = 96;
  const sprite = document.createElement("canvas");
  sprite.width = size;
  sprite.height = size;
  const ctx = sprite.getContext("2d");
  if (!ctx) return null;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  const stops: readonly (readonly [number, number])[] = [
    [0, 1],
    [0.08, 0.78],
    [0.2, 0.36],
    [0.38, 0.13],
    [0.62, 0.035],
    [1, 0],
  ];
  for (const [offset, alpha] of stops) gradient.addColorStop(offset, rgba(rgb, alpha));
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return sprite;
}

export function createThoughtWeaverScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  let unit = 0;
  let wideFactor = 0;
  let spanRatio = 1;
  let phase = 0;
  let cache: HTMLCanvasElement | null = null;
  let cacheKey = "";
  let accentRgb: Rgb | null | undefined;
  let contentRgb: Rgb | null | undefined;
  let accentGlow: HTMLCanvasElement | null = null;
  let accentReadable = true;
  // Scratch outputs, reused to avoid per-frame allocation.
  let fx = 0;
  let fy = 0;
  let fnx = 0;
  let fny = 0;
  let ftheta = 0;
  let fcos = 1;
  let fsin = 0;
  let fBell = 0;
  let px = 0;
  let py = 0;

  /** Centre, normal and twist of a ribbon at s ∈ [0, 1] across the pane. */
  const frame = (ribbon: Ribbon, s: number) => {
    const spanX = width * 1.16;
    fx = width * (-0.08 + 1.16 * s);
    const u = (fx - width * 0.5) / unit;
    const h = -1.16 + 2.32 * s;
    fBell = Math.exp(-(h * h) / CENTER_BELL_SPREAD);
    const dBellDs = fBell * ((-2 * h) / CENTER_BELL_SPREAD) * 2.32;

    let waveY = 0;
    let dWaveDu = 0;
    for (const [amplitude, frequency, offset] of ribbon.waves) {
      const k = Math.PI * 2 * frequency;
      const angle = k * u + offset;
      waveY += amplitude * Math.sin(angle);
      dWaveDu += amplitude * k * Math.cos(angle);
    }

    const deltaShift = ribbon.wideCenterDip - ribbon.wideFlankLift;
    const shift = wideFactor * (ribbon.wideFlankLift + deltaShift * fBell);
    const dShiftDs = wideFactor * deltaShift * dBellDs;

    fy = height * (ribbon.y + shift) + unit * waveY;
    const dy = height * dShiftDs + spanX * dWaveDu;
    const length = Math.hypot(spanX, dy) || 1;
    fnx = -dy / length;
    fny = spanX / length;
    ftheta = ribbon.twist + ribbon.turn * u;
    fcos = Math.cos(ftheta);
    fsin = Math.sin(ftheta);
  };

  /** Position of thread offset k ∈ [-1, 1] across the ribbon at the current frame. */
  const across = (ribbon: Ribbon, k: number) => {
    const widthMod = 1 + wideFactor * (0.12 - 0.24 * fBell);
    const half = unit * ribbon.width * widthMod;
    px = fx + fnx * half * k * fcos;
    py = fy + fny * half * k * fcos - half * k * fsin * 0.42;
  };

  /** Cloth facing the viewer is brighter; the turned-away side is quieter. */
  const facing = (k: number) => {
    // A narrow satin highlight crosses the threads as the ribbon turns.
    const sheen = Math.max(0, Math.cos(ftheta - 0.7 + k * 0.5)) ** 8;
    // Threads fade where the ribbon narrows, or they would pile up into a bright knot.
    return (0.1 + 0.9 * fcos * fcos) * (fcos >= 0 ? 1 : 0.62) + sheen * 0.2;
  };

  /** The cloth recedes behind the reading column at the current frame. */
  const columnRelief = () => 1 + wideFactor * (0.1 - 0.88 * fBell);

  const paintRibbon = (ctx: CanvasRenderingContext2D, ribbon: Ribbon, rich: boolean) => {
    let warp = DIRECT.warp;
    let samples = DIRECT.samples;
    let weftStep = DIRECT.weftStep;
    if (rich) {
      warp = Math.max(7, Math.min(13, Math.round(unit / 62)));
      samples = Math.max(140, Math.min(440, Math.round(240 * spanRatio)));
      const targetWefts = Math.max(
        12,
        Math.min(110, Math.round((width * 1.16) / Math.max(8, unit / 44))),
      );
      weftStep = Math.max(1, Math.round(samples / targetWefts));
    }
    const edgeFade = (s: number) => Math.min(1, s / 0.06, (1 - s) / 0.06);

    // Warp threads run along the ribbon; segments are grouped into alpha bins.
    ctx.strokeStyle = palette.content;
    ctx.lineWidth = rich ? Math.max(0.45, Math.min(1.05, (unit / 900) * 0.85)) : 0.8;
    const peak = 0.72 * ribbon.alpha;
    for (let bin = 1; bin <= BINS; bin++) {
      ctx.beginPath();
      let any = false;
      for (let thread = 0; thread < warp; thread++) {
        const k = (thread / (warp - 1)) * 2 - 1;
        const selvedge = thread === 0 || thread === warp - 1 ? 1.35 : 1;
        let open = false;
        for (let step = 0; step < samples; step++) {
          const s = (step + 0.5) / samples;
          frame(ribbon, s);
          const alpha = Math.min(1, facing(k) * selvedge * edgeFade(s) * columnRelief());
          if (Math.max(1, Math.round(alpha * BINS)) !== bin || alpha < 0.02) {
            open = false;
            continue;
          }
          if (!open) {
            frame(ribbon, step / samples);
            across(ribbon, k);
            ctx.moveTo(px, py);
            open = true;
          }
          frame(ribbon, (step + 1) / samples);
          across(ribbon, k);
          ctx.lineTo(px, py);
          any = true;
        }
      }
      if (!any) continue;
      ctx.globalAlpha = (bin / BINS) * peak;
      ctx.stroke();
    }

    // Weft threads cross the ribbon; a few carry the accent as a woven stripe.
    for (let pass = 0; pass < 2; pass++) {
      const accent = pass === 1;
      if (accent && !ribbon.accentEvery) continue;
      ctx.strokeStyle = accent ? palette.accent : palette.content;
      const weftPeak = (accent ? 0.6 : 0.26) * ribbon.alpha;
      for (let bin = 1; bin <= BINS; bin++) {
        ctx.beginPath();
        let any = false;
        for (let step = 0, index = 0; step <= samples; step += weftStep, index++) {
          const stripe = ribbon.accentEvery > 0 && index % ribbon.accentEvery === 0;
          if (stripe !== accent) continue;
          const s = step / samples;
          frame(ribbon, s);
          const alpha = Math.min(1, facing(0) * edgeFade(s) * columnRelief());
          if (Math.max(1, Math.round(alpha * BINS)) !== bin || alpha < 0.02) continue;
          across(ribbon, -1);
          ctx.moveTo(px, py);
          across(ribbon, 1);
          ctx.lineTo(px, py);
          any = true;
        }
        if (!any) continue;
        ctx.globalAlpha = (bin / BINS) * weftPeak;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  };

  const paintStatic = (ctx: CanvasRenderingContext2D, rich: boolean) => {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    if (rich && accentRgb) {
      const dark = contentRgb != null && relativeLuminance(contentRgb) > 0.4;
      const haloPeak = dark ? 0.09 : 0.07;
      const drawHalo = (cx: number, cy: number, rx: number, ry: number, strength: number) => {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(rx, ry);
        const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        halo.addColorStop(0, rgba(accentRgb!, haloPeak * strength));
        halo.addColorStop(0.45, rgba(accentRgb!, haloPeak * 0.38 * strength));
        halo.addColorStop(1, rgba(accentRgb!, 0));
        ctx.fillStyle = halo;
        ctx.fillRect(-1, -1, 2, 2);
        ctx.restore();
      };
      if (wideFactor > 0.05) {
        // Soft accent pools frame the left and right flanks in wide chat panes.
        const flankR = unit * 0.56;
        const flankLevel = 0.85 + 0.15 * wideFactor;
        drawHalo(width * 0.14, height * 0.48, flankR * 1.1, flankR * 0.85, flankLevel);
        drawHalo(width * 0.86, height * 0.5, flankR * 1.1, flankR * 0.85, flankLevel);
        drawHalo(width * 0.5, height * 0.62, width * 0.34, unit * 0.32, 0.3);
      } else {
        // Balanced central pool behind the braided ribbons in tiles and narrow panes.
        drawHalo(width * 0.5, height * 0.52, unit * 0.62, unit * 0.54, 0.95);
      }
    }
    for (const ribbon of RIBBONS) paintRibbon(ctx, ribbon, rich);
  };

  const cachedLayer = (ctx: CanvasRenderingContext2D): HTMLCanvasElement | null => {
    if (typeof document === "undefined") return null;
    const backing = (ctx as { canvas?: { width?: unknown } }).canvas;
    if (!backing || typeof backing.width !== "number" || backing.width <= 0) return null;
    const ratio = backing.width / width;
    const cacheWidth = Math.round(width * ratio);
    const cacheHeight = Math.round(height * ratio);
    if (cacheWidth * cacheHeight > MAX_CACHE_PIXELS) return null;
    const key = `${cacheWidth}x${cacheHeight}`;
    if (cache && cacheKey === key) return cache;
    if (accentRgb === undefined) accentRgb = readRgb(palette.accent);
    if (contentRgb === undefined) contentRgb = readRgb(palette.content);
    if (!accentGlow && accentRgb) accentGlow = createGlow(accentRgb);
    accentReadable = readableAgainstBackground(accentRgb, contentRgb);
    cache ??= document.createElement("canvas");
    cache.width = cacheWidth;
    cache.height = cacheHeight;
    const layer = cache.getContext("2d");
    if (!layer) return null;
    layer.setTransform(ratio, 0, 0, ratio, 0, 0);
    layer.clearRect(0, 0, width, height);
    paintStatic(layer, true);
    cacheKey = key;
    return cache;
  };

  /**
   * Where a shuttle is at a given clock value: along its ribbon and across its
   * weave. Shuttles wrap beyond the pane's edges, never inside it, and travel
   * at a constant 1:1 speed in isotropic units so stitches never stretch.
   */
  const shuttleAt = (shuttle: Shuttle, clock: number) => {
    const effRate = shuttle.rate / spanRatio;
    const s = (((shuttle.start + clock * effRate) % 1) + 1) % 1;
    const ribbon = RIBBONS[shuttle.ribbon]!;
    frame(ribbon, s);
    across(ribbon, Math.sin(clock * shuttle.sway + shuttle.start * 9) * 0.9);
    return s;
  };

  /** The stitched thread: the shuttle's most recent passes, fading behind it, then its light. */
  const paintShuttle = (
    ctx: CanvasRenderingContext2D,
    shuttle: Shuttle,
    level: number,
    scale: number,
    glow: HTMLCanvasElement | null,
  ) => {
    const groups = 6;
    const per = TRAIL / groups;
    let previous = shuttleAt(shuttle, phase);
    const headX = px;
    const headY = py;
    let lastX = px;
    let lastY = py;
    for (let group = 0; group < groups; group++) {
      ctx.globalAlpha = level * (1 - group / groups) ** 1.4;
      ctx.lineWidth = Math.max(0.55, (2 - group * 0.22) * scale);
      ctx.beginPath();
      ctx.moveTo(lastX, lastY);
      for (let point = 1; point <= per; point++) {
        const s = shuttleAt(shuttle, phase - ((group * per + point) / TRAIL) * TRAIL_SECONDS);
        if (Math.abs(s - previous) > 0.1) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        previous = s;
      }
      lastX = px;
      lastY = py;
      ctx.stroke();
    }
    const size = 60 * scale;
    if (glow) {
      ctx.globalAlpha = level * 0.5;
      ctx.drawImage(glow, headX - size / 2, headY - size / 2, size, size);
    }
    ctx.globalAlpha = level * 0.8;
    ctx.beginPath();
    ctx.arc(headX, headY, Math.max(1, 1.6 * scale), 0, Math.PI * 2);
    ctx.fill();
  };

  return {
    resize(nextWidth, nextHeight) {
      width = Math.max(0, nextWidth);
      height = Math.max(0, nextHeight);
      unit = Math.min(width, height);
      const aspect = height > 0 ? width / height : 1;
      wideFactor = Math.max(0, Math.min(1, (aspect - 1.1) / 0.55));
      spanRatio = unit > 0 ? Math.max(1, width / unit) : 1;
      cacheKey = "";
    },

    draw(ctx, _time, delta, signal) {
      ctx.clearRect(0, 0, width, height);
      if (width <= 0 || height <= 0 || unit <= 0) return;

      const presence = Math.max(0, Math.min(1, signal.presence));
      const energy = Math.max(0, Math.min(1, signal.energy ?? 0));
      const dt = Number.isFinite(delta) ? Math.max(0, Math.min(0.1, delta)) : 0;
      phase += dt * tempo(presence) * (1 + energy * 0.3);

      const layer = cachedLayer(ctx);
      if (layer) ctx.drawImage(layer, 0, 0, width, height);
      else paintStatic(ctx, false);
      const glow = layer ? accentGlow : null;
      const scale = Math.max(0.32, Math.min(1.45, unit / 650));
      const additive = layer !== null && contentRgb != null && relativeLuminance(contentRgb) > 0.4;
      const ink = accentReadable ? palette.accent : palette.content;

      if (additive) ctx.globalCompositeOperation = "lighter";
      // Butt caps: overlapping round caps would show as beads along the trail.
      ctx.lineCap = "butt";
      ctx.lineJoin = "round";
      ctx.strokeStyle = ink;
      ctx.fillStyle = ink;
      for (const shuttle of SHUTTLES) {
        paintShuttle(ctx, shuttle, (0.3 + presence * 0.62) * shuttle.level, scale, glow);
      }
      if (additive) ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
    },

    dispose() {
      if (cache) {
        cache.width = 0;
        cache.height = 0;
      }
      cache = null;
      accentGlow = null;
    },
  };
}
