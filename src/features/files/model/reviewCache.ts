import { isGitWatched, statFiles, subscribeGitChanged } from "../../../platform/tauri/fs";
import type { DiffInputs } from "./diffInputs";

/**
 * Review diffs of files no longer on screen, so reopening one (a preview tab replaced by the
 * next change, then brought back) shows its diff at once instead of reading both sides again.
 *
 * An entry holds exactly the inputs its diff was read from. It is only kept for a checkout whose
 * `.git` watcher is running, and every Git change that watcher reports for the checkout drops
 * all its entries; an unstaged entry is also dropped when the working file's time differs. The
 * editor still checks a recalled diff against a fresh listing's blob ids before relying on it.
 */
export type CachedReviewDiff<Base> = { inputs: DiffInputs; base: Base };

type Entry = CachedReviewDiff<unknown> & { cwd: string; chars: number };

const MAX_ENTRIES = 32;
const MAX_CHARS = 8_000_000;

const entries = new Map<string, Entry>();
let chars = 0;
/** One held Git subscription per checkout that has entries; it keeps the `.git` watcher running. */
const checkouts = new Map<string, () => void>();
/** Counts every reported Git change, of any checkout, from the first diff read on. */
let epoch = 0;
let counting = false;

const keyOf = (path: string, kind: string) => `${kind}\u0000${path}`;

/** Changes whenever Git reports a change; a diff read before it must not be stored. */
export function reviewCacheEpoch(): number {
  if (!counting) {
    counting = true;
    subscribeGitChanged(() => {
      epoch += 1;
    });
  }
  return epoch;
}

function drop(key: string) {
  const entry = entries.get(key);
  if (!entry) return;
  entries.delete(key);
  chars -= entry.chars;
  if ([...entries.values()].some((other) => other.cwd === entry.cwd)) return;
  const release = checkouts.get(entry.cwd);
  checkouts.delete(entry.cwd);
  release?.();
}

function dropCheckout(cwd: string) {
  for (const [key, entry] of entries) if (entry.cwd === cwd) drop(key);
}

/**
 * Keep the diff of `path` shown in `cwd`. `readAt` is `reviewCacheEpoch()` from before its
 * inputs were read, so a diff overtaken by a Git change is never stored.
 */
export function rememberReviewDiff<Base>(
  cwd: string,
  path: string,
  readAt: number,
  diff: CachedReviewDiff<Base>,
  size: number,
) {
  const key = keyOf(path, diff.inputs.kind);
  if (!isGitWatched(cwd) || readAt !== reviewCacheEpoch() || size > MAX_CHARS) {
    drop(key);
    return;
  }
  const replaced = entries.get(key);
  if (replaced && replaced.cwd !== cwd) drop(key);
  else if (replaced) {
    entries.delete(key);
    chars -= replaced.chars;
  }
  if (!checkouts.has(cwd)) {
    checkouts.set(
      cwd,
      subscribeGitChanged(() => dropCheckout(cwd), { cwd }),
    );
  }
  entries.set(key, { ...diff, cwd, chars: size });
  chars += size;
  for (const oldest of entries.keys()) {
    if (entries.size <= MAX_ENTRIES && chars <= MAX_CHARS) break;
    drop(oldest);
  }
}

/**
 * The kept diff of `path`, or null. An unstaged diff must rest on the working file as it is now;
 * a staged one rests on blobs alone, which only a reported Git change can replace.
 */
export async function recallReviewDiff<Base>(
  cwd: string,
  path: string,
  kind: DiffInputs["kind"],
): Promise<CachedReviewDiff<Base> | null> {
  const key = keyOf(path, kind);
  const entry = entries.get(key);
  if (!entry || entry.cwd !== cwd) return null;
  if (!isGitWatched(cwd)) {
    dropCheckout(cwd);
    return null;
  }
  if (kind === "unstaged") {
    try {
      const [stat] = await statFiles([path]);
      if (stat?.mtimeMs !== entry.inputs.worktreeMtimeMs) {
        drop(key);
        return null;
      }
    } catch {
      return null;
    }
  }
  if (entries.get(key) !== entry) return null;
  // Most recently used last.
  entries.delete(key);
  entries.set(key, entry);
  return { inputs: entry.inputs, base: entry.base as Base };
}
