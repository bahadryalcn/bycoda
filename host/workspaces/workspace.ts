import { hostGitExec } from "../git/git-exec-pool";
import { GitRead } from "../git/git-read";
import { forEachConcurrent } from "../../src/shared/lib/concurrent";
import { setTimeout as delay } from "node:timers/promises";
import {
  currentHostGitRepository,
  hostGitRepositoryKey,
  withHostGitMutation,
} from "../git/git-mutations";
import { withWorkspaceMutation } from "./workspace-mutations";
import { publishWorkspaceFile } from "../storage/workspace-publication";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import type { Stats } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { GhRuntime } from "../git/gh-runtime";
import type { GitChangedFile, GitDiffIndex, GitFileDiff } from "../../src/platform/tauri/fs";
import { hostOperationState, hostUnmerged, unmergedMessage } from "../git/git-conflicts";
import type {
  ProjectSearchMatch,
  ProjectSearchResult,
} from "../../src/features/search/model/search";

const MAX_FILE = 1024 * 1024;

export function workspacePath(root: string, input: unknown, allowRoot = false): string {
  if (typeof input !== "string" || input.length > 4096 || input.includes("\0"))
    throw new Error("Invalid workspace path");
  const path = resolve(root, input);
  const rel = relative(root, path);
  if (
    (!allowRoot && !rel) ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel) ||
    rel.split(sep).some((part) => part.toLowerCase() === ".git")
  )
    throw new Error("Path is outside the workspace");
  return path;
}

export async function existingPath(root: string, input: unknown, allowRoot = false) {
  const path = workspacePath(root, input, allowRoot);
  const actual = await realpath(path);
  // Compare resolved paths on both sides: a project under a linked folder
  // (macOS /var, a symlinked home) or a Windows 8.3 short name is still inside.
  const rel = relative(await realpath(root).catch(() => root), actual);
  if (
    (!allowRoot && !rel) ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel) ||
    rel.split(sep).some((part) => part.toLowerCase() === ".git")
  )
    throw new Error("Path is outside the workspace");
  // Callers relate the result to `root`, so express it in root's own form.
  return rel ? resolve(root, rel) : root;
}

/** Unix says "not a directory" for a path below a file that took a folder's place. */
export function isMissing(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Git file actions also validate deleted paths through their existing ancestors. */
export async function safeGitPath(root: string, input: unknown): Promise<string> {
  if (typeof input !== "string") throw new Error("Invalid Git path");
  if (input.split(/[\\/]/).includes("..")) throw new Error("Path is outside the workspace");
  const path = workspacePath(root, input);
  const canonicalRoot = await realpath(root);
  let ancestor = path;
  for (;;) {
    try {
      await lstat(ancestor);
      const actual = await realpath(ancestor);
      const rel = relative(canonicalRoot, actual);
      if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
        throw new Error("Path is outside the checkout");
      return path;
    } catch (e) {
      if (!isMissing(e)) throw e;
      const parent = resolve(ancestor, "..");
      if (parent === ancestor) throw new Error("Invalid Git path");
      ancestor = parent;
    }
  }
}

const gitEnv = { LC_ALL: "C.UTF-8", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
const NETWORK_COMMANDS = new Set(["push", "pull", "fetch", "clone"]);

/**
 * Whether HEAD names a commit. Only Git's own "not found" exit (1 under --quiet) means an
 * unborn repository; a pool timeout, abort or crash must never be read as one, because the
 * unborn branch of unstage runs `git rm --cached`.
 */
export async function gitHasHead(root: string): Promise<boolean> {
  try {
    await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    return true;
  } catch (reason) {
    if (answeredNo(reason)) return false;
    throw reason;
  }
}

/** Exit code 1 is Git's "no" for quiet checks. A pool timeout, abort or crash never is. */
function answeredNo(reason: unknown): boolean {
  const { code, killed, signal } = reason as {
    code?: unknown;
    killed?: boolean;
    signal?: unknown;
  };
  return code === 1 && !killed && !signal;
}

/**
 * Whether Git ignores this folder, or could not say. Git then lists none of its untracked files,
 * without a warning. Below the repository's root, `--no-index` also finds an ignored folder that
 * has a tracked file. At the root it would also match a `.gitignore` that ignores `*` and then
 * allows some folders.
 */
async function mayBeIgnored(root: string, knownPrefix?: string): Promise<boolean> {
  const prefix =
    knownPrefix !== undefined
      ? knownPrefix
      : await git(root, ["rev-parse", "--show-prefix"]).catch(() => undefined);
  if (prefix === undefined) return true;
  const index = prefix.trim() ? ["--no-index"] : [];
  return git(root, ["check-ignore", "-q", ...index, "."]).then(
    () => true,
    (reason) => !answeredNo(reason),
  );
}

async function git(
  root: string,
  args: string[],
  maxBuffer = 4 * 1024 * 1024,
  timeout = 10_000,
  literalPaths = args.includes("--") && args[0] !== "check-ignore" && args[0] !== "grep",
  onWarning?: (warning: string) => void,
  signal?: AbortSignal,
) {
  try {
    const { stdout, stderr } = await hostGitExec.exec(
      "git",
      [...(literalPaths ? ["--literal-pathspecs"] : []), "-c", "core.pager=cat", ...args],
      {
        cwd: root,
        signal,
        timeout: ["add", "restore", "rm", "commit"].includes(args[0])
          ? Math.max(timeout, 120_000)
          : timeout,
        maxBuffer,
        encoding: "utf8",
        windowsHide: true,
        env: gitEnv,
        // Long transports must not occupy the slots that short probes need.
        lane: NETWORK_COMMANDS.has(args[0]) ? "network" : "default",
        // The timeout measures the command, not its wait for a slot: a burst of reads at
        // Host start must answer late, not fail as "timed out" while still queued.
        nativeTimeout: true,
      },
    );
    if (stderr) onWarning?.(stderr);
    return stdout;
  } catch (reason) {
    if (
      (reason as { code?: string }).code === "ETIMEDOUT" ||
      ((reason as { killed?: boolean }).killed && (reason as { code?: string }).code === null)
    )
      throw new Error(`git ${args[0]} timed out after ${timeout / 1000} seconds`);
    throw reason;
  }
}

async function gitWithInput(
  root: string,
  args: string[],
  input: string,
  timeout = 10_000,
  signal?: AbortSignal,
): Promise<string> {
  try {
    const { stdout } = await hostGitExec.exec(
      "git",
      // check-ignore reads NUL-delimited filenames and rejects literal pathspec magic.
      [
        ...(args[0] === "check-ignore" ? [] : ["--literal-pathspecs"]),
        "-c",
        "core.pager=cat",
        ...args,
      ],
      {
        cwd: root,
        env: gitEnv,
        timeout,
        signal,
        windowsHide: true,
        input,
        // check-ignore can echo every byte of its path list.
        maxBuffer: Math.max(
          4 * 1024 * 1024,
          args[0] === "check-ignore" ? Buffer.byteLength(input) : 0,
        ),
      },
    );
    return stdout;
  } catch (reason) {
    const { code, killed, stderr } = reason as {
      code?: number | string | null;
      killed?: boolean;
      stderr?: string;
    };
    if (code === "ETIMEDOUT" || (code === null && killed))
      throw new Error(`git ${args[0]} timed out after ${timeout / 1000} seconds`);
    if (typeof code === "number" || code === null) throw new Error(stderr || `git exited ${code}`);
    throw reason;
  }
}

export type HostFileEntry = {
  name: string;
  path: string;
  isDir: boolean;
  ignored: boolean;
};

export const fileNameCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

export async function ignoredHostPaths(root: string, paths: string[], signal?: AbortSignal) {
  if (!paths.length) return new Set<string>();
  try {
    const output = await gitWithInput(
      root,
      ["check-ignore", "-z", "--stdin"],
      paths.join("\0") + "\0",
      10_000,
      signal,
    );
    return new Set(output.split("\0").filter(Boolean));
  } catch {
    signal?.throwIfAborted();
    // No ignored entries or a non-Git folder.
    return new Set<string>();
  }
}

export async function listHostFiles(root: string, input: unknown): Promise<HostFileEntry[]> {
  const dir = await existingPath(root, input, true);
  if (!(await stat(dir)).isDirectory()) throw new Error("Path is not a directory");
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.length > 5000) throw new Error("Directory has too many entries to display");
  const visible = entries.filter((entry) => entry.name !== ".DS_Store");
  const paths = visible.map((entry) =>
    relative(root, resolve(dir, entry.name)).split(sep).join("/"),
  );
  const ignored = await ignoredHostPaths(root, paths);
  const out = Array.from<HostFileEntry>({ length: visible.length });
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(8, visible.length) }, async () => {
      while (next < visible.length) {
        const index = next++,
          entry = visible[index],
          path = paths[index];
        const isDir =
          entry.isDirectory() ||
          (entry.isSymbolicLink() &&
            (await existingPath(root, path)
              .then((actual) => stat(actual))
              .then((value) => value.isDirectory())
              .catch(() => false)));
        out[index] = {
          name: entry.name,
          path,
          isDir,
          ignored: entry.name === ".git" || ignored.has(path),
        };
      }
    }),
  );
  return out.sort(
    (a, b) => Number(b.isDir) - Number(a.isDir) || fileNameCollator.compare(a.name, b.name),
  );
}

