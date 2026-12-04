import { paintAsciiFace } from "./asciiFace";
import { useEffect, useRef } from "react";
import { observeResize } from "../../../../shared/lib/observeResize";
import { requestPacedFrame } from "../../../../shared/lib/pacedFrame";
import {
  useAudioFeedbackMotionEnabled,
  usePrefersReducedMotion,
  useMotionWindowVisible,
} from "../../../settings/public/decorativeMotion";
import { paintCallBackdrop, type VoiceCallArtworkState } from "./voiceCallArtwork";
import { createVoiceOrb, type VoiceOrb } from "./voiceOrb";
import styles from "./VoiceCore.module.css";

/**
 * Shortest time between two orb frames. Every display paints 60 or more frames a second with it,
 * while a 240 Hz display paints 120 instead of 240.
 */
const ORB_FRAME_INTERVAL = 7.5;
/** The blurred backdrop and the idle orb drift slowly: 30 frames a second are enough for them. */
const SLOW_FRAME_INTERVAL = 1000 / 30 - 1;
const RESTING_TIME = 2.4;
const STATE_FADE_SECONDS = 0.28;
/** A reply still unmeasured after this many seconds is one whose sound the app cannot read. */
const UNMEASURED_SECONDS = 0.6;

/**
 * Decorative call art. The orb follows the loudness of whoever is speaking: `level` is the
 * microphone and `outputLevel` is what the speaker really plays. It stops painting while the
 * window is hidden, while it is out of view or covered, and once a still shape has settled.
 */
export function VoiceCallScene({
  part,
  state,
  level,
  outputLevel,
  face = false,
  expanded = false,
  size = "stage",
  drawer,
}: {
  part: "orb" | "backdrop";
  state: VoiceCallArtworkState;
  level: { readonly current: number };
  outputLevel?: { readonly current: number };
  /** Whether the orb shows a face while the assistant speaks. */
  face?: boolean | "silhouette";
  expanded?: boolean;
  /** "small" is the stage orb making room for a notice; it scales, never reflows. */
  size?: "stage" | "small";
  /** The open full-screen drawer. In a narrow window its styles hide the canvas. */
  drawer?: string;
}) {
  const element = useRef<HTMLCanvasElement>(null);
  const ascii = useRef({ angle: 0.38, morph: 0 });
  const previousState = useRef<VoiceCallArtworkState>(undefined);
  // Kept across state changes, so each change starts from where the particles are.
  const orbRef = useRef<VoiceOrb>(undefined);
  const checkCovered = useRef<() => void>(undefined);
  const motion = useAudioFeedbackMotionEnabled();
  const reduced = usePrefersReducedMotion();
  const windowVisible = useMotionWindowVisible();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- paints the call canvas and suspends its frame loop while out of view
  useEffect(() => {
    const canvas = element.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;

    const isOrb = part === "orb";
    const first = !orbRef.current;
    const orb = (orbRef.current ??= createVoiceOrb());
    const silhouette = isOrb && face === "silhouette";
    const target = Number(state === "thinking" || state === "assistant");
    const calm = state === "muted" || state === "connected" || state === "error";
    const canAnimate = motion && !reduced && windowVisible && (isOrb || !calm);
    let cancelFrame: (() => void) | undefined;
    let lastPaint = -Infinity;
    let time = RESTING_TIME;
    let visible = true;
    let covered = getComputedStyle(canvas).visibility === "hidden";
    let input = 0;
    let heard = false;
    const readInk = () => {
      const style = getComputedStyle(canvas);
      return (isOrb ? "" : style.getPropertyValue("--ui-tone-accent-solid").trim()) || style.color;
    };
    let ink = readInk();
    let previous: HTMLCanvasElement | undefined;
    if (!isOrb && canAnimate && previousState.current && previousState.current !== state) {
      if (canvas.width && canvas.height) {
        previous = document.createElement("canvas");
        previous.width = canvas.width;
        previous.height = canvas.height;
        previous.getContext("2d")?.drawImage(canvas, 0, 0);
      }
    }
    previousState.current = state;
    if (isOrb && (first || !canAnimate)) {
      orb.settle(state, face === true);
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
      return state === "assistant" && !heard && time - RESTING_TIME > UNMEASURED_SECONDS
        ? 0.02 * (1 + Math.sin(time * 9))
        : 0;
    };
    const settled = () =>
      isOrb &&
      (silhouette
        ? (calm || state === "off") && ascii.current.morph === target
        : orb.still(state, face === true));
    const draw = () => {
      const { width, height } = canvas;
      if (!width || !height) return;
      context.clearRect(0, 0, width, height);
      if (isOrb) {
        if (silhouette)
          paintAsciiFace(
            context,
            width,
            ink,
            ascii.current.angle,
            ascii.current.morph,
            state === "assistant" && canAnimate ? Math.min(1, input * 16) : 0,
          );
        else orb.paint(context, width, ink);
        return;
      }
      paintCallBackdrop(context, width, height, state, time, input, expanded, ink);
      if (!previous) return;
      const remaining = 1 - (time - RESTING_TIME) / STATE_FADE_SECONDS;
      if (cancelFrame && remaining > 0) {
        context.globalAlpha = remaining * remaining;
        context.drawImage(previous, 0, 0, width, height);
        context.globalAlpha = 1;
      } else previous = undefined;
    };
    const stop = () => {
      cancelFrame?.();
      cancelFrame = undefined;
      canvas.dataset.animating = "false";
    };
    const tick = (now: number) => {
      const interval =
        isOrb && !silhouette && !orb.resting(state, face === true)
          ? ORB_FRAME_INTERVAL
          : SLOW_FRAME_INTERVAL;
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
        } else if (isOrb) orb.step(seconds, state, loudness(), face === true);
        else input += (loudness() - input) * 0.23;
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
      // The light pools are blurred by design and do not need a high-DPI buffer.
      const ratio = isOrb
        ? Math.min(devicePixelRatio, 2)
        : Math.min(1, 480 / Math.max(rect.width, rect.height));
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
      ink = readInk();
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
  }, [part, state, level, outputLevel, face, motion, reduced, windowVisible, expanded]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- an opened or closed drawer changes whether the canvas is hidden, without any observer event
  useEffect(() => checkCovered.current?.(), [drawer]);

  return (
    <canvas
      ref={element}
      aria-hidden="true"
      data-call-art={part}
      data-state={state}
      data-expanded={expanded || undefined}
      data-size={part === "orb" ? size : undefined}
      className={part === "orb" ? styles.callOrb : styles.callBackdrop}
    />
  );
}
