import { lstat, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const MAX_GITFILE_BYTES = 4096;
const MAX_CONFIG_BYTES = 1024 * 1024;
const OID_HEX_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;
const DISCOVERY_ENV_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
] as const;
const HEAD_FAST_FALLBACK_ENV_VARS = [
  "GIT_TEST_ASSUME_DIFFERENT_OWNER",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  // `git config` alone reads this file, so its answers no longer hold for the other commands.
  "GIT_CONFIG",
  "GIT_REPLACE_REF_BASE",
] as const;

export type FastGitToplevelResult =
  | { kind: "root"; root: string }
  | { kind: "none" }
  | { kind: "fallback" };

type StandardGitLayout =
  | { kind: "root"; root: string; gitdir: string; commonDir: string }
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

/** Whether the environment changes which Git config or replacement objects apply. */
export const hasGitConfigEnv = () =>
  HEAD_FAST_FALLBACK_ENV_VARS.some((key) => Boolean(process.env[key]));

export async function readRegularFileText(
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

async function resolveStandardGitDirectory(
  dotGit: string,
): Promise<{ gitdir: string; commonDir: string } | undefined> {
  const [hasHead, configStatus, hasCommonDir] = await Promise.all([
    isRegularFile(join(dotGit, "HEAD")),
    verifyOptionalConfig(join(dotGit, "config")),
    lstatOptional(join(dotGit, "commondir")),
  ]);
  return hasHead && configStatus === "ok" && !hasCommonDir
    ? { gitdir: dotGit, commonDir: dotGit }
    : undefined;
}

async function resolveStandardGitFile(
  dir: string,
  dotGit: string,
): Promise<{ gitdir: string; commonDir: string } | undefined> {
  const pointer = await readRegularFileText(dotGit, MAX_GITFILE_BYTES);
  if (pointer.status !== "ok") return undefined;
  const target = parseSingleLinePointer(pointer.text, "gitdir:");
  if (!target) return undefined;
  const gitdir = resolve(dir, target);
  const gitdirMeta = await lstatOptional(gitdir);
  if (!gitdirMeta || !gitdirMeta.isDirectory() || gitdirMeta.isSymbolicLink()) return undefined;

  const [hasHead, localConfig, worktreeConfig, commondirRead] = await Promise.all([
    isRegularFile(join(gitdir, "HEAD")),
    verifyOptionalConfig(join(gitdir, "config")),
    verifyOptionalConfig(join(gitdir, "config.worktree")),
    readRegularFileText(join(gitdir, "commondir"), MAX_GITFILE_BYTES),
  ]);
  if (!hasHead || localConfig === "unsafe" || worktreeConfig === "unsafe") return undefined;

  if (commondirRead.status === "unsafe") return undefined;
  if (commondirRead.status === "missing") {
    return localConfig === "ok" ? { gitdir, commonDir: gitdir } : undefined;
  }

  const commonTarget = parseSingleLinePointer(commondirRead.text);
  if (!commonTarget) return undefined;
  const commonDir = resolve(gitdir, commonTarget);
  const commonMeta = await lstatOptional(commonDir);
  if (!commonMeta || !commonMeta.isDirectory() || commonMeta.isSymbolicLink()) return undefined;
  return (await verifyOptionalConfig(join(commonDir, "config"))) === "ok"
    ? { gitdir, commonDir }
    : undefined;
}

function isSafeLooseRefName(refName: string): boolean {
  if (!refName.startsWith("refs/") || refName.includes("\\") || refName.includes("\0"))
    return false;
  for (let i = 0; i < refName.length; i++) if (refName.charCodeAt(i) < 32) return false;
  const segments = refName.split("/");
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function isPerWorktreeRef(refName: string): boolean {
  return (
    refName.startsWith("refs/worktree/") ||
    refName.startsWith("refs/bisect/") ||
    refName.startsWith("refs/rewritten/")
  );
}

function isInsideDotGitSegment(canonical: string): boolean {
  const caseInsensitive = process.platform === "win32";
  for (const segment of canonical.split(/[\\/]/)) {
    if ((caseInsensitive ? segment.toLowerCase() : segment) === ".git") return true;
  }
  return false;
}

export async function resolveStandardGitLayout(canonical: string): Promise<StandardGitLayout> {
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
          const layout = await resolveStandardGitDirectory(dotGit);
          return layout ? { kind: "root", root: dir, ...layout } : { kind: "fallback" };
        }
        if (meta.isFile()) {
          const layout = await resolveStandardGitFile(dir, dotGit);
          return layout ? { kind: "root", root: dir, ...layout } : { kind: "fallback" };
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

/**
 * Resolves a canonical checkout path's Git worktree root without spawning `git` when the
 * repository uses a standard `.git` directory or linked worktree gitfile. Any non-standard
 * layout (env overrides, symlinks/junctions, `core.worktree`, `core.bare`, `[include*]`,
 * cross-device boundaries, or paths inside `.git`) returns `fallback` so the caller uses Git.
 */
export async function resolveGitToplevelFast(canonical: string): Promise<FastGitToplevelResult> {
  const layout = await resolveStandardGitLayout(canonical);
  return layout.kind === "root" ? { kind: "root", root: layout.root } : layout;
}

/**
 * Advisory loose-ref lookup of `HEAD` OID for speculative overlap with authoritative
 * `git rev-parse --verify HEAD`. Never replaces Git ownership/trust checks; returns
 * `undefined` for packed refs, reftables, unborn branches, env overrides, or non-standard layouts.
 */
export async function resolveGitHeadFast(canonical: string): Promise<string | undefined> {
  if (hasGitConfigEnv()) return undefined;
  const layout = await resolveStandardGitLayout(canonical);
  if (layout.kind !== "root") return undefined;
  try {
    const headRead = await readRegularFileText(join(layout.gitdir, "HEAD"), MAX_GITFILE_BYTES);
    if (headRead.status !== "ok") return undefined;
    const rawHead = parseSingleLinePointer(headRead.text);
    if (!rawHead) return undefined;
    if (OID_HEX_RE.test(rawHead)) return rawHead.toLowerCase();
    const refName = parseSingleLinePointer(headRead.text, "ref:");
    if (!refName || !isSafeLooseRefName(refName)) return undefined;
    const refParts = refName.split("/");
    const primaryRead = await readRegularFileText(
      join(layout.gitdir, ...refParts),
      MAX_GITFILE_BYTES,
    );
    const refRead =
      primaryRead.status === "missing" &&
      layout.commonDir !== layout.gitdir &&
      !isPerWorktreeRef(refName)
        ? await readRegularFileText(join(layout.commonDir, ...refParts), MAX_GITFILE_BYTES)
        : primaryRead;
    if (refRead.status !== "ok") return undefined;
    const oid = parseSingleLinePointer(refRead.text);
    return oid && OID_HEX_RE.test(oid) ? oid.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}
