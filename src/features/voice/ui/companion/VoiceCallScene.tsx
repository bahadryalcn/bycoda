import { paintAsciiFace } from "./asciiFace";
import { useEffect, useRef } from "react";
import { observeResize } from "../../../../shared/lib/observeResize";
import { requestPacedFrame } from "../../../../shared/lib/pacedFrame";
import {
  useAudioFeedbackMotionEnabled,
  usePrefersReducedMotion,
  useMotionWindowVisible,
} from "../../../settings/public/decorativeMotion";
import { textAttributes } from "../../../../shared/ui/Text";
import { callArtworkTone, type VoiceCallArtworkState, type VoiceCallRgb } from "./voiceCallArtwork";
import type { VoiceCallVisual } from "../../model/voiceSettings";
import type { VoiceCallArt } from "./voiceCallMotion";
import { createVoiceOrb } from "./voiceOrb";
import { createVoiceWave } from "./voiceWave";
import styles from "./VoiceCore.module.css";

/**
 * Shortest time between two frames. Every display paints 60 or more frames a second with it,
 * while a 240 Hz display paints 120 instead of 240.
 */
const FRAME_INTERVAL = 7.5;
/** The idle shape drifts slowly: 30 frames a second are enough for it. */
const SLOW_FRAME_INTERVAL = 1000 / 30 - 1;
/** A reply still unmeasured after this many seconds is one whose sound the app cannot read. */
const UNMEASURED_SECONDS = 0.6;

/** Any CSS colour as numbers, so one colour can lean toward another. */
function readRgb(color: string): VoiceCallRgb {
  const swatch = document.createElement("canvas");
  swatch.width = swatch.height = 1;
  const context = swatch.getContext("2d");
  if (!context) return [128, 128, 128];
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red = 128, green = 128, blue = 128] = context.getImageData(0, 0, 1, 1).data;
  return [red, green, blue];
}

/**
 * Decorative call art. It follows the loudness of whoever is speaking: `level` is the
 * microphone and `outputLevel` is what the speaker really plays. It stops painting while the
 * window is hidden, while it is out of view or covered, and once a still shape has settled.
 */
