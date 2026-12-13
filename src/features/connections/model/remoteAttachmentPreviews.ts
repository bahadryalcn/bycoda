import type { HostSession } from "./protocol";
import type { Attachment } from "../../sessions";
import { HOST_ATTACHMENT_ID } from "../../../shared/model/hostAttachmentId";
import { MAX_ATTACHMENT_UPLOAD_BYTES } from "../../../shared/model/attachmentLimits";

type Chunk = { data: string; offset: number; size: number };
type PreviewRead = (params: { sessionId: string; id: string; offset: number }) => Promise<Chunk>;
type AttachmentSource = Pick<Attachment, "id" | "size" | "path"> & {
  storageId?: string | null;
  name?: string;
};
const downloads = new Map<string, Promise<string>>();
export const PREVIEW_BUDGET_BYTES = 40 * 1024 * 1024;
const MAX_PREVIEWS = 32;
const failures = new Map<string, { count: number; retryAt: number }>();
/** Files the Host answered it does not hold. Asked once per page: the answer cannot change
 * without a new upload, which produces a new attachment key. */
const missingOnHost = new Set<string>();
const MISSING_ON_HOST = "Attachment file is missing on its machine.";

/** The Host refused the read because the file is absent there (the Host's
 * `ATTACHMENT_MISSING_MESSAGE` refusal, which the native layer forwards as text), or because the
 * id is not one it stores files under ("Invalid attachment ID": an older or desktop-local id that
 * is refused on every try). A transport or transient Host failure never matches. */
export function attachmentMissingOnHost(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /attachment file is missing on this machine|this file no longer exists on this computer|invalid attachment id/i.test(
    message,
  );
}
let activeDownloads = 0;
const waiting: Array<() => void> = [];
const normalizedBlocks = new WeakMap<object, object>();
const completedSnapshots = new WeakSet<object>();
const retrySnapshots = new WeakMap<object, number>();
const MAX_ATTACHMENT_PREVIEW_BYTES = 25 * 1024 * 1024;

async function limitedDownload(run: () => Promise<string>): Promise<string> {
  if (activeDownloads >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  else activeDownloads++;
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else activeDownloads--;
  }
}

function downloadKey(machine: string, session: string, file: AttachmentSource): string {
  return JSON.stringify([machine, session, file.id, file.size, file.path]);
}

function hostMayHaveBytes(file: AttachmentSource): boolean {
  // Generated images are read by block ID. A hidden source path leaves the storage ID unknown.
  return file.storageId === null || HOST_ATTACHMENT_ID.test(file.storageId ?? file.id);
}

function generatedSource<T extends Pick<AttachmentSource, "size" | "path">>(id: string, image: T) {
  return { ...image, id, storageId: image.path ? image.path.split(/[\\/]/).pop() : null };
}

export function canPreview(file: Attachment): boolean {
  return (
    file.kind === "image" &&
    Number.isSafeInteger(file.size) &&
    file.size >= 0 &&
    file.size <= 25 * 1024 * 1024
  );
}

