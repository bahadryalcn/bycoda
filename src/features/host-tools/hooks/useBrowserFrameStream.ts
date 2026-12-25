import {
  BROWSER_VIEWPORT_MAX_WIDTH,
  BROWSER_VIEWPORT_MAX_HEIGHT,
} from "../../../shared/lib/browserViewport";
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { isTauri } from "@tauri-apps/api/core";
type Stream = {
  read(after: number): Promise<ArrayBuffer>;
  close(): Promise<void>;
};
type Identity = { documentId: string; navigationId: string; width: number; height: number };

/** First pause before reopening a dropped stream; it doubles up to the limit until a frame paints. */
const REOPEN_MS = 250;
const REOPEN_LIMIT_MS = 15_000;
/** Pause before a frame whose page state is still loading is read again; it doubles to the limit. */
const UNREADY_MS = 50;
const UNREADY_LIMIT_MS = 500;

const subscribeVisibility = (notify: () => void) => {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
};
const visibleDocument = () => !document.hidden;

export function parseBrowserFrame(raw: ArrayBuffer) {
  const bytes = new Uint8Array(raw);
  if (bytes.length === 0) return;
  if (bytes.length < 10 || bytes.length > 2 * 1024 * 1024 + 4)
    throw new Error("Invalid browser frame packet");
  const wire = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sequence = wire.getUint32(0);
  const end = 6 + wire.getUint16(4);
  if (end > bytes.length - 3 || end > 2048 || bytes[end] !== 255 || bytes[end + 1] !== 216)
    throw new Error("Invalid browser frame packet");
  const identity = JSON.parse(new TextDecoder().decode(bytes.subarray(6, end))) as Identity;
  if (
    typeof identity?.documentId !== "string" ||
    typeof identity.navigationId !== "string" ||
    !Number.isInteger(identity.width) ||
    identity.width < 1 ||
    identity.width > BROWSER_VIEWPORT_MAX_WIDTH ||
    !Number.isInteger(identity.height) ||
    identity.height < 1 ||
    identity.height > BROWSER_VIEWPORT_MAX_HEIGHT
  )
    throw new Error("Invalid browser frame identity");
  return { sequence, identity, jpeg: new Blob([bytes.subarray(end)], { type: "image/jpeg" }) };
}

/** Reads the native newest frame after each decode. No network pull or React update per frame. */
export function useBrowserFrameStream({
  enabled,
  canvas,
  open,
  prepare,
  current,
  painted,
}: {
  enabled: boolean;
  canvas: RefObject<HTMLCanvasElement | null>;
  open: () => Promise<Stream>;
  prepare: (frame: Identity) => Promise<boolean>;
  current: (frame: Identity) => boolean;
  painted: (frame: Identity) => void;
}) {
  const latest = useRef({ open, prepare, current, painted });
  latest.current = { open, prepare, current, painted };
  const [active, setActive] = useState(false);
  const visible = useSyncExternalStore(subscribeVisibility, visibleDocument);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- owns the native viewer and canvas while this preview is visible
  useEffect(() => {
    // Reason: follow the selected Host until this panel closes, pauses, or changes scope.
    if (!enabled || !visible || !isTauri() || typeof createImageBitmap !== "function") return;
    let stopped = false;
    let stream: Stream | undefined;
    let firstPaint = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let drops = 0;
    const clear = () => {
      const viewer = stream;
      stream = undefined;
      if (viewer) void viewer.close().catch(() => {});
    };
    const run = async () => {
      stream = await latest.current.open();
      if (stopped) {
        clear();
        return;
      }
      let after = 0;
      let unready = 0;
      while (!stopped) {
        const result = parseBrowserFrame(await stream.read(after));
        if (stopped || !result) continue;
        // The page may never repaint, so a frame that cannot show yet is read again, not dropped.
        if (!canvas.current || !(await latest.current.prepare(result.identity))) {
          const pause = Math.min(UNREADY_LIMIT_MS, UNREADY_MS * 2 ** unready++);
          await new Promise((resolve) => setTimeout(resolve, pause));
          continue;
        }
        unready = 0;
        if (stopped) continue;
        const bitmap = await createImageBitmap(result.jpeg);
        try {
          const node = canvas.current;
          if (stopped || !node || !latest.current.current(result.identity)) continue;
          if (node.width !== bitmap.width || node.height !== bitmap.height) {
            node.width = bitmap.width;
            node.height = bitmap.height;
          }
          const context = node.getContext("2d", { alpha: false });
          if (!context) throw new Error("Browser frame canvas unavailable");
          context.drawImage(bitmap, 0, 0);
          node.hidden = false;
          latest.current.painted(result.identity);
          after = result.sequence;
          if (firstPaint) {
            firstPaint = false;
            drops = 0;
            setActive(true);
          }
        } finally {
          bitmap.close();
        }
      }
    };
    const start = () => {
      void run().catch(() => {
        clear();
        if (stopped) return;
        firstPaint = true;
        setActive(false);
        retry = setTimeout(start, Math.min(REOPEN_LIMIT_MS, REOPEN_MS * 2 ** drops++));
      });
    };
    start();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clear();
      setActive(false);
    };
  }, [enabled, canvas, visible]);
  return active;
}
