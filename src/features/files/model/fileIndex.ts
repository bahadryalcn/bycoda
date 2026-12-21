import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import {
  findRemoteIgnoredFile,
  listDir,
  listProjectFiles,
  statFiles,
  type ProjectFile,
} from "../../../platform/tauri/fs";
import { dirBelongsToRoot, subscribeDirsChanged } from "./fileTree";
import { MAX_RECENTS } from "./rankProjectFiles";
import { resolveWorkspacePath, slash } from "../../../shared/lib/paths";
import { looksLikeProject } from "../../projects/public/recents";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { isBackgroundPollingSuspended } from "../../connections/public/remoteHealth";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { normalizeEditorPath, type FileOpenOptions } from "../../search/model/search";
import { resolveFileEntrySpelling } from "../../../platform/tauri/fileEntry";

export { rankProjectFiles, type RankedFile } from "./rankProjectFiles";
const REFRESH_MS = 150;
const CACHE_LIMIT = 8;

type Listener = () => void;

// Tabs in separate worktrees should not evict each other's file index.
const cache = new Map<string, ProjectFile[]>();
const inflight = new Map<string, Promise<ProjectFile[]>>();
let lastCwd: string | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshing = false;
let refreshAgain = false;
const listeners = new Set<Listener>();
const recentsByCwd = new Map<string, string[]>();
const NO_RECENTS: string[] = [];
const remoteIndexes = new Map<
  string,
  {
    files?: ProjectFile[];
    loadedAt: number;
    pending?: Promise<ProjectFile[]>;
  }
>();
const REMOTE_INDEX_TTL_MS = 30_000;
const MAX_REMOTE_INDEXES = 12;
// Local listings are kept current by change notifications; this only bounds how
// long an opened picker trusts a listing that no notification marked stale.
const LOCAL_INDEX_TTL_MS = 30_000;
const loadedAtByCwd = new Map<string, number>();

function normCwd(cwd: string): string {
  return slash(cwd).replace(/\/+$/, "") || "/";
}

function notifyProjectFilesChanged() {
  for (const listener of listeners) listener();
}

export function subscribeProjectFiles(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function peekProjectFiles(cwd: string): ProjectFile[] | null {
  if (cwd.startsWith(REMOTE_PATH_PREFIX)) return remoteIndexes.get(cwd)?.files ?? null;
  return cache.get(cwd) ?? null;
}

export function invalidateProjectFiles(cwd?: string) {
  if (!cwd) remoteIndexes.clear();
  else if (cwd.startsWith(REMOTE_PATH_PREFIX)) {
    remoteIndexes.delete(cwd);
    notifyProjectFilesChanged();
    return;
  }
  if (cwd) {
    if (!cache.has(cwd) && !inflight.has(cwd)) return;
    cache.delete(cwd);
    inflight.delete(cwd);
    loadedAtByCwd.delete(cwd);
  } else {
    cache.clear();
    inflight.clear();
    loadedAtByCwd.clear();
    lastCwd = null;
    if (refreshTimer != null) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  }
  notifyProjectFilesChanged();
}

function scheduleIndexRefresh() {
  if (!lastCwd) return;
  if (typeof document !== "undefined" && document.hidden) return;
  if (refreshTimer != null) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void runIndexRefresh();
  }, REFRESH_MS);
}

async function runIndexRefresh() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  const cwd = lastCwd;
  if (!cwd) return;
  refreshing = true;
  try {
    await revalidateProjectFiles(cwd);
  } catch {
    /* next focus / dir change will retry */
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      scheduleIndexRefresh();
    }
  }
}

export function rememberOpenedFile(cwd: string, path: string) {
  if (!path) return;
  const key = normCwd(cwd);
  const prev = recentsByCwd.get(key) ?? [];
  recentsByCwd.set(key, [path, ...prev.filter((item) => item !== path)].slice(0, MAX_RECENTS));
}

export function recentOpenedFiles(cwd: string): string[] {
  return recentsByCwd.get(normCwd(cwd)) ?? NO_RECENTS;
}

