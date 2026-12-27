import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  hasGitConfigEnv,
  readRegularFileText,
  resolveGitHeadFast,
  resolveStandardGitLayout,
} from "./checkpoint-git-root";
import {
  probeSnapshotRepo,
  readSnapshotConfig,
  type SnapshotConfig,
  type SnapshotGit,
  type SnapshotRepoProbe,
} from "./checkpoint-snapshot-git";

/**
 * A turn waits for its checkpoint, and creating a process is the slow part of it on a busy
 * Windows machine. These answers come from the repository's own files when the layout is the
 * standard one, and from Git in every other case.
 */

const MAX_CONFIG_BYTES = 1024 * 1024;
const REPOSITORY_LIMIT = 64;
const COMMIT_LIMIT = 256;
/** Bounds how long a change in a file the signature does not cover (system, includes) is missed. */
const CONFIG_TTL_MS = 10 * 60_000;
const OID_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const configs = new Map<string, { signature: string; readAt: number; config: SnapshotConfig }>();
/** A commit never changes its tree, so this needs no invalidation. */
const commitTrees = new Map<string, string>();

function remember<T>(map: Map<string, T>, key: string, value: T, limit: number) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value!);
}

async function fileSignature(path: string): Promise<string> {
  const meta = await stat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });
  return meta ? `${meta.ino}:${meta.size}:${meta.mtimeNs}:${meta.ctimeNs}` : "-";
}

/** Identifies the content of the config files that `git config` reads for this checkout. */
async function configSignature(gitdir: string, commonDir: string): Promise<string> {
  const home = process.env.HOME || homedir();
  const files = [
    join(commonDir, "config"),
    join(gitdir, "config.worktree"),
    join(home, ".gitconfig"),
    join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "git", "config"),
  ];
  return (await Promise.all(files.map(fileSignature))).join("|");
}

/** `readSnapshotConfig` without a process while the config files are unchanged. */
export async function snapshotConfig(cwd: string, runGit: SnapshotGit): Promise<SnapshotConfig> {
  if (hasGitConfigEnv()) return readSnapshotConfig(cwd, runGit);
  const layout = await resolveStandardGitLayout(cwd);
  if (layout.kind !== "root") return readSnapshotConfig(cwd, runGit);
  const signature = await configSignature(layout.gitdir, layout.commonDir).catch(() => undefined);
  if (signature === undefined) return readSnapshotConfig(cwd, runGit);
  const known = configs.get(layout.gitdir);
  if (known?.signature === signature && elapsedSince(known.readAt) < CONFIG_TTL_MS)
    return known.config;
  const readAt = monotonicNow();
  const config = await readSnapshotConfig(cwd, runGit);
  remember(configs, layout.gitdir, { signature, readAt, config }, REPOSITORY_LIMIT);
  return config;
}

/**
 * `probeSnapshotRepo` without a process while `HEAD` is a commit seen before. Callers run
 * `git status` or `git add` for the same checkpoint, so Git still judges the folder's ownership.
 */
export async function snapshotRepo(cwd: string, runGit: SnapshotGit): Promise<SnapshotRepoProbe> {
  const layout = process.env.GIT_INDEX_FILE ? undefined : await resolveStandardGitLayout(cwd);
  if (layout?.kind !== "root") return probeSnapshotRepo(cwd, runGit);
  const headOid = await resolveGitHeadFast(cwd);
  const headTreeOid = headOid && commitTrees.get(`${layout.commonDir}\0${headOid}`);
  if (headTreeOid)
    return { hasHead: true, headOid, headTreeOid, realIndexPath: join(layout.gitdir, "index") };
  const probe = await probeSnapshotRepo(cwd, runGit);
  if (probe.hasHead)
    remember(commitTrees, `${layout.commonDir}\0${probe.headOid}`, probe.headTreeOid, COMMIT_LIMIT);
  return probe;
}

/**
 * Points a checkpoint ref at a tree the way Git's files backend does: create `<ref>.lock`
 * exclusively, write and sync it, rename it into place. Returns false, with nothing written, for
 * any other ref storage or any failure; the caller then uses `git update-ref`.
 */
async function writeLooseRef(cwd: string, refName: string, oid: string): Promise<boolean> {
  if (!OID_RE.test(oid) || hasGitConfigEnv()) return false;
  const layout = await resolveStandardGitLayout(cwd);
  if (layout.kind !== "root") return false;
  const { commonDir } = layout;
  const config = await readRegularFileText(join(commonDir, "config"), MAX_CONFIG_BYTES);
  if (config.status !== "ok" || /^\s*(?:refstorage|sharedrepository)\b/im.test(config.text))
    return false;
  const refs = await stat(join(commonDir, "refs"));
  if (!refs.isDirectory() || (await fileSignature(join(commonDir, "reftable"))) !== "-")
    return false;

  const path = join(commonDir, ...refName.split("/"));
  const lock = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true });
  const handle = await open(lock, "wx");
  try {
    try {
      await handle.writeFile(`${oid}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(lock, path);
    return true;
  } catch (error) {
    await rm(lock, { force: true });
    throw error;
  }
}

export async function writeCheckpointRef(
  cwd: string,
  refName: string,
  oid: string,
  runGit: SnapshotGit,
): Promise<void> {
  if (await writeLooseRef(cwd, refName, oid).catch(() => false)) return;
  await runGit(cwd, ["update-ref", refName, oid]);
}
