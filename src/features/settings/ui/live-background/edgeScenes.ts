import type { EDGE_SCENES } from "../../model/themeRanges";
import { tempo } from "./calmSignal";
import { accentInk } from "./dotGrid";
import { bloom } from "./edge/bloom";
import { contour } from "./edge/contour";
import { crosses } from "./edge/crosses";
import { cubes } from "./edge/cubes";
import { eclipse } from "./edge/eclipse";
import { facets } from "./edge/facets";
import { flock } from "./edge/flock";
import { flux } from "./edge/flux";
import { halftone } from "./edge/halftone";
import { helix } from "./edge/helix";
import { hive } from "./edge/hive";
import { meteor } from "./edge/meteor";
import { orbit } from "./edge/orbit";
import { peaks } from "./edge/peaks";
import { pines } from "./edge/pines";
import { ripples } from "./edge/ripples";
import { skyline } from "./edge/skyline";
import { spectrum } from "./edge/spectrum";
import { starmap } from "./edge/starmap";
import { tide } from "./edge/tide";
import { trace } from "./edge/trace";
import type { FullPanePattern } from "./edge/types";
import type { LiveBackgroundPalette, LiveBackgroundScene } from "./types";

type EdgeScene = (typeof EDGE_SCENES)[number];

const patterns: Record<EdgeScene, FullPanePattern> = {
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
  skyline,
  peaks,
  pines,
  flock,
  crosses,
  halftone,
  facets,
};

/**
 * Renders one continuous, unified 1:1 CSS-pixel scene across the full canvas (matching the
 * minimalist full-pane aesthetic of `dot-grid` and `code-rain`, with zero left/right mirroring).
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
  const tile = Math.min(width, height) <= 200 && Math.abs(width - height) <= 1;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  patterns[scene](ctx, width, height, time, content, accent, strength, tile);
  ctx.restore();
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
      // Slower between replies; presence 0 (reduced motion) holds the frame.
      const { presence, energy = 0 } = signal;
      phase += Math.min(delta, 0.1) * tempo(presence) * (0.8 + energy);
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
