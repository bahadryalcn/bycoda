import { lstat, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const MAX_GITFILE_BYTES = 4096;
const MAX_CONFIG_BYTES = 1024 * 1024;
const DISCOVERY_ENV_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
] as const;

export type FastGitToplevelResult =
  | { kind: "root"; root: string }
  | { kind: "none" }
  | { kind: "fallback" };

async function lstatOptional(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
}

async function isRegularFile(path: string): Promise<boolean> {
  const meta = await lstatOptional(path);
  return Boolean(meta && meta.isFile() && !meta.isSymbolicLink());
}

async function readRegularFileText(
  path: string,
  maxBytes: number,
): Promise<{ status: "ok"; text: string } | { status: "missing" } | { status: "unsafe" }> {
  const meta = await lstatOptional(path);
  if (!meta) return { status: "missing" };
  if (!meta.isFile() || meta.isSymbolicLink() || meta.size > maxBytes) {
    return { status: "unsafe" };
  }
  const text = await readFile(path, "utf8");
  if (Buffer.byteLength(text, "utf8") > maxBytes) return { status: "unsafe" };
  return { status: "ok", text };
}

function isSafeStandardGitConfig(config: string): boolean {
  if (/^\s*worktree\s*=/im.test(config)) return false;
  if (/^\s*\[include(?:If\b|\]|\s)/im.test(config)) return false;
  for (const rawLine of config.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (/^bare(?:\s*$|\s*[#;]|\s*=)/i.test(line)) {
      if (!/^bare\s*=\s*false(?:\s*[#;].*)?$/i.test(line)) return false;
    }
  }
  return true;
}

function parseSingleLinePointer(text: string, prefix?: string): string | undefined {
  if (text.includes("\0")) return undefined;
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  if (lines.length !== 1) return undefined;
  const line = lines[0];
  if (prefix) {
    if (!line.startsWith(prefix)) return undefined;
    const target = line.slice(prefix.length).trim();
    return target || undefined;
  }
  const target = line.trim();
  return target || undefined;
}

async function verifyOptionalConfig(path: string): Promise<"ok" | "missing" | "unsafe"> {
  const read = await readRegularFileText(path, MAX_CONFIG_BYTES);
  if (read.status !== "ok") return read.status;
  return isSafeStandardGitConfig(read.text) ? "ok" : "unsafe";
}

async function isStandardGitDirectory(dotGit: string): Promise<boolean> {
  const [hasHead, configStatus, hasCommonDir] = await Promise.all([
    isRegularFile(join(dotGit, "HEAD")),
    verifyOptionalConfig(join(dotGit, "config")),
    lstatOptional(join(dotGit, "commondir")),
  ]);
  return hasHead && configStatus === "ok" && !hasCommonDir;
}

async function isStandardGitFile(dir: string, dotGit: string): Promise<boolean> {
  const pointer = await readRegularFileText(dotGit, MAX_GITFILE_BYTES);
  if (pointer.status !== "ok") return false;
  const target = parseSingleLinePointer(pointer.text, "gitdir:");
  if (!target) return false;
  const gitdir = resolve(dir, target);
  const gitdirMeta = await lstatOptional(gitdir);
  if (!gitdirMeta || !gitdirMeta.isDirectory() || gitdirMeta.isSymbolicLink()) return false;

  const [hasHead, localConfig, worktreeConfig, commondirRead] = await Promise.all([
    isRegularFile(join(gitdir, "HEAD")),
    verifyOptionalConfig(join(gitdir, "config")),
    verifyOptionalConfig(join(gitdir, "config.worktree")),
    readRegularFileText(join(gitdir, "commondir"), MAX_GITFILE_BYTES),
  ]);
  if (!hasHead || localConfig === "unsafe" || worktreeConfig === "unsafe") return false;

  if (commondirRead.status === "unsafe") return false;
  if (commondirRead.status === "missing") {
    return localConfig === "ok";
  }

  const commonTarget = parseSingleLinePointer(commondirRead.text);
  if (!commonTarget) return false;
  const commonDir = resolve(gitdir, commonTarget);
  const commonMeta = await lstatOptional(commonDir);
  if (!commonMeta || !commonMeta.isDirectory() || commonMeta.isSymbolicLink()) return false;
  return (await verifyOptionalConfig(join(commonDir, "config"))) === "ok";
}

function isInsideDotGitSegment(canonical: string): boolean {
  const caseInsensitive = process.platform === "win32";
  for (const segment of canonical.split(/[\\/]/)) {
    if ((caseInsensitive ? segment.toLowerCase() : segment) === ".git") return true;
  }
  return false;
}

/**
 * Resolves a canonical checkout path's Git worktree root without spawning `git` when the
 * repository uses a standard `.git` directory or linked worktree gitfile. Any non-standard
 * layout (env overrides, symlinks/junctions, `core.worktree`, `core.bare`, `[include*]`,
 * cross-device boundaries, or paths inside `.git`) returns `fallback` so the caller uses Git.
 */
export async function resolveGitToplevelFast(canonical: string): Promise<FastGitToplevelResult> {
  for (const key of DISCOVERY_ENV_VARS) {
    if (process.env[key]) return { kind: "fallback" };
  }
  if (isInsideDotGitSegment(canonical)) return { kind: "fallback" };

  try {
    let startDev: number | undefined;
    for (let dir = canonical; ;) {
      if (dir !== canonical) {
        if (startDev === undefined) {
          const startMeta = await lstatOptional(canonical);
          if (!startMeta) return { kind: "fallback" };
          startDev = startMeta.dev;
        }
        const dirMeta = await lstatOptional(dir);
        if (!dirMeta || dirMeta.dev !== startDev) return { kind: "fallback" };
      }

      const dotGit = join(dir, ".git");
      const meta = await lstatOptional(dotGit);
      if (meta) {
        if (meta.isSymbolicLink()) return { kind: "fallback" };
        if (meta.isDirectory()) {
          return (await isStandardGitDirectory(dotGit))
            ? { kind: "root", root: dir }
            : { kind: "fallback" };
        }
        if (meta.isFile()) {
          return (await isStandardGitFile(dir, dotGit))
            ? { kind: "root", root: dir }
            : { kind: "fallback" };
        }
        return { kind: "fallback" };
      }

      const parent = dirname(dir);
      if (parent === dir) return { kind: "none" };
      dir = parent;
    }
  } catch {
    return { kind: "fallback" };
  }
}
