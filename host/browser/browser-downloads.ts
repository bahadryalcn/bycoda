import { randomBytes, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, stat, unlink } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { truncateCodeUnits } from "../../src/shared/lib/text/truncate";
import { isoTimestamp } from "../../src/shared/lib/time/timestamps";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import { renameWithRetry } from "../storage/rename-retry";

/** Default 512 MiB cap for high-resolution 4K video and 48 kHz WAV downloads. */
export const DEFAULT_MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const MAX_DOWNLOAD_FILENAME_LENGTH = 120;
const FALLBACK_DOWNLOAD_FILENAME = "download.bin";
const MAX_RECENT_DOWNLOADS = 50;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const CANCEL_TIMEOUT_MS = 5_000;

const BLOCKED_EXTENSIONS = new Set([
  ".exe",
  ".msi",
  ".bat",
  ".cmd",
  ".ps1",
  ".scr",
  ".vbs",
  ".com",
  ".dll",
  ".pif",
  ".hta",
  ".jar",
  ".sh",
]);

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

export type BrowserDownloadStatus = "completed" | "blocked" | "failed";

export type BrowserDownloadRecord = {
  id: string;
  filename: string;
  path: string;
  url: string;
  sizeBytes: number;
  completedAt: string;
  status: BrowserDownloadStatus;
  error?: string;
};

export type PlaywrightDownload = {
  suggestedFilename(): string;
  url(): string;
  saveAs(path: string): Promise<void>;
  createReadStream?(): Promise<NodeJS.ReadableStream | null>;
  cancel?(): Promise<void>;
  failure?(): Promise<string | null>;
};

export type CapturePlaywrightDownloadOptions = {
  maxBytes?: number;
  allowedExtensions?: readonly string[];
  timeoutMs?: number;
};

/**
 * Strips path separators, control characters, Windows-forbidden characters, and traversal
 * sequences from a browser-suggested filename, bounding the result to 120 characters.
 */
