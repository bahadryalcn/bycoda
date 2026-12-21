import { lstat, opendir } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { existingPath, fileNameCollator, ignoredHostPaths } from "./workspace";

const skipped = new Set([".git", "node_modules", ".pnpm-store", ".venv", "venv", "target"]);
const maxFolders = 40;

/** The hint is only a suffix filter. Every traversed component comes from disk. */
export async function findIgnoredFile(
  root: string,
  relative: string,
  hint: unknown,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    typeof hint !== "string" ||
    hint.length > 4096 ||
    /[:\\\0]/.test(hint) ||
    hint.split("/").some((part) => !part || part === "." || part === "..")
  )
    return null;
  const cwd = await existingPath(root, relative, true);
  if (cwd !== resolve(root, relative)) return null;
  let parent = root;
  for (const component of relative.split(/[\\/]/).filter(Boolean)) {
    parent = join(parent, component);
    if ((await lstat(parent)).isSymbolicLink()) return null;
  }
  const queue = [{ path: "", depth: 0 }];
  const leaf = hint.split("/").at(-1);
  for (let i = 0; i < queue.length; i++) {
    const folder = queue[i];
    const dir = join(cwd, folder.path);
    const names = await (async () => {
      if ((await existingPath(root, join(relative, folder.path), true)) !== dir) return [];
      let count = 0;
      const entries: string[] = [];
      for await (const entry of await opendir(dir)) {
        signal?.throwIfAborted();
        if (++count > 5000) return [];
        if (
          entry.name !== ".DS_Store" &&
          (entry.isDirectory() || (entry.isFile() && entry.name === leaf))
        )
          entries.push(entry.name);
      }
      if (folder.depth) return entries;
      const paths = entries.map((name) => join(relative, name).split(sep).join("/"));
      if (Buffer.byteLength(paths.join("\0")) + 1 > 4 * 1024 * 1024) return [];
      const ignored = await ignoredHostPaths(root, paths, signal);
      return entries.filter((_, index) => ignored.has(paths[index]));
    })().catch(() => []);
    signal?.throwIfAborted();
    for (const name of names.sort(fileNameCollator.compare)) {
      signal?.throwIfAborted();
      if (name.toLowerCase() === ".git" || name.includes("\\")) continue;
      const path = folder.path ? `${folder.path}/${name}` : name;
      const matches = path === hint || path.endsWith(`/${hint}`);
      const descend = folder.depth < 4 && queue.length < maxFolders && !skipped.has(name);
      if (!matches && !descend) continue;
      const info = await lstat(join(dir, name)).catch(() => null);
      if (
        info?.isFile() &&
        matches &&
        (await existingPath(root, join(relative, path))) === join(cwd, path)
      )
        return path;
      if (info?.isDirectory() && descend) queue.push({ path, depth: folder.depth + 1 });
    }
  }
  return null;
}
