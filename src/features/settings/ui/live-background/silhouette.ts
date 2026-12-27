import { maskInk } from "../../../../shared/theme/palette";
import { accentInk } from "./dotGrid";
import {
  type Loop,
  clamp01,
  mirrored,
  signedDistance,
  smoothLoop,
  smoothstep,
  traceLoop,
} from "./figureShape";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

/** Head and shoulders seen from behind, in head heights from the crown. */
const BUST = smoothLoop(
  mirrored([
    [0, 0],
    [0.145, 0.03],
    [0.27, 0.1],
    [0.35, 0.2],
    [0.383, 0.34],
    [0.379, 0.46],
    [0.393, 0.52],
    [0.388, 0.6],
    [0.362, 0.67],
    [0.336, 0.76],
    [0.3, 0.85],
    [0.28, 0.94],
    [0.286, 1.03],
    [0.34, 1.115],
    [0.47, 1.19],
    [0.65, 1.255],
    [0.83, 1.33],
    [0.97, 1.44],
    [1.06, 1.6],
    [1.105, 1.82],
    [1.14, 2.1],
    [1.18, 2.5],
    [0.6, 2.7],
    [0, 2.7],
  ]),
  6,
);
/** A slight tilt of the head keeps the figure from looking like a mannequin. */
const HEAD_TILT = 0.045;
for (let i = 0; i < BUST.length; i += 2) {
  const x = BUST[i]!;
  const y = BUST[i + 1]!;
  const head = smoothstep(1.2, 0.8, y) * HEAD_TILT;
  BUST[i] = x - (y - 1) * head;
  BUST[i + 1] = y + x * head;
}

/** Half the figure's width at the lower edge, in head heights. */
const HALF_WIDTH = 1.2;
/** Rim depth in head heights: a hairline edge that melts into the dark body. */
const RIM_DEPTH = 0.17;
const RIM_LAYERS = 16;
const LIGHT_STOPS = 40;
const MAX_BLINDS = 64;
/** Sharper than this is invisible in a soft rim and only costs memory. */
const MAX_RATIO = 2;

/** Angle and spread of a light around the nape, with its strength. */
type Light = readonly [angle: number, spread: number, strength: number];
/** Always on: the whole outline, plus a faint answer on the left. */
const AMBIENT: readonly Light[] = [
  [0, 50, 0.26],
  [Math.PI + 0.35, 0.7, 0.5],
];
/** The key light drifts between these two, so it seems to travel along the outline. */
const HEAD_KEY: readonly Light[] = [[-1.0, 0.62, 0.8]];
const SHOULDER_KEY: readonly Light[] = [[-0.05, 0.62, 0.8]];
const LAYERS = [AMBIENT, HEAD_KEY, SHOULDER_KEY] as const;

const strengthAt = (lights: readonly Light[], angle: number) =>
  clamp01(
    lights.reduce((sum, [center, spread, strength]) => {
      const away = Math.atan2(Math.sin(angle - center), Math.cos(angle - center)) / spread;
      return sum + strength * Math.exp(-away * away);
    }, 0),
  );

/** A person seen from behind against the light. Nothing is drawn inside the body: a soft rim runs
 * along its outline, strong on one side, in front of a quiet curtain of light. The rim (once per
 * light) and one curtain line are painted after a resize; a frame only blends those layers. */