/** Upper bound on paths sent for Go to File, as for a local project. */
const MAX_INDEXED_FILES = 20_000;
/** Output cap of the `git ls-files` reads: the full list of a repository with ~500,000 files. */
const FILE_LIST_MAX_BYTES = 64 * 1024 * 1024;

const FILE_PATHS_TTL_MS = 10_000;
const FILE_PATHS_CACHE_LIMIT = 16;
const FILE_INDEX_TIMEOUT_MS = 20_000;
const NESTED_REPO_CONCURRENCY = 3;
/** `complete` is false when files may be missing: a limit, a failed read or a skipped folder. */
type HostFileList = { paths: string[]; complete: boolean };
const filePathCache = new Map<
  string,
  { at: number; generation: number; hasCompleteness: boolean; list: Promise<HostFileList> }
>();
let filePathGeneration = 0;

/**
 * Drop cached file lists after this host changes files or git state. Without a
 * root, every list is dropped.
 */
export function invalidateHostFilePaths(root?: string): void {
  if (root === undefined) {
    filePathGeneration++;
    filePathCache.clear();
  } else filePathCache.delete(root);
}

async function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await promise;
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const value = await Promise.race([promise, cancelled]);
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Cached briefly, so typing in Go to File or rapid opens do not respawn git repeatedly. */
function hostFilePaths(root: string, requireComplete = true): Promise<HostFileList> {
  const now = Date.now();
  const hit = filePathCache.get(root);
  if (
    hit &&
    hit.generation === filePathGeneration &&
    now - hit.at < FILE_PATHS_TTL_MS &&
    (!requireComplete || hit.hasCompleteness)
  )
    return hit.list;
  const entry = {
    // An in-flight scan stays shared even when it outlives the cache TTL.
    at: Infinity,
    generation: filePathGeneration,
    hasCompleteness: requireComplete,
    list: scanHostFilePaths(root, new Set<string>(), requireComplete),
  };
  filePathCache.delete(root);
  filePathCache.set(root, entry);
  while (filePathCache.size > FILE_PATHS_CACHE_LIMIT)
    filePathCache.delete(filePathCache.keys().next().value as string);
  // Failures are not cached; a later call retries.
  entry.list.then(
    () => {
      // A slow cold scan must still supply a full freshness window after it completes.
      if (filePathCache.get(root) === entry) entry.at = Date.now();
    },
    () => {},
  );
  entry.list.catch(() => {
    if (filePathCache.get(root) === entry) filePathCache.delete(root);
  });
  return entry.list;
}

/** Every file in the worktree, honoring .gitignore when it is a repository. */
async function scanHostFilePaths(
  root: string,
  repositories = new Set<string>(),
  requireComplete = true,
): Promise<HostFileList> {
  const actualRoot = await realpath(root);
  if (repositories.has(actualRoot)) return { paths: [], complete: false };
  repositories.add(actualRoot);
  let paths: string[];
  let complete = requireComplete;
  // A nested folder that lists nothing has no path that shows its name.
  const addNested = (target: string[], folder: string, nested: HostFileList) => {
    if (!nested.complete || !nested.paths.length) complete = false;
    for (const file of nested.paths) target.push(`${folder}/${file}`);
  };
  let repository = false;
  let knownPrefix: string | undefined;
  let prefixFailed = false;
  try {
    const probe = await git(
      root,
      requireComplete
        ? ["rev-parse", "--is-inside-work-tree", "--show-prefix"]
        : ["rev-parse", "--is-inside-work-tree"],
    );
    const lines = probe.split(/\r?\n/);
    repository = lines[0]?.trim() === "true";
    if (requireComplete && lines.length >= 2) knownPrefix = lines[1];
  } catch (error) {
    if (!String((error as { stderr?: string }).stderr).includes("not a git repository")) {
      if (requireComplete) {
        try {
          repository = (await git(root, ["rev-parse", "--is-inside-work-tree"])).trim() === "true";
          prefixFailed = true;
        } catch (inner) {
          if (!String((inner as { stderr?: string }).stderr).includes("not a git repository"))
            throw inner;
        }
      } else {
        throw error;
      }
    }
  }
  if (repository) {
    const [listed, ignored, staged] = await Promise.all([
      git(
        root,
        ["ls-files", "-z", "--cached", "--deleted", "--others", "--exclude-standard", "-t"],
        FILE_LIST_MAX_BYTES,
        FILE_INDEX_TIMEOUT_MS,
        undefined,
        // Git leaves out a folder it cannot open, with only a warning.
        () => {
          complete = false;
        },
      ),
      requireComplete
        ? prefixFailed
          ? Promise.resolve(true)
          : mayBeIgnored(root, knownPrefix)
        : Promise.resolve(false),
      // The index listing only finds gitlinks. Past the buffer it is skipped and the list is
      // marked incomplete instead of failing every scan of a very large repository.
      git(root, ["ls-files", "-z", "--stage"], FILE_LIST_MAX_BYTES, FILE_INDEX_TIMEOUT_MS).catch(
        (error: unknown) => {
          if ((error as { code?: string }).code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
            throw error;
          complete = false;
          return "";
        },
      ),
    ]);
    if (ignored) complete = false;
    // Cached entries include worktree deletions (`R `). Keep those in Changes, but not
    // in file-opening results; `-t` reports both in a single `git ls-files` pass.
    const candidates = new Set<string>();
    const deletedPaths = new Set<string>();
    for (const entry of listed.split("\0")) {
      if (entry.length <= 2 || entry[1] !== " ") continue;
      const path = entry.slice(2);
      if (!path) continue;
      if (entry[0] === "R") deletedPaths.add(path);
      else candidates.add(path);
    }
    paths = [];
    for (const path of candidates) if (!deletedPaths.has(path)) paths.push(path);
    const submodules = new Set(
      staged
        .split("\0")
        .filter((entry) => entry.startsWith("160000 "))
        .map((entry) => entry.slice(entry.indexOf("\t") + 1)),
    );
    const nestedEntries: { slotIndex: number; child: string }[] = [];
    const slots: (string | { child: string; nested?: HostFileList })[] = [];
    for (const path of paths) {
      if (!path.endsWith("/") && !submodules.has(path)) {
        slots.push(path);
        continue;
      }
      const child = path.replace(/\/+$/, "");
      const slotIndex = slots.length;
      slots.push({ child });
      nestedEntries.push({ slotIndex, child });
    }
    if (nestedEntries.length) {
      await forEachConcurrent(
        nestedEntries,
        NESTED_REPO_CONCURRENCY,
        async ({ slotIndex, child }) => {
          const childPath = workspacePath(root, child);
          // Gitlinks and untracked nested repositories are directory records. Never
          // follow a symlink out of the owning project's authorized filesystem root.
          const info = await lstat(childPath).catch(() => undefined);
          if (!info?.isDirectory() || info.isSymbolicLink()) {
            complete = false;
            return;
          }
          const verified = await existingPath(root, child);
          const slot = slots[slotIndex];
          if (typeof slot !== "string")
            slot.nested = await scanHostFilePaths(verified, repositories, requireComplete);
        },
      );
    }
    const expanded: string[] = [];
    for (const slot of slots) {
      if (typeof slot === "string") expanded.push(slot);
      else if (slot.nested) addNested(expanded, slot.child, slot.nested);
    }
    paths = expanded;
  } else {
    paths = [];
    const pending = [""];
    while (pending.length && paths.length < 5000) {
      const dir = pending.pop()!;
      const entries = await readdir(resolve(root, dir), {
        withFileTypes: true,
      }).catch(() => {
        complete = false;
        return [];
      });
      for (const entry of entries) {
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const path = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          const nestedRoot = resolve(root, path);
          if (
            await lstat(resolve(nestedRoot, ".git")).then(
              () => true,
              () => false,
            )
          ) {
            addNested(
              paths,
              path,
              await scanHostFilePaths(nestedRoot, repositories, requireComplete),
            );
          } else pending.push(path);
        } else if (entry.isFile()) paths.push(path);
        // A link is never followed, so its name and what is behind it are missing.
        else complete = false;
      }
    }
    if (pending.length) complete = false;
  }
  return { paths, complete };
}

