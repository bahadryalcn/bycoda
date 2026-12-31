import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { observeLocalBrowserBounds } from "./observeLocalBrowserBounds";
import { observeOverlayCover } from "./observeOverlayCover";

/** The slot that places each page. A panel that moves mounts its new slot before the old one's last
 * layout lands, and only the current slot may hide the page. */
const slots = new Map<string, object>();

/** The DOM slot a native page covers. It only places the page; unmounting hides it. */
export function EmbeddedBrowserSurface({
  id,
  visible,
  title,
  onFailure,
}: {
  id: string;
  visible: boolean;
  title: string;
  /** The native page could not be placed at all. */
  onFailure: () => void;
}) {
  const slot = useRef<HTMLDivElement>(null);
  const syncVisibility = useRef<() => void>(undefined);
  const latest = useRef({ visible, onFailure });
  latest.current = { visible, onFailure };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- places a native child WebView on this slot
  useEffect(() => {
    // Reason: the native page follows this DOM slot and is hidden with it.
    let disposed = false;
    let updating = false;
    let stopTracking: (() => void) | undefined;
    let area: DOMRect | undefined;
    let layout = "";
    let bounds: { x: number; y: number; width: number; height: number } | null = null;
    const place = (next: typeof bounds) =>
      invoke<void>("embedded_browser_layout", { id, bounds: next });
    const owner = {};
    slots.set(id, owner);
    const hide = () => {
      if (slots.get(id) !== owner) return;
      slots.delete(id);
      void place(null).catch(() => {});
    };
    const publish = () => {
      if (disposed || updating) return;
      const key = JSON.stringify(bounds);
      if (key === layout) return;
      layout = key;
      updating = true;
      void place(bounds)
        .catch(() => {
          if (!disposed) latest.current.onFailure();
        })
        .finally(() => {
          updating = false;
          // Bounds or visibility can change while the preceding IPC is in flight.
          if (disposed) hide();
          else publish();
        });
    };
    const sync = () => {
      if (disposed) return;
      const node = slot.current;
      if (!latest.current.visible || document.hidden || !node) {
        stopTracking?.();
        stopTracking = undefined;
        area = undefined;
        bounds = null;
        publish();
      } else if (!stopTracking) {
        const update = () => {
          if (!area) return;
          const ratio = window.devicePixelRatio;
          bounds =
            area.width > 0 && area.height > 0 && !cover.covers(area)
              ? {
                  x: Math.round(area.left * ratio),
                  y: Math.round(area.top * ratio),
                  width: Math.round(area.width * ratio),
                  height: Math.round(area.height * ratio),
                }
              : null;
          publish();
        };
        const cover = observeOverlayCover(node, update);
        const stopBounds = observeLocalBrowserBounds(node, (rect) => {
          area = rect;
          update();
        });
        stopTracking = () => {
          cover.stop();
          stopBounds();
        };
      }
    };
    syncVisibility.current = sync;
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      disposed = true;
      syncVisibility.current = undefined;
      stopTracking?.();
      document.removeEventListener("visibilitychange", sync);
      // An in-flight layout hides the page once it lands.
      if (!updating) hide();
    };
  }, [id]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- applies tab visibility to the native child WebView
  useEffect(() => {
    // Reason: hide the native page before suspending layout work on an inactive tab.
    syncVisibility.current?.();
  }, [visible]);
  return (
    <div
      ref={slot}
      className="host-browser-preview"
      role="region"
      aria-label={title || undefined}
      data-embedded-browser=""
    />
  );
}
