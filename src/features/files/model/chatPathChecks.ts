import { statFilesSettled } from "../../../platform/tauri/fs";

// Ambiguous inline spans such as `src/components` need an existence check so
// protocol methods such as `currentTime/read` keep their ordinary code styling.
// Collect all spans rendered in one frame into one metadata request.
export type ChatPathInfo = { exists: boolean; isDir: boolean; missing?: true };
const MAX_STAT_BATCH = 64;
const UNKNOWN: ChatPathInfo = { exists: false, isDir: false };
const MISSING: ChatPathInfo = { ...UNKNOWN, missing: true };
let pending = new Map<string, ((info: ChatPathInfo) => void)[]>();
const results = new Map<string, { info: ChatPathInfo; until: number }>();
const inFlight = new Map<string, Promise<ChatPathInfo>>();

function owningMachine(path: string): string {
  if (!path.startsWith("remote://")) return "";
  const rest = path.slice("remote://".length);
  const sep = rest.indexOf("/");
  return sep > 0 ? `remote:${rest.slice(0, sep)}` : "remote:";
}

/** Clears cached stat outcomes between isolated unit tests. */
export function resetChatPathChecksForTests(): void {
  results.clear();
}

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
      const settleUnknown = (chunk: string[]) => {
        for (const path of chunk) {
          inFlight.delete(path);
          for (const resolve of batch.get(path) ?? []) resolve(UNKNOWN);
        }
      };
      /** Returns true when the chunk failed completely (machine unavailable). */
      const resolveChunk = async (chunk: string[]): Promise<boolean> => {
        // Settled per machine: one unreachable machine leaves the others' answers intact.
        let rejected = false;
        const outcomes = await statFilesSettled(chunk).catch(() => {
          rejected = true;
          return [];
        });
        const found = new Map<string, ChatPathInfo>();
        let unavailableCount = 0;
        for (const entry of outcomes) {
          if ("unavailable" in entry) {
            unavailableCount += 1;
            continue;
          }
          // An unreachable machine or a refused look proves nothing, so it stays unknown and uncached.
          if (entry.unverified) continue;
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
        return rejected || (chunk.length > 0 && unavailableCount === chunk.length);
      };
      if (paths.length <= MAX_STAT_BATCH) {
        await resolveChunk(paths);
        return;
      }
      // Above the per-request stat cap, group by machine and send bounded chunks per machine
      // sequentially so one slow or offline remote machine cannot delay local checks or
      // cascade doomed follow-up chunks.
      const byMachine = new Map<string, string[]>();
      for (const path of paths) {
        const machine = owningMachine(path);
        const group = byMachine.get(machine) ?? [];
        group.push(path);
        byMachine.set(machine, group);
      }
      await Promise.all(
        [...byMachine.values()].map(async (group) => {
          for (let offset = 0; offset < group.length; offset += MAX_STAT_BATCH) {
            const failed = await resolveChunk(group.slice(offset, offset + MAX_STAT_BATCH));
            if (failed) {
              settleUnknown(group.slice(offset + MAX_STAT_BATCH));
              break;
            }
          }
        }),
      );
    });
  });
  inFlight.set(path, request);
  return request;
}
