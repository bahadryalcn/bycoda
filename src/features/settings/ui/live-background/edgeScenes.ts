import type { EDGE_SCENES } from "../../model/themeRanges";
import { accentInk } from "./dotGrid";
import { bloom } from "./edge/bloom";
import { contour } from "./edge/contour";
import { cubes } from "./edge/cubes";
import { eclipse } from "./edge/eclipse";
import { flux } from "./edge/flux";
import { helix } from "./edge/helix";
import { hive } from "./edge/hive";
import { meteor } from "./edge/meteor";
import { orbit } from "./edge/orbit";
import { ripples } from "./edge/ripples";
import { spectrum } from "./edge/spectrum";
import { starmap } from "./edge/starmap";
import { tide } from "./edge/tide";
import { trace } from "./edge/trace";
import type { EdgePattern } from "./edge/types";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

type EdgeScene = (typeof EDGE_SCENES)[number];

const patterns: Record<EdgeScene, EdgePattern> = {
  trace,
  contour,
  flux,
  orbit,
  hive,
  helix,
  starmap,
  spectrum,
  ripples,
  bloom,
  cubes,
  meteor,
  tide,
  eclipse,
};

/**
 * Renders one centered 1:1 motif for square picker tiles, or isotropic mirrored left/right
 * margins for the conversation pane (never distorting aspect ratio or crossing into the
 * center reading band).
 */
export function drawEdgePattern(
  ctx: CanvasRenderingContext2D,
  scene: EdgeScene,
  width: number,
  height: number,
  time: number,
  content: string,
  accent: string,
  strength: number,
) {
  if (width <= 0 || height <= 0) return;
  const tile = width <= 200 && Math.abs(width - height) <= 1;
  // Strictly inside the outer thirds so the middle reading column stays clean at every width.
  const span = tile
    ? width
    : Math.max(1, Math.min(Math.floor(width * 0.325), Math.floor(width / 3) - 2));
  // Uniform 1:1 isotropic scale: circles, hexagons, angles and line widths never stretch.
  const scale = tile ? Math.min(width, height) / 240 : Math.min(height / 240, span / 150);
  const w = tile ? 240 : span / scale;
  const h = tile ? 240 : height / scale;

  const fade = (color: string) => {
    if (tile) return color;
    const gradient = ctx.createLinearGradient(0, 0, w, 0);
    gradient.addColorStop(0, color);
    gradient.addColorStop(0.55, color);
    gradient.addColorStop(1, "transparent");
    return gradient;
  };
  const ink = fade(content);
  const light = fade(accent);

  for (let side = 0; side < (tile ? 1 : 2); side++) {
    ctx.save();
    if (side) {
      // Mirror horizontally on the right margin while keeping vertical orientation upright.
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
    }
    ctx.scale(scale, scale);
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.clip();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    patterns[scene](ctx, w, h, time + side * 2.65, ink, light, strength, tile);
    ctx.restore();
  }
}

export function createEdgeScene(
  scene: EdgeScene,
  palette: LiveBackgroundPalette,
): LiveBackgroundScene {
  let width = 0;
  let height = 0;
  let phase = 1.4;
  const accent = accentInk(palette).color;
  return {
    resize(w, h) {
      width = w;
      height = h;
    },
    draw(ctx, _time, delta, signal) {
      ctx.clearRect(0, 0, width, height);
      if (!width || !height) return;
      // Integrate only while awake. The last frame stays put through rests and reduced motion.
      const { presence, energy = 0 } = signal;
      phase += Math.min(delta, 0.1) * presence * (0.8 + energy);
      drawEdgePattern(
        ctx,
        scene,
        width,
        height,
        phase,
        palette.content,
        accent,
        0.64 + presence * 0.36,
      );
    },
  };
}
