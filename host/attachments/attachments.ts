import { constants, lstatSync, unlinkSync, type BigIntStats } from "node:fs";
import { join, basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { Attachment } from "../../src/features/sessions/model/session";
import type { RemoteAttachment } from "../../src/features/connections/model/protocol";
import type { HostStore } from "../store";
import {
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import type { Readable } from "node:stream";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { parseBrowserAnnotation } from "../../src/shared/lib/browserAnnotation";
import { HOST_ATTACHMENT_ID as UUID } from "../../src/shared/model/hostAttachmentId";
import { MAX_ATTACHMENT_UPLOAD_BYTES } from "../../src/shared/model/attachmentLimits";
import { HostDomainRefusalError } from "../domains/context";
import { attachmentDeletionHeld } from "../storage/snapshots";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { createDedupedWarn } from "../diagnostics/log-dedupe";
import { createLogger } from "../diagnostics/logger";
import { currentRequestTrace } from "../diagnostics/request-trace";
import { sniffDocumentImageMime } from "../../src/shared/lib/imageMime";

const attachmentLog = createLogger("host.attachments");
const warnMissing = createDedupedWarn({ write: (line) => attachmentLog.warn(line) });
const attachmentLogKey = randomBytes(32);
type AttachmentObservation = "upload-partial" | "upload-complete" | "read" | "collected";
const attachmentObservations = new WeakMap<
  HostStore,
  Map<string, { state: AttachmentObservation; at: number }>
>();

function observeAttachment(store: HostStore, id: string, state: AttachmentObservation): void {
  let records = attachmentObservations.get(store);
  if (!records) attachmentObservations.set(store, (records = new Map()));
  const key = id.toLowerCase();
  records.delete(key);
  records.set(key, { state, at: monotonicNow() });
  if (records.size > 1024) records.delete(records.keys().next().value!);
}

function logMissingAttachment(
  store: HostStore,
  id: string,
  source: "generated" | "session-reference",
  offset: number,
): void {
  const key = id.toLowerCase();
  const ref = createHmac("sha256", attachmentLogKey).update(key).digest("hex").slice(0, 16);
  const observed = attachmentObservations.get(store)?.get(key);
  const trace = currentRequestTrace();
  warnMissing(
    `attachment bytes missing ref=${ref}`,
    `source=${source} chunk=${offset === 0 ? "first" : "later"} lastObserved=${observed?.state ?? "unknown"}` +
      (observed ? ` observedAgoMs=${Math.round(elapsedSince(observed.at))}` : "") +
      (trace ? ` traceId=${trace.id}` : ""),
  );
}
// Reads, status hashes and writes of the same file observe a single ordered stream.
// Each operation closes its handle; settled queues retain neither handles nor stores.
const attachmentOperations = new Map<string, Promise<void>>();
const attachmentTouches = new Map<string, number>();
const TOUCH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let attachmentTouchOverflowUntil = 0;
function touchAttachment(key: string): void {
  const now = Date.now();
  for (const [entry, touched] of attachmentTouches) {
    if (touched > now - TOUCH_TTL_MS) break;
    attachmentTouches.delete(entry);
  }
  attachmentTouches.delete(key);
  if (attachmentTouches.size >= 10000) {
    // A bounded lease cache cannot prove all recent consumers are represented.
    // Suspend collection through the missing lease's protection interval.
    attachmentTouchOverflowUntil = now + TOUCH_TTL_MS;
    attachmentTouches.delete(attachmentTouches.keys().next().value!);
  }
  attachmentTouches.set(key, now);
}
function serializeAttachment<T>(path: string, operation: () => Promise<T>): Promise<T> {
  // UUID spelling is case-insensitive; Windows and common macOS volumes also
  // resolve upper/lower-case names to the same file. Serialize those aliases.
  const absolute = resolve(path);
  const key = join(dirname(absolute), basename(absolute).toLowerCase());
  touchAttachment(key);
  const previous = attachmentOperations.get(key) ?? Promise.resolve();
  const result = previous.then(operation);
  // Runs after `settled` is assigned: promise handlers never run synchronously.
  const release = () => {
    if (attachmentOperations.get(key) === settled) attachmentOperations.delete(key);
  };
  const settled = result.then(release, release);
  attachmentOperations.set(key, settled);
  return result;
}
async function readExactly(handle: FileHandle, bytes: Buffer, offset: number): Promise<void> {
  let read = 0;
  while (read < bytes.length) {
    const result = await handle.read(bytes, read, bytes.length - read, offset + read);
    if (!result.bytesRead) throw new Error("Attachment is incomplete");
    read += result.bytesRead;
  }
}
export async function attachmentUploadStatus(
  store: HostStore,
  input: Record<string, unknown>,
  before?: () => Promise<void>,
) {
  const path = attachmentPath(store, String(input.id ?? ""));
  if (
    !Number.isSafeInteger(input.size) ||
    Number(input.size) < 0 ||
    Number(input.size) > MAX_REMOTE_ATTACHMENT_BYTES
  )
    throw new Error("Invalid attachment size");
  return serializeAttachment(path, async () => {
    await before?.();
    let handle: FileHandle;
    try {
      handle = await open(path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { offset: 0 };
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > Number(input.size))
        throw new Error("Uploaded attachment size mismatch");
      const hash = createHash("sha256");
      // Full-prefix hash stays mandatory; a larger read window only cuts the
      // awaited reads per status call (20 MiB: ~20 reads instead of ~320).
      const bytes = Buffer.alloc(Math.min(1024 * 1024, info.size));
      for (let offset = 0; offset < info.size; offset += bytes.length) {
        const chunk = bytes.subarray(0, Math.min(bytes.length, info.size - offset));
        await readExactly(handle, chunk, offset);
        hash.update(chunk);
      }
      if ((await handle.stat()).size !== info.size)
        throw new Error("Uploaded attachment size mismatch");
      return { offset: info.size, hash: hash.digest("hex") };
    } finally {
      await handle.close();
    }
  });
}
export const MAX_REMOTE_ATTACHMENT_BYTES = MAX_ATTACHMENT_UPLOAD_BYTES;
export const MAX_REMOTE_PREVIEW_BYTES = 20 * 1024 * 1024;
/** A named or project file a client saves straight to its disk, same bound as a workspace transfer. */
export const MAX_REMOTE_FILE_BYTES = 1024 * 1024 * 1024;
const MAX_CHUNK_BYTES = 512 * 1024;
export function attachmentPath(store: HostStore, id: string): string {
  if (!UUID.test(id)) throw new Error("Invalid attachment ID");
  return join(store.attachmentDir, id);
}
export class AttachmentUploadTooLargeError extends Error {
  constructor() {
    super("Uploaded attachment exceeds size limit");
    this.name = "AttachmentUploadTooLargeError";
  }
}

export class AttachmentUploadIncompleteError extends Error {
  constructor() {
    super("Uploaded attachment is incomplete");
    this.name = "AttachmentUploadIncompleteError";
  }
}

async function filesMatchPrefix(
  existingPath: string,
  candidatePath: string,
  prefixBytes: number,
): Promise<boolean> {
  if (prefixBytes <= 0) return true;
  let existingHandle: FileHandle | undefined;
  let candidateHandle: FileHandle | undefined;
  try {
    existingHandle = await open(existingPath, "r");
    candidateHandle = await open(candidatePath, "r");
    const windowSize = Math.min(1024 * 1024, prefixBytes);
    const a = Buffer.alloc(windowSize);
    const b = Buffer.alloc(windowSize);
    for (let offset = 0; offset < prefixBytes; offset += windowSize) {
      const length = Math.min(windowSize, prefixBytes - offset);
      const sliceA = a.subarray(0, length);
      const sliceB = b.subarray(0, length);
      await readExactly(existingHandle, sliceA, offset);
      await readExactly(candidateHandle, sliceB, offset);
      if (!sliceA.equals(sliceB)) return false;
    }
    return true;
  } finally {
    await existingHandle?.close().catch(() => undefined);
    await candidateHandle?.close().catch(() => undefined);
  }
}

/**
 * Streams a raw binary attachment upload directly to disk without JSON/base64 framing.
 * Streams into an isolated private temp file outside the per-attachment lock (so slow/dropped
 * uploads never block retries or fallbacks), then acquires `serializeAttachment` only to re-verify
 * auth/ownership (`beforeCommit`), check prefix identity on retry, and atomically move into place.
 */
export async function writeAttachmentStream(
  store: HostStore,
  id: string,
  size: number,
  stream: Readable,
  before?: () => Promise<void>,
  beforeCommit?: () => Promise<void>,
): Promise<{ offset: number }> {
  const path = attachmentPath(store, id);
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_REMOTE_ATTACHMENT_BYTES) {
    throw new Error("Invalid attachment size");
  }
  await before?.();
  await mkdir(store.attachmentDir, { recursive: true, mode: 0o700 });
  const tempPath = join(store.attachmentDir, `.upload-${randomBytes(16).toString("hex")}.tmp`);
  let tempMoved = false;
  let tempHandle: FileHandle | undefined;
  try {
    tempHandle = await open(tempPath, "wx", 0o600);
    let received = 0;
    for await (const rawChunk of stream) {
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array);
      if (received + chunk.length > size) {
        throw new AttachmentUploadTooLargeError();
      }
      let written = 0;
      while (written < chunk.length) {
        const result = await tempHandle.write(
          chunk,
          written,
          chunk.length - written,
          received + written,
        );
        if (!result.bytesWritten) throw new Error("Could not write attachment chunk");
        written += result.bytesWritten;
      }
      received += chunk.length;
    }
    await tempHandle.close();
    tempHandle = undefined;
    if (received !== size) {
      throw new AttachmentUploadIncompleteError();
    }

    return await serializeAttachment(path, async () => {
      await beforeCommit?.();
      let existingInfo: Awaited<ReturnType<typeof stat>> | undefined;
      try {
        existingInfo = await stat(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }

      if (existingInfo) {
        const existingSize = Number(existingInfo.size);
        if (!existingInfo.isFile() || existingSize > size) {
          throw new Error("Uploaded attachment size mismatch");
        }
        const matched = await filesMatchPrefix(path, tempPath, existingSize);
        if (!matched) {
          throw new Error("Attachment retry does not match uploaded bytes");
        }
        if (existingSize < size) {
          await rename(tempPath, path);
          tempMoved = true;
        }
      } else {
        await rename(tempPath, path);
        tempMoved = true;
      }

      observeAttachment(store, basename(path), "upload-complete");
      return { offset: size };
    });
  } finally {
    if (tempHandle) await tempHandle.close().catch(() => undefined);
    if (!tempMoved) await unlink(tempPath).catch(() => undefined);
  }
}

/**
 * Resolves an already-accepted session attachment (uploaded file or generated image) for
 * binary HTTP streaming via `GET /transcript-image/:grantId`, checking live session membership
 * and exact file metadata. Returns `undefined` for empty (0-byte) files.
 */
export async function resolveSessionAttachmentForStream(
  store: HostStore,
  input: Record<string, unknown>,
  sessionFor: HostStore["session"] = async (id) => await store.session(id),
): Promise<
  | {
      sessionId: string;
      attachmentId: string;
      resolvedPath: string;
      version: string;
      size: number;
      mimeType: string;
    }
  | undefined
> {
  const sessionId = String(input.sessionId ?? "");
  const attachmentId = String(input.id ?? "");
  if (!sessionId || !attachmentId) throw new Error("Invalid attachment ID");
  const { attachment, generated } = await resolveSessionAttachment(
    store,
    { ...input, offset: 0 },
    sessionFor,
  );
  if (
    !Number.isSafeInteger(attachment.size) ||
    attachment.size < 0 ||
    attachment.size > (generated ? MAX_REMOTE_PREVIEW_BYTES : MAX_REMOTE_ATTACHMENT_BYTES)
  ) {
    throw new Error("Invalid attachment size");
  }
  if (attachment.size === 0) return undefined;
  const stored = UUID.test(attachment.id) ? attachmentPath(store, attachment.id) : undefined;
  const recorded = sessionRecordedPath(generated?.path ?? attachment.path);
  const resolvedPath = stored ?? recorded;
  if (!resolvedPath) throw new Error("Invalid attachment ID");

  return serializeAttachment(resolvedPath, async () => {
    let actualPath = resolvedPath;
    let handle: FileHandle | undefined;
    try {
      for (const candidate of [stored, recorded]) {
        if (!candidate) continue;
        try {
          handle = await open(candidate, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
          actualPath = candidate;
          break;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      if (!handle) {
        logMissingAttachment(
          store,
          attachment.id,
          generated ? "generated" : "session-reference",
          0,
        );
        throw new HostDomainRefusalError(
          "COMMAND_INVALID",
          "validation",
          false,
          ATTACHMENT_MISSING_MESSAGE,
        );
      }
      const info = await handle.stat({ bigint: true });
      if (!info.isFile() || Number(info.size) !== attachment.size) {
        throw new Error("Attachment is incomplete");
      }
      const version = imageFileVersion(info);
      const sniffLength = Math.min(attachment.size, 64 * 1024);
      const header = Buffer.alloc(sniffLength);
      await readExactly(handle, header, 0);
      if (imageFileVersion(await handle.stat({ bigint: true })) !== version) {
        throw new Error("The image changed during preview");
      }
      const sniffed = sniffDocumentImageMime(actualPath, header);
      // Never serve active markup (SVG) with an executable image MIME type over attachment grants.
      const mimeType =
        sniffed && sniffed !== "image/svg+xml" ? sniffed : "application/octet-stream";
      observeAttachment(store, attachment.id, "read");
      if (!generated && recorded) {
        void import("./attachment-ingest")
          .then(({ ingestRecordedAttachments }) =>
            ingestRecordedAttachments(store, [{ attachments: [attachment] }]),
          )
          .catch(() => undefined);
      }
      return {
        sessionId,
        attachmentId,
        resolvedPath: actualPath,
        version,
        size: attachment.size,
        mimeType,
      };
    } finally {
      await handle?.close();
    }
  });
}

/** An offset makes a repeated chunk safe when its HTTP response was lost. */
export async function writeAttachmentChunk(
  store: HostStore,
  input: Record<string, unknown>,
  before?: () => Promise<void>,
): Promise<{
  offset: number;
}> {
  const path = attachmentPath(store, String(input.id ?? ""));
  const offset = input.offset;
  const size = input.size;
  const encoded = input.data;
  if (
    !Number.isSafeInteger(offset) ||
    Number(offset) < 0 ||
    !Number.isSafeInteger(size) ||
    Number(size) < 0 ||
    Number(size) > MAX_REMOTE_ATTACHMENT_BYTES ||
    typeof encoded !== "string" ||
    encoded.length > Math.ceil(MAX_CHUNK_BYTES / 3) * 4 ||
    (encoded.length > 0 && (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4))
  )
    throw new Error("Invalid attachment chunk");
  const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
  const byteLength = (encoded.length / 4) * 3 - padding;
  if (byteLength > MAX_CHUNK_BYTES || Number(offset) + byteLength > Number(size))
    throw new Error("Invalid attachment chunk size");
  return serializeAttachment(path, async () => {
    await before?.();
    const bytes = Buffer.from(encoded, "base64");
    await mkdir(store.attachmentDir, { recursive: true, mode: 0o700 });
    let handle: FileHandle;
    try {
      handle = await open(path, "r+");
    } catch (error) {
      if (Number(offset) !== 0 || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      handle = await open(path, "wx+", 0o600);
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > Number(size))
        throw new Error("Uploaded attachment size mismatch");
      if (info.size === Number(offset)) {
        let written = 0;
        while (written < bytes.length) {
          const result = await handle.write(
            bytes,
            written,
            bytes.length - written,
            Number(offset) + written,
          );
          if (!result.bytesWritten) throw new Error("Could not write attachment chunk");
          written += result.bytesWritten;
        }
      } else if (info.size >= Number(offset) + bytes.length) {
        const existing = Buffer.alloc(bytes.length);
        await readExactly(handle, existing, Number(offset));
        if (!existing.equals(bytes))
          throw new Error("Attachment retry does not match uploaded bytes");
      } else {
        throw new Error("Attachment chunks are out of order");
      }
      const nextOffset = Number(offset) + bytes.length;
      observeAttachment(
        store,
        basename(path),
        Math.max(nextOffset, info.size) === Number(size) ? "upload-complete" : "upload-partial",
      );
      return { offset: nextOffset };
    } finally {
      await handle.close();
    }
  });
}
export function parseRemoteAttachments(value: unknown): RemoteAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) throw new Error("Invalid attachments");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new Error("Invalid attachment");
    const v = entry as Record<string, unknown>;
    if (
      !UUID.test(String(v.id ?? "")) ||
      typeof v.name !== "string" ||
      !v.name.trim() ||
      v.name.length > 255 ||
      typeof v.mimeType !== "string" ||
      !v.mimeType.trim() ||
      v.mimeType.length > 128 ||
      !["image", "audio", "file"].includes(String(v.kind)) ||
      !Number.isSafeInteger(v.size) ||
      Number(v.size) < 0 ||
      Number(v.size) > MAX_REMOTE_ATTACHMENT_BYTES
    )
      throw new Error("Invalid attachment");
    return {
      id: v.id as string,
      name: v.name,
      mimeType: v.mimeType,
      kind: v.kind as RemoteAttachment["kind"],
      size: v.size as number,
      ...(v.browserAnnotation
        ? { browserAnnotation: parseBrowserAnnotation(v.browserAnnotation) }
        : {}),
    };
  });
}
/** Send, draft and queue paths resolve references in order; the first failure still wins. */
export async function resolveAttachments(
  store: HostStore,
  refs: RemoteAttachment[],
): Promise<Attachment[]> {
  const resolved: Attachment[] = [];
  for (const ref of refs) {
    const path = attachmentPath(store, ref.id);
    touchAttachment(join(dirname(resolve(path)), basename(path).toLowerCase()));
    if ((await stat(path)).size !== ref.size)
      throw new Error(`Attachment ${ref.name} is incomplete`);
    resolved.push({ ...ref, path });
  }
  return resolved;
}
/** Question replies may contain many files; do not block the Host event loop on stat. */
export async function resolveQuestionAttachments(
  store: HostStore,
  refs: RemoteAttachment[],
): Promise<Attachment[]> {
  return Promise.all(
    refs.map(async (ref) => {
      const path = attachmentPath(store, ref.id);
      touchAttachment(join(dirname(resolve(path)), basename(path).toLowerCase()));
      const info = await stat(path);
      if (!info.isFile() || info.size !== ref.size)
        throw new Error(`Attachment ${ref.name} is incomplete`);
      return { ...ref, path };
    }),
  );
}
/** Clients match this wording to stop asking for a file this machine does not hold. */
export const ATTACHMENT_MISSING_MESSAGE = "Attachment file is missing on this machine.";
export const FILE_GONE_MESSAGE = "This file no longer exists on this computer.";
const FILE_TOO_LARGE_MESSAGE = "This file is too large to preview.";
type SessionAttachment = {
  attachment: { id: string; size: number; path?: string };
  generated?: { path: string };
};
/** A download reads one file in many chunks; only the first chunk loads the session. */
const DOWNLOAD_RESOLVE_TTL_MS = 30_000;
const DOWNLOAD_RESOLVE_MAX = 64;
const downloadResolves = new WeakMap<
  HostStore,
  Map<string, { resolved: SessionAttachment; usedAt: number }>
