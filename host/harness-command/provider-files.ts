import { open, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

const MAX_BYTES = 8 * 1024 * 1024;
const ANTIGRAVITY_WORKSPACE = /^bycoda-antigravity-text-[A-Za-z0-9_-]+$/;

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== "" && !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

async function realRoot(path: string): Promise<string | undefined> {
  return realpath(path).catch(() => undefined);
}

/** Provider-owned folders a client may read text from. Nothing else on the Host is readable. */
async function allowedRoots(): Promise<string[]> {
  const candidates = [
    process.env.CLAUDE_CONFIG_DIR,
    join(homedir(), ".claude"),
    join(homedir(), ".hermes"),
  ].filter((path): path is string => !!path && isAbsolute(path));
  return (await Promise.all(candidates.map(realRoot))).filter((path): path is string => !!path);
}

/** A UTF-8 text file of at most 8 MiB inside a provider folder, symlinks resolved first. */
export async function readProviderTextFile(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new Error("Provider file path must be absolute");
  const resolved = await realpath(path);
  const temporary = await realRoot(tmpdir());
  const antigravity =
    temporary !== undefined &&
    dirname(dirname(resolved)) === temporary &&
    ANTIGRAVITY_WORKSPACE.test(basename(dirname(resolved)));
  if (!antigravity && !(await allowedRoots()).some((root) => inside(root, resolved)))
    throw new Error("File is outside the provider folders");
  const file = await open(resolved, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > MAX_BYTES)
      throw new Error("File is not a readable text file of at most 8 MiB");
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(bytes, 0, info.size, 0);
    const text = bytes.subarray(0, bytesRead);
    if (text.includes(0)) throw new Error("Binary file is not readable as text");
    return new TextDecoder("utf-8", { fatal: true }).decode(text);
  } finally {
    await file.close();
  }
}
