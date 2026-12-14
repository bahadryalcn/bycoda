import { createStore } from "../../../shared/lib/store";
import { useSyncExternalStore } from "react";
import { getWindowState } from "../../../platform/tauri/windowState";
import { subscribeWindowVisible, windowVisible } from "../../../shared/lib/observeVisible";
import { readFlag, writeFlag } from "./storageFlags";

export const DECORATIVE_MOTION_KEY = "bycoda.decorativeMotion.v1";
export const DECORATIVE_MOTION_CHANGE_EVENT = "bycoda:decorativemotionchange";
export const DECORATIVE_MOTION_DEFAULT = true;
/** Above this refresh rate every infinite CSS animation composites 120+ frames a second
 * (a 240 Hz display pegged the WebView2 GPU process at 60 % of a core with one working
 * indicator), so decorative motion defaults to off there unless the user chose otherwise. */
export const HIGH_REFRESH_HZ = 120;
const REFRESH_SAMPLE_FRAMES = 24;
/** When on (default), the OS "reduce motion" setting turns decorative and tab animations off. */
export const FOLLOW_SYSTEM_MOTION_KEY = "bycoda.followSystemMotion.v1";
export const FOLLOW_SYSTEM_MOTION_DEFAULT = true;
/** When on, animated backgrounds hold still while another app has input focus. */
export const PAUSE_BACKGROUNDS_UNFOCUSED_KEY = "bycoda.pauseBackgroundsUnfocused.v1";
export const PAUSE_BACKGROUNDS_UNFOCUSED_DEFAULT = true;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

let unsaved: boolean | null = null;
/** Measured display refresh rate; null until the first sample completes. */
let displayRefreshHz: number | null = null;
/** The platform frame scheduler, captured at load so test doubles installed later (and
 * components counting their own frame requests) never see the refresh sampler. */
const nativeFrame =
  typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
    ? {
        request: window.requestAnimationFrame.bind(window),
        cancel: window.cancelAnimationFrame.bind(window),
      }
    : undefined;
let media: MediaQueryList | null = null;
const listeners = createStore();
/** What subscribers were last told; unchanged states are not re-announced. */
let published: ReturnType<typeof exposedState> | undefined;
let releaseLifecycle: (() => void) | undefined;

/** The stored choice stays independent of the system's accessibility setting. */
export function loadDecorativeMotionEnabled(): boolean {
  return unsaved ?? readFlag(DECORATIVE_MOTION_KEY) ?? defaultDecorativeMotion();
}
/** The unsaved default: off on high refresh displays, the product default elsewhere. */
export function defaultDecorativeMotion(): boolean {
  return displayRefreshHz !== null && displayRefreshHz >= HIGH_REFRESH_HZ
    ? false
    : DECORATIVE_MOTION_DEFAULT;
}
/** Records the display refresh rate (frames per second); drives the default above. */
export function noteDisplayRefreshRate(hz: number | null): void {
  if (hz !== null && (!Number.isFinite(hz) || hz <= 0)) return;
  displayRefreshHz = hz;
  notify();
}
/** Samples animation frames once to learn the refresh rate; returns a cancel function. */
function detectDisplayRefreshRate(): () => void {
  if (!nativeFrame) return () => undefined;
  const stamps: number[] = [];
  let handle: number | undefined;
  const sample = (now: number) => {
    handle = undefined;
    stamps.push(now);
    if (stamps.length <= REFRESH_SAMPLE_FRAMES) {
      handle = nativeFrame.request(sample);
      return;
    }
    const intervals = stamps
      .slice(1)
      .map((stamp, index) => stamp - stamps[index])
      .filter((interval) => interval > 0)
      .sort((a, b) => a - b);
    const median = intervals[Math.floor(intervals.length / 2)];
    // Only plausible display rates count; a throttled or synthetic scheduler proves nothing.
    if (median && 1000 / median >= 24 && 1000 / median <= 480)
      noteDisplayRefreshRate(1000 / median);
  };
  handle = nativeFrame.request(sample);
  return () => {
    if (handle !== undefined) nativeFrame.cancel(handle);
  };
}

export function saveDecorativeMotionEnabled(enabled: boolean): void {
  writeFlag(DECORATIVE_MOTION_KEY, enabled);
  unsaved = readFlag(DECORATIVE_MOTION_KEY) === enabled ? null : enabled;
  syncDecorativeMotionAttribute();
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<boolean>(DECORATIVE_MOTION_CHANGE_EVENT, { detail: enabled }),
    );
  }
}

/** Forgets the owner's choice so the automatic default (off on high-refresh displays) applies;
 * storing the product default instead would turn decoration on at full refresh rate. */