>();
async function resolveSessionAttachment(
  store: HostStore,
  input: Record<string, unknown>,
  sessionFor: HostStore["session"],
): Promise<SessionAttachment> {
  const sessionId = String(input.sessionId ?? "");
  const key = `${sessionId}\0${String(input.id ?? "")}`;
  const now = Date.now();
  let cache = downloadResolves.get(store);
  if (!cache) downloadResolves.set(store, (cache = new Map()));
  // Offset 0 starts a download, so it always re-checks the session; later chunks of the same
  // download reuse that answer while the download stays active.
  const cached = Number(input.offset) > 0 ? cache.get(key) : undefined;
  if (cached && now - cached.usedAt <= DOWNLOAD_RESOLVE_TTL_MS) {
    cached.usedAt = now;
    return cached.resolved;
  }
  const session = await sessionFor(sessionId);
  const generated = session.session.blocks.find(
    (block) => block.id === input.id && block.image,
  )?.image;
  const attachment = generated
    ? { ...generated, id: basename(generated.path), kind: "image" as const }
    : session.session.blocks
        .flatMap((block) => block.attachments ?? [])
        .find((file) => file.id === input.id);
  if (!attachment) throw new Error("Session attachment not found");
  const resolved = { attachment, generated };
  cache.delete(key);
  for (const [entry, value] of cache) {
    if (cache.size < DOWNLOAD_RESOLVE_MAX && now - value.usedAt <= DOWNLOAD_RESOLVE_TTL_MS) break;
    cache.delete(entry);
  }
  cache.set(key, { resolved, usedAt: now });
  return resolved;
}
/** An absolute path a session block recorded for its own file; anything else is ignored. */
function sessionRecordedPath(value: string | undefined): string | undefined {
  if (!value || value.includes("\0") || !isAbsolute(value)) return undefined;
  return resolve(value);
}

