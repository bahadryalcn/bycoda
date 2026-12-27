import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { deflate } from "node:zlib";
import { parseGitIndexStageEntries } from "../sessions/session-file-revert-git";
import { contentAttributesMayApply } from "./checkpoint-git-attributes";
import {
  hasGitConfigEnv,
  readRegularFileText,
  resolveStandardGitLayout,
} from "./checkpoint-git-root";
import {
  indexSignature,
  inspectGitIndexDetailed,
  type SnapshotConfig,
} from "./checkpoint-snapshot-git";

/**
 * Writes the tree of a checkout with changes without `git add` and `git write-tree`. A turn waits
 * for its checkpoint, and on a busy Windows machine each of those processes takes a second or more.
 * Anything this does not handle exactly like Git is left to Git.
 */

const MAX_CONFIG_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const FILES_AT_ONCE = 8;
const SHA1_HEX = /^[0-9a-f]{40}$/;
const compress = promisify(deflate);

type Entry = { mode: string; oid: string };
type Folder = { files: Map<string, Entry>; folders: Map<string, Folder>; oid?: string };
type GitObject = { type: "blob" | "tree"; oid: string; body: Buffer };

const newFolder = (): Folder => ({ files: new Map(), folders: new Map() });

function gitObject(type: GitObject["type"], body: Buffer): GitObject {
  const hash = createHash("sha1").update(`${type} ${body.length}\0`).update(body);
  return { type, oid: hash.digest("hex"), body };
}

/** Puts a file into the tree; false when a file and a folder would share a name. */
function put(root: Folder, path: string, entry: Entry): boolean {
  const names = path.split("/");
  const name = names.pop()!;
  let folder = root;
  folder.oid = undefined;
  for (const part of names) {
    if (folder.files.has(part)) return false;
    let next = folder.folders.get(part);
    if (!next) folder.folders.set(part, (next = newFolder()));
    folder = next;
    folder.oid = undefined;
  }
  if (folder.folders.has(name)) return false;
  folder.files.set(name, entry);
  return true;
}

function remove(root: Folder, path: string) {
  const names = path.split("/");
  const name = names.pop()!;
  const parents = [root];
  for (const part of names) parents.push(parents.at(-1)!.folders.get(part)!);
  parents.at(-1)!.files.delete(name);
  for (const folder of parents) folder.oid = undefined;
  // Git has no empty folders.
  for (let at = names.length; at > 0; at--) {
    const folder = parents[at];
    if (folder.files.size || folder.folders.size) break;
    parents[at - 1].folders.delete(names[at - 1]);
  }
}

/** Whether a new path differs only by case from what is there. Git may then keep the old case. */
function sharesNameInOtherCase(root: Folder, path: string): boolean {
  let folder: Folder | undefined = root;
  for (const part of path.split("/")) {
    if (!folder) return false;
    const { files, folders }: Folder = folder;
    if (!folders.has(part)) {
      const lower = part.toLowerCase();
      for (const name of [...files.keys(), ...folders.keys()])
        if (name !== part && name.toLowerCase() === lower) return true;
    }
    folder = folders.get(part);
  }
  return false;
}

/** The id of the folder's tree. Trees that had none yet are added to `created`, children first. */
function hashFolder(folder: Folder, created: GitObject[]): string {
  if (folder.oid) return folder.oid;
  const rows = [
    ...[...folder.files].map(([name, { mode, oid }]) => ({ key: Buffer.from(name), mode, oid })),
    ...[...folder.folders].map(([name, child]) => ({
      // Git sorts a folder as if its name ended with a slash.
      key: Buffer.from(`${name}/`),
      mode: "40000",
      oid: hashFolder(child, created),
    })),
  ].sort((a, b) => Buffer.compare(a.key, b.key));
  const tree = gitObject(
    "tree",
    Buffer.concat(
      rows.flatMap(({ key, mode, oid }) => [
        Buffer.from(`${mode} `),
        mode === "40000" ? key.subarray(0, -1) : key,
        Buffer.from([0]),
        Buffer.from(oid, "hex"),
      ]),
    ),
  );
  created.push(tree);
  return (folder.oid = tree.oid);
}

/** Adds a loose object the way Git does: a finished file is renamed into place. */
async function writeObject(objects: string, { type, oid, body }: GitObject): Promise<void> {
  const folder = join(objects, oid.slice(0, 2));
  const path = join(folder, oid.slice(2));
  const existing = async () => {
    const meta = await stat(path).catch(() => undefined);
    if (!meta) return false;
    if (!meta.isFile() || !meta.size) throw new Error(`Unusable Git object ${oid}`);
    return true;
  };
  if (await existing()) {
    // A cleanup removes old objects that nothing refers to yet, so this one counts as new again.
    const now = new Date();
    await utimes(path, now, now);
    return;
  }
  const data = await compress(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]), {
    level: 1,
  });
  await mkdir(folder, { recursive: true });
  const temporary = join(folder, `tmp_obj_${randomUUID()}`);
  try {
    const handle = await open(temporary, "wx", 0o444);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    // Another process can have written the same object meanwhile.
    if (!(await existing())) throw error;
  }
}

async function inBatches<T>(items: readonly T[], work: (item: T) => Promise<void>) {
  for (let start = 0; start < items.length; start += FILES_AT_ONCE)
    await Promise.all(items.slice(start, start + FILES_AT_ONCE).map(work));
}

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
  throw error;
};

