import { open, realpath, stat } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, sep } from "node:path";

export const BROWSER_UPLOAD_MAX_FILES = 10;
export const BROWSER_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;

export type BrowserUploadFile = { name: string; mimeType: string; buffer: Buffer };

const MIME_TYPES: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".json": "application/json",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".zip": "application/zip",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

const refuse = (reason: string) => new Error(`BROWSER_UPLOAD_PATH: ${reason}`);

const inside = (root: string, target: string) => {
  const path = relative(root, target);
  // Only a segment that is exactly ".." leaves the root; "..notes.txt" is an ordinary name.
  return path !== "" && path.split(sep)[0] !== ".." && !isAbsolute(path);
};

/** True when two stat results describe the same file on the same device. */
export const sameFile = (
  a: { dev: number | bigint; ino: number | bigint },
  b: { dev: number | bigint; ino: number | bigint },
) => a.dev === b.dev && a.ino === b.ino;

/**
 * Reads the files an agent asked to upload. Each path must name an existing regular file whose real
 * path (symlinks resolved) is inside `root`, the conversation's execution folder. The Host opens the
 * file itself and passes buffers on, so the page never sees a path and the file cannot be swapped
 * for another one after the check.
 */
export async function readBrowserUploadFiles(
  root: unknown,
  paths: unknown,
): Promise<BrowserUploadFile[]> {
  if (typeof root !== "string" || !root || !isAbsolute(root))
    throw refuse("Uploads are not available for this conversation.");
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > BROWSER_UPLOAD_MAX_FILES ||
    paths.some(
      (path) => typeof path !== "string" || !path || path.length > 4096 || path.includes("\0"),
    )
  )
    throw refuse(`Pass 1 to ${BROWSER_UPLOAD_MAX_FILES} file paths.`);
  let base: string;
  try {
    base = await realpath(root);
  } catch {
    throw refuse("The project folder is unavailable.");
  }
  const files: BrowserUploadFile[] = [];
  let total = 0;
  for (const path of paths as string[]) {
    if (!isAbsolute(path)) throw refuse("Every path must be absolute.");
    let real: string;
    try {
      real = await realpath(path);
    } catch {
      throw refuse("A file does not exist.");
    }
    if (!inside(base, real)) throw refuse("Files must be inside the project folder.");
    const handle = await open(real, "r").catch(() => {
      throw refuse("A file cannot be opened.");
    });
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile()) throw refuse("Only regular files can be uploaded.");
      // The handle we hold must be the file the checked path names now; a path swapped for a link
      // or another file between the check and the open fails this comparison.
      // `bigint: true` preserves 64-bit Windows NTFS file indices beyond Number.MAX_SAFE_INTEGER.
      const named = await stat(real, { bigint: true }).catch(() => undefined);
      if (!named || !sameFile(info, named) || (await realpath(real).catch(() => "")) !== real)
        throw refuse("A file changed while it was checked.");
      if (info.size > BigInt(BROWSER_UPLOAD_MAX_BYTES))
        throw refuse("Files exceed the 50 MiB upload limit.");
      const size = Number(info.size);
      total += size;
      if (total > BROWSER_UPLOAD_MAX_BYTES) throw refuse("Files exceed the 50 MiB upload limit.");
      const buffer = Buffer.alloc(size);
      let offset = 0;
      while (offset < size) {
        const { bytesRead } = await handle.read(buffer, offset, size - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      files.push({
        name: basename(real),
        mimeType: MIME_TYPES[extname(real).toLowerCase()] ?? "application/octet-stream",
        buffer: offset === size ? buffer : buffer.subarray(0, offset),
      });
    } finally {
      await handle.close().catch(() => {});
    }
  }
  return files;
}