/** The store copy first, then the session's recorded file; ENOENT when neither exists. */
async function openAttachment(
  stored: string | undefined,
  recorded: string | undefined,
): Promise<FileHandle> {
  let missing: unknown;
  for (const path of [stored, recorded]) {
    if (!path) continue;
    try {
      return await open(path, "r");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      missing = error;
    }
  }
  throw missing ?? Object.assign(new Error("Attachment file is missing"), { code: "ENOENT" });
}

/** Clients match this wording: the conversation never named the file, so it is not served. */
export const FILE_NOT_IN_CONVERSATION_MESSAGE = "This file is not named in the conversation.";
type TranscriptBlock = Awaited<ReturnType<HostStore["session"]>>["session"]["blocks"][number];
/** A block's string values with path separators and (on Windows) case folded; one per block object. */
const blockPathText = new WeakMap<TranscriptBlock, string[]>();
const foldPath = (value: string) => {
  const slashes = value.replace(/\\+/g, "/");
  return process.platform === "win32" ? slashes.toLowerCase() : slashes;
};
function namedTexts(block: TranscriptBlock): string[] {
  let texts = blockPathText.get(block);
  if (!texts) {
    // Raw string values, never JSON: an escaped newline must not read as a path separator.
    const found: string[] = [];
    const visit = (value: unknown, depth: number) => {
      if (typeof value === "string") found.push(foldPath(value));
      else if (value && typeof value === "object" && depth < 16)
        for (const item of Array.isArray(value) ? value : Object.values(value))
          visit(item, depth + 1);
    };
    visit(block, 0);
    blockPathText.set(block, (texts = found));
  }
  return texts;
}
/** Characters that continue a path name: a match next to one names a longer or different file. */
const PATH_CHAR = /[\p{L}\p{N}_~$@%+-]/u;
/** The start of a local file URL, up to the slash that begins a POSIX path. */
const FILE_URL_PREFIX = /file:\/\/(?:localhost)?$/i;
function namesAt(text: string, drive: boolean, at: number, end: number): boolean {
  const before = text[at - 1];
  // `/etc/shadow` inside `/backup/etc/shadow` is a different file; a drive path may follow
  // `file:///`, and a POSIX path follows `file://`.
  if (
    before !== undefined &&
    !FILE_URL_PREFIX.test(text.slice(Math.max(0, at - 16), at)) &&
    (PATH_CHAR.test(before) || before === "." || (before === "/" && !drive))
  )
    return false;
  const after = text[end];
  if (after === undefined) return true;
  // `id_rsa` is not named by `id_rsa.pub`, nor `.env` by `.env.example`, nor a file by its folder.
  if (PATH_CHAR.test(after) || after === "/") return false;
  if (after === ".") return !PATH_CHAR.test(text[end + 1] ?? "");
  return true;
}
/**
 * Matches the path with any of its characters percent-encoded: agents often encode only the spaces
 * of a link and leave other letters as they are. A separator is never read from an escape.
 */
