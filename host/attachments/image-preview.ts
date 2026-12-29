import { createHash } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { writeFileAtomic } from "../storage/atomic-write";
import { imageFileVersion } from "./attachments";

/** Longest edge: a full-width chat image on a 3x phone screen. */
const MAX_EDGE = 1200;
const QUALITY = 75;
const MAX_PIXELS = 40_000_000;
/** Below this the original costs about as much as its preview. */
const MIN_SOURCE_BYTES = 300 * 1024;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_WAITING = 64;
const MAX_FILES = 400;
const FILE_TYPES = { "image/jpeg": "jpg", "image/png": "png" } as const;

type PreviewMime = keyof typeof FILE_TYPES;
export type ImagePreview = { path: string; version: string; size: number; mimeType: PreviewMime };
type Source = { resolvedPath: string; version: string; size: number };

/** Decodes and encodes in a worker thread with a deadline, so a large photo never stalls the Host. */
async function render(
  path: string,
): Promise<{ mimeType: PreviewMime; bytes: Uint8Array } | undefined> {
  const worker = new Worker(new URL("./image-preview-worker.mjs", import.meta.url), {
    workerData: { path, maxEdge: MAX_EDGE, maxPixels: MAX_PIXELS, quality: QUALITY },
    resourceLimits: { maxOldGenerationSizeMb: 512 },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise((resolve) => {
      timer = setTimeout(() => resolve(undefined), TIMEOUT_MS);
      worker.once("message", (reply: { preview?: { mimeType: PreviewMime; bytes: Uint8Array } }) =>
        resolve(reply.preview),
      );
      worker.once("error", () => resolve(undefined));
      worker.once("exit", () => resolve(undefined));
    });
  } finally {
    clearTimeout(timer);
    await worker.terminate();
  }
}

/**
 * Small copies of PNG and JPEG files for phones, kept in a bounded private folder. A changed source has
 * another version and so another preview. `undefined` means the original should be read instead.
 */
export class ImagePreviews {
  private readonly pending = new Map<string, Promise<ImagePreview | undefined>>();
  private readonly refused = new Set<string>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly directory: string) {}

  async get(source: Source): Promise<ImagePreview | undefined> {
    if (source.size < MIN_SOURCE_BYTES || source.size > MAX_SOURCE_BYTES) return undefined;
    const key = createHash("sha256")
      .update(JSON.stringify([source.resolvedPath, source.version, MAX_EDGE, QUALITY]))
      .digest("hex");
    if (this.refused.has(key)) return undefined;
    let preview = this.pending.get(key);
    if (!preview) {
      if (this.pending.size >= MAX_WAITING) return undefined;
      preview = this.load(key, source).finally(() => this.pending.delete(key));
      this.pending.set(key, preview);
    }
    return preview;
  }

  private async load(key: string, source: Source): Promise<ImagePreview | undefined> {
    const kept = await this.stored(key);
    if (kept) return kept;
    // One image at a time: decoding a photo needs up to a few hundred MB for a moment.
    const turn = this.tail.then(() => render(source.resolvedPath));
    this.tail = turn.catch(() => undefined);
    try {
      const rendered = await turn;
      if (!rendered || rendered.bytes.length > source.size * 0.7) {
        if (this.refused.size >= 1024) this.refused.clear();
        this.refused.add(key);
        return undefined;
      }
      await writeFileAtomic(
        join(this.directory, `${key}.${FILE_TYPES[rendered.mimeType]}`),
        rendered.bytes,
      );
      await this.prune();
      return await this.stored(key);
    } catch {
      return undefined;
    }
  }

  private async stored(key: string): Promise<ImagePreview | undefined> {
    for (const mimeType of ["image/jpeg", "image/png"] as const) {
      const path = join(this.directory, `${key}.${FILE_TYPES[mimeType]}`);
      try {
        const info = await stat(path, { bigint: true });
        return { path, version: imageFileVersion(info), size: Number(info.size), mimeType };
      } catch {
        // Not rendered yet.
      }
    }
    return undefined;
  }

  private async prune(): Promise<void> {
    const names = await readdir(this.directory);
    if (names.length <= MAX_FILES) return;
    const files = await Promise.all(
      names.map(async (name) => {
        const path = join(this.directory, name);
        return { path, at: (await stat(path).catch(() => undefined))?.mtimeMs ?? 0 };
      }),
    );
    files.sort((a, b) => a.at - b.at);
    await Promise.all(
      files.slice(0, files.length - MAX_FILES * 0.75).map(({ path }) => rm(path, { force: true })),
    );
  }
}
