import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { DEVICE_PROOF_REFUSAL_HEADERS, type DeviceProofGate } from "../security/device-proof";
import {
  imageFileVersion,
  MAX_REMOTE_ATTACHMENT_BYTES,
  MAX_REMOTE_FILE_BYTES,
  MAX_REMOTE_PREVIEW_BYTES,
  transcriptNamesPath,
} from "./attachments";

/** Strict MIME allowlist for streamed transcript images. */
export const TRANSCRIPT_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "image/svg+xml",
]);

/** Safe MIME allowlist for streamed session attachments (non-SVG images or raw octet-stream). */
export const SESSION_ATTACHMENT_STREAM_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/x-icon",
  "application/octet-stream",
]);

export const TRANSCRIPT_IMAGE_ROUTE_PREFIX = "/transcript-image/";
export const TRANSCRIPT_IMAGE_PATH_PATTERN = /^\/transcript-image\/([A-Za-z0-9_-]{32,128})$/;

const STREAM_CHUNK_BYTES = 64 * 1024;
/** A long file stream asks for the device's authority again after this many bytes. */
const REAUTHORIZE_BYTES = 16 * 1024 * 1024;
const DEFAULT_TTL_MS = 15 * 60_000;
const DEFAULT_MAX_GRANTS = 256;

/** `file` is any file the transcript names; `project` is a file the device may read in a workspace. */
type FileGrantKind = "file" | "project";

export interface TranscriptImageGrant {
  readonly grantId: string;
  readonly kind: "path" | "attachment" | FileGrantKind;
  readonly principalId: string;
  readonly sessionId: string;
  readonly rawPath: string;
  readonly attachmentId?: string;
  readonly resolvedPath: string;
  readonly version: string;
  readonly size: number;
  readonly mimeType: string;
  /** Set when `resolvedPath` is a small preview: the version of the project file it was made from. */
  readonly sourceVersion?: string;
  touched: number;
  expiresAt: number;
}

export interface IssuedTranscriptImageGrant {
  readonly grantId: string;
  readonly streamPath: string;
  readonly expiresAt: number;
}

/**
 * Short-lived, principal-bound grants for streaming transcript-referenced images as raw binary HTTP
 * responses. URLs carry an opaque capability ID (never a device credential) and every GET/HEAD
 * still requires the paired device credential, DPoP proof, live session authority and exact file
 * version match.
 */
export class TranscriptImageGrants {
  private readonly grants = new Map<string, TranscriptImageGrant>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxGrants: number;
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(
    options: {
      now?: () => number;
      ttlMs?: number;
      maxGrants?: number;
    } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxGrants = options.maxGrants ?? DEFAULT_MAX_GRANTS;
    if (!Number.isSafeInteger(this.ttlMs) || this.ttlMs < 1)
      throw new Error("Invalid transcript image grant TTL.");
    if (!Number.isSafeInteger(this.maxGrants) || this.maxGrants < 1)
      throw new Error("Invalid transcript image grant capacity.");
    this.timer = setInterval(() => this.prune(), Math.min(this.ttlMs, 60_000));
    this.timer.unref();
  }