/** Reads the index that `git status` saw, or nothing when it changed or needs Git. */
async function readUnstagedIndex(path: string, signature: string, headTreeOid: string) {
  const handle = await open(path, "r");
  let bytes: Buffer;
  try {
    const meta = await handle.stat({ bigint: true });
    if (!meta.isFile() || indexSignature(meta) !== signature) return undefined;
    bytes = await handle.readFile();
  } finally {
    await handle.close();
  }
  const inspection = inspectGitIndexDetailed(bytes, headTreeOid);
  if (!inspection.seedable || inspection.hasIntentToAdd) return undefined;
  return parseGitIndexStageEntries(bytes)?.tracked;
}

export type CheckoutTreeInput = {
  /** Real path of the root of the checkout. */
  cwd: string;
  headTreeOid: string;
  realIndexPath: string;
  config: SnapshotConfig;
  /** What `git status` reported: nothing staged, and every changed or untracked path. */
  indexSig: string;
  paths: readonly string[];
};

/**
 * The id of the tree that `git add -A` and `git write-tree` would write, with its objects stored;
 * undefined when Git has to do it.
 */
export async function writeCheckoutTree(input: CheckoutTreeInput): Promise<string | undefined> {
  const { cwd, headTreeOid, config } = input;
  if (
    !SHA1_HEX.test(headTreeOid) ||
    config.fileMode === undefined ||
    // Git for Windows emulates the executable bit in its own way.
    (config.fileMode && process.platform === "win32") ||
    hasGitConfigEnv() ||
    process.env.GIT_OBJECT_DIRECTORY ||
    process.env.GIT_INDEX_FILE
  )
    return undefined;
  const layout = await resolveStandardGitLayout(cwd);
  if (layout.kind !== "root" || layout.root !== cwd) return undefined;
  const repository = await readRegularFileText(join(layout.commonDir, "config"), MAX_CONFIG_BYTES);
  if (
    repository.status !== "ok" ||
    /\b(?:objectformat|compatobjectformat|sharedrepository)\b/i.test(repository.text)
  )
    return undefined;

  const tracked = await readUnstagedIndex(input.realIndexPath, input.indexSig, headTreeOid);
  if (!tracked) return undefined;
  const root = newFolder();
  for (const [path, entry] of tracked) if (!put(root, path, entry)) return undefined;
  // Proof that this reads the index and builds trees as Git does. What is not changed below is
  // then the commit's own, as in a checkout without changes.
  if (hashFolder(root, []) !== headTreeOid) return undefined;

  const folders = new Map<string, Promise<boolean>>();
  /** A path below a link belongs to another folder. */
  const insideCheckout = (path: string): Promise<boolean> => {
    const end = path.lastIndexOf("/");
    if (end < 0) return Promise.resolve(true);
    const parent = path.slice(0, end);
    let known = folders.get(parent);
    if (!known) {
      known = insideCheckout(parent).then(async (inside) => {
        const meta = inside ? await lstat(join(cwd, parent)).catch(missing) : undefined;
        return inside && !meta?.isSymbolicLink();
      });
      folders.set(parent, known);
    }
    return known;
  };
  const removed: string[] = [];
  const changed: { path: string; mode: string }[] = [];
  let total = 0;
  let exact = true;
  await inBatches(input.paths, async (path) => {
    if (!exact) return;
    const known = tracked.get(path);
    const inside = await insideCheckout(path);
    const meta = inside ? await lstat(join(cwd, path)).catch(missing) : undefined;
    if (!meta) {
      if (inside && known) removed.push(path);
      else exact = false;
      return;
    }
    total += meta.size;
    const regular = !known || known.mode === "100644" || known.mode === "100755";
    // A folder took the file's place. When `git status` still saw the file, it lists none in there.
    if (
      known &&
      regular &&
      meta.isDirectory() &&
      input.paths.some((other) => other.startsWith(`${path}/`))
    ) {
      removed.push(path);
      return;
    }
    if (!meta.isFile() || !regular || total > MAX_TOTAL_BYTES) {
      exact = false;
      return;
    }
    const mode = config.fileMode
      ? meta.mode & 0o100
        ? "100755"
        : "100644"
      : (known?.mode ?? "100644");
    changed.push({ path, mode });
  });
  if (!exact || (await contentAttributesMayApply(cwd, input.paths, tracked))) return undefined;

  const objects = join(layout.commonDir, "objects");
  const entries: { path: string; entry: Entry }[] = [];
  await inBatches(changed, async ({ path, mode }) => {
    if (!exact) return;
    const body = await readFile(join(cwd, path));
    // The line-ending settings may ask Git to store this one differently.
    if (body.length > MAX_TOTAL_BYTES || body.includes("\r\n")) {
      exact = false;
      return;
    }
    const blob = gitObject("blob", body);
    await writeObject(objects, blob);
    entries.push({ path, entry: { mode, oid: blob.oid } });
  });
  if (!exact) return undefined;

  for (const path of removed) remove(root, path);
  for (const { path, entry } of entries) {
    if (!tracked.has(path) && sharesNameInOtherCase(root, path)) return undefined;
    if (!put(root, path, entry)) return undefined;
  }
  const created: GitObject[] = [];
  const oid = hashFolder(root, created);
  await inBatches(created, (tree) => writeObject(objects, tree));
  return oid;
}
