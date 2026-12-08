import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DEVICE_PROOF_REFUSAL_HEADERS, type DeviceProofGate } from "../security/device-proof";
import type { HostStore } from "../store";
import type { AttachmentOwnership } from "./attachment-ownership";
import {
  attachmentPath,
  AttachmentUploadIncompleteError,
  AttachmentUploadTooLargeError,
  MAX_REMOTE_ATTACHMENT_BYTES,
  writeAttachmentStream,
} from "./attachments";

export const ATTACHMENT_UPLOAD_ROUTE_PREFIX = "/attachment-upload/";
export const ATTACHMENT_UPLOAD_PATH_PATTERN = /^\/attachment-upload\/([A-Za-z0-9_-]{32,128})$/;

const DEFAULT_TTL_MS = 120_000;
const DEFAULT_MAX_GRANTS = 128;

export interface AttachmentUploadGrant {
  readonly grantId: string;
  readonly principalId: string;
  readonly attachmentId: string;
  readonly size: number;
  readonly ownershipParams: Record<string, unknown>;
  readonly createdAt: number;
  readonly expiresAt: number;
}

export interface IssuedAttachmentUploadGrant {
  readonly grantId: string;
  readonly uploadPath: string;
  readonly expiresAt: number;
}

/**
 * Short-lived, principal-bound, single-use grants for streaming raw binary attachment uploads
 * directly to the Host without JSON/base64 framing. Every POST still requires the paired device
 * Bearer token, DPoP proof (for POST + exact upload path), exact Content-Length match, and live
 * authentication before and after writing to disk.
 */
export class AttachmentUploadGrants {
  private readonly grants = new Map<string, AttachmentUploadGrant>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxGrants: number;
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(options: { now?: () => number; ttlMs?: number; maxGrants?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxGrants = options.maxGrants ?? DEFAULT_MAX_GRANTS;
    if (!Number.isSafeInteger(this.ttlMs) || this.ttlMs < 1) {
      throw new Error("Invalid attachment upload grant TTL.");
    }
    if (!Number.isSafeInteger(this.maxGrants) || this.maxGrants < 1) {
      throw new Error("Invalid attachment upload grant capacity.");
    }
    this.timer = setInterval(() => this.prune(), Math.min(this.ttlMs, 30_000));
    this.timer.unref();
  }

  issue(input: {
    principalId: string;
    attachmentId: string;
    size: number;
    ownershipParams: Record<string, unknown>;
  }): IssuedAttachmentUploadGrant | undefined {
    if (
      this.closed ||
      !input.principalId ||
      !input.attachmentId ||
      !Number.isSafeInteger(input.size) ||
      input.size < 0 ||
      input.size > MAX_REMOTE_ATTACHMENT_BYTES
    ) {
      return undefined;
    }
    this.prune();
    const now = this.now();
    const expiresAt = now + this.ttlMs;
    while (this.grants.size >= this.maxGrants) {
      const oldestKey = this.grants.keys().next().value;
      if (!oldestKey) break;
      this.grants.delete(oldestKey);
    }
    const grantId = randomBytes(32).toString("base64url");
    this.grants.set(grantId, {
      grantId,
      principalId: input.principalId,
      attachmentId: input.attachmentId,
      size: input.size,
      ownershipParams: { ...input.ownershipParams },
      createdAt: now,
      expiresAt,
    });
    return {
      grantId,
      uploadPath: `${ATTACHMENT_UPLOAD_ROUTE_PREFIX}${grantId}`,
      expiresAt,
    };
  }

  peek(principalId: string, grantId: string): AttachmentUploadGrant | undefined {
    if (this.closed) return undefined;
    const entry = this.grants.get(grantId);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.grants.delete(grantId);
      return undefined;
    }
    if (entry.principalId !== principalId) return undefined;
    return entry;
  }

  consume(principalId: string, grantId: string): AttachmentUploadGrant | undefined {
    const entry = this.peek(principalId, grantId);
    if (!entry) return undefined;
    this.grants.delete(grantId);
    return entry;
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

class UploadUnauthorizedError extends Error {
  constructor() {
    super("Device credential is invalid or revoked");
    this.name = "UploadUnauthorizedError";
  }
}

function isInternalSyscallOrRuntimeError(error: unknown): boolean {
  if (
    error instanceof TypeError ||
    error instanceof RangeError ||
    error instanceof ReferenceError
  ) {
    return true;
  }
  return error instanceof Error && typeof (error as { syscall?: unknown }).syscall === "string";
}

function writeJson(
  response: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
  closeSocket?: () => void,
): void {
  if (response.destroyed || response.writableEnded) {
    closeSocket?.();
    return;
  }
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  response
    .writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": payload.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(closeSocket ? { Connection: "close" } : {}),
      ...extraHeaders,
    })
    .end(payload, () => {
      closeSocket?.();
    });
}

/**
 * Handles `POST /attachment-upload/:grantId` for raw binary attachment uploads.
 * Streams the HTTP request body directly to disk without buffering the entire file in memory.
 */