/**
 * Relative paths of the worktree's files, and whether none can be missing. Code that decides
 * something because a file is not listed must check `complete` first.
 */
export async function listAllHostFiles(root: string): Promise<HostFileList> {
  const { paths, complete } = await hostFilePaths(root, true);
  return {
    paths: paths.slice(0, MAX_INDEXED_FILES),
    complete: complete && paths.length <= MAX_INDEXED_FILES,
  };
}

/** The same paths, also when some are missing. Only for showing them, as in Go to File. */
export async function indexHostFiles(root: string, signal?: AbortSignal): Promise<string[]> {
  const list = await raceAbort(hostFilePaths(root, false), signal);
  return list.paths.slice(0, MAX_INDEXED_FILES);
}

/** Bounded filename search for the remote Explorer. */
export async function searchHostFiles(
  root: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<HostFileEntry[]> {
  signal?.throwIfAborted();
  if (typeof input !== "string" || input.length > 200) throw new Error("Invalid search");
  const query = input.trim().toLocaleLowerCase();
  if (!query) return [];
  const matches: HostFileEntry[] = [];
  // Other Explorer clients may still need the same scan.
  const list = await raceAbort(hostFilePaths(root, false), signal);
  for (const path of list.paths) {
    if (!path.toLocaleLowerCase().includes(query)) continue;
    matches.push({
      name: path.slice(path.lastIndexOf("/") + 1) || path,
      path,
      isDir: false,
      ignored: false,
    });
    if (matches.length === 200) break;
  }
  return matches;
}

type ContentSearchOptions = {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string[];
  exclude: string[];
};

function searchOptions(input: unknown): ContentSearchOptions {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid search");
  const value = input as Record<string, unknown>;
  if (
    typeof value.query !== "string" ||
    value.query.length > 200 ||
    value.query.includes("\0") ||
    [value.include, value.exclude].some(
      (item) =>
        item !== undefined &&
        (typeof item !== "string" || item.length > 1000 || item.includes("\0")),
    )
  )
    throw new Error("Invalid search");
  for (const key of ["caseSensitive", "wholeWord", "regex"])
    if (value[key] !== undefined && typeof value[key] !== "boolean")
      throw new Error("Invalid search");
  const tokens = (item: unknown) =>
    (typeof item === "string" ? item : "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
  return {
    query: value.query,
    caseSensitive: value.caseSensitive === true,
    wholeWord: value.wholeWord === true,
    regex: value.regex === true,
    include: tokens(value.include),
    exclude: tokens(value.exclude),
  };
}

function searchColumn(line: string, options: ContentSearchOptions): number {
  const pattern = new RegExp(
    options.query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    options.caseSensitive ? "g" : "gi",
  );
  for (const match of line.matchAll(pattern)) {
    if (options.wholeWord) {
      // Match the adjacent code point directly. An unanchored Unicode class
      // followed by $ can miss a final supplementary character on Node 26.
      const previous = line.charCodeAt(match.index - 1);
      const width = previous >= 0xdc00 && previous <= 0xdfff ? 2 : 1;
      const before = line.slice(Math.max(0, match.index - width), match.index);
      const after = line.slice(match.index + match[0].length);
      if (/^[\p{L}\p{N}_]$/u.test(before) || /^[\p{L}\p{N}_]/u.test(after)) continue;
    }
    return match.index + 1;
  }
  return 0;
}

/** Search file contents with the same controls and result shape as local search. */
export async function searchHostContent(
  root: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<ProjectSearchResult> {
  signal?.throwIfAborted();
  const options = searchOptions(input);
  if (!options.query) return { matches: [], truncated: false };
  // -I keeps "Binary file ... matches" notices out of the NUL-separated records.
  const args = ["grep", "--untracked", "-I", "-z", "-n", "--column"];
  if (!options.caseSensitive) args.push("-i");
  if (options.wholeWord && options.regex) args.push("-w");
  args.push(options.regex ? "-E" : "-F", "-e", options.query, "--");
  args.push(...options.include, ...options.exclude.map((glob) => `:(exclude)${glob}`));
  let output: string | undefined;
  let outputTruncated = false;
  try {
    // Search includes/excludes deliberately use glob and pathspec magic.
    const result = await searchGitOutput(root, args, signal, options);
    output = result.output;
    outputTruncated = result.truncated;
  } catch (reason) {
    const error = reason as { code?: number | string; stdout?: string };
    if (error.code === 1 || error.code === "1") return { matches: [], truncated: false };
    if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" && typeof error.stdout === "string") {
      output = error.stdout;
      outputTruncated = true;
    } else if (!/not a git repository|not in a git directory/i.test(String(reason))) {
      throw reason;
    }
  }
  if (output !== undefined) {
    const matches: ProjectSearchMatch[] = [];
    let offset = 0;
    while (offset < output.length && matches.length < 501) {
      const pathEnd = output.indexOf("\0", offset);
      const lineEnd = output.indexOf("\0", pathEnd + 1);
      const columnEnd = output.indexOf("\0", lineEnd + 1);
      const previewEnd = output.indexOf("\n", columnEnd + 1);
      if (pathEnd < 0 || lineEnd < 0 || columnEnd < 0) break;
      // A buffer-limited process may end in the middle of a result record.
      if (outputTruncated && previewEnd < 0) break;
      const relative = output.slice(offset, pathEnd).replace(/\\/g, "/");
      const preview = output.slice(columnEnd + 1, previewEnd < 0 ? undefined : previewEnd);
      offset = previewEnd < 0 ? output.length : previewEnd + 1;
      if (!relative || !Number.isFinite(Number(output.slice(pathEnd + 1, lineEnd)))) continue;
      const path = workspacePath(root, relative);
      const byteColumn = Number(output.slice(lineEnd + 1, columnEnd));
      // Git columns count UTF-8 bytes; editor columns count UTF-16 code units.
      const column = options.regex
        ? Buffer.from(preview)
            .subarray(0, byteColumn - 1)
            .toString("utf8").length + 1
        : searchColumn(preview, options);
      if (!column || !Number.isInteger(byteColumn) || byteColumn < 1) continue;
      matches.push({
        path: path.split(sep).join("/"),
        relative,
        line: Number(output.slice(pathEnd + 1, lineEnd)),
        column,
        preview,
      });
    }
    return { matches: matches.slice(0, 500), truncated: outputTruncated || matches.length > 500 };
  }

  // Ordinary folders use a bounded text scan, like the local fallback.
  if (options.regex) throw new Error("Regex search is unavailable outside Git repositories.");
  const matches: ProjectSearchMatch[] = [];
  const pending = [""];
  let files = 0;
  let truncated = false;
  while (pending.length && matches.length <= 500 && files < 5000) {
    signal?.throwIfAborted();
    const parent = pending.pop()!;
    const entries = await readdir(resolve(root, parent), {
      withFileTypes: true,
    }).catch(() => []);
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (entry.name === ".git" || entry.name === "node_modules") continue;
      const relative = parent ? `${parent}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        pending.push(relative);
        continue;
      }
      if (!entry.isFile()) continue;
      files++;
      if (files > 5000) {
        truncated = true;
        break;
      }
      if (!matchesFilters(relative, options)) continue;
      let content: string;
      let path: string;
      try {
        path = await existingPath(root, relative);
        if ((await stat(path)).size > 512 * 1024) continue;
        content = await readHostFile(root, relative);
      } catch {
        signal?.throwIfAborted();
        continue;
      }
      for (const [index, line] of content.split(/\r?\n/).entries()) {
        const column = searchColumn(line, options);
        if (!column) continue;
        matches.push({
          path: path.split(sep).join("/"),
          relative,
          line: index + 1,
          column,
          preview: line,
        });
        if (matches.length > 500) {
          truncated = true;
          break;
        }
      }
      if (matches.length > 500) break;
    }
  }
  if (files >= 5000 && pending.length) truncated = true;
  return { matches: matches.slice(0, 500), truncated };
}

/** Stop grep after the first complete result page, rather than buffer its entire output. */
async function searchGitOutput(
  root: string,
  args: string[],
  signal: AbortSignal | undefined,
  options: ContentSearchOptions,
): Promise<{ output: string; truncated: boolean }> {
  signal?.throwIfAborted();
  {
    const stop = new AbortController();
    const chunks: Buffer[] = [];
    const filterWords = options.wholeWord && !options.regex;
    let recordParts: Buffer[] = [];
    let bytes = 0,
      nulls = 0,
      records = 0;
    let truncated = false;
    let diagnostic = "";
    const consume = (chunk: Buffer) => {
      let length = Math.min(chunk.length, 8 * 1024 * 1024 - bytes);
      let start = 0;
      for (let i = 0; i < length; i++) {
        if (chunk[i] === 0) nulls++;
        else if (chunk[i] === 10 && nulls >= 3) {
          nulls = 0;
          let accepted = true;
          if (filterWords) {
            const tail = chunk.subarray(start, i + 1);
            const record = (
              recordParts.length ? Buffer.concat([...recordParts, tail]) : tail
            ).toString("utf8");
            let preview = -1;
            for (let field = 0; field < 3; field++) preview = record.indexOf("\0", preview + 1);
            accepted = searchColumn(record.slice(preview + 1, -1), options) > 0;
            recordParts = [];
          }
          start = i + 1;
          if (accepted && ++records >= 501) {
            length = i + 1;
            truncated = true;
            break;
          }
        }
      }
      if (filterWords && start < length) recordParts.push(chunk.subarray(start, length));
      chunks.push(chunk.subarray(0, length));
      bytes += length;
      if (truncated || bytes >= 8 * 1024 * 1024) {
        truncated = true;
        stop.abort();
      }
    };
    await hostGitExec
      .exec("git", ["-c", "core.pager=cat", ...args], {
        cwd: root,
        timeout: 10_000,
        signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal,
        env: { LC_ALL: "C.UTF-8", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
        onOutput: (stream, chunk) => {
          if (stream === "stdout") consume(chunk);
          else diagnostic = (diagnostic + chunk.toString("utf8")).slice(-2000);
        },
      })
      .catch((error: Error & { code?: number | string | null; killed?: boolean }) => {
        signal?.throwIfAborted();
        if (truncated || error.code === 1) return;
        if (error.code === "EAGAIN" || (error.code === "ETIMEDOUT" && !error.killed))
          throw new Error(
            "Git search could not start because the Host is busy. Retry the search.",
            {
              cause: error,
            },
          );
        if (error.killed || error.code === "ETIMEDOUT")
          throw new Error("git grep timed out after 10 seconds");
        if (typeof error.code === "number" || error.code === null)
          throw Object.assign(new Error(diagnostic || "Git search failed"), {
            code: error.code,
            stderr: diagnostic,
          });
        throw error;
      });
    signal?.throwIfAborted();
    return { output: Buffer.concat(chunks, bytes).toString("utf8"), truncated };
  }
}

function matchesFilters(path: string, options: ContentSearchOptions): boolean {
  const matches = (glob: string) => {
    // `src/` names the folder `src`, as in git grep.
    const normalized = glob.replace(/^\.\//, "").replace(/\/+$/, "");
    if (!/[?*]/.test(normalized)) return path === normalized || path.startsWith(`${normalized}/`);
    const pattern = normalized
      .replace(/[.+^${}()|[\]\\]/g, "\\$&")
      .replace(/\*\*\//g, "\u0001")
      .replace(/\*\*/g, "\u0000")
      .replace(/\*/g, "[^/]*")
      .replace(/\?/g, "[^/]")
      .replace(/\u0000/g, ".*")
      .replace(/\u0001/g, "(?:.*/)?");
    const regex = new RegExp(`^${pattern}$`);
    return regex.test(path) || (!normalized.includes("/") && regex.test(path.split("/").pop()!));
  };
  return (
    (!options.include.length || options.include.some(matches)) && !options.exclude.some(matches)
  );
}

/** Reads a UTF-8 workspace file; `maxBytes` replaces the 1 MiB preview cap for larger limits. */
export async function readHostFile(
  root: string,
  input: unknown,
  maxBytes = MAX_FILE,
): Promise<string> {
  const path = await existingPath(root, input);
  const info = await stat(path);
  if (!info.isFile()) throw new Error("Path is not a file");
  if (info.size > maxBytes)
    throw new Error(
      maxBytes === MAX_FILE
        ? "File is too large to preview"
        : `File is larger than ${maxBytes} bytes.`,
    );
  const bytes = await readFile(path);
  if (bytes.includes(0)) throw new Error("Binary file cannot be previewed");
  return bytes.toString("utf8");
}

export async function writeHostFile(
  root: string,
  input: unknown,
  expected: unknown,
  content: unknown,
  authorized?: () => Promise<boolean>,
) {
  if (
    typeof expected !== "string" ||
    typeof content !== "string" ||
    Buffer.byteLength(content, "utf8") > MAX_FILE ||
    content.includes("\0")
  )
    throw new Error("Invalid file content");
  const write = async () => {
    await assertFileWriteAuthority(authorized);
    const rootReal = await realpath(root);
    const rootInfo = await stat(root);
    const path = await existingPath(root, input);
    const linkInfo = await lstat(path);
    if (linkInfo.isSymbolicLink() || !linkInfo.isFile())
      throw new Error("Path changed on the host");
    const handle = await open(path, "r");
    let info: Stats;
    let bytes: Buffer;
    try {
      info = await handle.stat();
      if (!sameWorkspaceFile(linkInfo, info) || info.nlink !== 1)
        throw new Error("File identity changed or file has multiple hard links");
      if (info.size > MAX_FILE) throw new Error("File is too large to preview");
      bytes = await handle.readFile();
      if (bytes.length > MAX_FILE) throw new Error("File is too large to preview");
      if (!sameWorkspaceFile(info, await handle.stat()))
        throw new Error("File changed on the host; reload before saving");
    } finally {
      await handle.close();
    }
    if (bytes.includes(0)) throw new Error("Binary file cannot be previewed");
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw new Error("File is not valid UTF-8 and cannot be saved without corrupting it");
    }
    const current = bytes.toString("utf8");
    if (current !== expected) throw new Error("File changed on the host; reload before saving");
    try {
      await publishWorkspaceFile(path, content, info, async () => {
        await assertFileWriteAuthority(authorized);
        if (
          (await realpath(root)) !== rootReal ||
          !sameWorkspaceFileIdentity(rootInfo, await stat(root))
        )
          throw new Error("Workspace root changed on the host");
        if ((await existingPath(root, input)) !== path) throw new Error("Path changed on the host");
        const now = await lstat(path);
        if (now.isSymbolicLink() || !sameWorkspaceFile(info, now))
          throw new Error("Path changed on the host");
      });
    } finally {
      invalidateHostGitIndex(root);
    }
  };
  // The comparison belongs inside the queue: two clients may read the same
  // version, but only the first write may replace that version.
  await withWorkspaceMutation(root, write);
}

function sameWorkspaceFileIdentity(a: Stats, b: Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function sameWorkspaceFile(a: Stats, b: Stats): boolean {
  return (
    sameWorkspaceFileIdentity(a, b) &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    a.nlink === b.nlink
  );
}

/** Create a new file or folder under an existing workspace directory. */
export async function createHostPath(
  root: string,
  parent: unknown,
  name: unknown,
  isDir: unknown,
  authorized?: () => Promise<boolean>,
): Promise<string> {
  return withWorkspaceMutation(root, () =>
    createHostPathUnlocked(root, parent, name, isDir, authorized),
  );
}

async function assertFileWriteAuthority(authorized?: () => Promise<boolean>): Promise<void> {
  if (authorized && !(await authorized())) throw new Error("Device authorization was revoked");
}

async function createHostPathUnlocked(
  root: string,
  parent: unknown,
  name: unknown,
  isDir: unknown,
  authorized?: () => Promise<boolean>,
): Promise<string> {
  if (
    typeof name !== "string" ||
    typeof isDir !== "boolean" ||
    !name ||
    name.length > 4096 ||
    name.includes("\0") ||
    /^[\\/]/.test(name)
  )
    throw new Error("Invalid file name");
  const parts = name.replace(/[\\/]+$/, "").split(/[\\/]/);
  if (
    !parts.length ||
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        part.toLowerCase() === ".git" ||
        part.length > 255 ||
        /^\s+$/.test(part),
    )
  )
    throw new Error("Invalid file name");
  let directory = await existingPath(root, parent, true);
  if (!(await stat(directory)).isDirectory()) throw new Error("Path is not a directory");
  for (const part of parts.slice(0, -1)) {
    const candidate = workspacePath(root, relative(root, resolve(directory, part)));
    await assertFileWriteAuthority(authorized);
    await mkdir(candidate).catch((reason: NodeJS.ErrnoException) => {
      if (reason.code !== "EEXIST") throw reason;
    });
    directory = await existingPath(root, relative(root, candidate));
    if (!(await stat(directory)).isDirectory()) throw new Error("Path is not a directory");
  }
  const path = workspacePath(root, relative(root, resolve(directory, parts.at(-1)!)));
  await assertFileWriteAuthority(authorized);
  try {
    if (isDir) await mkdir(path);
    else {
      const file = await open(path, "wx");
      await file.close();
    }
  } finally {
    invalidateHostFilePaths(root);
    invalidateHostGitIndex(root);
  }
  return relative(root, path).split(sep).join("/");
}

/** `git status` codes for unmerged paths: UU, AA, DD, AU, UA, DU, UD. */
const UNMERGED_CODES: ReadonlySet<string> = new Set(["UU", "AA", "DD", "AU", "UA", "DU", "UD"]);

function statusName(code: string): string {
  if (code === "??") return "untracked";
  if (code.includes("D")) return "deleted";
  if (code.includes("A") || code.includes("?")) return "added";
  return "modified";
}

type IndexScan = {
  status?: GitRead<ReturnType<typeof parseHostBranchStatus>>;
  counts?: GitRead<string>;
  head?: string;
};
type HostGitIndexFlight = {
  generation: number;
  repository?: string;
  read: GitRead<GitDiffIndex>;
  scan: IndexScan;
};
const gitIndexInflight = new Map<string, HostGitIndexFlight>();
let gitIndexGeneration = 0;
const hostNumstats = new Map<string, { key: string; at: number; read: GitRead<string> }>();
const untrackedLineCounts = new Map<string, { stamp: string; count: number }>();

/** A caller that starts after this must not join a refresh begun before it. */
export function invalidateHostGitIndex(root?: string): void {
  if (root === undefined) {
    gitIndexGeneration++;
    gitIndexInflight.clear();
    hostNumstats.clear();
  } else {
    gitIndexInflight.delete(root);
    gitIndexInflight.delete(`${root}\0files`);
    gitIndexInflight.delete(`${root}\0stats`);
    const repository = currentHostGitRepository();
    if (repository) {
      for (const [key, entry] of gitIndexInflight) {
        // A common refs change affects sibling worktrees. Unknown identities are
        // conservative; already-known unrelated repositories keep their flight.
        if (entry.repository === undefined || entry.repository === repository)
          gitIndexInflight.delete(key);
      }
    }
    hostNumstats.delete(root);
  }
}

/** Concurrent callers share a refresh when it supplies all requested fields. */
export function hostGitIndex(
  root: string,
  full = true,
  includeOperation = true,
  signal?: AbortSignal,
): Promise<GitDiffIndex> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const current = (key: string) => {
    const hit = gitIndexInflight.get(key);
    return hit?.generation === gitIndexGeneration && !hit.read.cancelled ? hit : undefined;
  };
  const fullRead = current(root);
  if (fullRead) return fullRead.read.join(signal);
  const files = current(`${root}\0files`);
  if (!full && files) return files.read.join(signal);
  const stats = current(`${root}\0stats`);
  if (!full && !includeOperation && stats) return stats.read.join(signal);
  const key = full ? root : `${root}\0${includeOperation ? "files" : "stats"}`;
  // A broader refresh still needs its own metadata, but can share the costly
  // status and diff even when the lightweight request arrived first.
  const scan = files?.scan ?? stats?.scan ?? {};
  const entry: HostGitIndexFlight = {
    generation: gitIndexGeneration,
    scan,
    read: new GitRead(async (shared) => {
      const repository = await hostGitRepositoryKey(root).catch(() => undefined);
      entry.repository = repository;
      shared.throwIfAborted();
      return readHostGitIndex(root, full, full || includeOperation, scan, shared);
    }),
  };
  gitIndexInflight.set(key, entry);
  const done = () => {
    if (gitIndexInflight.get(key) === entry) gitIndexInflight.delete(key);
  };
  entry.read.promise.then(done, done);
  return entry.read.join(signal);
}

/** Status entries only: no line counts or branch data. Optionally limited to paths. */
async function hostChangedEntries(root: string, paths?: string[]): Promise<GitChangedFile[]> {
  const files = await readChangedEntries(root, paths);
  if (!paths) return files;
  // A pathspec hides the rename source, so a staged rename shows as an add.
  // The full status pairs them; use it for those paths to match hostGitIndex.
  if (!files.some((file) => file.staged && file.status === "added")) return files;
  const wanted = new Set(paths);
  return (await readChangedEntries(root)).filter((file) => wanted.has(file.relative));
}

type ChangedEntry = GitChangedFile & { originalPath?: string; stagedRename?: boolean };

async function readChangedEntries(root: string, paths?: string[]): Promise<ChangedEntry[]> {
  const prefix = (await git(root, ["rev-parse", "--show-prefix"])).trim();
  const text = await git(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    ...(paths ? ["--", ...paths] : []),
  ]);
  const parts = text.split("\0");
  const files: ChangedEntry[] = [];
  for (let index = 0; index < parts.length; index++) {
    const item = parts[index];
    if (!item || item.length < 4) continue;
    const code = item.slice(0, 2);
    const repositoryPath = item.slice(3);
    const originalPath = code.includes("R") || code.includes("C") ? parts[++index] : undefined;
    if (!repositoryPath.startsWith(prefix)) continue;
    const path = repositoryPath.slice(prefix.length);
    if (UNMERGED_CODES.has(code)) continue;
    files.push({
      path,
      relative: path,
      ...(originalPath ? { originalPath } : {}),
      ...(code[0] === "R" ? { stagedRename: true } : {}),
      status: statusName(code),
      additions: 0,
      deletions: 0,
      staged: code[0] !== " " && code !== "??",
      unstaged: code[1] !== " " || code === "??",
    });
  }
  return files;
}

const UNTRACKED_COUNT_CONCURRENCY = 8;
const UNTRACKED_COUNT_BUDGET = 16 * MAX_FILE;

async function countLines(path: string): Promise<number> {
  const bytes = await readFile(path);
  if (!bytes.length || bytes.includes(0)) return 0;
  let lines = 0;
  for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, at + 1)) lines++;
  return lines + Number(bytes[bytes.length - 1] !== 10);
}

async function readHostGitIndex(
  root: string,
  full: boolean,
  includeOperation: boolean,
  scan: IndexScan,
  signal: AbortSignal,
): Promise<GitDiffIndex> {
  const run = (args: string[], owner = signal) =>
    git(root, args, undefined, undefined, undefined, undefined, owner);
  // An ordinary folder has an empty Changes view, just as it does locally.
  // Git emits the worktree flag first and the verified HEAD last. Preserve the
  // intervening prefix verbatim, including spaces and embedded newlines.
  const worktreeProbe = /^true(\r?\n)((?:[\s\S]*\/)?)\1(?:([a-f0-9]{40}|[a-f0-9]{64})\1)?$/;
  const probe = await run([
    "rev-parse",
    "--is-inside-work-tree",
    "--show-prefix",
    "--verify",
    "--quiet",
    "HEAD",
  ]).catch((error: Error & { code?: number; stdout?: string }) => {
    if (error.message.includes("not a git repository")) return "";
    // An unborn HEAD exits 1 after printing the worktree flag and prefix.
    if (error.code === 1 && error.stdout) {
      if (/^false\r?\n/.test(error.stdout)) return "";
      const unborn = worktreeProbe.exec(error.stdout);
      if (unborn && !unborn[3]) return error.stdout;
    }
    throw error;
  });
  if (!probe || /^false\r?\n/.test(probe)) {
    return {
      repository: false,
      branch: null,
      head: null,
      files: [],
      additions: 0,
      deletions: 0,
      remote: null,
      upstream: null,
      defaultBranch: null,
      ahead: 0,
      behind: 0,
      aheadOfDefault: 0,
      headPushed: false,
      conflicts: [],
      operation: null,
    };
  }
  const worktree = worktreeProbe.exec(probe);
  if (!worktree) throw new Error("Could not read Git worktree prefix or HEAD.");
  const [, , prefix, headText = ""] = worktree;
  signal.throwIfAborted();
  if (scan.head !== undefined && scan.head !== probe) scan = {};
  scan.head = probe;
  if (!scan.status || scan.status.cancelled) {
    scan.status = new GitRead((owner) =>
      run(["status", "--porcelain=v1", "--branch", "-z", "--untracked-files=all"], owner).then(
        parseHostBranchStatus,
      ),
    );
  }
  const branchStatusRead = scan.status.join(signal);
  const statusRead = branchStatusRead.then((value) => value.status);
  const [
    branchText,
    statusText,
    numstat,
    remoteText,
    upstreamText,
    countsText,
    defaultText,
    conflicts,
    operation,
    pushedText,
  ] = await Promise.all([
    branchStatusRead.then((value) => value.branch),
    statusRead,
    statusRead.then((status) => {
      signal.throwIfAborted();
      if (!scan.counts || scan.counts.cancelled) {
        scan.counts = new GitRead((owner) =>
          cachedHostNumstat(root, headText, status, prefix, owner),
        );
      }
      return scan.counts.join(signal);
    }),
    full ? run(["remote", "get-url", "origin"]).catch(() => "") : "",
    full ? branchStatusRead.then((value) => value.upstream) : "",
    full ? branchStatusRead.then((value) => `${value.behind} ${value.ahead}`) : "",
    full
      ? run(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "")
      : "",
    statusRead.then((status) =>
      status.split("\0").some((row) => UNMERGED_CODES.has(row.slice(0, 2)))
        ? hostUnmerged(root, signal)
        : [],
    ),
    includeOperation ? hostOperationState(root, signal) : null,
    full
      ? run(["for-each-ref", "--count=1", "--contains", "HEAD", "refs/remotes"]).catch(() => "")
      : "",
  ]);
  let [behind, ahead] = countsText.trim().split(/\s+/).map(Number);
  let defaultBranch = defaultText.trim().replace(/^origin\//, "");
  if (!defaultBranch && remoteText.trim()) {
    for (const name of ["main", "master"]) {
      const exists = await run(["rev-parse", "--verify", `refs/remotes/origin/${name}`]).then(
        () => true,
        () => false,
      );
      if (exists) {
        defaultBranch = name;
        break;
      }
    }
  }
  if (!upstreamText.trim() && defaultBranch) {
    const fallback = await run([
      "rev-list",
      "--left-right",
      "--count",
      `origin/${defaultBranch}...HEAD`,
    ]).catch(() => "");
    [behind, ahead] = fallback.trim().split(/\s+/).map(Number);
  }
  const headPushed = Boolean(pushedText.trim());
  // The right side of the fallback walk already counts default..HEAD.
  const aheadOfDefault = !defaultBranch
    ? 0
    : !upstreamText.trim() && Number.isFinite(ahead)
      ? ahead
      : Number(
          (
            await run(["rev-list", "--count", `origin/${defaultBranch}..HEAD`]).catch(() => "0")
          ).trim(),
        ) || 0;
  signal.throwIfAborted();
  const counts = new Map<string, { additions: number; deletions: number }>();
  const statParts = numstat.split("\0");
  for (let index = 0; index < statParts.length; index++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(statParts[index]);
    if (match) {
      let path = match[3];
      if (!path) {
        index++;
        path = statParts[++index];
      }
      counts.set(path, {
        additions: Number(match[1]) || 0,
        deletions: Number(match[2]) || 0,
      });
    }
  }
  const parts = statusText.split("\0");
  const files: GitChangedFile[] = [];
  const untracked: GitChangedFile[] = [];
  for (let index = 0; index < parts.length; index++) {
    const item = parts[index];
    if (!item || item.length < 4) continue;
    const code = item.slice(0, 2);
    const repositoryPath = item.slice(3);
    if (code.includes("R") || code.includes("C")) index++;
    if (!repositoryPath.startsWith(prefix)) continue;
    const path = repositoryPath.slice(prefix.length);
    // Unmerged paths are listed under `conflicts`, not as ordinary changes.
    if (UNMERGED_CODES.has(code)) continue;
    const count = counts.get(path) ?? { additions: 0, deletions: 0 };
    const file: GitChangedFile = {
      path,
      relative: path,
      status: statusName(code),
      additions: count.additions,
      deletions: count.deletions,
      staged: code[0] !== " " && code !== "??",
      unstaged: code[1] !== " " || code === "??",
    };
    if (code === "??") untracked.push(file);
    files.push(file);
  }
  // Untracked files have no numstat. Count their lines with bounded
  // concurrency and a total byte budget so a huge untracked tree stays cheap.
  let budget = UNTRACKED_COUNT_BUDGET;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(UNTRACKED_COUNT_CONCURRENCY, untracked.length) }, async () => {
      while (next < untracked.length) {
        signal.throwIfAborted();
        const file = untracked[next++];
        try {
          const full = resolve(root, file.path);
          const info = await lstat(full);
          if (!info.isFile() || info.size > MAX_FILE || info.size > budget) continue;
          const stamp = `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`;
          const cached = untrackedLineCounts.get(full);
          if (cached?.stamp === stamp) file.additions = cached.count;
          else {
            budget -= info.size;
            file.additions = await countLines(full);
            untrackedLineCounts.delete(full);
            untrackedLineCounts.set(full, { stamp, count: file.additions });
            while (untrackedLineCounts.size > 1024)
              untrackedLineCounts.delete(untrackedLineCounts.keys().next().value!);
          }
        } catch {
          /* a file may change during refresh */
        }
      }
    }),
  );
  files.sort((a, b) => a.relative.localeCompare(b.relative));
  return {
    repository: true,
    branch: branchText.trim() || null,
    head: headText.trim() || null,
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    remote: remoteText.trim() ? "origin" : null,
    upstream: upstreamText.trim() || null,
    defaultBranch: defaultBranch || null,
    ahead: ahead || 0,
    behind: behind || 0,
    aheadOfDefault,
    headPushed,
    conflicts,
    operation,
  };
}

/** The porcelain branch header supplies branch/upstream/counts in the status read. */
export function parseHostBranchStatus(output: string) {
  const end = output.indexOf("\0");
  if (!output.startsWith("## ") || end < 0)
    return { branch: "", upstream: "", ahead: 0, behind: 0, status: output };
  const header = output.slice(3, end);
  const ahead = Number(/\bahead (\d+)/.exec(header)?.[1]) || 0;
  const behind = Number(/\bbehind (\d+)/.exec(header)?.[1]) || 0;
  const tracking = header.replace(/ \[[^\]]*\]$/, "");
  const unborn = /^(?:No commits yet on|Initial commit on) (.+)$/.exec(tracking);
  const separator = tracking.indexOf("...");
  const branch =
    unborn?.[1] ??
    (/^HEAD(?: |$)/.test(tracking) ? "" : separator < 0 ? tracking : tracking.slice(0, separator));
  const upstream = separator < 0 ? "" : tracking.slice(separator + 3);
  return { branch, upstream, ahead, behind, status: output.slice(end + 1) };
}

const NUMSTAT_CACHE_TTL_MS = 30_000;
const NUMSTAT_PATHSPEC_LIMIT = 200;
const NUMSTAT_PATHSPEC_CHARS = 8_000;

async function cachedHostNumstat(
  root: string,
  head: string,
  status: string,
  prefix: string,
  signal: AbortSignal,
): Promise<string> {
  const parts = status.split("\0");
  const paths: string[] = [];
  const pathspecs: string[] = [];
  let pathspecChars = 0;
  let pathspecsComplete = true;
  let hasInPrefix = false;
  for (let i = 0; i < parts.length; i++) {
    const row = parts[i];
    if (row.length < 4) continue;
    const code = row.slice(0, 2);
    const repositoryPath = row.slice(3);
    const hasPair = code.includes("R") || code.includes("C");
    const originalPath = hasPair ? parts[++i] : undefined;
    if (code === "??" || UNMERGED_CODES.has(code)) continue;
    if (repositoryPath.startsWith(prefix)) {
      hasInPrefix = true;
      const rel = repositoryPath.slice(prefix.length);
      paths.push(rel);
      if (pathspecsComplete) {
        pathspecs.push(rel);
        pathspecChars += rel.length + 1;
      }
    }
    if (code.includes("R") && originalPath !== undefined) {
      if (originalPath.startsWith(prefix)) {
        hasInPrefix = true;
        const rel = originalPath.slice(prefix.length);
        if (pathspecsComplete) {
          pathspecs.push(rel);
          pathspecChars += rel.length + 1;
        }
      } else {
        pathspecsComplete = false;
      }
    }
    if (pathspecs.length > NUMSTAT_PATHSPEC_LIMIT || pathspecChars > NUMSTAT_PATHSPEC_CHARS) {
      pathspecsComplete = false;
    }
  }
  // Clean trees, untracked-only, conflict-only, and outside-prefix changes have no numstat here.
  if (!hasInPrefix) return "";
  const narrowed = pathspecsComplete && pathspecs.length > 0 ? pathspecs : [];
  const read = (owner = signal) => {
    const base = ["diff", "--relative", "--no-ext-diff", "--no-textconv", "--numstat", "-z"];
    const tail = narrowed.length ? ["--", ...narrowed] : ["--"];
    const args = head
      ? [...base, "HEAD", ...tail]
      : ["diff", "--cached", ...base.slice(1), ...tail];
    return git(root, args, undefined, undefined, undefined, undefined, owner);
  };
  try {
    let gitDir = resolve(root, ".git");
    const dotGit = await stat(gitDir);
    if (dotGit.isFile()) {
      const link = /^gitdir: (.+)\s*$/m.exec(await readFile(gitDir, "utf8"));
      if (!link) return read();
      gitDir = resolve(root, link[1].trim());
    }
    const index = await stat(resolve(gitDir, "index"));
    // Avoid turning a very large refresh into another unbounded metadata walk.
    if (paths.length > 512) return read();
    const stamps = Array.from<string>({ length: paths.length });
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(8, paths.length) }, async () => {
        while (next < paths.length) {
          signal.throwIfAborted();
          const i = next++;
          const info = await lstat(resolve(root, paths[i])).catch(() => null);
          stamps[i] = info ? `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}` : "deleted";
        }
      }),
    );
    const key = JSON.stringify([
      head,
      status,
      index.size,
      index.mtimeMs,
      index.ctimeMs,
      index.ino,
      stamps,
    ]);
    const hit = hostNumstats.get(root);
    signal.throwIfAborted();
    if (hit?.key === key && !hit.read.cancelled && Date.now() - hit.at < NUMSTAT_CACHE_TTL_MS)
      return hit.read.join(signal);
    const entry = { key, at: Date.now(), read: new GitRead(read) };
    if (key.length <= 1024 * 1024) {
      hostNumstats.delete(root);
      hostNumstats.set(root, entry);
      while (hostNumstats.size > 16) hostNumstats.delete(hostNumstats.keys().next().value!);
      entry.read.promise.catch(() => {
        if (hostNumstats.get(root) === entry) hostNumstats.delete(root);
      });
      entry.read.promise.then(
        () => {
          entry.at = Date.now();
        },
        () => {},
      );
    }
    return entry.read.join(signal);
  } catch {
    signal.throwIfAborted();
    return read();
  }
}

async function gitBlob(root: string, spec: string, required = false) {
  try {
    const text = await git(root, ["show", spec], MAX_FILE + 1024);
    return { text, binary: text.includes("\0"), tooLarge: false };
  } catch (error) {
    const tooLarge = (error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
    if (required && !tooLarge) throw error;
    return {
      text: "",
      binary: false,
      tooLarge,
    };
  }
}

export async function hostFileDiff(
  root: string,
  input: unknown,
  staged: boolean,
): Promise<GitFileDiff> {
  const path = await safeGitPath(root, input);
  const relativePath = relative(root, path).split(sep).join("/");
  const file = (await hostChangedEntries(root, [relativePath])).find(
    (entry) => entry.relative === relativePath,
  );
  if (!file) {
    // A status row can disappear between opening Changes and reading the diff.
    // Use the index blob for both sides so a draft still has its real baseline.
    const entries = await git(root, ["ls-files", "--stage", "-z", "--", relativePath]);
    const entry = entries
      .split("\0")
      .find((row) => row.slice(row.indexOf("\t") + 1) === relativePath);
    const base = entry?.match(/^([0-7]{6}) ([\da-f]+) (\d)\t/);
    if (base && base[3] !== "0") throw new Error("File has unresolved Git conflicts");
    const blob = base && base[1] !== "160000" ? await gitBlob(root, base[2], true) : undefined;
    const text = blob && !blob.binary ? blob.text : "";
    return {
      path: relativePath,
      relative: relativePath,
      status: blob ? "unchanged" : "unlisted",
      original: text,
      current: text,
      binary: blob?.binary ?? false,
      tooLarge: blob?.tooLarge ?? false,
    };
  }
  const prefix = (await git(root, ["rev-parse", "--show-prefix"])).trim();
  const repositoryPath = `${prefix}${relativePath}`;
  const originalPath = staged
    ? ((file as ChangedEntry).originalPath ?? repositoryPath)
    : repositoryPath;
  const original = await gitBlob(root, `${staged ? "HEAD" : ""}:${originalPath}`);
  const current = staged
    ? await gitBlob(root, `:${repositoryPath}`)
    : await readHostFile(root, relativePath).then(
        (text) => ({ text, binary: false, tooLarge: false }),
        (error) => {
          if (file.status === "deleted") return { text: "", binary: false, tooLarge: false };
          if (String(error).includes("too large"))
            return { text: "", binary: false, tooLarge: true };
          if (String(error).includes("Binary file"))
            return { text: "", binary: true, tooLarge: false };
          throw error;
        },
      );
  return {
    path: relativePath,
    relative: relativePath,
    status: file.status,
    original: original.text,
    current: current.text,
    binary: original.binary || current.binary,
    tooLarge: original.tooLarge || current.tooLarge,
  };
}

async function retryIndexLock<T>(run: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 2_000;
  for (;;) {
    try {
      return await run();
    } catch (error) {
      const message = (error as { stderr?: string }).stderr || String(error);
      if (
        !(message.includes("index.lock") && message.includes("File exists")) ||
        Date.now() >= deadline
      )
        throw error;
      await delay(100);
    }
  }
}

async function acquireGitIndexLock(path: string) {
  const deadline = Date.now() + 2_000;
  for (;;) {
    try {
      return await open(path, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || Date.now() >= deadline) throw error;
      await delay(100);
    }
  }
}

export async function hostGitAction(
  root: string,
  action: unknown,
  input?: unknown,
  message?: unknown,
  contents?: unknown,
  expectedOriginal?: unknown,
  expectedCurrent?: unknown,
  verifyReview?: () => Promise<void>,
  gh?: Pick<GhRuntime, "run">,
) {
  const run = () => {
    const execute = () =>
      runHostGitAction(
        root,
        action,
        input,
        message,
        contents,
        expectedOriginal,
        expectedCurrent,
        verifyReview,
        gh,
      );
    // Only retry index edits. A commit hook or network operation can report a
    // lock error after other side effects, so replaying those is unsafe.
    return ["stage", "unstage", "stageFiles", "unstageFiles", "stageAll", "unstageAll"].includes(
      String(action),
    )
      ? retryIndexLock(execute)
      : execute();
  };
  return withHostGitMutation(
    root,
    async () => {
      try {
        return await run();
      } finally {
        invalidateHostFilePaths(root);
        invalidateHostGitIndex(root);
      }
    },
    undefined,
    [
      "stage",
      "unstage",
      "stageFiles",
      "unstageFiles",
      "stageAll",
      "unstageAll",
      "stageContents",
      "commit",
    ].includes(String(action))
      ? "local"
      : "exclusive",
  );
}

async function runHostGitAction(
  root: string,
  action: unknown,
  input?: unknown,
  message?: unknown,
  contents?: unknown,
  expectedOriginal?: unknown,
  expectedCurrent?: unknown,
  verifyReview?: () => Promise<void>,
  gh?: Pick<GhRuntime, "run">,
) {
  const discard = async (file: GitChangedFile) => {
    const path = relative(root, await safeGitPath(root, file.relative));
    if (file.status === "untracked") await rm(resolve(root, path));
    else await git(root, ["restore", "--worktree", "--", path]);
  };
  switch (action) {
    case "resolveContents":
    case "stageContents": {
      const resolving = action === "resolveContents";
      const path = relative(root, await safeGitPath(root, input))
        .split(sep)
        .join("/");
      if (typeof contents !== "string" || Buffer.byteLength(contents) > MAX_FILE)
        throw new Error("File too large or invalid");
      if (expectedOriginal !== undefined && typeof expectedOriginal !== "string")
        throw new Error("Invalid index base");
      if (
        expectedCurrent !== undefined &&
        (typeof expectedCurrent !== "string" ||
          Buffer.byteLength(expectedCurrent) > MAX_FILE ||
          expectedCurrent.includes("\0"))
      )
        throw new Error("Invalid reviewed worktree content");
      if (expectedCurrent !== undefined && contents.includes("\0"))
        throw new Error("Selective staging requires text content");
      if (!resolving && expectedCurrent !== undefined && typeof expectedOriginal !== "string")
        throw new Error("A reviewed Git index base is required");
      if (resolving && (typeof expectedCurrent !== "string" || !verifyReview))
        throw new Error("A reviewed conflict snapshot is required");
      const indexPath = resolve(
        root,
        (await git(root, ["rev-parse", "--git-path", "index"])).trim(),
      );
      const lockPath = `${indexPath}.lock`;
      // Own Git's real lock from comparison through publication, including external clients.
      const lock = await acquireGitIndexLock(lockPath);
      let published = false;
      try {
        const index = await readFile(indexPath).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (index) await lock.writeFile(index);
        await lock.close();
        await verifyReview?.();
        const staged = await git(root, ["ls-files", "--stage", "--", path]);
        const expectedHash =
          typeof expectedOriginal === "string"
            ? (
                await gitWithInput(
                  root,
                  ["hash-object", "--path", path, "--stdin"],
                  expectedOriginal,
                )
              ).trim()
            : null;
        const entry = staged.match(/^([0-7]{6}) ([a-f0-9]+) 0\t/);
        let mode = entry?.[1] ?? "100644";
        if (resolving) {
          const sides = [...staged.matchAll(/^([0-7]{6}) ([a-f0-9]+) ([123])\t/gm)];
          const versions = sides.filter((side) => side[3] !== "1");
          if (
            entry ||
            !versions.length ||
            versions.some((side) => !["100644", "100755"].includes(side[1])) ||
            new Set(versions.map((side) => side[1])).size !== 1
          )
            throw new Error("Review a regular text conflict with compatible file modes");
          mode = versions[0][1];
        }
        if (
          !resolving &&
          expectedHash !== null &&
          ((staged && !entry) || (entry ? entry[2] !== expectedHash : expectedOriginal !== ""))
        )
          throw new Error("The Git index changed. Refresh the diff before staging this hunk.");
        if (expectedCurrent !== undefined) {
          if (entry && !["100644", "100755"].includes(entry[1]))
            throw new Error("Selective staging requires a regular text file");
          const fullPath = resolve(root, path);
          const info = await lstat(fullPath);
          if (!info.isFile() || info.isSymbolicLink())
            throw new Error("Selective staging requires a regular text file");
          if (info.size > MAX_FILE) throw new Error("File too large for selective staging");
          const current = await readFile(fullPath);
          const decoded = current.toString("utf8");
          if (current.includes(0) || !Buffer.from(decoded, "utf8").equals(current))
            throw new Error("Selective staging requires valid UTF-8 text");
          if (decoded !== expectedCurrent)
            throw new Error(
              "The working file changed. Refresh the diff before staging this selection.",
            );
          if (!entry && !resolving && info.mode & 0o111) {
            const fileMode = await git(root, ["config", "--bool", "core.filemode"]).catch(
              () => "true",
            );
            if (fileMode.trim() !== "false") mode = "100755";
          }
        }
        const hash = (
          await gitWithInput(root, ["hash-object", "-w", "--path", path, "--stdin"], contents)
        ).trim();
        if (!index)
          await hostGitExec.exec("git", ["read-tree", "--empty"], {
            cwd: root,
            windowsHide: true,
            timeout: 10_000,
            env: { ...process.env, GIT_INDEX_FILE: lockPath, GIT_TERMINAL_PROMPT: "0" },
          });
        await hostGitExec.exec("git", ["update-index", "--add", "--cacheinfo", mode, hash, path], {
          cwd: root,
          windowsHide: true,
          timeout: 10_000,
          env: { ...process.env, GIT_INDEX_FILE: lockPath, GIT_TERMINAL_PROMPT: "0" },
        });
        if (resolving) await writeHostFile(root, path, expectedCurrent, contents);
        await rename(lockPath, indexPath);
        published = true;
      } finally {
        await lock.close().catch(() => {});
        if (!published) await rm(lockPath, { force: true });
      }
      return;
    }
    case "stageFiles":
    case "unstageFiles":
    case "stage":
    case "unstage": {
      const bulk = action === "stageFiles" || action === "unstageFiles";
      const staging = action === "stage" || action === "stageFiles";
      const inputs = bulk ? input : [input];
      if (!Array.isArray(inputs) || inputs.length > 100_000) throw new Error("Invalid Git paths");
      if (!inputs.length) return;
      // Validate the complete selection before touching the index.
      const paths: string[] = [];
      for (const value of inputs)
        paths.push(
          relative(root, await safeGitPath(root, value))
            .split(sep)
            .join("/"),
        );
      const hasHead = !staging && (await gitHasHead(root));
      if (hasHead) {
        const renames = (await readChangedEntries(root)).filter(
          (entry) =>
            entry.stagedRename &&
            paths.some(
              (selected) =>
                entry.relative === selected || entry.relative.startsWith(`${selected}/`),
            ),
        );
        if (renames.length) {
          // Both names are repository-relative. Relating them directly avoids
          // mixing a lexical project alias with Git's canonical checkout path
          // (for example /var versus /private/var on macOS).
          const prefix = (await git(root, ["rev-parse", "--show-prefix"])).trim();
          for (const entry of renames) {
            paths.push(relative(prefix || ".", entry.originalPath!));
          }
        }
      }
      await gitWithInput(
        root,
        staging
          ? ["add", "--pathspec-from-file=-", "--pathspec-file-nul"]
          : hasHead
            ? ["restore", "--staged", "--pathspec-from-file=-", "--pathspec-file-nul"]
            : // --quiet: git rm prints a line per path, which would overflow the output cap
              // after the index is already half changed.
              [
                "rm",
                "--cached",
                "-r",
                "-f",
                "--quiet",
                "--pathspec-from-file=-",
                "--pathspec-file-nul",
              ],
        [...new Set(paths)].join("\0") + "\0",
        120_000,
      );
      return;
    }
    case "stageAll": {
      // Staging conflicted files would mark them resolved with their markers
      // still in, and pathspec excludes do not hold back unmerged paths: with
      // conflicts, name the other files instead.
      if (!(await hostUnmerged(root)).length) {
        await git(root, ["add", "-A", "--", "."]);
        return;
      }
      const others = (await hostChangedEntries(root)).map((file) => file.relative);
      if (others.length)
        await gitWithInput(
          root,
          ["add", "-A", "--pathspec-from-file=-", "--pathspec-file-nul"],
          others.join("\0") + "\0",
          120_000,
        );
      return;
    }
    case "unstageAll": {
      if (await gitHasHead(root)) await git(root, ["restore", "--staged", "--", "."]);
      else if ((await git(root, ["ls-files", "--cached"], 64 * 1024 * 1024)).trim())
        await git(root, ["rm", "--cached", "-r", "-f", "--quiet", "--", "."]);
      return;
    }
    case "discard": {
      const path = relative(root, await safeGitPath(root, input))
        .split(sep)
        .join("/");
      const file = (await hostChangedEntries(root, [path])).find(
        (entry) => entry.relative === path && entry.unstaged,
      );
      if (!file) throw new Error("File has no changes to discard");
      await discard(file);
      return;
    }
    case "discardFiles":
    case "discardAll": {
      let selected: Set<string> | undefined;
      if (action === "discardFiles") {
        if (!Array.isArray(input) || input.length > 100_000) throw new Error("Invalid Git paths");
        selected = new Set<string>();
        for (const value of input)
          selected.add(
            relative(root, await safeGitPath(root, value))
              .split(sep)
              .join("/"),
          );
        if (!selected.size) return;
      }
      const files = (await hostChangedEntries(root)).filter(
        (file) => file.unstaged && (!selected || selected.has(file.relative)),
      );
      if (selected && files.length !== selected.size)
        throw new Error("Selected files changed; refresh before discarding");
      const tracked: string[] = [];
      const untracked: string[] = [];
      // Validate every target before the first write, and restore tracked files
      // before deleting untracked files so a failed Git operation stops deletion.
      for (const file of files) {
        const path = await safeGitPath(root, file.relative);
        if (file.status === "untracked") untracked.push(path);
        else tracked.push(relative(root, path).split(sep).join("/"));
      }
      if (tracked.length)
        await gitWithInput(
          root,
          ["restore", "--worktree", "--pathspec-from-file=-", "--pathspec-file-nul"],
          tracked.join("\0") + "\0",
          120_000,
        );
      for (const path of untracked) await rm(path);
      return;
    }
    case "commit": {
      if (typeof message !== "string" || !message.trim() || message.length > 100_000)
        throw new Error("Enter a commit message");
      const unresolved = await hostUnmerged(root);
      if (unresolved.length) throw new Error(unmergedMessage(unresolved));
      // --quiet: the per-file "create mode" summary can exceed the cap on a large first commit.
      await git(root, ["commit", "--quiet", "-m", message], 1024 * 1024);
      return;
    }
    case "push": {
      const hasUpstream = await git(root, ["rev-parse", "--abbrev-ref", "@{upstream}"]).then(
        () => true,
        () => false,
      );
      let args = ["push"];
      if (!hasUpstream) {
        const remotes = (await git(root, ["remote"])).trim().split(/\r?\n/).filter(Boolean);
        const remote = remotes.includes("origin") ? "origin" : remotes[0];
        if (!remote) throw new Error("No git remote to push to");
        args = ["push", "-u", remote, "HEAD"];
      }
      await git(root, args, 4 * 1024 * 1024, 120_000);
      return;
    }
    case "createPr": {
      if (!gh) throw new Error("GitHub CLI is unavailable for this action");
      return (await gh.run(root, ["pr", "create", "--fill"])).trim();
    }
    default:
      throw new Error("Unsupported Git action");
  }
}
