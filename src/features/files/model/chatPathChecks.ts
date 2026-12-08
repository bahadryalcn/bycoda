import { statFilesSettled } from "../../../platform/tauri/fs";

// Ambiguous inline spans such as `src/components` need an existence check so
// protocol methods such as `currentTime/read` keep their ordinary code styling.
// Collect all spans rendered in one frame into one metadata request.
export type ChatPathInfo = { exists: boolean; isDir: boolean; missing?: true };
const UNKNOWN: ChatPathInfo = { exists: false, isDir: false };
const MISSING: ChatPathInfo = { ...UNKNOWN, missing: true };
let pending = new Map<string, ((info: ChatPathInfo) => void)[]>();
const results = new Map<string, { info: ChatPathInfo; until: number }>();
const inFlight = new Map<string, Promise<ChatPathInfo>>();
export function existingChatPath(path: string): Promise<boolean> {
  return chatPathInfo(path).then((info) => info.exists);
}
/** A batched stat. Only a completed stat can confirm a path is missing. */
export function chatPathInfo(path: string): Promise<ChatPathInfo> {
  const cached = results.get(path);
  if (cached && cached.until > Date.now()) return Promise.resolve(cached.info);
  const reading = inFlight.get(path);
  if (reading) return reading;
  const request = new Promise<ChatPathInfo>((resolve) => {
    const scheduled = pending.size > 0;
    const listeners = pending.get(path) ?? [];
    listeners.push(resolve);
    pending.set(path, listeners);
    if (scheduled) return;
    queueMicrotask(async () => {
      const batch = pending;
      pending = new Map();
      const paths = [...batch.keys()];
      for (let offset = 0; offset < paths.length; offset += 200) {
        const chunk = paths.slice(offset, offset + 200);
        // Settled per machine: one unreachable machine leaves the others' answers intact.
        const outcomes = await statFilesSettled(chunk).catch(() => []);
        const found = new Map<string, ChatPathInfo>();
        for (const entry of outcomes) {
          // An unreachable machine or a refused look proves nothing, so it stays unknown and uncached.
          if ("unavailable" in entry || entry.unverified) continue;
          found.set(
            entry.path,
            entry.isDir || entry.mtimeMs != null ? { exists: true, isDir: !!entry.isDir } : MISSING,
          );
        }
        for (const path of chunk) {
          inFlight.delete(path);
          const info = found.get(path);
          if (info) {
            if (results.size >= 1000) results.delete(results.keys().next().value!);
            results.set(path, { info, until: Date.now() + 5000 });
          }
          for (const resolve of batch.get(path) ?? []) resolve(info ?? UNKNOWN);
        }
      }
    });
  });
  inFlight.set(path, request);
  return request;
}