export function createAttachmentUploadHandler(options: {
  grants: AttachmentUploadGrants;
  store: HostStore;
  authenticate: (token: string) => Promise<string | null>;
  proof?: DeviceProofGate;
  bindQuestionUpload?: (principalId: string, params: Record<string, unknown>) => Promise<void>;
  attachmentOwnership?: Pick<AttachmentOwnership, "touch" | "uploaded">;
}) {
  return async (
    request: IncomingMessage,
    response: ServerResponse,
    disarmReceive?: () => void,
  ): Promise<boolean> => {
    if (!request.url?.startsWith(ATTACHMENT_UPLOAD_ROUTE_PREFIX)) return false;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");

    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (request.method !== "POST" || request.headers.origin !== undefined || !token) {
      request.resume();
      writeJson(response, token ? 403 : 401, {
        error: token ? "Unsupported request" : "Unauthorized",
      });
      return true;
    }

    const match = ATTACHMENT_UPLOAD_PATH_PATTERN.exec(request.url);
    if (!match) {
      request.resume();
      writeJson(response, 400, { error: "Invalid attachment upload path" });
      return true;
    }

    if (request.headers["transfer-encoding"] !== undefined) {
      request.resume();
      writeJson(response, 400, { error: "Transfer-Encoding is not supported" });
      return true;
    }

    if (request.headers["content-type"] !== "application/octet-stream") {
      request.resume();
      writeJson(response, 415, { error: "Unsupported Content-Type" });
      return true;
    }

    const rawLength = request.headers["content-length"];
    if (typeof rawLength !== "string" || !/^(0|[1-9][0-9]{0,8})$/.test(rawLength)) {
      request.resume();
      writeJson(response, 400, { error: "Invalid Content-Length" });
      return true;
    }
    const contentLength = Number(rawLength);
    if (!Number.isSafeInteger(contentLength) || contentLength > MAX_REMOTE_ATTACHMENT_BYTES) {
      request.resume();
      writeJson(response, 413, { error: "Attachment exceeds size limit" });
      return true;
    }

    const grantId = match[1];
    try {
      const proof = await options.proof?.(request, token);
      if (proof && !proof.ok) {
        request.resume();
        writeJson(response, 401, { error: "Device proof required" }, DEVICE_PROOF_REFUSAL_HEADERS);
        return true;
      }

      const principal = await options.authenticate(token);
      if (!principal) {
        request.resume();
        writeJson(response, 401, { error: "Device credential is invalid or revoked" });
        return true;
      }

      const peeked = options.grants.peek(principal, grantId);
      if (!peeked) {
        request.resume();
        writeJson(response, 404, { error: "Attachment upload grant not found" });
        return true;
      }
      if (peeked.size !== contentLength) {
        request.resume();
        writeJson(response, 400, { error: "Uploaded attachment size mismatch" });
        return true;
      }

      const grant = options.grants.consume(principal, grantId);
      if (!grant) {
        request.resume();
        writeJson(response, 404, { error: "Attachment upload grant not found" });
        return true;
      }

      // Validated credential + grant: allow the server's full receive window for streaming bytes.
      disarmReceive?.();

      // Re-validate attachment ID format defensively.
      attachmentPath(options.store, grant.attachmentId);

      const uploaded = await writeAttachmentStream(
        options.store,
        grant.attachmentId,
        grant.size,
        request,
        async () => {
          if ((await options.authenticate(token)) !== principal) {
            throw new UploadUnauthorizedError();
          }
          await options.bindQuestionUpload?.(principal, grant.ownershipParams);
          await options.attachmentOwnership?.touch(token, grant.ownershipParams);
        },
        async () => {
          // Re-verify credential right before committing bytes into store.attachmentDir.
          if ((await options.authenticate(token)) !== principal) {
            throw new UploadUnauthorizedError();
          }
        },
      );

      await options.attachmentOwnership?.uploaded(grant.ownershipParams, uploaded.offset);
      writeJson(response, 200, { offset: uploaded.offset });
      return true;
    } catch (error) {
      const closeIfIncomplete = !request.complete ? () => request.socket.destroy() : undefined;
      if (error instanceof UploadUnauthorizedError) {
        if (!closeIfIncomplete) request.resume();
        writeJson(response, 401, { error: error.message }, undefined, closeIfIncomplete);
        return true;
      }
      if (error instanceof AttachmentUploadTooLargeError) {
        if (!response.headersSent && !response.destroyed) {
          writeJson(response, 413, { error: error.message }, undefined, () =>
            request.socket.destroy(),
          );
        } else {
          request.destroy();
          if (!response.destroyed) response.destroy();
        }
        return true;
      }
      if (error instanceof AttachmentUploadIncompleteError) {
        writeJson(response, 400, { error: error.message }, undefined, closeIfIncomplete);
        return true;
      }
      if (!response.headersSent && !response.destroyed) {
        const safeDomainMessage =
          !isInternalSyscallOrRuntimeError(error) && error instanceof Error ? error.message : "";
        const isConflict = /mismatch|does not match|invalid|question|belongs/i.test(
          safeDomainMessage,
        );
        const status = isConflict ? 409 : 500;
        writeJson(
          response,
          status,
          { error: isConflict ? safeDomainMessage : "Attachment upload failed" },
          undefined,
          closeIfIncomplete,
        );
      } else if (!response.destroyed) {
        response.destroy();
      }
      return true;
    }
  };
}