export function prefetchProjectFiles(cwd: string) {
  if (!looksLikeProject(cwd)) return;
  const remote = parseRemotePath(cwd);
  if (remote) lastCwd = null;
  if (remote && isBackgroundPollingSuspended(remote.environmentId)) return;
  void loadProjectFiles(cwd).catch(() => undefined);
}

export function loadProjectFiles(cwd: string, refresh = false): Promise<ProjectFile[]> {
  if (!looksLikeProject(cwd)) return Promise.resolve([]);
  if (cwd.startsWith(REMOTE_PATH_PREFIX)) return loadRemoteProjectFiles(cwd, refresh);
  lastCwd = cwd;
  const cached = cache.get(cwd);
  if (!refresh && cached && loadedAtByCwd.has(cwd)) {
    // Bound retained listings by least-recently-used worktree.
    cache.delete(cwd);
    cache.set(cwd, cached);
    return Promise.resolve(cached);
  }
  const pending = inflight.get(cwd);
  if (!refresh && pending) return pending;

  const promise = listProjectFiles(cwd)
    .then((files) => {
      // A refresh or invalidation supersedes only this checkout's scan.
      if (inflight.get(cwd) !== promise) return files;
      cache.delete(cwd);
      cache.set(cwd, files);
      loadedAtByCwd.set(cwd, Date.now());
      if (cache.size > CACHE_LIMIT) {
        const evicted = cache.keys().next().value!;
        cache.delete(evicted);
        loadedAtByCwd.delete(evicted);
      }
      notifyProjectFilesChanged();
      return files;
    })
    .finally(() => {
      if (inflight.get(cwd) === promise) inflight.delete(cwd);
    });
  inflight.set(cwd, promise);
  return promise;
}

/**
 * Index for a picker that opens often: joins a scan already running, reuses a
 * listing no change notification has marked stale and that is younger than the
 * TTL, and otherwise rescans once. `loadProjectFiles(cwd, true)` stays for
 * callers that must supersede a running scan.
 */
export function revalidateProjectFiles(cwd: string): Promise<ProjectFile[]> {
  if (!looksLikeProject(cwd)) return Promise.resolve([]);
  if (cwd.startsWith(REMOTE_PATH_PREFIX)) return loadRemoteProjectFiles(cwd, false);
  const pending = inflight.get(cwd);
  if (pending) {
    lastCwd = cwd;
    return pending;
  }
  const loaded = loadedAtByCwd.get(cwd);
  const fresh = loaded !== undefined && Date.now() - loaded < LOCAL_INDEX_TTL_MS;
  return loadProjectFiles(cwd, !fresh);
}

function loadRemoteProjectFiles(cwd: string, refresh: boolean): Promise<ProjectFile[]> {
  lastCwd = null;
  let entry = remoteIndexes.get(cwd);
  if (entry?.pending) return entry.pending;
  if (!refresh && entry?.files && Date.now() - entry.loadedAt < REMOTE_INDEX_TTL_MS)
    return Promise.resolve(entry.files);
  if (!entry) {
    entry = { loadedAt: 0 };
    remoteIndexes.set(cwd, entry);
    for (const [key, value] of remoteIndexes) {
      if (remoteIndexes.size <= MAX_REMOTE_INDEXES) break;
      if (key !== cwd && !value.pending) remoteIndexes.delete(key);
    }
  }
  const current = entry;
  const pending = listProjectFiles(cwd)
    .then((files) => {
      if (remoteIndexes.get(cwd) === current) {
        current.files = files;
        current.loadedAt = Date.now();
        notifyProjectFilesChanged();
      }
      return files;
    })
    .finally(() => {
      if (current.pending === pending) current.pending = undefined;
    });
  current.pending = pending;
  return pending;
}

