import { readdir } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { foldSearchText } from "../../src/shared/lib/searchFold";
import { elapsedSince, isoTimestamp, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { TimeoutError, withTimeout } from "../../src/shared/lib/withTimeout";
import type { DesktopControlResponse } from "../../src/shared/model/host-contracts/desktop-control";

type FileEntry = NonNullable<DesktopControlResponse["files"]>[number];
type SearchInfo = NonNullable<DesktopControlResponse["fileSearch"]>;
type Reason = SearchInfo["reasons"][number];
export type ByPilotSearchResult = { files: FileEntry[]; fileSearch: SearchInfo };

type SearchOptions = {
  platform: "win32" | "darwin" | "linux";
  query: string;
  folder?: string;
  limit: number;
  timeoutMs: number;
  signal?: AbortSignal;
  indexed: boolean;
  indexResults: (FileEntry | string)[];
  roots: string[];
  readDir?: (path: string) => Promise<
    {
      name: string;
      isDirectory(): boolean;
      isSymbolicLink?(): boolean;
    }[]
  >;
  statPath: (path: string) => Promise<{
    isFile(): boolean;
    isDirectory(): boolean;
    size?: number;
    mtime?: Date;
    mtimeMs?: number;
  }>;
};

const skipped = new Set([".git", "node_modules", "$recycle.bin", "system volume information"]);

/** Merge fresh filesystem matches with the OS index. A time budget bounds slow
 * volumes without a fixed tree depth or an entry cutoff on fast volumes. */
export async function searchByPilotFiles(options: SearchOptions): Promise<ByPilotSearchResult> {
  options.signal?.throwIfAborted();
  const { limit, folder, indexed, indexResults, statPath } = options;
  const windows = options.platform === "win32";
  const path = windows ? win32 : posix;
  const key = (name: string) => (windows ? name.toLowerCase() : name);
  const needle = foldSearchText(options.query.normalize("NFC"));
  const matches = (name: string) => foldSearchText(name.normalize("NFC")).includes(needle);
  const readDir = options.readDir ?? ((dir: string) => readdir(dir, { withFileTypes: true }));
  const reasons = new Set<Reason>();
  // Whole-computer discovery combines the OS index with selected local roots.
  // Network drives and non-indexed locations may still be outside this scope.
  if (!folder) reasons.add("scope");
  let visited = 0;
  const files: FileEntry[] = [];
  const seen = new Set<string>();
  function trim() {
    files.sort(
      (a, b) =>
        (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "") || a.path.localeCompare(b.path),
    );
    if (files.length > limit) {
      files.length = limit;
      reasons.add("limit");
    }
  }
  function result(): ByPilotSearchResult {
    options.signal?.throwIfAborted();
    trim();
    return {
      files,
      fileSearch: { partial: reasons.size > 0, indexed, visited, reasons: [...reasons] },
    };
  }

  const started = monotonicNow();
  const budget = Math.min(options.timeoutMs, folder ? 3500 : indexResults.length ? 600 : 1800);
  const remaining = () => budget - elapsedSince(started);
  // One unavailable mount must not discard fast siblings in the same batch.
  function reads<T>(batch: string[], read: (file: string) => Promise<T>) {
    options.signal?.throwIfAborted();
    const ms = remaining();
    if (ms <= 0) throw new TimeoutError("File search", budget);
    const wait = batch.length === 1 ? ms : Math.ceil(ms / 2);
    return Promise.allSettled(batch.map((file) => withTimeout(read(file), wait, "File search")));
  }
  const pending: string[] = [];
  async function flush() {
    if (!pending.length) return;
    const batch = pending.splice(0);
    const stats = await reads(batch, statPath);
    for (const [index, item] of stats.entries()) {
      if (item.status === "rejected" || (!item.value.isDirectory() && !item.value.isFile())) {
        reasons.add(
          item.status === "rejected" && item.reason instanceof TimeoutError ? "timeout" : "skipped",
        );
        continue;
      }
      const info = item.value;
      const file = batch[index];
      const entry: FileEntry = {
        name: path.basename(file),
        path: file,
        kind: info.isDirectory() ? "directory" : "file",
      };
      if (
        entry.kind === "file" &&
        typeof info.size === "number" &&
        Number.isSafeInteger(info.size) &&
        info.size >= 0
      )
        entry.sizeBytes = info.size;
      const modifiedAt = isoTimestamp(info.mtime ?? info.mtimeMs);
      if (modifiedAt) entry.modifiedAt = modifiedAt;
      files.push(entry);
    }
    if (files.length > limit * 2) trim();
  }

  try {
    for (const item of indexResults) {
      const file = typeof item === "string" ? item : item.path;
      if (!path.isAbsolute(file) || !matches(path.basename(file))) continue;
      if (folder) {
        const relative = path.relative(folder, file);
        if (
          !relative ||
          relative === ".." ||
          relative.startsWith(".." + path.sep) ||
          path.isAbsolute(relative)
        )
          continue;
      }
      if (seen.has(key(file))) continue;
      seen.add(key(file));
      if (typeof item === "string") pending.push(file);
      else files.push(item);
      if (pending.length >= 16) await flush();
      if (remaining() <= 0) {
        reasons.add("timeout");
        return result();
      }
    }
    await flush();
    if (!folder && (files.length >= limit || !options.roots.length)) {
      reasons.add("index_only");
      return result();
    }

    const queue: string[] = [];
    const directories = new Set<string>();
    const addDir = (dir: string) => {
      const id = key(path.resolve(dir));
      if (!directories.has(id)) {
        directories.add(id);
        queue.push(dir);
      }
    };
    for (const dir of folder ? [folder] : options.roots) addDir(dir);
    for (let cursor = 0; cursor < queue.length;) {
      if (remaining() <= 0) {
        reasons.add("timeout");
        break;
      }
      const batch = queue.slice(cursor, cursor + 6);
      cursor += batch.length;
      const lists = await reads(batch, readDir);
      for (const [i, list] of lists.entries()) {
        if (list.status === "rejected") {
          reasons.add(list.reason instanceof TimeoutError ? "timeout" : "skipped");
          continue;
        }
        for (const entry of list.value) {
          if (visited % 128 === 0 && remaining() <= 0) {
            reasons.add("timeout");
            return result();
          }
          visited++;
          const directory = entry.isDirectory();
          const name = entry.name;
          if (
            entry.isSymbolicLink?.() ||
            (directory &&
              (skipped.has(name.toLowerCase()) ||
                (!folder &&
                  (windows ? /^(windows|programdata|appdata)$/i : /^(Library|\.Trash)$/).test(
                    name,
                  ))))
          ) {
            reasons.add("skipped");
            continue;
          }
          const match = matches(name);
          if (!directory && !match) continue;
          const full = path.join(batch[i], name);
          if (directory) addDir(full);
          if (match && !seen.has(key(full))) {
            seen.add(key(full));
            pending.push(full);
            if (pending.length >= 16) await flush();
          }
        }
      }
      await flush();
    }
  } catch (error) {
    if (!(error instanceof TimeoutError)) throw error;
    reasons.add("timeout");
  }
  return result();
}