  issue(
    input: { sourceVersion?: string } & (
      | {
          kind?: "path";
          principalId: string;
          sessionId: string;
          rawPath: string;
          resolvedPath: string;
          version: string;
          size: number;
          mimeType: string;
        }
      | {
          kind: "attachment";
          principalId: string;
          sessionId: string;
          attachmentId: string;
          resolvedPath: string;
          version: string;
          size: number;
          mimeType: string;
        }
      | {
          kind: FileGrantKind;
          principalId: string;
          /** Empty for a project file, which belongs to no session. */
          sessionId: string;
          rawPath: string;
          resolvedPath: string;
          version: string;
          size: number;
          mimeType: "application/octet-stream";
        }
    ),
  ): IssuedTranscriptImageGrant | undefined {
    const kind = input.kind ?? "path";
    const rawPath = kind === "attachment" ? "" : (input as { rawPath: string }).rawPath;
    const attachmentId =
      kind === "attachment" ? (input as { attachmentId: string }).attachmentId : undefined;
    const allowedMime = grantServesMime(kind, input.mimeType);
    if (
      this.closed ||
      !input.principalId ||
      (kind === "project" ? !!input.sessionId : !input.sessionId) ||
      (kind === "attachment" ? !attachmentId : !rawPath) ||
      !input.resolvedPath ||
      !input.version ||
      !Number.isSafeInteger(input.size) ||
      input.size <= 0 ||
      input.size >
        (kind === "file" || kind === "project"
          ? MAX_REMOTE_FILE_BYTES
          : kind === "attachment" || input.mimeType === "image/gif"
            ? MAX_REMOTE_ATTACHMENT_BYTES
            : MAX_REMOTE_PREVIEW_BYTES) ||
      !allowedMime
    ) {
      return undefined;
    }
    this.prune();
    const now = this.now();
    const expiresAt = now + this.ttlMs;
    for (const existing of this.grants.values()) {
      if (
        existing.kind === kind &&
        existing.principalId === input.principalId &&
        existing.sessionId === input.sessionId &&
        existing.resolvedPath === input.resolvedPath &&
        existing.rawPath === rawPath &&
        existing.attachmentId === attachmentId &&
        existing.version === input.version &&
        existing.sourceVersion === input.sourceVersion &&
        existing.size === input.size &&
        existing.mimeType === input.mimeType
      ) {
        existing.touched = now;
        existing.expiresAt = expiresAt;
        return {
          grantId: existing.grantId,
          streamPath: `${TRANSCRIPT_IMAGE_ROUTE_PREFIX}${existing.grantId}`,
          expiresAt,
        };
      }
    }
    while (this.grants.size >= this.maxGrants) {
      let oldest: TranscriptImageGrant | undefined;
      for (const entry of this.grants.values()) {
        if (!oldest || entry.touched < oldest.touched) oldest = entry;
      }
      if (!oldest) break;
      this.grants.delete(oldest.grantId);
    }
    const grantId = randomBytes(32).toString("base64url");
    this.grants.set(grantId, {
      grantId,
      kind,
      principalId: input.principalId,
      sessionId: input.sessionId,
      rawPath,
      ...(attachmentId ? { attachmentId } : {}),
      resolvedPath: input.resolvedPath,
      version: input.version,
      size: input.size,
      mimeType: input.mimeType,
      ...(input.sourceVersion ? { sourceVersion: input.sourceVersion } : {}),
      touched: now,
      expiresAt,
    });
    return {
      grantId,
      streamPath: `${TRANSCRIPT_IMAGE_ROUTE_PREFIX}${grantId}`,
      expiresAt,
    };
  }

  lookup(principalId: string, grantId: string): TranscriptImageGrant | undefined {
    if (this.closed) return undefined;
    const entry = this.grants.get(grantId);
    if (!entry) return undefined;
    const now = this.now();
    if (entry.expiresAt <= now) {
      this.grants.delete(grantId);
      return undefined;
    }
    if (entry.principalId !== principalId) return undefined;
    entry.touched = now;
    return entry;
  }

  delete(grantId: string): void {
    this.grants.delete(grantId);
  }

  invalidateSession(sessionId: string): void {
    for (const [id, entry] of this.grants) {
      if (entry.sessionId === sessionId) this.grants.delete(id);
    }
  }

  prune(): void {
    const now = this.now();
    for (const [id, entry] of this.grants) {
      if (entry.expiresAt <= now) this.grants.delete(id);
    }
  }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.grants.clear();
  }
}