/** Resolve a transcript or markdown file link to an existing project file. */
export async function resolveOpenablePath(cwd: string, href: string): Promise<string | undefined> {
  const direct = resolveWorkspacePath(href, cwd);
  if (!direct) return undefined;

  // An existing file or folder wins over a same-named file in the index.
  const exists = await fileExists(direct);
  if (exists === true) return direct;

  const previous = peekProjectFiles(cwd);
  let files: ProjectFile[];
  try {
    files = await loadProjectFiles(cwd);
  } catch {
    // The index only disambiguates shortened paths. Let the editor read the
    // direct path and show its own error if that file is unavailable too.
    return direct;
  }
  if (files.length === 0) return direct;

  const relHint = relativePathHint(href, cwd, direct);
  const indexed = indexedFile(files, cwd, direct, relHint);
  if (indexed) return indexed;
  if (exists === undefined) return direct;

  // Nothing is at the direct path. The file may be newer than the index, or
  // generated into an ignored folder, which the index leaves out.
  // Only a reused snapshot can benefit from another index read on this lookup.
  if (previous === files) {
    const fresh = await loadProjectFiles(cwd, true).catch(() => undefined);
    const match = fresh && indexedFile(fresh, cwd, direct, relHint);
    if (match) return match;
  }
  return (await findInIgnoredFolders(cwd, searchHint(relHint))) ?? direct;
}

function indexedFile(
  files: ProjectFile[],
  cwd: string,
  direct: string,
  relHint: string,
): string | undefined {
  const byPath = new Map(files.map((file) => [normalizeEditorPath(file.path), file]));
  const normalizedDirect = normalizeEditorPath(direct);
  const exact = byPath.get(normalizedDirect);
  if (exact) return exact.path;

  const exactRelative = files.find(
    (file) => file.relative === relHint || normalizeEditorPath(file.relative) === relHint,
  );
  if (exactRelative) return exactRelative.path;

  const suffixMatches = files.filter(
    (file) =>
      file.relative === relHint ||
      file.relative.endsWith(`/${relHint}`) ||
      relHint.endsWith(`/${file.relative}`),
  );
  if (suffixMatches.length === 1) return suffixMatches[0].path;

  const baseName = relHint.split("/").filter(Boolean).pop() ?? relHint;
  const byName = files.filter((file) => file.name === baseName);
  if (byName.length === 0) return undefined;
  if (byName.length === 1) return byName[0].path;

  return pickOpenableFile(byName, cwd, relHint).path;
}

