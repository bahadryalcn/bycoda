import {
  remoteMachineFor,
  remoteRequest,
  remoteSessionFor,
} from "../../connections/public/connections";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import {
  readBinaryFile,
  releaseRemoteMediaLease,
  remoteTranscriptImageStreamUrl,
} from "../../../platform/tauri/fs";
import { decodeBase64 } from "../../../shared/lib/base64";
import { errorText } from "../../../shared/lib/errors";
import { sniffDocumentImageMime } from "../../../shared/lib/imageMime";

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MISSING_IMAGE_TTL_MS = 5 * 60_000;
const MISSING_IMAGE_LIMIT = 500;
type ImageChunk = { data: string; offset: number; size: number };

const missingImagePaths = new Map<string, number>();

/** True when an error proves the requested file does not exist (as opposed to a transport outage). */
export function isMissingImageError(reason: unknown): boolean {
  const text = errorText(reason);
  return (
    /\bENOENT\b|\bno such file or directory\b|\(os error [23]\)\s*$/i.test(text) ||
    /This file no longer exists on this computer\.?|Attachment file is missing on this machine\.?/i.test(
      text,
    )
  );
}

/** True when a prior read recently confirmed this image path does not exist. */
export function isKnownMissingImagePath(path: string | undefined): boolean {
  if (!path) return false;
  const until = missingImagePaths.get(path);
  if (until === undefined) return false;
  if (until <= Date.now()) {
    missingImagePaths.delete(path);
    return false;
  }
  return true;
}

/** Remembers a confirmed missing image path so scrolling or remounts do not re-read it. */
export function rememberMissingImagePath(path: string | undefined): void {
  if (!path) return;
  missingImagePaths.delete(path);
  missingImagePaths.set(path, Date.now() + MISSING_IMAGE_TTL_MS);
  if (missingImagePaths.size > MISSING_IMAGE_LIMIT)
    missingImagePaths.delete(missingImagePaths.keys().next().value!);
}

/** Drops a cached missing-path entry before an explicit user retry or open. */
export function forgetMissingImagePath(path: string | undefined): void {
  if (path) missingImagePaths.delete(path);
}

/** Clears cached missing image paths between isolated unit tests. */
export function resetMissingImagePathsForTests(): void {
  missingImagePaths.clear();
}

/** A project-external image must be named in the transcript on its owning Host. */
async function readTranscriptImageBytes(
  file: string,
  cwd: string | undefined,
  tabId: string | undefined,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    return await readBinaryFile(file);
  } catch (reason) {
    signal.throwIfAborted();
    const remote = parseRemotePath(file);
    const sessionId = tabId && remoteSessionFor(tabId);
    if (
      !tabId ||
      !sessionId ||
      !remote ||
      !cwd ||
      parseRemotePath(cwd)?.environmentId !== remote.environmentId ||
      !/Path is outside this machine[’']s projects$/.test(errorText(reason))
    ) {
      throw reason;
    }

    const machine = await remoteMachineFor(remote.environmentId);
    if (!machine) throw reason;
    let offset = 0;
    let bytes: Uint8Array<ArrayBuffer> | undefined;
    do {
      signal.throwIfAborted();
      if (remoteSessionFor(tabId) !== sessionId) throw reason;
      const chunk = await remoteRequest<ImageChunk>(
        machine.id,
        "attachments.read",
        { sessionId, path: remote.hostPath, offset },
        false,
        false,
        remote.environmentId,
      );
      signal.throwIfAborted();
      if (remoteSessionFor(tabId) !== sessionId) throw reason;
      const length = chunk.offset - offset;
      if (
        !Number.isSafeInteger(chunk.size) ||
        chunk.size <= 0 ||
        chunk.size > MAX_IMAGE_BYTES ||
        (bytes && chunk.size !== bytes.length) ||
        !Number.isSafeInteger(chunk.offset) ||
        length <= 0 ||
        chunk.offset > chunk.size ||
        chunk.data.length > Math.ceil(length / 3) * 4
      ) {
        throw new Error("Invalid image transfer");
      }
      const part = decodeBase64(chunk.data);
      if (part.length !== length) throw new Error("Invalid image transfer");
      bytes ??= new Uint8Array(chunk.size);
      bytes.set(part, offset);
      offset = chunk.offset;
    } while (offset < bytes.length);
    return bytes;
  }
}

/** Prefer an exact-file URL. Older Hosts and ordinary workspace images still use the byte reader. */
export async function openTranscriptImage(
  file: string,
  cwd: string | undefined,
  tabId: string | undefined,
  signal: AbortSignal,
  options?: { fresh?: boolean },
): Promise<{ url: string; release: () => void } | undefined> {
  if (options?.fresh) forgetMissingImagePath(file);
  const remote = parseRemotePath(file);
  const sessionId = tabId && remoteSessionFor(tabId);
  signal.throwIfAborted();
  if (
    tabId &&
    sessionId &&
    remote &&
    cwd &&
    parseRemotePath(cwd)?.environmentId === remote.environmentId
  ) {
    let streamMissing: unknown;
    const stream = await remoteTranscriptImageStreamUrl(file, sessionId).catch(
      (reason: unknown) => {
        if (isMissingImageError(reason)) streamMissing = reason;
        return undefined;
      },
    );
    if (streamMissing !== undefined) throw streamMissing;
    if (stream) {
      const release = () => {
        void releaseRemoteMediaLease(stream.lease).catch(() => {});
      };
      if (signal.aborted || remoteSessionFor(tabId) !== sessionId) {
        release();
        signal.throwIfAborted();
        throw new Error("The owning conversation changed during preview");
      }
      return { url: stream.url, release };
    }
  }
  signal.throwIfAborted();
  if (tabId && sessionId && remoteSessionFor(tabId) !== sessionId)
    throw new Error("The owning conversation changed during preview");
  const bytes = await readTranscriptImageBytes(file, cwd, tabId, signal);
  signal.throwIfAborted();
  if (tabId && sessionId && remoteSessionFor(tabId) !== sessionId)
    throw new Error("The owning conversation changed during preview");
  const mime = sniffDocumentImageMime(file, bytes);
  if (!mime) return undefined;
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  return { url, release: () => URL.revokeObjectURL(url) };
}
