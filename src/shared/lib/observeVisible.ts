import { isTauri } from "@tauri-apps/api/core";
import {
  getWindowState,
  refreshWindowState,
  subscribeWindowState,
} from "../../platform/tauri/windowState";

/**
 * Whether the user can see this window: the document is shown and the native window is neither
 * hidden nor minimized. A window covered by another one counts only where the WebView reports it
 * through `visibilityState`; Tauri has no occlusion event of its own.
 */
export function windowVisible(): boolean {
  if (typeof document === "undefined") return true;
  const state = getWindowState();
  return (
    !document.hidden &&
    document.visibilityState !== "hidden" &&
    (!state || (state.visible && !state.minimized))
  );
}

/** Calls `listener` when `windowVisible()` may have changed. Returns the unsubscribe function. */
export function subscribeWindowVisible(listener: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const native = isTauri();
  const visibility = () => {
    listener();
    // A hide or show the DOM reports may not resize the window; read it again.
    if (native)
      void refreshWindowState().catch((error: unknown) =>
        console.warn("Window visibility unavailable", error),
      );
  };
  document.addEventListener("visibilitychange", visibility);
  const release = native ? subscribeWindowState(listener) : undefined;
  return () => {
    document.removeEventListener("visibilitychange", visibility);
    release?.();
  };
}

type VisibleListener = (visible: boolean) => void;

interface Subscription {
  readonly listener: VisibleListener;
  /** What the listener was last told; it starts out assuming visible. */
  told: boolean;
  active: boolean;
}

interface Target {
  readonly subscriptions: Set<Subscription>;
  intersecting: boolean;
}

let observer: IntersectionObserver | null = null;
let releaseWindow: (() => void) | undefined;
const targets = new Map<Element, Target>();

function notify(target: Target, shown = windowVisible()) {
  const visible = shown && target.intersecting;
  for (const subscription of target.subscriptions) {
    if (!subscription.active || subscription.told === visible) continue;
    subscription.told = visible;
    try {
      subscription.listener(visible);
    } catch (error) {
      // One failing listener must not starve the others of this change.
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

function notifyAll() {
  const shown = windowVisible();
  for (const target of targets.values()) notify(target, shown);
}

function deliver(entries: readonly IntersectionObserverEntry[]) {
  for (const entry of entries) {
    const target = targets.get(entry.target);
    if (!target) continue;
    target.intersecting = entry.isIntersecting;
    notify(target);
  }
}

/**
 * Whether the user can see an element, and when that changes: the window is visible and the
 * element intersects the viewport. An element under a `display: none` ancestor (a hidden tab,
 * panel or route) has no box and so does not intersect; neither does one scrolled or clipped
 * away. `visibility: hidden`, `opacity: 0` and an overlay drawn on top still count as visible.
 *
 * The listener assumes `true` and is called only on a change, so nothing is held back while the
 * first observation is on its way. One IntersectionObserver serves the whole window.
 * Returns the unsubscribe function.
 */
export function observeVisible(element: Element, listener: VisibleListener): () => void {
  const subscription: Subscription = { listener, told: true, active: true };
  let target = targets.get(element);
  const known = !!target;
  if (!target) {
    target = { subscriptions: new Set(), intersecting: true };
    targets.set(element, target);
    if (typeof IntersectionObserver !== "undefined")
      (observer ??= new IntersectionObserver(deliver)).observe(element);
  }
  target.subscriptions.add(subscription);
  releaseWindow ??= subscribeWindowVisible(notifyAll);
  // The observer stays silent about an element it already reported, and a hidden window
  // is known now. A new element still waits for its first observation.
  if (known || !windowVisible()) {
    const current = target;
    queueMicrotask(() => notify(current));
  }
  return () => {
    if (!subscription.active) return;
    subscription.active = false;
    const current = targets.get(element);
    if (!current?.subscriptions.delete(subscription) || current.subscriptions.size > 0) return;
    targets.delete(element);
    observer?.unobserve(element);
    if (targets.size > 0) return;
    observer?.disconnect();
    observer = null;
    releaseWindow?.();
    releaseWindow = undefined;
  };
}
