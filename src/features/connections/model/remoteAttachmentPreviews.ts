import type { HostSession } from "./protocol";
import type { Attachment, Block } from "../../sessions";
import { HOST_ATTACHMENT_ID } from "../../../shared/model/hostAttachmentId";
import { MAX_ATTACHMENT_UPLOAD_BYTES } from "../../../shared/model/attachmentLimits";

type Chunk = { data: string; offset: number; size: number };
type PreviewRead = (params: { sessionId: string; id: string; offset: number }) => Promise<Chunk>;
type AttachmentSource = Pick<Attachment, "id" | "size" | "path" | "deferPreview"> & {
  storageId?: string | null;
  name?: string;
};
type BlockImage = NonNullable<Block["image"]>;
type CachedPreview = { size: number; path?: string; data?: string };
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
const waiting: Array<{ key: string; manual: boolean; resume: () => void }> = [];
const completedSnapshots = new WeakSet<object>();
const retrySnapshots = new WeakMap<object, number>();
const MAX_ATTACHMENT_PREVIEW_BYTES = 25 * 1024 * 1024;

async function limitedDownload(
  key: string,
  manual: boolean,
  run: () => Promise<string>,
): Promise<string> {
  if (activeDownloads >= 2)
    await new Promise<void>((resume) => waiting.push({ key, manual, resume }));
  else activeDownloads++;
  try {
    return await run();
  } finally {
    const priority = waiting.findIndex((item) => item.manual);
    const next = priority < 0 ? waiting.shift() : waiting.splice(priority, 1)[0];
    if (next) next.resume();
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

function generatedSource(id: string, image: BlockImage): AttachmentSource {
  return {
    id,
    size: image.size,
    path: image.path,
    name: image.name,
    storageId: image.path ? image.path.split(/[\\/]/).pop() : null,
  };
}

function canPreviewImageSize(size: number): boolean {
  return Number.isSafeInteger(size) && size >= 0 && size <= MAX_ATTACHMENT_PREVIEW_BYTES;
}

export function canPreview(file: Attachment): boolean {
  return file.kind === "image" && canPreviewImageSize(file.size);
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
  if (missingOnHost.has(key) && !(manual && file.deferPreview)) throw new Error(MISSING_ON_HOST);
  if (!manual && (failures.get(key)?.retryAt ?? 0) > Date.now())
    throw new Error("Preview retry is waiting");
  let download = downloads.get(key);
  if (download && manual) {
    const queued = waiting.find((item) => item.key === key);
    if (queued) queued.manual = true;
  }
  if (!download) {
    download = limitedDownload(key, manual, async () => {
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
      missingOnHost.delete(key);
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
  const sourceBlocks = snapshot.session.blocks;
  const sessionId = snapshot.session.id;
  let blocks: typeof sourceBlocks | undefined;
  for (let i = 0; i < sourceBlocks.length; i++) {
    const block = sourceBlocks[i]!;
    const sourceAttachments = block.attachments;
    let nextAttachments = sourceAttachments;
    if (sourceAttachments?.length) {
      let copied: Attachment[] | undefined;
      for (let j = 0; j < sourceAttachments.length; j++) {
        const file = sourceAttachments[j]!;
        if (file.mimeType === "inode/directory" || file.loadPreview) continue;
        if (!copied) copied = sourceAttachments.slice();
        copied[j] = {
          ...file,
          loadPreview: () => downloadPreview(machineId, sessionId, file, read, true),
        };
      }
      if (copied) nextAttachments = copied;
    }
    const sourceImage = block.image;
    let nextImage = sourceImage;
    if (sourceImage && !sourceImage.loadPreview) {
      const source = generatedSource(block.id, sourceImage);
      nextImage = {
        ...sourceImage,
        loadPreview: () => downloadPreview(machineId, sessionId, source, read, true),
      };
    }
    if (nextAttachments === sourceAttachments && nextImage === sourceImage) continue;
    if (!blocks) blocks = sourceBlocks.slice();
    blocks[i] =
      nextAttachments !== sourceAttachments && nextImage !== sourceImage
        ? { ...block, attachments: nextAttachments, image: nextImage }
        : nextAttachments !== sourceAttachments
          ? { ...block, attachments: nextAttachments }
          : { ...block, image: nextImage };
  }
  return blocks ? { ...snapshot, session: { ...snapshot.session, blocks } } : snapshot;
}

/** Preview bytes live only in desktop snapshots, not in every host database
 * write. Unchanged attachments and generated images reuse their previous data across delta syncs. */
export async function withRemoteAttachmentPreviews(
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
  snapshot = bindRemoteAttachmentReaders(machineId, snapshot, read);
  const sourceBlocks = snapshot.session.blocks;
  const sessionId = snapshot.session.id;

  // Favor the newest images. A long conversation must not download its whole
  // image history or retain an unlimited amount of base64 on every sync.
  let mediaBlockIndices: number[] | undefined;
  let selected: Set<string> | undefined;
  let bytes = 0;
  for (let i = sourceBlocks.length - 1; i >= 0; i--) {
    const block = sourceBlocks[i]!;
    const attachments = block.attachments;
    const image = block.image;
    if (!image && !attachments?.length) continue;
    if (!mediaBlockIndices) mediaBlockIndices = [i];
    else mediaBlockIndices.push(i);

    if (image && canPreviewImageSize(image.size)) {
      const source = generatedSource(block.id, image);
      if (
        hostMayHaveBytes(source) &&
        !selected?.has(block.id) &&
        (image.data || !missingOnHost.has(downloadKey(machineId, sessionId, source))) &&
        (selected?.size ?? 0) < MAX_PREVIEWS &&
        bytes + image.size <= PREVIEW_BUDGET_BYTES
      ) {
        if (!selected) selected = new Set<string>();
        selected.add(block.id);
        bytes += image.size;
      }
    }

    if (attachments?.length) {
      for (let j = attachments.length - 1; j >= 0; j--) {
        const file = attachments[j]!;
        if (!canPreview(file) || file.previewUrl || !hostMayHaveBytes(file)) continue;
        if (selected?.has(file.id)) continue;
        if (
          !file.data &&
          (file.deferPreview || missingOnHost.has(downloadKey(machineId, sessionId, file)))
        )
          continue;
        if ((selected?.size ?? 0) >= MAX_PREVIEWS || bytes + file.size > PREVIEW_BUDGET_BYTES)
          continue;
        if (!selected) selected = new Set<string>();
        selected.add(file.id);
        bytes += file.size;
      }
    }
  }

  if (!mediaBlockIndices) {
    completedSnapshots.add(snapshot);
    return snapshot;
  }

  let previous: Map<string, CachedPreview> | null | undefined;
  const getPrevious = (): Map<string, CachedPreview> | null => {
    if (previous !== undefined) return previous;
    if (known?.session.id !== sessionId) {
      previous = null;
      return null;
    }
    const map = new Map<string, CachedPreview>();
    const knownBlocks = known.session.blocks;
    for (let i = 0; i < knownBlocks.length; i++) {
      const block = knownBlocks[i]!;
      const attachments = block.attachments;
      if (attachments?.length) {
        for (let j = 0; j < attachments.length; j++) {
          const file = attachments[j]!;
          map.set(file.id, file);
        }
      }
      if (block.image) {
        map.set(block.id, block.image);
      }
    }
    previous = map;
    return map;
  };

  let blocks: typeof sourceBlocks | undefined;
  const ensureBlocks = () => {
    if (!blocks) blocks = sourceBlocks.slice();
    return blocks;
  };
  const setAttachment = (blockIndex: number, fileIndex: number, nextFile: Attachment) => {
    const targetBlocks = ensureBlocks();
    const currentBlock = targetBlocks[blockIndex]!;
    const sourceAttachments = sourceBlocks[blockIndex]!.attachments!;
    const nextAttachments =
      currentBlock.attachments === sourceAttachments
        ? sourceAttachments.slice()
        : currentBlock.attachments!;
    nextAttachments[fileIndex] = nextFile;
    if (currentBlock === sourceBlocks[blockIndex] || currentBlock.attachments !== nextAttachments) {
      targetBlocks[blockIndex] = { ...currentBlock, attachments: nextAttachments };
    }
  };
  const setImage = (blockIndex: number, nextImage: BlockImage) => {
    const targetBlocks = ensureBlocks();
    const currentBlock = targetBlocks[blockIndex]!;
    targetBlocks[blockIndex] = { ...currentBlock, image: nextImage };
  };

  let pending: Array<Promise<void>> | undefined;
  const queueDownload = (
    source: AttachmentSource,
    onSuccess: (data: string) => void,
    onFailure: () => void,
  ) => {
    const task = downloadPreview(machineId, sessionId, source, read).then(onSuccess, onFailure);
    if (!pending) pending = [task];
    else pending.push(task);
  };

  for (let k = mediaBlockIndices.length - 1; k >= 0; k--) {
    const blockIndex = mediaBlockIndices[k]!;
    const block = sourceBlocks[blockIndex]!;
    const attachments = block.attachments;
    if (attachments?.length) {
      for (let j = 0; j < attachments.length; j++) {
        const file = attachments[j]!;
        if (!hostMayHaveBytes(file)) continue;
        if (file.kind === "image" && !file.previewUrl && !selected?.has(file.id)) {
          if (!canPreview(file)) continue;
          if (!file.data && file.loadPreview) continue;
          const { data: _data, loadPreview: _load, ...metadata } = file;
          setAttachment(blockIndex, j, {
            ...metadata,
            loadPreview: () => downloadPreview(machineId, sessionId, metadata, read, true),
          });
          continue;
        }
        if (file.kind !== "image" || file.data || file.previewUrl || !canPreview(file)) continue;
        const prior = getPrevious()?.get(file.id);
        const data = prior?.size === file.size && prior.path === file.path ? prior.data : undefined;
        if (data !== undefined) {
          setAttachment(blockIndex, j, { ...file, data });
        } else {
          queueDownload(
            file,
            (downloaded) => setAttachment(blockIndex, j, { ...file, data: downloaded }),
            () => {
              // Missing images must not hide the conversation or mark its host offline.
              if (file.loadPreview) return;
              setAttachment(blockIndex, j, {
                ...file,
                loadPreview: () => downloadPreview(machineId, sessionId, file, read, true),
              });
            },
          );
        }
      }
    }

    const image = block.image;
    if (image && canPreviewImageSize(image.size)) {
      const source = generatedSource(block.id, image);
      if (hostMayHaveBytes(source)) {
        if (!selected?.has(block.id)) {
          if (image.data || !image.loadPreview) {
            const { data: _data, loadPreview: _load, ...metadata } = image;
            setImage(blockIndex, {
              ...metadata,
              loadPreview: () => downloadPreview(machineId, sessionId, source, read, true),
            });
          }
        } else if (!image.data) {
          const prior = getPrevious()?.get(block.id);
          const data =
            prior?.size === image.size && prior.path === image.path ? prior.data : undefined;
          if (data !== undefined) {
            setImage(blockIndex, { ...image, data });
          } else {
            queueDownload(
              source,
              (downloaded) => setImage(blockIndex, { ...image, data: downloaded }),
              () => {
                // Missing images must not hide the conversation or mark its host offline.
                if (image.loadPreview) return;
                setImage(blockIndex, {
                  ...image,
                  loadPreview: () => downloadPreview(machineId, sessionId, source, read, true),
                });
              },
            );
          }
        }
      }
    }
  }

  if (pending) {
    if (pending.length === 1) await pending[0];
    else await Promise.all(pending);
  }

  const result = blocks ? { ...snapshot, session: { ...snapshot.session, blocks } } : snapshot;
  let retryAt = Infinity;
  let missing = false;
  if (selected?.size) {
    const resultBlocks = result.session.blocks;
    for (let k = mediaBlockIndices.length - 1; k >= 0; k--) {
      const block = resultBlocks[mediaBlockIndices[k]!]!;
      const attachments = block.attachments;
      if (attachments?.length) {
        for (let j = 0; j < attachments.length; j++) {
          const file = attachments[j]!;
          if (canPreview(file) && selected.has(file.id) && !file.data && !file.previewUrl) {
            const key = downloadKey(machineId, sessionId, file);
            // A file the Host does not hold is settled: it must not keep the snapshot retrying.
            if (missingOnHost.has(key)) continue;
            missing = true;
            retryAt = Math.min(retryAt, failures.get(key)?.retryAt ?? 0);
          }
        }
      }
      const image = block.image;
      if (image && canPreviewImageSize(image.size) && selected.has(block.id) && !image.data) {
        const key = downloadKey(machineId, sessionId, generatedSource(block.id, image));
        if (!missingOnHost.has(key)) {
          missing = true;
          retryAt = Math.min(retryAt, failures.get(key)?.retryAt ?? 0);
        }
      }
    }
  }
  if (!missing) completedSnapshots.add(result);
  else retrySnapshots.set(result, retryAt);
  return result;
}