function encodedPathPattern(path: string): RegExp {
  const literal = (value: string) => value.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
  const source = Array.from(path, (char) => {
    const plain = literal(foldPath(char));
    if (/[A-Za-z0-9/]/.test(char)) return plain;
    const escape = Array.from(
      Buffer.from(char),
      (byte) => `%${byte.toString(16).padStart(2, "0")}`,
    ).join("");
    return `(?:${plain}|${escape}|${escape.toUpperCase()})`;
  }).join("");
  return new RegExp(source, "g");
}
/** The transcript names this absolute file path as a whole: in a message, a tool call or result, or a file record. */
export function transcriptNamesPath(blocks: readonly TranscriptBlock[], path: string): boolean {
  const normalized = path.replace(/\\+/g, "/");
  const msys = /^([a-z]):\/(.*)$/i.exec(normalized);
  const msysPaths = msys
    ? [`/${msys[1].toLowerCase()}/${msys[2]}`, `/${msys[1].toUpperCase()}/${msys[2]}`]
    : [];
  const needles = [normalized, ...msysPaths]
    .filter((entry) => entry.length > 3)
    .map((entry) => ({
      text: foldPath(entry),
      encoded: encodedPathPattern(entry),
      drive: /^[a-z]:/i.test(entry),
    }));
  return blocks.some((block) =>
    namedTexts(block).some((text) => {
      const escapes = text.includes("%");
      return needles.some((needle) => {
        for (let at = text.indexOf(needle.text); at >= 0; at = text.indexOf(needle.text, at + 1))
          if (namesAt(text, needle.drive, at, at + needle.text.length)) return true;
        if (!escapes) return false;
        for (const match of text.matchAll(needle.encoded))
          if (namesAt(text, needle.drive, match.index, match.index + match[0].length)) return true;
        return false;
      });
    }),
  );
}
/** The file a percent-encoded plain path (`C:/My%20Docs/a.pdf`) means when no file has that literal name. */
function percentDecodedPath(raw: string): string | undefined {
  // An escaped separator would name a file in another folder than the one written.
  if (!/%[0-9a-f]{2}/i.test(raw) || /%(?:2f|5c|00)/i.test(raw)) return undefined;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(decoded)) return undefined;
  if (process.platform === "win32" ? !/^[a-z]:[\\/]/i.test(decoded) : !isAbsolute(decoded))
    return undefined;
  return resolve(decoded);
}
/**
 * Reads a file outside every project that the conversation itself names, for the owner's phone to
 * show what the agent pointed at (a screenshot, a report, an HTML page). The path must be absolute
 * and appear in the transcript; a directory, a device or an oversized file is refused.
 */