export function clearDecorativeMotionChoice(): void {
  try {
    localStorage.removeItem(DECORATIVE_MOTION_KEY);
    unsaved = null;
  } catch {
    // Storage unavailable: hold the automatic value for this run.
    unsaved = defaultDecorativeMotion();
  }
  syncDecorativeMotionAttribute();
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<boolean>(DECORATIVE_MOTION_CHANGE_EVENT, {
        detail: loadDecorativeMotionEnabled(),
      }),
    );
  }
}

export function loadFollowSystemMotionEnabled(): boolean {
  return readFlag(FOLLOW_SYSTEM_MOTION_KEY) ?? FOLLOW_SYSTEM_MOTION_DEFAULT;
}

export function saveFollowSystemMotionEnabled(enabled: boolean): void {
  writeFlag(FOLLOW_SYSTEM_MOTION_KEY, enabled);
  notify();
}

export function loadPauseBackgroundsUnfocused(): boolean {
  return readFlag(PAUSE_BACKGROUNDS_UNFOCUSED_KEY) ?? PAUSE_BACKGROUNDS_UNFOCUSED_DEFAULT;
}

export function savePauseBackgroundsUnfocused(enabled: boolean): void {
  writeFlag(PAUSE_BACKGROUNDS_UNFOCUSED_KEY, enabled);
  notify();
}

function reducedMotionMedia(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY);
}

/** The OS reduce-motion request, honored only while "Follow system setting" is on. */
export function prefersReducedMotion(): boolean {
  return loadFollowSystemMotionEnabled() && ((media ?? reducedMotionMedia())?.matches ?? false);
}

export function decorativeMotionEnabled(): boolean {
  return exposedState().decorative;
}

/** Audio feedback paints at a capped frame rate, so the display's automatic
 * high-refresh fallback does not disable it. Explicit and accessibility choices still win. */
export function audioFeedbackMotionEnabled(): boolean {
  return exposedState().capped;
}

/** What the owner chose, or `undefined` while the app decides. Only this may be stored in a look:
 * an automatic value would come back as the owner's choice. */
export function savedMotionChoice(): boolean | undefined {
  return unsaved ?? readFlag(DECORATIVE_MOTION_KEY) ?? undefined;
}

/** The owner's own choice, without the automatic high-refresh fallback. */
export function loadMotionChoice(): boolean {
  return savedMotionChoice() ?? DECORATIVE_MOTION_DEFAULT;
}

/** Backgrounds the owner chose follow the same rule as audio: a 120 Hz display alone never
 * freezes them. Built-in scenes cap their own paint rate, and `background_guard.js` caps frame
 * callbacks in HTML scenes. Video keeps its own rate, and CSS animations in an HTML scene have no
 * cap. Explicit and accessibility choices still win. */
export function backgroundPlaybackEnabled(): boolean {
  return exposedState().capped;
}

/** A visible window can keep animating while input goes to another app. */
export function motionWindowVisible(): boolean {
  return windowVisible();
}

/** Animated backgrounds also hold still while unfocused, when the owner chose that. */
export function backgroundMotionVisible(): boolean {
  return (
    motionWindowVisible() &&
    !(loadPauseBackgroundsUnfocused() && getWindowState()?.focused === false)
  );
}

function syncDecorativeMotionAttribute(snapshot?: ReturnType<typeof exposedState>): void {
  if (typeof document === "undefined") return;
  const state = snapshot ?? exposedState();
  const root = document.documentElement.dataset;
  root.decorativeMotion = state.decorative ? "on" : "off";
  // Functional feedback loops keep running, stepped; see styles/stepped-motion.css.
  root.refreshLimited = state.refreshLimited ? "on" : "off";
  // Working rows use stepped effects, so they can follow the capped playback policy.
  root.backgroundMotion = state.backgrounds ? "on" : "off";
  root.workingRowMotion = state.capped && state.backgrounds ? "on" : "off";
  root.windowVisible = state.visible ? "on" : "off";
}

/** Everything the hooks and the root attributes expose, as one comparable value. */
function exposedState() {
  const saved = unsaved ?? readFlag(DECORATIVE_MOTION_KEY);
  const preference = saved ?? defaultDecorativeMotion();
  const followSystem = loadFollowSystemMotionEnabled();
  const reduced = followSystem && ((media ?? reducedMotionMedia())?.matches ?? false);
  const visible = motionWindowVisible();
  const pauseUnfocused = loadPauseBackgroundsUnfocused();
  const decorative = preference && !reduced && visible;
  const capped = (saved ?? DECORATIVE_MOTION_DEFAULT) && !reduced && visible;
  return {
    // The stored choice itself: an explicit value equal to the automatic one still changes it.
    saved: saved ?? undefined,
    preference,
    followSystem,
    reduced,
    visible,
    pauseUnfocused,
    backgrounds: visible && !(pauseUnfocused && getWindowState()?.focused === false),
    decorative,
    capped,
    // Only the high-refresh default stops decoration: no explicit off, reduced motion or hiding.
    refreshLimited: capped && !decorative,
  };
}