export async function downloadPreview(
  machineId: string,
  sessionId: string,
  file: AttachmentSource,
  read: PreviewRead,
  manual = false,
): Promise<string> {
  // Large media is loaded only on request, never while hydrating the transcript.
  const limit =
    manual && /\.(?:gif|mp4|m4v|mov|webm|mkv|ogv)$/i.test(file.name ?? "")
      ? MAX_ATTACHMENT_UPLOAD_BYTES
      : MAX_ATTACHMENT_PREVIEW_BYTES;
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > limit)
    throw new Error(`File is too large to preview (maximum ${limit / 1024 / 1024} MB).`);
  if (!hostMayHaveBytes(file)) throw new Error(MISSING_ON_HOST);
  const key = downloadKey(machineId, sessionId, file);
  if (missingOnHost.has(key)) throw new Error(MISSING_ON_HOST);
  if (!manual && (failures.get(key)?.retryAt ?? 0) > Date.now())
    throw new Error("Preview retry is waiting");
  let download = downloads.get(key);
  if (!download) {
    download = limitedDownload(async () => {
      const pieces: string[] = [];
      let offset = 0;
      while (offset < file.size) {
        const chunk = await read({ sessionId, id: file.id, offset });
        if (
          chunk.size !== file.size ||
          chunk.offset <= offset ||
          chunk.offset > file.size ||
          chunk.data.length > Math.ceil((chunk.offset - offset) / 3) * 4 ||
          atob(chunk.data).length !== chunk.offset - offset ||
          (chunk.offset < file.size && (chunk.offset - offset) % 3 !== 0)
        )
          throw new Error("Invalid image transfer");
        pieces.push(chunk.data);
        offset = chunk.offset;
      }
      failures.delete(key);
      return pieces.join("");
    })
      .catch((error: unknown) => {
        if (attachmentMissingOnHost(error)) {
          failures.delete(key);
          missingOnHost.add(key);
          // Evicting the oldest key costs one repeated request, never a retry loop.
          if (missingOnHost.size > 1024) missingOnHost.delete(missingOnHost.keys().next().value!);
          throw error;
        }
        const count = Math.min(5, (failures.get(key)?.count ?? 0) + 1);
        failures.delete(key);
        failures.set(key, {
          count,
          retryAt: Date.now() + Math.min(300_000, 30_000 * 2 ** (count - 1)),
        });
        if (failures.size > 256) failures.delete(failures.keys().next().value!);
        throw error;
      })
      .finally(() => downloads.delete(key));
    downloads.set(key, download);
  }
  return download;
}

/** Attach authorized lazy readers before the first snapshot reaches the UI. No bytes are read. */
export function bindRemoteAttachmentReaders(
  machineId: string,
  snapshot: HostSession,
  read: PreviewRead,
): HostSession {
  const sessionId = snapshot.session.id;
  const load = (file: AttachmentSource) => () =>
    downloadPreview(machineId, sessionId, file, read, true);
  let changed = false;
  const blocks = snapshot.session.blocks.map((block) => {
    let blockChanged = false;
    const attachments = block.attachments?.map((file) => {
      if (file.mimeType === "inode/directory" || file.loadPreview) return file;
      blockChanged = true;
      return { ...file, loadPreview: load(file) };
    });
    const image =
      block.image && !block.image.loadPreview
        ? { ...block.image, loadPreview: load(generatedSource(block.id, block.image)) }
        : block.image;
    if (!blockChanged && image === block.image) return block;
    changed = true;
    return { ...block, attachments, image };
  });
  return changed ? { ...snapshot, session: { ...snapshot.session, blocks } } : snapshot;
}

/** Preview bytes live only in desktop snapshots, not in every host database
 * write. Unchanged attachments reuse their previous data across delta syncs. */