export type IssueTranscriptImageStream = (info: {
  sessionId: string;
  rawPath: string;
  resolvedPath: string;
  version: string;
  size: number;
  mimeType: string;
}) => { streamPath: string } | undefined;

async function readReferencedFile(
  input: Record<string, unknown>,
  sessionFor: HostStore["session"],
  issueImageStream?: IssueTranscriptImageStream,
  projectFor?: HostStore["project"],
  /** Returns the opened file's identity for a stream grant instead of its bytes. */
  forStream = false,
) {
  const sessionId = String(input.sessionId ?? "");
  const rawInput = input.path;
  // Some agents emit Windows drive links with a leading slash (`/C:/Users/...`) or Git Bash
  // MSYS2 form (`/c/Users/...`). On Windows, `path.resolve(...)` would prepend the current drive
  // and produce an ENOENT path.
  const normalizeWindowsInput = (value: unknown): unknown => {
    if (typeof value !== "string" || process.platform !== "win32") return value;
    if (/^\/[a-z]:[\\/]/i.test(value)) return value.slice(1);
    const msys = /^\/([a-z])\/(.+)$/i.exec(value);
    if (msys) return `${msys[1].toUpperCase()}:/${msys[2]}`;
    return value;
  };
  const raw = normalizeWindowsInput(rawInput);
  const imagePreview = input.imagePreview === true && !forStream;
  if (
    typeof raw !== "string" ||
    !raw ||
    raw.length > 4096 ||
    raw.includes("\0") ||
    !isAbsolute(raw) ||
    (imagePreview && process.platform === "win32" && !/^[a-z]:[\\/]/i.test(raw))
  )
    throw new Error("Invalid file path");
  const offset = forStream ? 0 : input.offset;
  if (!Number.isSafeInteger(offset) || Number(offset) < 0)
    throw new Error("Invalid attachment offset");
  // Every chunk re-reads the transcript through the caller's authority checks; the per-block text is cached.
  const session = await sessionFor(sessionId);
  if (!transcriptNamesPath(session.session.blocks, raw))
    throw new HostDomainRefusalError(
      "COMMAND_INVALID",
      "validation",
      false,
      FILE_NOT_IN_CONVERSATION_MESSAGE,
    );
  const path = resolve(raw);
  return serializeAttachment(path, async () => {
    let handle: FileHandle;
    let servedPath = path;
    let fromProject = false;
    const flags =
      imagePreview || forStream ? constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) : "r";
    try {
      handle = await open(path, flags);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const fallback = await (async () => {
        const decoded = percentDecodedPath(raw);
        if (decoded) {
          try {
            const file = await open(decoded, flags);
            servedPath = decoded;
            return file;
          } catch (cause) {
            if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
          }
        }
        if (!projectFor || !session.projectId) return;
        const project = await projectFor(session.projectId).catch((cause: unknown) => {
          if (
            cause instanceof Error &&
            cause.message === "Project is not registered on this machine"
          )
            return;
          throw cause;
        });
        if (!project?.cwd || !isAbsolute(project.cwd)) return;
        const projectRoot = resolve(project.cwd);
        const managedRoot = join(dirname(projectRoot), basename(projectRoot) + "-worktrees");
        const inside = (child: string, root: string) => {
          const tail = relative(root, child);
          return tail && !isAbsolute(tail) && tail !== ".." && !tail.startsWith(".." + sep)
            ? tail
            : undefined;
        };
        const managedTail = inside(path, managedRoot)?.split(sep);
        const worktree = session.session.worktreeCwd;
        const worktreeRoot =
          worktree && isAbsolute(worktree) && inside(path, resolve(worktree))
            ? resolve(worktree)
            : managedTail && managedTail.length > 1
              ? join(managedRoot, managedTail[0]!)
              : undefined;
        if (!worktreeRoot || !relative(projectRoot, worktreeRoot)) return;
        const tail = inside(path, worktreeRoot);
        if (!tail) return;
        try {
          await stat(worktreeRoot);
          return;
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
        }
        try {
          const root = await realpath(projectRoot);
          const candidate = await realpath(join(root, tail));
          if (!inside(candidate, root)) return;
          const expected = await stat(candidate, { bigint: true });
          if (!expected.isFile()) return;
          const file = await open(candidate, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
          try {
            const actual = await file.stat({ bigint: true });
            if (
              !actual.isFile() ||
              actual.dev !== expected.dev ||
              actual.ino !== expected.ino ||
              (await realpath(candidate)) !== candidate
            )
              return;
            servedPath = candidate;
            fromProject = true;
            return file;
          } finally {
            if (servedPath !== candidate) await file.close();
          }
        } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
        }
      })();
      if (!fallback) {
        attachmentLog.debug("FILE_GONE transcript file is missing");
        throw new HostDomainRefusalError(
          "COMMAND_INVALID",
          "validation",
          false,
          FILE_GONE_MESSAGE,
          { cause: error },
        );
      }
      handle = fallback;
    }
    // Clients read `servedPath` as "opened from the main project"; a decoded link is the same file.
    const fallbackInfo = fromProject ? { servedPath } : {};
    try {
      if (imagePreview) {
        const preview = await readReferencedImage(
          handle,
          sessionId,
          raw,
          servedPath,
          Number(offset),
          input,
          issueImageStream,
        );
        return { ...preview, ...fallbackInfo };
      }
      const info = await handle.stat({ bigint: true });
      if (!info.isFile()) throw new Error("Not a file");
      // Mobile saves these bytes directly to its private file cache.
      if (info.size > BigInt(MAX_REMOTE_FILE_BYTES))
        throw new HostDomainRefusalError(
          "COMMAND_INVALID",
          "validation",
          false,
          FILE_TOO_LARGE_MESSAGE,
        );
      const size = Number(info.size);
      if (forStream)
        return {
          sessionId,
          rawPath: raw,
          resolvedPath: servedPath,
          version: imageFileVersion(info),
          size,
          ...fallbackInfo,
        };
      if (Number(offset) > size) throw new Error("Invalid attachment offset");
      const bytes = Buffer.alloc(
        Math.min(3 * Math.floor(MAX_CHUNK_BYTES / 3), size - Number(offset)),
      );
      await readExactly(handle, bytes, Number(offset));
      return {
        data: bytes.toString("base64"),
        offset: Number(offset) + bytes.length,
        size,
        ...fallbackInfo,
      };
    } finally {
      await handle.close();
    }
  });
}

