import {
  PULL_REQUEST_LIMITS,
  type FilesViewed,
} from "../../../shared/model/host-contracts/pull-requests";

export type ViewedState = FilesViewed["files"][number]["state"];

/** Changes sent but not yet confirmed, by path; `seq` names the request that carries each. */
export type ViewedOverlay = ReadonlyMap<string, { viewed: boolean; seq: number }>;
export const EMPTY_VIEWED_OVERLAY: ViewedOverlay = new Map();

/** Records a request's changes on top of the overlay; a newer request wins per path. */
export function overlayViewed(
  overlay: ViewedOverlay,
  paths: readonly string[],
  viewed: boolean,
  seq: number,
): ViewedOverlay {
  const next = new Map(overlay);
  for (const path of paths) next.set(path, { viewed, seq });
  return next;
}

/**
 * Drops one request's entries once it settled: on success the Host's answer already holds them,
 * on failure the server state shows through again. Entries a newer request owns stay.
 */
export function settleViewed(overlay: ViewedOverlay, seq: number): ViewedOverlay {
  if (![...overlay.values()].some((entry) => entry.seq === seq)) return overlay;
  return new Map([...overlay].filter(([, entry]) => entry.seq !== seq));
}

/** The state each file shows: an unconfirmed change beats the server; unknown files are unviewed. */
export function viewedStates(
  paths: readonly string[],
  server: FilesViewed | undefined,
  overlay: ViewedOverlay,
): Map<string, ViewedState> {
  const known = new Map(server?.files.map((file) => [file.path, file.state]));
  return new Map(
    paths.map((path) => {
      const pending = overlay.get(path);
      if (pending) return [path, pending.viewed ? "viewed" : "unviewed"];
      return [path, known.get(path) ?? "unviewed"];
    }),
  );
}

/** `viewed / total` for the counter; a file changed since it was viewed counts as not viewed. */
export function viewedCount(states: ReadonlyMap<string, ViewedState>) {
  let viewed = 0;
  for (const state of states.values()) if (state === "viewed") viewed += 1;
  return { viewed, total: states.size };
}

/**
 * The files a shift-click covers: every path from the anchor (the last plain click) to the
 * target in the order shown, inclusive. Without a usable anchor only the target changes.
 */
export function viewedRange(
  order: readonly string[],
  anchor: string | null | undefined,
  target: string,
): string[] {
  const end = order.indexOf(target);
  const start = anchor ? order.indexOf(anchor) : -1;
  if (end < 0) return [target];
  if (start < 0) return [order[end]!];
  return order.slice(Math.min(start, end), Math.max(start, end) + 1);
}

/** `pullRequests.setFilesViewed` takes at most 100 changes per call. */
export function viewedChunks(paths: readonly string[], viewed: boolean) {
  const chunks: { path: string; viewed: boolean }[][] = [];
  for (let start = 0; start < paths.length; start += PULL_REQUEST_LIMITS.filesViewedChanges)
    chunks.push(
      paths
        .slice(start, start + PULL_REQUEST_LIMITS.filesViewedChanges)
        .map((path) => ({ path, viewed })),
    );
  return chunks;
}