export function VoiceCallScene({
  state,
  level,
  outputLevel,
  visual = "wave",
  expanded = false,
  size = "stage",
  drawer,
}: {
  state: VoiceCallArtworkState;
  level: { readonly current: number };
  outputLevel?: { readonly current: number };
  visual?: VoiceCallVisual;
  expanded?: boolean;
  /** "small" is the stage art making room for a notice; it scales, never reflows. */
  size?: "stage" | "small";
  /** The open full-screen drawer. In a narrow window its styles hide the canvas. */
  drawer?: string;
}) {
  const element = useRef<HTMLCanvasElement>(null);
  const ascii = useRef({ angle: 0.38, morph: 0 });
  // Kept across state changes, so each change starts from what is on screen.
  const artRef = useRef<{ visual: VoiceCallVisual; art: VoiceCallArt }>(undefined);
  const checkCovered = useRef<() => void>(undefined);
  const motion = useAudioFeedbackMotionEnabled();
  const reduced = usePrefersReducedMotion();
  const windowVisible = useMotionWindowVisible();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- paints the call canvas and suspends its frame loop while out of view
  useEffect(() => {
    const canvas = element.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const first = artRef.current?.visual !== visual;
    if (first)
      artRef.current = {
        visual,
        art:
          visual === "orb" || visual === "face"
            ? createVoiceOrb(visual === "face")
            : createVoiceWave(),
      };
    const { art } = artRef.current!;
    const silhouette = visual === "silhouette";
    const target = Number(state === "thinking" || state === "assistant");
    const calm = state === "muted" || state === "connected" || state === "error";
    const canAnimate = motion && !reduced && windowVisible;
    let cancelFrame: (() => void) | undefined;
    let lastPaint = -Infinity;
    let time = 0;
    let visible = true;
    let covered = getComputedStyle(canvas).visibility === "hidden";
    let input = 0;
    let heard = false;
    // The canvas carries the state tone as its text colour; highlights use the panel's own ink.
    const readInk = () => {
      const ink = getComputedStyle(canvas.parentElement ?? canvas).color;
      return { ink, light: readRgb(ink), tone: readRgb(getComputedStyle(canvas).color) };
    };
    let { ink, light, tone } = readInk();
    art.tint(tone);
    if (first || !canAnimate) {
      art.settle(state);
      ascii.current.morph = target;
    }

    const loudness = () => {
      const measured =
        state === "assistant"
          ? (outputLevel?.current ?? 0)
          : state === "listening" || state === "user"
            ? level.current
            : 0;
      if (Number.isFinite(measured) && measured > 0) {
        heard = true;
        return Math.min(1, measured);
      }
      // The browser's own speech has no level to read, so its mouth moves gently instead.
      return state === "assistant" && !heard && time > UNMEASURED_SECONDS
        ? 0.02 * (1 + Math.sin(time * 9))
        : 0;
    };
    const settled = () =>
      silhouette ? (calm || state === "off") && ascii.current.morph === target : art.still(state);
    const draw = () => {
      const { width, height } = canvas;
      if (!width || !height) return;
      context.clearRect(0, 0, width, height);
      if (silhouette)
        paintAsciiFace(
          context,
          width,
          ink,
          ascii.current.angle,
          ascii.current.morph,
          state === "assistant" && canAnimate ? Math.min(1, input * 16) : 0,
        );
      else art.paint(context, width, light);
    };
    const stop = () => {
      cancelFrame?.();
      cancelFrame = undefined;
      canvas.dataset.animating = "false";
    };
    const tick = (now: number) => {
      const interval = silhouette || art.resting(state) ? SLOW_FRAME_INTERVAL : FRAME_INTERVAL;
      if (now - lastPaint >= interval) {
        // A long gap continues smoothly instead of jumping ahead.
        const seconds = Number.isFinite(lastPaint) ? Math.min(now - lastPaint, 70) / 1000 : 0;
        lastPaint = now;
        time += seconds;
        if (silhouette) {
          ascii.current.angle += seconds * 1.32;
          const delta = target - ascii.current.morph;
          ascii.current.morph += Math.sign(delta) * Math.min(Math.abs(delta), seconds / 0.76);
          input += (loudness() - input) * 0.23;
        } else art.step(seconds, state, loudness());
        draw();
        // Muted and failed calls hold still and cost nothing.
        if (settled()) {
          stop();
          return;
        }
      }
      // The wait for the next paint sleeps on a timer instead of taking every display frame.
      cancelFrame = requestPacedFrame(tick, lastPaint + interval);
    };
    const sync = () => {
      stop();
      lastPaint = -Infinity;
      const animate = canAnimate && !document.hidden && visible && !covered && !settled();
      if (animate) {
        canvas.dataset.animating = "true";
        cancelFrame = requestPacedFrame(tick, lastPaint);
      }
      draw();
    };
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(devicePixelRatio, 2);
      canvas.width = Math.round(rect.width * ratio);
      canvas.height = Math.round(rect.height * ratio);
      draw();
    };
    // An intersection observer still counts a canvas with `visibility: hidden` as visible.
    const cover = () => {
      const hidden = getComputedStyle(canvas).visibility === "hidden";
      if (hidden === covered) return;
      covered = hidden;
      sync();
    };
    checkCovered.current = cover;
    const stopResize = observeResize(canvas, resize);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    intersection.observe(canvas);
    const theme = new MutationObserver(() => {
      ({ ink, light, tone } = readInk());
      art.tint(tone, true);
      draw();
    });
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style"],
    });
    resize();
    sync();
    document.addEventListener("visibilitychange", sync);
    window.addEventListener("resize", cover);
    return () => {
      cancelFrame?.();
      checkCovered.current = undefined;
      stopResize();
      intersection.disconnect();
      theme.disconnect();
      document.removeEventListener("visibilitychange", sync);
      window.removeEventListener("resize", cover);
    };
  }, [state, level, outputLevel, visual, motion, reduced, windowVisible]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- an opened or closed drawer changes whether the canvas is hidden, without any observer event
  useEffect(() => checkCovered.current?.(), [drawer]);

  return (
    <canvas
      ref={element}
      {...textAttributes({ tone: callArtworkTone(state) }, styles.callArt)}
      aria-hidden="true"
      data-call-art={visual}
      data-state={state}
      data-expanded={expanded || undefined}
      data-size={size}
    />
  );
}