export function imageFileVersion(info: BigIntStats) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

async function readReferencedImage(
  handle: FileHandle,
  sessionId: string,
  rawPath: string,
  path: string,
  offset: number,
  input: Record<string, unknown>,
  issueImageStream?: IssueTranscriptImageStream,
) {
  const info = await handle.stat({ bigint: true });
  const limit = /\.gif$/i.test(path) ? MAX_REMOTE_ATTACHMENT_BYTES : MAX_REMOTE_PREVIEW_BYTES;
  if (info.size > BigInt(limit))
    throw new HostDomainRefusalError(
      "COMMAND_INVALID",
      "validation",
      false,
      FILE_TOO_LARGE_MESSAGE,
    );
  if (!info.isFile() || info.size <= 0n) throw new Error("Invalid image preview size");
  const size = Number(info.size);
  const version = imageFileVersion(info);
  const inspecting = input.version === undefined;
  if (!inspecting && input.version !== version) throw new Error("The image changed during preview");
  const length = inspecting ? Math.min(size, 64 * 1024) : Number(input.length);
  if (
    (inspecting && offset !== 0) ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    offset + length > size
  ) {
    throw new Error("Invalid image preview range");
  }
  const bytes = Buffer.alloc(Math.min(length, MAX_CHUNK_BYTES));
  await readExactly(handle, bytes, offset);
  if (imageFileVersion(await handle.stat({ bigint: true })) !== version)
    throw new Error("The image changed during preview");
  if (inspecting) {
    const mimeType = sniffDocumentImageMime(path, bytes);
    if (!mimeType) throw new Error("Unsupported image data");
    const stream = issueImageStream?.({
      sessionId,
      rawPath,
      resolvedPath: path,
      version,
      size,
      mimeType,
    });
    return {
      size,
      version,
      mimeType,
      offset,
      data: "",
      ...(stream ? { streamPath: stream.streamPath } : {}),
    };
  }
  return { size, version, data: bytes.toString("base64"), offset, length: bytes.length };
}

/** A file the transcript names, resolved for one binary stream (`attachments.readGrant` with `path`). */
export async function resolveReferencedFileForStream(
  store: HostStore,
  input: Record<string, unknown>,
  sessionFor: HostStore["session"] = async (id) => await store.session(id),
) {
  return (await readReferencedFile(
    input,
    sessionFor,
    undefined,
    (id) => store.project(id),
    true,
  )) as {
    sessionId: string;
    rawPath: string;
    resolvedPath: string;
    version: string;
    size: number;
    servedPath?: string;
  };
}

/** Reads only an attachment already accepted into this session, or (with `path`) a file its
 * transcript names. Each response stays below the RPC cap. */
export async function readAttachmentChunk(
  store: HostStore,
  input: Record<string, unknown>,
  sessionFor: HostStore["session"] = async (id) => await store.session(id),
  issueImageStream?: IssueTranscriptImageStream,
) {
  if (input.path !== undefined && input.id === undefined)
    return (await readReferencedFile(input, sessionFor, issueImageStream, (id) =>
      store.project(id),
    )) as Exclude<Awaited<ReturnType<typeof readReferencedFile>>, { rawPath: string }>;
  const { attachment, generated } = await resolveSessionAttachment(store, input, sessionFor);
  if (
    !Number.isSafeInteger(attachment.size) ||
    attachment.size < 0 ||
    attachment.size > (generated ? MAX_REMOTE_PREVIEW_BYTES : MAX_REMOTE_ATTACHMENT_BYTES)
  )
    throw new Error("Invalid attachment size");
  const offset = input.offset;
  if (!Number.isSafeInteger(offset) || Number(offset) < 0 || Number(offset) > attachment.size)
    throw new Error("Invalid attachment offset");
  const stored = UUID.test(attachment.id) ? attachmentPath(store, attachment.id) : undefined;
  // The file the session itself recorded: a desktop attachment or generated image the desktop app
  // saved, read here until the Host has its own copy (attachment-ingest.ts). Never a client-supplied path.
  const recorded = sessionRecordedPath(generated?.path ?? attachment.path);
  const path = stored ?? recorded;
  if (!path) throw new Error("Invalid attachment ID");
  // Non-final chunks are divisible by three, so the client can join base64.
  return serializeAttachment(path, async () => {
    let handle: FileHandle;
    try {
      handle = await openAttachment(stored, recorded);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      logMissingAttachment(
        store,
        attachment.id,
        generated ? "generated" : "session-reference",
        Number(offset),
      );
      // A session can reference a file whose bytes never reached this machine. Nothing was
      // read, and asking again cannot succeed, so the answer is a non-retryable refusal.
      // The code set is closed for connected clients, so this uses the generic
      // refused-before-execution code; clients match the message.
      throw new HostDomainRefusalError(
        "COMMAND_INVALID",
        "validation",
        false,
        ATTACHMENT_MISSING_MESSAGE,
        { cause: error },
      );
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== attachment.size)
        throw new Error("Attachment is incomplete");
      const bytes = Buffer.alloc(
        Math.min(3 * Math.floor(MAX_CHUNK_BYTES / 3), attachment.size - Number(offset)),
      );
      await readExactly(handle, bytes, Number(offset));
      if (Number(offset) === 0) {
        observeAttachment(store, attachment.id, "read");
        // A file served from its recorded path gets a store copy, so it outlives that path.
        if (!generated && recorded)
          void import("./attachment-ingest")
            .then(({ ingestRecordedAttachments }) =>
              ingestRecordedAttachments(store, [{ attachments: [attachment] }]),
            )
            .catch(() => undefined);
      }
      return {
        data: bytes.toString("base64"),
        offset: Number(offset) + bytes.length,
        size: attachment.size,
      };
    } finally {
      await handle.close();
    }
  });
}
function pruneAttachmentTouches(now: number, graceMs: number): void {
  for (const [key, touched] of attachmentTouches)
    if (touched < now - graceMs && !attachmentOperations.has(key)) attachmentTouches.delete(key);
}
/** Progress of one reference pass that runs in short slices, so other database
 * requests run between them instead of waiting behind (or cancelling) a full-database
 * read. The caller keeps this object and calls again while `pending` is true. */