/** Resize and focus bursts re-read the window often; only a real change wakes subscribers. */
function notify(): void {
  const next = exposedState();
  const previous = published;
  if (
    previous &&
    (Object.keys(next) as (keyof typeof next)[]).every((key) => next[key] === previous[key])
  )
    return;
  published = listeners.size ? next : undefined;
  syncDecorativeMotionAttribute(next);
  listeners.notify();
}

function onStorage(event: StorageEvent): void {
  if (
    event.key !== DECORATIVE_MOTION_KEY &&
    event.key !== FOLLOW_SYSTEM_MOTION_KEY &&
    event.key !== PAUSE_BACKGROUNDS_UNFOCUSED_KEY &&
    event.key !== null
  )
    return;
  unsaved = null;
  notify();
}

/** Losing input focus does not mean the window is hidden; see `subscribeWindowVisible`. */
function installWindowLifecycle(): () => void {
  const release = subscribeWindowVisible(notify);
  const cancelRefreshSample = displayRefreshHz === null ? detectDisplayRefreshRate() : undefined;
  return () => {
    cancelRefreshSample?.();
    release();
  };
}

/** All consumers share one set of window and system-preference listeners. */
export function subscribeDecorativeMotion(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  // Wrap callbacks so subscribing the same callback twice remains independent.
  const subscription = () => listener();
  const unsubscribe = listeners.subscribe(subscription);
  if (listeners.size === 1) {
    media = reducedMotionMedia();
    releaseLifecycle = installWindowLifecycle();
    published = exposedState();
    syncDecorativeMotionAttribute(published);
    media?.addEventListener("change", notify);
    window.addEventListener(DECORATIVE_MOTION_CHANGE_EVENT, notify);
    window.addEventListener("storage", onStorage);
  }
  let subscribed = true;
  return () => {
    if (!subscribed) return;
    subscribed = false;
    unsubscribe();
    if (listeners.size !== 0) return;
    published = undefined;
    media?.removeEventListener("change", notify);
    media = null;
    releaseLifecycle?.();
    releaseLifecycle = undefined;
    window.removeEventListener(DECORATIVE_MOTION_CHANGE_EVENT, notify);
    window.removeEventListener("storage", onStorage);
  };
}

/** The stored choice, `undefined` while the automatic default applies. */
export function useSavedMotionChoice(): boolean | undefined {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => (published ? published.saved : savedMotionChoice()),
    () => undefined,
  );
}

export function useDecorativeMotionPreference(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.preference ?? loadDecorativeMotionEnabled(),
    () => DECORATIVE_MOTION_DEFAULT,
  );
}

export function useFollowSystemMotionEnabled(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.followSystem ?? loadFollowSystemMotionEnabled(),
    () => FOLLOW_SYSTEM_MOTION_DEFAULT,
  );
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.reduced ?? prefersReducedMotion(),
    () => false,
  );
}

/** Untrusted decorative code stops for OS reduced motion even when app motion is overridden. */
export function useSystemReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => (media ?? reducedMotionMedia())?.matches ?? false,
    () => true,
  );
}

/** Use for decorative effects only; game availability is a separate setting. */
export function useDecorativeMotionEnabled(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.decorative ?? decorativeMotionEnabled(),
    () => false,
  );
}

/** Only for audio feedback whose renderer caps its paint rate independently of display Hz. */
export function useAudioFeedbackMotionEnabled(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.capped ?? audioFeedbackMotionEnabled(),
    () => false,
  );
}

/** Only for backgrounds the owner chose; see `backgroundPlaybackEnabled`. */
export function useBackgroundPlaybackEnabled(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.capped ?? backgroundPlaybackEnabled(),
    () => false,
  );
}

/** Canvas loops can hold their last frame while the window is hidden or minimized. */
export function useMotionWindowVisible(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.visible ?? motionWindowVisible(),
    () => true,
  );
}

export function usePauseBackgroundsUnfocused(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.pauseUnfocused ?? loadPauseBackgroundsUnfocused(),
    () => PAUSE_BACKGROUNDS_UNFOCUSED_DEFAULT,
  );
}

/** Animated backgrounds run only while this is true; see `backgroundMotionVisible`. */
export function useBackgroundMotionVisible(): boolean {
  return useSyncExternalStore(
    subscribeDecorativeMotion,
    () => published?.backgrounds ?? backgroundMotionVisible(),
    () => true,
  );
}

// Bootstrap CSS consumers before React subscribes; the shared listener keeps it current.
syncDecorativeMotionAttribute();