export function createSilhouetteScene(palette: LiveBackgroundPalette): LiveBackgroundScene {
  const accent = accentInk(palette).color;
  let width = 0;
  let height = 0;
  let scale = 0;
  let top = 0;
  let outline: Loop = BUST;
  /** x, line end, brightness of each curtain line. */
  let blinds: (readonly [number, number, number])[] = [];
  let line = 1;
  let layers: HTMLCanvasElement[] = [];
  let curtainLine: HTMLCanvasElement | null = null;
  let layerRatio = 0;

  const release = () => {
    for (const layer of layers) layer.width = layer.height = 0;
    if (curtainLine) curtainLine.width = curtainLine.height = 0;
    layers = [];
    curtainLine = null;
    layerRatio = 0;
  };

  /** Paint that removes ink toward the top and bottom edges of the pane. */
  const edgeFade = (ctx: CanvasRenderingContext2D) => {
    const fade = ctx.createLinearGradient(0, 0, 0, height);
    fade.addColorStop(0, maskInk());
    fade.addColorStop(0.3, maskInk(0));
    fade.addColorStop(0.78, maskInk(0));
    fade.addColorStop(1, maskInk());
    return fade;
  };

  const paintRim = (ctx: CanvasRenderingContext2D, lights: readonly Light[], level = 1) => {
    const centerX = width / 2;
    ctx.save();
    ctx.beginPath();
    traceLoop(ctx, outline);
    ctx.clip();
    const ink = ctx.createLinearGradient(centerX - scale, 0, centerX + scale, 0);
    ink.addColorStop(0, accent);
    ink.addColorStop(0.35, accent);
    ink.addColorStop(0.55, palette.content);
    ink.addColorStop(1, palette.content);
    ctx.strokeStyle = ink;
    ctx.lineJoin = "round";
    const depth = RIM_DEPTH * scale;
    for (let layer = 0; layer < RIM_LAYERS; layer++) {
      const t = layer / RIM_LAYERS;
      ctx.globalAlpha = level * (0.018 + 0.11 * t * t);
      ctx.lineWidth = 2 * Math.max(1, depth * (1 - t) ** 2.2);
      ctx.stroke();
    }
    ctx.globalAlpha = level * 0.7;
    ctx.lineWidth = Math.max(2, scale * 0.009);
    ctx.stroke();

    // Shape the rim with the light by taking ink away.
    const shade = ctx.createConicGradient(0, centerX, top + 0.98 * scale);
    for (let i = 0; i <= LIGHT_STOPS; i++) {
      const strength = strengthAt(lights, (i / LIGHT_STOPS) * Math.PI * 2);
      shade.addColorStop(i / LIGHT_STOPS, maskInk((1 - strength).toFixed(4)));
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "destination-out";
    ctx.lineWidth = 2 * depth + 2;
    ctx.strokeStyle = shade;
    ctx.stroke();
    ctx.strokeStyle = edgeFade(ctx);
    ctx.stroke();
    ctx.restore();
  };

  /** The key lights never reach the left side, so their layers cover the right side only. */
  const layerLeft = (index: number) =>
    Math.max(0, Math.floor(width / 2 - (index === 0 ? HALF_WIDTH : 0.45) * scale));

  /** Artwork painted once at the given resolution, or null when no canvas is available. */
  const paintLayer = (
    left: number,
    y: number,
    right: number,
    ratio: number,
    paint: (ctx: CanvasRenderingContext2D) => void,
  ) => {
    const layer = document.createElement("canvas");
    layer.width = Math.ceil((right - left) * ratio);
    layer.height = Math.ceil((height - y) * ratio);
    const ctx = layer.getContext("2d");
    if (!ctx) return null;
    ctx.setTransform(ratio, 0, 0, ratio, -left * ratio, -y * ratio);
    paint(ctx);
    return layer;
  };

  /** Rim layers at the destination's backing resolution, or null without a real canvas. */
  const cachedLayers = (ctx: CanvasRenderingContext2D) => {
    const backing = ctx.canvas?.width;
    if (typeof document === "undefined" || typeof backing !== "number" || backing <= 0) return null;
    const ratio = Math.min(MAX_RATIO, backing / width);
    if (layerRatio === ratio) return layers;
    release();
    curtainLine = paintLayer(0, 0, line, ratio, (layer) => {
      layer.fillStyle = palette.content;
      layer.fillRect(0, 0, line, height);
      layer.globalCompositeOperation = "destination-out";
      layer.fillStyle = edgeFade(layer);
      layer.fillRect(0, 0, line, height);
    });
    for (const [index, lights] of LAYERS.entries()) {
      const right = Math.min(width, Math.ceil(width / 2 + HALF_WIDTH * scale));
      const layer = paintLayer(layerLeft(index), Math.floor(top), right, ratio, (target) =>
        paintRim(target, lights),
      );
      if (!layer) return null;
      layers.push(layer);
    }
    layerRatio = ratio;
    return layers;
  };

  return {
    resize(nextWidth, nextHeight) {
      width = Math.max(0, nextWidth);
      height = Math.max(0, nextHeight);
      release();
      blinds = [];
      if (width < 2 || height < 2) return;
      scale = Math.min(height * 0.47, width * 0.42);
      // A narrow pane keeps the shoulders whole and lets the figure stand on the lower edge.
      top = Math.max(height * 0.13, height - scale * 2.05);
      outline = BUST.map((value, i) => value * scale + (i % 2 ? top : width / 2));

      const gap = Math.max(Math.min(18, width / 16), width / MAX_BLINDS);
      const count = Math.floor(width / gap);
      line = Math.max(1, Math.round(gap * 0.07));
      for (let i = 0; i < count; i++) {
        const x = Math.round((i + 0.5) * gap + (width - count * gap) / 2);
        // Each line ends where it meets the body.
        let end = 0;
        for (let step = Infinity; end < height && step > 0.5; end += step)
          step = signedDistance([outline], x + line / 2, end);
        const flank = smoothstep(0.12, 0.42, Math.abs(x - width / 2) / width);
        blinds.push([x, Math.min(height, end), (x > width / 2 ? 1 : 0.7) * (0.12 + 0.88 * flank)]);
      }
    },
    draw(ctx, time, _delta, signal) {
      ctx.clearRect(0, 0, width, height);
      const presence = clamp01(signal.presence);
      if (blinds.length === 0 || presence === 0) return;
      const level = presence * (0.92 + 0.08 * clamp01(signal.energy ?? 0));

      ctx.save();
      const cached = cachedLayers(ctx);
      // Curtain of light behind the figure: fixed lines, only their brightness drifts.
      ctx.fillStyle = palette.content;
      blinds.forEach(([x, end, brightness], i) => {
        const drift = 0.5 + 0.5 * Math.sin(i * 0.36 - time * 1.1);
        ctx.globalAlpha = level * brightness * (0.12 + 0.88 * drift);
        if (end < 1) return;
        if (curtainLine)
          ctx.drawImage(curtainLine, 0, 0, curtainLine.width, end * layerRatio, x, 0, line, end);
        else ctx.fillRect(x, 0, line, end);
      });

      // The key light arrives after the ambient rim, then wanders between head and shoulder.
      const wander = 0.5 + 0.5 * Math.sin(time * 0.8);
      const key = smoothstep(0.15, 1, presence);
      const weights = [1, key * (0.1 + 0.9 * wander), key * (1 - 0.9 * wander)];
      if (cached) {
        cached.forEach((layer, i) => {
          ctx.globalAlpha = level * weights[i]!;
          const w = layer.width / layerRatio;
          ctx.drawImage(layer, layerLeft(i), Math.floor(top), w, layer.height / layerRatio);
        });
      } else {
        // Without offscreen canvases, paint the same lights in one direct pass.
        const lights = LAYERS.flatMap((layer, i) =>
          layer.map(([angle, spread, strength]): Light => [angle, spread, strength * weights[i]!]),
        );
        paintRim(ctx, lights, level);
      }
      ctx.restore();
    },
    dispose: release,
  };
}