export type AttachmentScanResume = {
  pending?: boolean;
  scan?: {
    candidates: Set<string>;
    referenced: Set<string>;
    tables: string[];
    table: number;
    rowid: number;
    startedAt: number;
    /** `PRAGMA data_version` at the start: it moves when another connection writes. */
    dataVersion: unknown;
    /** Rows per paged query, adapted to row size (see `SCAN_QUERY_BUDGET_MS`). */
    rowsPerQuery?: number;
  };
};
/** Work per slice before the database queue is released. */
const SCAN_SLICE_MS = 40;
/** Start each table small so tiny metadata tables never carry a 25-row page into `sessions`. */
const SCAN_INITIAL_ROWS = 4;
const SCAN_ROWS_PER_QUERY = 25;
// Ledger rows contain scalar fields. Keep snapshots and arbitrary tables on small pages.
const LEDGER_SCAN_TABLES = new Set(["usage_events", "usage_rollups_15m"]);
const LEDGER_SCAN_ROWS_PER_QUERY = 256;
/**
 * One paged query runs in the worker without a yield. 25 `sessions` rows carry 25 full
 * snapshots: that one query took up to 1 s on a 700 MB database (and ~3 s on a 1.8 GB
 * database). A query slower than this halves the page, a much faster one doubles it again.
 */
const SCAN_QUERY_BUDGET_MS = 20;
/**
 * Search indexes derived only from tables this scan reads anyway. Their copies of the text
 * add nothing but time: the session search index alone was 650 of the sweep's queries.
 */
const DERIVED_TABLES = new Set([
  "session_search_fts",
  "session_search_rows",
  "session_search_docs",
  "assistant_messages_search",
]);
/** A pass that takes longer is discarded: references written since its start may be missed. */
const SCAN_PASS_MAX_MS = 15 * 60 * 1000;
const JOURNAL_TABLES = new Set(["session_journal", "session_journal_blocks"]);
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi;

/** A reference authority must include external drafts/desktop consumers. Unknown
 * consumers return undefined, which suspends deletion rather than guessing.
 *
 * Without `resume` the whole reference pass runs in one database scope and is
 * abandoned if anything writes meanwhile. With `resume` each call runs one short
 * slice; the pass completes across calls and deletion happens in the last slice. A
 * reference added to an already scanned row between slices is covered by the
 * in-process touch lease (`resolveAttachments` touches every attachment a message
 * uses) and by the external-reference and ownership rechecks in the final phase. */