async function attachmentPreviews(
  machineId: string,
  snapshot: HostSession,
  known: HostSession | undefined,
  read: PreviewRead,
): Promise<HostSession> {
  if (
    snapshot === known &&
    (completedSnapshots.has(snapshot) || (retrySnapshots.get(snapshot) ?? 0) > Date.now())
  )
    return snapshot;
  const sessionId = snapshot.session.id;
  const previous = new Map(
    (known?.session.id === snapshot.session.id ? known.session.blocks : [])
      .flatMap((block) => block.attachments ?? [])
      .map((file) => [file.id, file]),
  );
  // Favor the newest images. A long conversation must not download its whole
  // image history or retain an unlimited amount of base64 on every sync.
  const selected = new Set<string>();
  let bytes = 0;
  for (const block of [...snapshot.session.blocks].reverse()) {
    for (const file of [...(block.attachments ?? [])].reverse()) {
      if (!canPreview(file) || file.previewUrl || !hostMayHaveBytes(file)) continue;
      if (selected.has(file.id)) continue;
      if (selected.size >= MAX_PREVIEWS || bytes + file.size > PREVIEW_BUDGET_BYTES) continue;
      selected.add(file.id);
      bytes += file.size;
    }
  }
  let changed = false;
  const blocks = await Promise.all(
    snapshot.session.blocks.map(async (block) => {
      if (!block.attachments?.length) return block;
      const attachments = await Promise.all(
        block.attachments.map(async (file) => {
          if (!hostMayHaveBytes(file)) return file;
          if (file.kind === "image" && !file.previewUrl && !selected.has(file.id)) {
            if (!canPreview(file)) return file;
            if (!file.data && file.loadPreview) return file;
            const { data: _data, loadPreview: _load, ...metadata } = file;
            return {
              ...metadata,
              loadPreview: () => downloadPreview(machineId, sessionId, metadata, read, true),
            };
          }
          if (file.kind !== "image" || file.data || file.previewUrl || !canPreview(file))
            return file;
          try {
            const prior = previous.get(file.id);
            let data =
              prior?.size === file.size && prior.path === file.path ? prior.data : undefined;
            if (data === undefined) {
              data = await downloadPreview(machineId, sessionId, file, read);
            }
            return { ...file, data };
          } catch {
            // Missing images must not hide the conversation or mark its host offline.
            if (file.loadPreview) return file;
            return {
              ...file,
              loadPreview: () => downloadPreview(machineId, sessionId, file, read, true),
            };
          }
        }),
      );
      if (attachments.every((file, index) => file === block.attachments![index])) return block;
      changed = true;
      return { ...block, attachments };
    }),
  );
  const result = changed ? { ...snapshot, session: { ...snapshot.session, blocks } } : snapshot;
  let retryAt = Infinity;
  let missing = false;
  for (const block of result.session.blocks)
    for (const file of block.attachments ?? []) {
      if (canPreview(file) && selected.has(file.id) && !file.data && !file.previewUrl) {
        const key = downloadKey(machineId, sessionId, file);
        // A file the Host does not hold is settled: it must not keep the snapshot retrying.
        if (missingOnHost.has(key)) continue;
        missing = true;
        retryAt = Math.min(retryAt, failures.get(key)?.retryAt ?? 0);
      }
    }
  if (!missing) completedSnapshots.add(result);
  else retrySnapshots.set(result, retryAt);
  return result;
}

/** Generated images use the same bounded, authorized chunk reader as uploads. */
export async function withRemoteAttachmentPreviews(
  machineId: string,
  snapshot: HostSession,
  known: HostSession | undefined,
  read: PreviewRead,
): Promise<HostSession> {
  snapshot = bindRemoteAttachmentReaders(machineId, snapshot, read);
  if (
    snapshot === known &&
    (completedSnapshots.has(snapshot) || (retrySnapshots.get(snapshot) ?? 0) > Date.now())
  )
    return snapshot;
  const normalize = (value: HostSession): HostSession => ({
    ...value,
    session: {
      ...value.session,
      blocks: value.session.blocks.map((block) => {
        if (!block.image) return block;
        const cached = normalizedBlocks.get(block);
        if (cached) return cached as typeof block;
        const normalized = {
          ...block,
          attachments: [
            ...(block.attachments ?? []),
            { ...generatedSource(block.id, block.image), kind: "image" as const },
          ],
        };
        normalizedBlocks.set(block, normalized);
        return normalized;
      }),
    },
  });
  if (!snapshot.session.blocks.some((block) => block.image))
    return attachmentPreviews(machineId, snapshot, known, read);
  const result = await attachmentPreviews(
    machineId,
    normalize(snapshot),
    known && normalize(known),
    read,
  );
  const originals = new Map(snapshot.session.blocks.map((block) => [block.id, block]));
  const final = {
    ...result,
    session: {
      ...result.session,
      blocks: result.session.blocks.map((block) => {
        if (!block.image) return block;
        const files = block.attachments ?? [];
        const preview = files[files.length - 1]!;
        if (preview.data === block.image.data && preview.loadPreview === block.image.loadPreview) {
          const original = originals.get(block.id);
          if (original) return original;
        }
        return {
          ...block,
          attachments: files.slice(0, -1),
          image: {
            ...block.image,
            data: preview.data,
            loadPreview: preview.loadPreview,
          },
        };
      }),
    },
  };
  if (completedSnapshots.has(result)) completedSnapshots.add(final);
  const retryAt = retrySnapshots.get(result);
  if (retryAt !== undefined) retrySnapshots.set(final, retryAt);
  return final;
}