/** Named and project files leave only as raw bytes, never under a type a browser would render. */
function grantServesMime(kind: TranscriptImageGrant["kind"], mimeType: string): boolean {
  if (kind === "file" || kind === "project") return mimeType === "application/octet-stream";
  return kind === "attachment"
    ? SESSION_ATTACHMENT_STREAM_MIME_TYPES.has(mimeType)
    : TRANSCRIPT_IMAGE_MIME_TYPES.has(mimeType);
}

function versionEtag(version: string): string {
  return `"${createHash("sha256").update(version).digest("hex")}"`;
}

function matchesIfNoneMatch(header: string | undefined, tag: string): boolean {
  if (!header) return false;
  return header
    .split(",")
    .map((candidate) => candidate.trim())
    .some((candidate) => candidate === "*" || candidate === tag || candidate === `W/${tag}`);
}

function writeChunk(response: ServerResponse, chunk: Buffer): Promise<boolean> {
  if (response.destroyed || response.writableEnded) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const cleanup = () => {
      response.off("drain", onDrain);
      response.off("close", onClosed);
      response.off("error", onClosed);
    };
    const onDrain = () => {
      cleanup();
      resolve(!response.destroyed && !response.writableEnded);
    };
    const onClosed = () => {
      cleanup();
      resolve(false);
    };
    response.once("close", onClosed);
    response.once("error", onClosed);
    try {
      if (response.write(chunk)) {
        cleanup();
        resolve(!response.destroyed && !response.writableEnded);
      } else {
        response.once("drain", onDrain);
      }
    } catch {
      cleanup();
      resolve(false);
    }
  });
}

function endResponse(response: ServerResponse): Promise<void> {
  if (response.destroyed || response.writableEnded) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      response.off("close", done);
      response.off("error", done);
      resolve();
    };
    response.once("close", done);
    response.once("error", done);
    try {
      response.end(done);
    } catch {
      done();
    }
  });
}

/**
 * Streams a previously authorized transcript image as raw binary HTTP bytes.
 * Re-verifies device credential, DPoP proof, live session transcript membership and file version
 * before and after streaming so revoked devices or mutated files never complete cleanly.
 */