export async function collectAttachmentGarbage(
  store: HostStore,
  externalReferences: () =>
    | ReadonlySet<string>
    | undefined
    | Promise<ReadonlySet<string> | undefined>,
  now = Date.now(),
  graceMs = 7 * 24 * 60 * 60 * 1000,
  eligible?: ReadonlySet<string>,
  onRemoved?: (id: string) => void | Promise<void>,
  shouldContinue: () => boolean | Promise<boolean> = () => true,
  resume?: AttachmentScanResume,
): Promise<string[]> {
  const abandon = (): string[] => {
    if (resume) {
      resume.pending = false;
      resume.scan = undefined;
    }
    return [];
  };
  const run = async (): Promise<string[]> => {
    if (resume) resume.pending = false;
    if (eligible?.size === 0) return abandon();
    if (!Number.isFinite(graceMs) || graceMs < 24 * 60 * 60 * 1000)
      throw new Error("Attachment grace period must be at least one day");
    const entries = eligible
      ? Array.from(eligible).slice(0, 200)
      : await readdir(store.attachmentDir).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [];
          throw error;
        });
    if (attachmentTouchOverflowUntil > now) return abandon();
    if (entries.length > 10000) return abandon();
    if (resume?.scan && Date.now() - resume.scan.startedAt > SCAN_PASS_MAX_MS) return abandon();
    const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
    const stamp = async () =>
      `${store.changeVersion}:${store.db.admissionVersion}:${(await store.db.prepare("SELECT total_changes() AS changes").get())?.changes}:${(await store.db.prepare("PRAGMA data_version").get())?.data_version}`;
    const readQuery = <T>(work: () => Promise<T>): Promise<T> =>
      resume ? store.db.readScope(work) : work();
    let startedStamp = "";
    let scan = resume?.scan;
    if (!scan) {
      // Flush may fail: never delete if the authoritative durable scan cannot run.
      await store.flushUnsaved();
      // Sample the writer before any reader takes its snapshot. A concurrent commit
      // after table discovery must invalidate the pass even if it added a new table.
      const dataVersion = resume
        ? await store.db.dataVersion()
        : (await store.db.prepare("PRAGMA data_version").get())?.data_version;
      const [external, tables] = await Promise.all([
        readQuery(async () => await externalReferences()),
        readQuery(async () =>
          (await store.db.prepare("PRAGMA main.table_list").all())
            // SQLite's FTS shadow blobs are derived index storage. Scan the
            // virtual table's readable rows and canonical source tables instead;
            // unrelated opaque application values must still stop collection.
            .filter(
              (table) =>
                table.type !== "shadow" &&
                table.type !== "view" &&
                !String(table.name).startsWith("sqlite_"),
            )
            .map((table) => String(table.name))
            .filter(
              (name) =>
                !DERIVED_TABLES.has(name) &&
                !(
                  eligible &&
                  ["attachment_ownership_files", "attachment_ownership_claims"].includes(name)
                ),
            ),
        ),
      ]);
      if (!external) return abandon();
      // A settling turn moves its journal into `sessions`. Reading the journals first means a
      // reference that moves during a sliced pass is seen in one of the two places.
      tables.sort((a, b) => Number(JOURNAL_TABLES.has(b)) - Number(JOURNAL_TABLES.has(a)));
      scan = {
        candidates: new Set(entries.map((id) => id.toLowerCase())),
        referenced: new Set(Array.from(external, (id) => id.toLowerCase())),
        tables,
        table: 0,
        rowid: 0,
        startedAt: Date.now(),
        dataVersion,
        rowsPerQuery: SCAN_INITIAL_ROWS,
      };
      if (resume) resume.scan = scan;
    }
    if (!resume) startedStamp = await stamp();
    const { candidates, referenced } = scan;
    // Candidates no reference has been seen for yet. When none is left nothing can be deleted, so the
    // pass ends there instead of reading the rest of the database to confirm it (every sweep used to
    // read every table while all its candidates were still in use).
    let unresolved = 0;
    for (const id of candidates) if (!referenced.has(id)) unresolved++;
    const scanStarted = performance.now();
    let sliceStarted = scanStarted;
    let sliceCharacters = 0;
    /** False when the pass must stop: shutdown, or (one-shot mode) a write or timeout. */
    const yielded = async (): Promise<boolean> => {
      await new Promise<void>((done) => setImmediate(done));
      sliceStarted = performance.now();
      sliceCharacters = 0;
      if (!(await shouldContinue())) return false;
      if (resume) return true;
      return (await stamp()) === startedStamp && performance.now() - scanStarted <= 120000;
    };
    /** Collects candidate ids from one row. False: an opaque value or a stop, so nothing may be deleted. */
    const inspect = async (row: Record<string, unknown>): Promise<boolean> => {
      for (const value of Object.values(row)) {
        if (value instanceof Uint8Array) return false;
        if (typeof value !== "string" || value.length < 36 || !value.includes("-")) continue;
        for (let at = 0; at < value.length; at += 256 * 1024) {
          // A UUID split at a chunk boundary must still be seen exactly once or
          // conservatively twice. Only candidate IDs are retained in memory.
          const chunk = value.slice(Math.max(0, at - 35), at + 256 * 1024);
          for (const match of chunk.matchAll(UUID_PATTERN)) {
            const id = match[0].toLowerCase();
            if (candidates.has(id) && !referenced.has(id)) {
              referenced.add(id);
              unresolved--;
            }
          }
          sliceCharacters += chunk.length;
          if (sliceCharacters >= 256 * 1024 || performance.now() - sliceStarted >= 8)
            if (!(await yielded())) return false;
        }
      }
      return true;
    };
    while (scan.table < scan.tables.length) {
      if (unresolved === 0) {
        pruneAttachmentTouches(now, graceMs);
        return abandon();
      }
      const name = scan.tables[scan.table]!;
      let rows: Record<string, unknown>[] | undefined;
      const limit = scan.rowsPerQuery ?? SCAN_INITIAL_ROWS;
      if (resume) {
        const queryStarted = performance.now();
        rows = await store.db.readScope(async () => {
          try {
            return (await store.db
              .prepare(
                `SELECT rowid AS "__attachment_scan_rowid", * FROM ${quote(name)} WHERE rowid>? ORDER BY rowid LIMIT ${limit}`,
              )
              .all(scan.rowid)) as Record<string, unknown>[];
          } catch {
            // A WITHOUT ROWID table cannot be paged by rowid: read it whole in this slice.
            return undefined;
          }
        });
        const queryMs = performance.now() - queryStarted;
        if (queryMs > SCAN_QUERY_BUDGET_MS) scan.rowsPerQuery = Math.max(1, limit >> 1);
        else if (queryMs < SCAN_QUERY_BUDGET_MS / 4) {
          const cap = LEDGER_SCAN_TABLES.has(name)
            ? LEDGER_SCAN_ROWS_PER_QUERY
            : SCAN_ROWS_PER_QUERY;
          scan.rowsPerQuery = Math.min(cap, limit * 2);
        }
      }
      if (rows) {
        for (const row of rows) {
          const { __attachment_scan_rowid: rowid, ...values } = row;
          if (!(await inspect(values))) return abandon();
          scan.rowid = Number(rowid);
        }
        if (rows.length < limit) {
          scan.table++;
          scan.rowid = 0;
          scan.rowsPerQuery = SCAN_INITIAL_ROWS;
        }
        if (performance.now() - scanStarted >= SCAN_SLICE_MS && scan.table < scan.tables.length) {
          if (!(await shouldContinue())) return abandon();
          resume!.pending = true;
          return [];
        }
        continue;
      }
      if (resume) {
        const wholeRows = (await store.db.readScope(() =>
          store.db.prepare(`SELECT * FROM ${quote(name)}`).all(),
        )) as Record<string, unknown>[];
        for (const row of wholeRows) {
          if (!(await inspect(row))) return abandon();
          if (performance.now() - sliceStarted >= 8 && !(await yielded())) return abandon();
        }
        scan.table++;
        scan.rowid = 0;
        scan.rowsPerQuery = SCAN_INITIAL_ROWS;
        if (performance.now() - scanStarted >= SCAN_SLICE_MS && scan.table < scan.tables.length) {
          if (!(await shouldContinue())) return abandon();
          resume.pending = true;
          return [];
        }
        continue;
      }
      for await (const row of store.db.prepare(`SELECT * FROM ${quote(name)}`).iterate()) {
        if (!(await inspect(row))) return abandon();
        if (performance.now() - sliceStarted >= 8 && !(await yielded())) return abandon();
      }
      scan.table++;
      scan.rowid = 0;
    }
    if (unresolved === 0) {
      pruneAttachmentTouches(now, graceMs);
      return abandon();
    }
    const finalize = async (): Promise<string[]> => {
      // Flush newly pending session state before the final revision check. Refresh
      // external ownership after all yields; nothing below this point awaits.
      if (!(await shouldContinue())) return [];
      await store.flushUnsaved();
      // Reserve the SQLite writer for the final check and unlink phase too: a
      // different connection cannot publish a new reference between them. Ledger
      // removals share this transaction rather than committing per file.
      return await store.transaction(async () => {
        if (resume) resume.scan = undefined;
        // A snapshot cut is still copying files its database backup references.
        if (attachmentDeletionHeld(store.attachmentDir)) return [];
        if (!resume && (await stamp()) !== startedStamp) return [];
        // A write by another connection at any point in a sliced pass.
        if (
          resume &&
          (await store.db.prepare("PRAGMA data_version").get())?.data_version !== scan.dataVersion
        )
          return [];
        const currentExternal = await externalReferences();
        if (!currentExternal) return [];
        for (const id of currentExternal) referenced.add(id.toLowerCase());
        const directory = lstatSync(store.attachmentDir, { throwIfNoEntry: false });
        if (directory && (!directory.isDirectory() || directory.isSymbolicLink())) return [];
        const removed: string[] = [];
        // No await between the reference scan, final lease/stat recheck and unlink:
        // this process cannot accept a new reference or upload in that interval.
        for (const id of entries) {
          if (
            !UUID.test(id) ||
            (eligible && !eligible.has(id.toLowerCase())) ||
            referenced.has(id.toLowerCase())
          )
            continue;
          const path = attachmentPath(store, id);
          const key = join(dirname(resolve(path)), basename(path).toLowerCase());
          if (attachmentOperations.has(key) || (attachmentTouches.get(key) ?? 0) > now - graceMs)
            continue;
          const info = lstatSync(path, { throwIfNoEntry: false });
          if (!info) {
            if (eligible) await onRemoved?.(id.toLowerCase());
            continue;
          }
          if (!info.isFile() || Math.max(info.mtimeMs, info.ctimeMs) > now - graceMs) continue;
          unlinkSync(path);
          observeAttachment(store, id, "collected");
          attachmentTouches.delete(key);
          removed.push(id);
          await onRemoved?.(id.toLowerCase());
        }
        pruneAttachmentTouches(now, graceMs);
        return removed;
      });
    };
    return resume ? store.db.scope(finalize) : finalize();
  };
  return (resume ? run() : store.db.scope(run)).catch((error: unknown) => {
    abandon();
    throw error;
  });
}