/** Unknown leaves fuzzy lookup available without forcing an expensive rescan. */
async function fileExists(path: string): Promise<boolean | undefined> {
  try {
    const [stat] = await statFiles([path]);
    return stat ? stat.isDir === true || stat.mtimeMs != null : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A path outside `cwd` (a remote path, or a drive path) can't be matched as a
 * suffix of a folder entry, so only its file name is searched for.
 */
function searchHint(relHint: string): string {
  if (!relHint.includes("://") && !/^[A-Za-z]:\//.test(relHint)) return relHint;
  return relHint.split("/").filter(Boolean).pop() ?? "";
}

const IGNORED_SEARCH_MAX_FOLDERS = 40;
const IGNORED_SEARCH_MAX_DEPTH = 4;
/** Ignored folders too large to walk, and never where output is written. */
const IGNORED_SEARCH_SKIPPED = new Set([
  ".git",
  "node_modules",
  ".pnpm-store",
  ".venv",
  "venv",
  "target",
]);

/**
 * Looks for `relHint` in the project's top-level ignored folders, breadth
 * first and within a small budget of listings.
 */
async function findInIgnoredFolders(cwd: string, relHint: string): Promise<string | undefined> {
  if (!relHint || relHint.includes("://") || /^[A-Za-z]:\//.test(relHint)) return undefined;
  if (cwd.startsWith(REMOTE_PATH_PREFIX)) {
    // Only fall back to the old walk when the Host explicitly lacks the command.
    const hit = await findRemoteIgnoredFile(cwd, relHint).catch(() => null);
    if (hit !== undefined) return hit ?? undefined;
  }
  const suffix = `/${relHint}`;
  const pending = [{ path: cwd, depth: 0, ignored: false }];
  for (let listed = 0; pending.length > 0 && listed < IGNORED_SEARCH_MAX_FOLDERS; listed += 1) {
    const folder = pending.shift()!;
    const entries = await listDir(folder.path).catch(() => []);
    for (const entry of entries) {
      if (!folder.ignored && !entry.ignored) continue;
      if (!entry.isDir) {
        if (slash(entry.path).endsWith(suffix)) return entry.path;
      } else if (
        !IGNORED_SEARCH_SKIPPED.has(entry.name) &&
        folder.depth < IGNORED_SEARCH_MAX_DEPTH
      ) {
        pending.push({
          path: entry.path,
          depth: folder.depth + 1,
          ignored: true,
        });
      }
    }
  }
  return undefined;
}

/** Resolve shortened references while preserving paths selected from file UI. */
export async function resolveFileOpenRequest(
  cwd: string,
  path: string,
  options?: FileOpenOptions,
): Promise<string> {
  const resolved = options?.exact ? path : ((await resolveOpenablePath(cwd, path)) ?? path);
  return resolveFileEntrySpelling(resolved);
}

function relativePathHint(href: string, cwd: string, direct: string): string {
  let value = href.trim().replace(/\\/g, "/");
  value = value.replace(/(?::\d+(?::\d+)?|#L\d+(?:-L\d+)?)$/, "");
  if (value.startsWith("file://")) {
    try {
      value = decodeURIComponent(value.slice("file://".length));
    } catch {
      value = value.slice("file://".length);
    }
    value = value.replace(/\\/g, "/");
  }
  value = value.replace(/^\.\//, "").replace(/^\/+/, "");

  const base = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedDirect = normalizeEditorPath(direct);
  if (base && base !== "~" && normalizedDirect.startsWith(`${base}/`)) {
    return normalizedDirect.slice(base.length + 1);
  }
  return value;
}

function pickOpenableFile(candidates: ProjectFile[], cwd: string, relHint: string): ProjectFile {
  const recents = recentOpenedFiles(cwd);
  for (const recent of recents) {
    const normalizedRecent = normalizeEditorPath(recent);
    const hit = candidates.find((file) => normalizeEditorPath(file.path) === normalizedRecent);
    if (hit) return hit;
  }

  const suffixMatches = candidates.filter(
    (file) => file.relative === relHint || file.relative.endsWith(`/${relHint}`),
  );
  if (suffixMatches.length > 0) {
    return suffixMatches.sort((a, b) => a.relative.length - b.relative.length)[0];
  }

  return candidates.sort((a, b) => a.relative.length - b.relative.length)[0];
}

subscribeDirsChanged((_roots, paths) => {
  for (const [cwd, entry] of remoteIndexes) {
    if (!paths || paths.some((path) => dirBelongsToRoot(path, cwd))) {
      remoteIndexes.set(cwd, { files: entry.files, loadedAt: -Infinity });
    }
  }
  for (const cwd of new Set([...cache.keys(), ...inflight.keys()])) {
    if (!paths || paths.some((path) => dirBelongsToRoot(path, cwd))) {
      loadedAtByCwd.delete(cwd);
      inflight.delete(cwd);
    }
  }
  if (!paths || (lastCwd && paths.some((path) => dirBelongsToRoot(path, lastCwd!))))
    scheduleIndexRefresh();
});

if (typeof document !== "undefined") {
  const resume = () => {
    if (document.hidden) return;
    // Changes made outside Bycoda have no checkout-scoped notification.
    for (const [cwd, loaded] of loadedAtByCwd) {
      if (Date.now() - loaded < LOCAL_INDEX_TTL_MS || inflight.has(cwd)) continue;
      if (cwd !== lastCwd) invalidateProjectFiles(cwd);
    }
    scheduleIndexRefresh();
  };
  subscribeAppForeground(resume);
  document.addEventListener("visibilitychange", resume);
}