export function sanitizeDownloadFilename(suggested: string): string {
  if (typeof suggested !== "string") return FALLBACK_DOWNLOAD_FILENAME;
  const cleaned = suggested.replace(/\p{C}/gu, "").trim();
  if (!cleaned) return FALLBACK_DOWNLOAD_FILENAME;
  const segments = cleaned
    .split(/[/\\]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  let base = segments.at(-1) ?? "";
  base = base
    .replace(/[<>:"|?*]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.\s]+|[.\s]+$/g, "");
  if (!base) return FALLBACK_DOWNLOAD_FILENAME;
  if (WINDOWS_RESERVED_NAME.test(base)) {
    base = `_${base}`;
  }
  if (base.length > MAX_DOWNLOAD_FILENAME_LENGTH) {
    const ext = extname(base);
    if (ext.length > 1 && ext.length <= 24 && ext.length < MAX_DOWNLOAD_FILENAME_LENGTH) {
      const stem = basename(base, ext);
      const budget = MAX_DOWNLOAD_FILENAME_LENGTH - ext.length;
      const trimmedStem = truncateCodeUnits(stem, budget).replace(/[.\s]+$/g, "");
      base = trimmedStem
        ? `${trimmedStem}${ext}`
        : truncateCodeUnits(base, MAX_DOWNLOAD_FILENAME_LENGTH);
    } else {
      base = truncateCodeUnits(base, MAX_DOWNLOAD_FILENAME_LENGTH);
    }
    base = base.replace(/^[.\s]+|[.\s]+$/g, "");
  }
  return base || FALLBACK_DOWNLOAD_FILENAME;
}

/** Returns true for dangerous Windows/OS executable and script extensions. */
export function isBlockedDownloadExtension(filename: string): boolean {
  const sanitized = sanitizeDownloadFilename(filename);
  const ext = extname(sanitized).toLowerCase();
  return ext.length > 0 && BLOCKED_EXTENSIONS.has(ext);
}

function normalizeExtension(ext: string): string {
  const trimmed = ext.trim().toLowerCase();
  if (!trimmed) return "";
  return trimmed.startsWith(".") ? trimmed : `.${trimmed}`;
}

function numberedFilename(filename: string, suffix: string): string {
  const ext = extname(filename);
  const stem = ext ? basename(filename, ext) : filename;
  const budget = Math.max(1, MAX_DOWNLOAD_FILENAME_LENGTH - ext.length - suffix.length);
  const trimmedStem = truncateCodeUnits(stem, budget).replace(/[.\s]+$/g, "") || "download";
  return `${trimmedStem}${suffix}${ext}`;
}

async function publishUniqueDownload(
  tempPath: string,
  destinationDir: string,
  filename: string,
): Promise<{ filename: string; path: string }> {
  for (let attempt = 0; attempt < 101; attempt++) {
    const candidateName =
      attempt === 0
        ? filename
        : attempt < 100
          ? numberedFilename(filename, `-${attempt + 1}`)
          : numberedFilename(filename, `-${randomBytes(4).toString("hex")}`);
    const candidatePath = join(destinationDir, candidateName);
    try {
      await link(tempPath, candidatePath);
      await unlink(tempPath).catch(() => undefined);
      return { filename: candidateName, path: candidatePath };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") continue;
      // Filesystems without hardlink support fall back to non-clobbering rename.
      if (code === "EPERM" || code === "EXDEV" || code === "ENOSYS" || code === "ENOTSUP") {
        try {
          await lstat(candidatePath);
          continue;
        } catch (statError) {
          if ((statError as NodeJS.ErrnoException).code !== "ENOENT") throw statError;
          await renameWithRetry(tempPath, candidatePath);
          return { filename: candidateName, path: candidatePath };
        }
      }
      throw error;
    }
  }
  throw new Error("Could not allocate a unique filename for browser download.");
}

async function writeStreamBounded(
  stream: NodeJS.ReadableStream,
  tempPath: string,
  maxBytes: number,
  timeoutMs: number,
): Promise<number> {
  const handle = await open(tempPath, "wx", 0o600);
  let totalBytes = 0;
  const destroyStream = () => {
    const destroyable = stream as NodeJS.ReadableStream & { destroy?: () => void };
    try {
      destroyable.destroy?.();
    } catch {
      /* stream already ended */
    }
  };
  const copy = async (): Promise<number> => {
    for await (const chunk of stream) {
      const bytes =
        typeof chunk === "string"
          ? Buffer.from(chunk, "utf8")
          : chunk instanceof Uint8Array
            ? chunk
            : Buffer.from(chunk as ArrayBuffer);
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytes) {
        destroyStream();
        throw new Error(`Download exceeded maximum size of ${maxBytes} bytes.`);
      }
      if (bytes.byteLength > 0) {
        await handle.write(bytes);
      }
    }
    await handle.sync();
    return totalBytes;
  };
  try {
    return await withTimeout(copy(), timeoutMs, "Stream browser download");
  } catch (error) {
    destroyStream();
    throw error;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Controlled browser download manager with extension filtering, size bounds, and ring history. */
export class BrowserDownloads {
  private readonly records: BrowserDownloadRecord[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  private timestamp(): string {
    return isoTimestamp(this.now()) ?? isoTimestamp(Date.now()) ?? "";
  }

  private push(record: BrowserDownloadRecord): BrowserDownloadRecord {
    this.records.push(record);
    while (this.records.length > MAX_RECENT_DOWNLOADS) {
      this.records.shift();
    }
    return record;
  }

  private async cancelSafely(download: PlaywrightDownload): Promise<void> {
    if (typeof download.cancel !== "function") return;
    await withTimeout(download.cancel(), CANCEL_TIMEOUT_MS, "Cancel browser download").catch(
      () => undefined,
    );
  }

  recordBlocked(input: { filename?: string; url?: string; error: string }): BrowserDownloadRecord {
    return this.push({
      id: randomUUID(),
      filename: sanitizeDownloadFilename(input.filename ?? ""),
      path: "",
      url: typeof input.url === "string" ? input.url : "",
      sizeBytes: 0,
      completedAt: this.timestamp(),
      status: "blocked",
      error: input.error,
    });
  }

  async capturePlaywrightDownload(
    download: PlaywrightDownload,
    destinationDir: string,
    options: CapturePlaywrightDownloadOptions = {},
  ): Promise<BrowserDownloadRecord> {
    const id = randomUUID();
    const url = typeof download.url === "function" ? download.url() : "";
    const filename = sanitizeDownloadFilename(
      typeof download.suggestedFilename === "function" ? download.suggestedFilename() : "",
    );
    const maxBytes =
      typeof options.maxBytes === "number" &&
      Number.isFinite(options.maxBytes) &&
      options.maxBytes > 0
        ? Math.floor(options.maxBytes)
        : DEFAULT_MAX_DOWNLOAD_BYTES;
    const timeoutMs =
      typeof options.timeoutMs === "number" &&
      Number.isFinite(options.timeoutMs) &&
      options.timeoutMs > 0
        ? Math.floor(options.timeoutMs)
        : DEFAULT_DOWNLOAD_TIMEOUT_MS;

    if (isBlockedDownloadExtension(filename)) {
      await this.cancelSafely(download);
      const ext = extname(filename).toLowerCase();
      return this.push({
        id,
        filename,
        path: "",
        url,
        sizeBytes: 0,
        completedAt: this.timestamp(),
        status: "blocked",
        error: `Download extension ${ext} is blocked.`,
      });
    }

    if (options.allowedExtensions && options.allowedExtensions.length > 0) {
      const allowed = new Set(options.allowedExtensions.map(normalizeExtension).filter(Boolean));
      const ext = extname(filename).toLowerCase();
      if (!ext || !allowed.has(ext)) {
        await this.cancelSafely(download);
        return this.push({
          id,
          filename,
          path: "",
          url,
          sizeBytes: 0,
          completedAt: this.timestamp(),
          status: "blocked",
          error: `Download extension ${ext || "(none)"} is not allowed.`,
        });
      }
    }

    await mkdir(destinationDir, { recursive: true });
    const tempPath = join(
      destinationDir,
      `.bycoda-dl-${process.pid}-${randomBytes(6).toString("hex")}.part`,
    );

    try {
      let sizeBytes: number;
      const stream =
        typeof download.createReadStream === "function"
          ? await withTimeout(
              download.createReadStream(),
              timeoutMs,
              "Open browser download stream",
            )
          : null;
      if (stream) {
        sizeBytes = await writeStreamBounded(stream, tempPath, maxBytes, timeoutMs);
      } else {
        await withTimeout(download.saveAs(tempPath), timeoutMs, "Save browser download");
        const info = await stat(tempPath);
        sizeBytes = info.size;
        if (sizeBytes > maxBytes) {
          throw new Error(`Download exceeded maximum size of ${maxBytes} bytes.`);
        }
      }
      const published = await publishUniqueDownload(tempPath, destinationDir, filename);
      return this.push({
        id,
        filename: published.filename,
        path: published.path,
        url,
        sizeBytes,
        completedAt: this.timestamp(),
        status: "completed",
      });
    } catch (error) {
      await this.cancelSafely(download);
      await unlink(tempPath).catch(() => undefined);
      return this.push({
        id,
        filename,
        path: "",
        url,
        sizeBytes: 0,
        completedAt: this.timestamp(),
        status: "failed",
        error: error instanceof Error ? error.message : "Browser download failed.",
      });
    }
  }

  recent(limit = MAX_RECENT_DOWNLOADS): BrowserDownloadRecord[] {
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const count = Math.min(Math.floor(limit), this.records.length);
    const result: BrowserDownloadRecord[] = [];
    for (let i = this.records.length - 1; i >= this.records.length - count; i--) {
      result.push({ ...this.records[i]! });
    }
    return result;
  }
}