export function createTranscriptImageHandler(options: {
  grants: TranscriptImageGrants;
  authenticate: (token: string) => Promise<string | null>;
  sessionFor: (
    sessionId: string,
    principalId: string,
    authorized: () => Promise<boolean>,
  ) => Promise<HostSession>;
  /** Whether this device may read a project file right now; rejects when it may not. */
  projectFile?: (path: string, principalId: string) => Promise<{ version: string }>;
  proof?: DeviceProofGate;
}) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    if (!request.url?.startsWith(TRANSCRIPT_IMAGE_ROUTE_PREFIX)) return false;
    response.removeHeader("Content-Type");
    response.setHeader("Cache-Control", "private, no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    const method = request.method;
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if ((method !== "GET" && method !== "HEAD") || request.headers.origin !== undefined || !token) {
      response.writeHead(token ? 403 : 401).end();
      return true;
    }
    const match = TRANSCRIPT_IMAGE_PATH_PATTERN.exec(request.url);
    if (!match) {
      response.writeHead(400).end();
      return true;
    }
    const grantId = match[1];
    let handle: FileHandle | undefined;
    try {
      const proof = await options.proof?.(request, token);
      if (proof && !proof.ok) {
        response.writeHead(401, DEVICE_PROOF_REFUSAL_HEADERS).end();
        return true;
      }
      const principal = await options.authenticate(token);
      if (!principal) {
        response.writeHead(401).end();
        return true;
      }
      const grant = options.grants.lookup(principal, grantId);
      if (!grant || !grantServesMime(grant.kind, grant.mimeType)) {
        response.writeHead(404).end();
        return true;
      }
      const authorized = async () => (await options.authenticate(token)) === principal;
      let session: HostSession | undefined;
      try {
        if (grant.kind === "project") {
          if (!options.projectFile) throw new Error("Project files are not served here");
          // The path must still lead to the granted file, not to another one behind a changed link.
          const { version } = await options.projectFile(grant.rawPath, principal);
          if (version !== (grant.sourceVersion ?? grant.version)) {
            options.grants.delete(grantId);
            response.writeHead(409).end();
            return true;
          }
        } else session = await options.sessionFor(grant.sessionId, principal, authorized);
      } catch {
        options.grants.delete(grantId);
        response.writeHead(404).end();
        return true;
      }
      const stillInSession =
        !session ||
        (grant.kind === "attachment"
          ? Boolean(
              grant.attachmentId &&
              session.session.blocks.some(
                (block) =>
                  (block.id === grant.attachmentId && block.image) ||
                  block.attachments?.some((file) => file.id === grant.attachmentId),
              ),
            )
          : transcriptNamesPath(session.session.blocks, grant.rawPath));
      if (!stillInSession) {
        options.grants.delete(grantId);
        response.writeHead(404).end();
        return true;
      }
      if (!(await authorized())) {
        response.writeHead(401).end();
        return true;
      }
      try {
        handle = await open(grant.resolvedPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          options.grants.delete(grantId);
          response.writeHead(404).end();
          return true;
        }
        throw error;
      }
      const info = await handle.stat({ bigint: true });
      if (
        !info.isFile() ||
        Number(info.size) !== grant.size ||
        imageFileVersion(info) !== grant.version
      ) {
        options.grants.delete(grantId);
        response.writeHead(409).end();
        return true;
      }
      const tag = versionEtag(grant.version);
      const ifNoneMatch =
        typeof request.headers["if-none-match"] === "string"
          ? request.headers["if-none-match"]
          : undefined;
      if (matchesIfNoneMatch(ifNoneMatch, tag)) {
        response.writeHead(304, { ETag: tag }).end();
        return true;
      }
      const buffer = Buffer.allocUnsafe(Math.min(STREAM_CHUNK_BYTES, grant.size));
      let position = 0;
      let reauthorizeAt = REAUTHORIZE_BYTES;
      let headersWritten = false;
      const writeHeaders = () => {
        if (headersWritten) return;
        headersWritten = true;
        response.writeHead(200, {
          "Content-Type": grant.mimeType,
          "Content-Length": grant.size,
          ETag: tag,
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox; default-src 'none'",
          "Referrer-Policy": "no-referrer",
        });
      };
      if (method === "HEAD") {
        writeHeaders();
        await endResponse(response);
        return true;
      }
      while (position < grant.size) {
        if (response.destroyed) return true;
        const toRead = Math.min(buffer.length, grant.size - position);
        const { bytesRead } = await handle.read(buffer, 0, toRead, position);
        if (bytesRead <= 0) {
          if (headersWritten) response.destroy();
          else response.writeHead(409).end();
          return true;
        }
        const slice =
          bytesRead === buffer.length
            ? Buffer.from(buffer)
            : Buffer.from(buffer.subarray(0, bytesRead));
        position += bytesRead;
        if (position >= reauthorizeAt && position < grant.size) {
          reauthorizeAt = position + REAUTHORIZE_BYTES;
          if (!(await authorized())) {
            response.destroy();
            return true;
          }
        }
        if (position === grant.size) {
          // Verify version and credential before flushing the final chunk so a mutated file
          // or revoked device can never complete a full Content-Length transfer.
          const after = await handle.stat({ bigint: true });
          if (imageFileVersion(after) !== grant.version) {
            options.grants.delete(grantId);
            if (headersWritten) response.destroy();
            else response.writeHead(409).end();
            return true;
          }
          if (!(await authorized())) {
            if (headersWritten) response.destroy();
            else response.writeHead(401).end();
            return true;
          }
        }
        writeHeaders();
        if (!(await writeChunk(response, slice))) return true;
      }
      await endResponse(response);
    } catch {
      if (!response.destroyed) {
        if (response.headersSent) response.destroy();
        else response.writeHead(503).end();
      }
    } finally {
      if (handle) await handle.close().catch(() => {});
    }
    return true;
  };
}
