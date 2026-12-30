import { createHash, type Hash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, rename, stat, statfs, unlink } from "node:fs/promises";
import { join } from "node:path";
import { CLIP_SOURCE_LIMITS } from "../../src/features/social/model/publishingKit";
import type { SocialAccount, SocialMedia } from "../../src/features/social/model/social";
import { instagramAttachmentMime } from "./inbox/instagram-media";
import { mediaMime } from "../../src/integrations/social/adapters/durable-publish";
import { publicMediaAccount } from "../../src/integrations/social/publishingFormats";
import { YOUTUBE_MAX_VIDEO_BYTES } from "../../src/integrations/social/youtube-upload";

export const SOCIAL_BUFFERED_VIDEO_BYTES = 64 * 1024 * 1024;
/** Read one private attachment without buffering the whole upload or exposing its path. */
export async function inspectAttachment(
  directory: string,
  id: string,
  offset: unknown,
  expected: unknown,
  draftKind?: SocialMedia["kind"],
) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid media ID.");
  const file = await open(join(directory, "media", id), "r").catch(() => {
    throw new Error("The attachment is unavailable.");
  });
  try {
    const stat = await file.stat();
    const size = stat.size;
    if (!stat.isFile() || size <= 0) throw new Error("Empty media file.");
    const version = `${size}:${stat.mtimeMs}`;
    if (offset !== undefined || expected !== undefined) {
      if (
        expected !== version ||
        typeof offset !== "number" ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset >= size
      )
        throw new Error("The attachment changed or the requested range is invalid.");
      const length = Math.min(size - offset, MAX_CHUNK_BYTES);
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, offset);
      if (bytesRead !== length) throw new Error("The attachment changed.");
      return { offset, length, data: buffer.toString("base64") };
    }
    const { buffer, bytesRead } = await file.read(Buffer.alloc(128), 0, 128, 0);
    const header = buffer.subarray(0, bytesRead);
    const detected =
      (draftKind === "audio" || draftKind === "video"
        ? instagramAttachmentMime(draftKind, header)
        : undefined) ??
      mediaMime(header) ??
      (header.toString("ascii", 0, 5) === "%PDF-"
        ? "application/pdf"
        : header.toString("hex", 0, 4) === "1a45dfa3"
          ? "video/webm"
          : undefined);
    // The declared reply kind does not identify MP4 tracks. Use one player for both.
    const mime = detected === "audio/mp4" ? "video/mp4" : detected;
    if (!mime) throw new Error("Unsupported attachment type.");
    const extension =
      ({ "video/quicktime": "mov", "video/x-msvideo": "avi" } as Record<string, string>)[mime] ??
      mime.split("/")[1];
    return { version, size, mime, name: "attachment." + extension };
  } finally {
    await file.close();
  }
}

/** What an upload is for decides how large it may be. Every kind streams to disk in small chunks. */
export type VideoPurpose = "post" | "youtube" | "clip-source";
const VIDEO_LIMITS: Record<VideoPurpose, { bytes: number; problem: string }> = {
  post: {
    bytes: SOCIAL_BUFFERED_VIDEO_BYTES,
    problem: "Select an MP4/WebM video up to 64 MiB.",
  },
  youtube: {
    bytes: YOUTUBE_MAX_VIDEO_BYTES,
    problem: "MP4 or WebM videos for YouTube can be at most 256 GiB.",
  },
  "clip-source": {
    bytes: CLIP_SOURCE_LIMITS.bytes,
    problem: "Clips can be cut from an MP4 or WebM video of at most 4 GiB.",
  },
};
export const VIDEO_DISK_FULL = "The Host does not have enough free disk space for this video.";
/** Space an upload leaves free, so the Host's own database can still be written. */
const DISK_RESERVE_BYTES = 512 * 1024 * 1024;

/**
 * Every platform but YouTube reads the whole file into memory, so a larger one (a clip
 * source, or a video uploaded for YouTube) is refused when the post is saved, not when it is sent.
 * So is a WebM file for a platform that reads MP4 only.
 */
export async function assertPublishableVideos(
  directory: string,
  account: Pick<SocialAccount, "platform" | "connection">,
  media: readonly SocialMedia[],
): Promise<void> {
  if (account.platform === "youtube") return;
  for (const { uploadId, kind } of media) {
    if (!uploadId) continue;
    // A missing file has its own message when it is read.
    const path = join(directory, "media", uploadId);
    const file = await stat(path).catch(() => undefined);
    if (!file) continue;
    if (file.size > SOCIAL_BUFFERED_VIDEO_BYTES)
      throw new Error("This video is over 64 MiB. Only a YouTube account can publish it.");
    if (
      kind === "video" &&
      publicMediaAccount(account) &&
      mediaMime(await readStart(path)) !== "video/mp4"
    )
      throw new Error("Instagram and Threads accept uploaded videos in MP4 format only.");
  }
}

/** The first bytes of a file, enough to tell its format. */
export async function readStart(path: string): Promise<Uint8Array> {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(12), 0, 12, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

/** An upload with no accepted chunk for this long is deleted. */
const IDLE_EXPIRY_MS = 30 * 60_000;
/** Progress extends the idle window, never past this age counted from `begin`. */
const MAX_LIFETIME_MS = 4 * 60 * 60_000;
/** A large upload gets the time it needs at this floor rate (1 MiB/s) instead, so the
 * bound never contradicts the size `begin` accepted. */
const MIN_UPLOAD_BYTES_PER_MS = (1024 * 1024) / 1000;
const MAX_CHUNK_BYTES = 1024 * 1024;
/** Chunks a client may keep in flight, reported by `begin`; an older Host omits it, meaning one. */
const PIPELINE_WINDOW = 4;
/** A pipelined chunk waits this long for its predecessors before it fails. */
const CHUNK_WAIT_MS = 2 * 60_000;
type Upload = {
  actor: string;
  size: number;
  offset: number;
  expires: number;
  /** Absolute bound: refreshing `expires` can never outlive it. */
  deadline: number;
  busy: boolean;
  /** Chunk calls currently waiting for their turn or writing; they hold off cancel, finish and expiry. */
  inflight: number;
  /** A chunk is being written; the next offset waits until it commits. */
  writing: boolean;
  /** Counts failed chunk writes so waiting chunks stop instead of idling to the wait limit. */
  failures: number;
  /** Chunks that arrived ahead of the committed offset park here until their turn. */
  wake: Set<() => void>;
  /** SHA-256 of the committed chunks; chunks are sequential, so this is the file digest. */
  digest: Hash;
};
export type ManagedVideo = { mediaId: string; uploadClaimId: string; revision: number };
export type VideoFinish = {
  /** Instagram Direct attachments: their own custody path takes the bytes. */
  registerAttachment?: (uploadId: string, bytes: Uint8Array) => Promise<void>;
  /** Moves the staged file into media custody; on failure the staged file stays in place. */
  registerVideo?: (
    uploadId: string,
    staged: string,
    size: number,
    sha256: string,
  ) => Promise<ManagedVideo>;
};
/** Owner-selected bytes only. No arbitrary local paths or remote URLs are read. */
export class SocialVideoUploads {
  private pending = new Map<string, Upload>();
  constructor(
    private directory: string,
    private now = Date.now,
    private authorize: () => Promise<void> = async () => {},
  ) {}
  async call(
    actor: string,
    input: Record<string, unknown>,
    purpose: VideoPurpose = "post",
    { registerAttachment, registerVideo }: VideoFinish = {},
  ): Promise<{ uploadId: string; offset?: number; window?: number; managed?: ManagedVideo }> {
    await this.authorize();
    const staging = join(this.directory, "media", "incoming");
    for (const [id, state] of this.pending)
      if (state.expires <= this.now() && !state.busy && !state.inflight) {
        await this.authorize();
        this.pending.delete(id);
        await unlink(join(staging, id)).catch(() => {});
      }
    if (input.mode === "begin") {
      const size = Number(input.size);
      const limit = VIDEO_LIMITS[purpose];
      if (!Number.isSafeInteger(size) || size < 12 || size > limit.bytes)
        throw new Error(limit.problem);
      if (
        this.pending.size >= 8 ||
        [...this.pending.values()].filter((s) => s.actor === actor).length >= 2
      )
        throw new Error("Finish or cancel the existing video upload first.");
      const uploadId = randomUUID();
      const started = this.now();
      this.pending.set(uploadId, {
        actor,
        size,
        offset: 0,
        expires: started + IDLE_EXPIRY_MS,
        deadline: started + Math.max(MAX_LIFETIME_MS, Math.ceil(size / MIN_UPLOAD_BYTES_PER_MS)),
        busy: true,
        inflight: 0,
        writing: false,
        failures: 0,
        wake: new Set(),
        digest: createHash("sha256"),
      });
      try {
        await this.authorize();
        await mkdir(staging, { recursive: true, mode: 0o700 });
        const disk = await statfs(staging);
        if (size + DISK_RESERVE_BYTES > disk.bavail * disk.bsize) throw new Error(VIDEO_DISK_FULL);
        const existing = (await readdir(staging)).filter((id) => /^[a-f0-9-]{36}$/.test(id));
        let count = 0;
        for (const id of existing) {
          if (
            !this.pending.has(id) &&
            (await stat(join(staging, id))).mtimeMs + 30 * 60_000 <= this.now()
          ) {
            await this.authorize();
            await unlink(join(staging, id));
          } else count++;
        }
        if (count >= 8)
          throw new Error("Incomplete video uploads must expire before another upload.");
        await this.authorize();
        const handle = await open(join(staging, uploadId), "wx", 0o600);
        await handle.close();
        this.pending.get(uploadId)!.busy = false;
        return { uploadId, offset: 0, window: PIPELINE_WINDOW };
      } catch (error) {
        this.pending.delete(uploadId);
        throw error;
      }
    }
    const uploadId = String(input.uploadId ?? "");
    const state = this.pending.get(uploadId);
    if (!state || state.actor !== actor)
      throw new Error("Video upload is invalid, expired or busy.");
    // Read-only resume point: the offset the Host committed, which a lost reply may not have reached the client.
    if (input.mode === "status") return { uploadId, offset: state.offset };
    if (input.mode === "chunk") {
      // Chunks pipeline: several calls may be in flight, each committing in offset order.
      if (state.busy) throw new Error("Video upload is invalid, expired or busy.");
      state.inflight++;
      try {
        await this.chunk(state, join(staging, uploadId), input);
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (code !== "ENOSPC" && code !== "EDQUOT") throw error;
        // The partial file is what fills the disk, so it goes at once, not after the idle time.
        this.pending.delete(uploadId);
        await unlink(join(staging, uploadId)).catch(() => {});
        throw new Error(VIDEO_DISK_FULL, { cause: error });
      } finally {
        state.inflight--;
      }
      return { uploadId, offset: state.offset };
    }
    if (state.busy || state.inflight) throw new Error("Video upload is invalid, expired or busy.");
    state.busy = true;
    try {
      if (input.mode === "cancel") {
        await this.authorize();
        await unlink(join(staging, uploadId));
        this.pending.delete(uploadId);
      } else if (input.mode === "finish") {
        if (state.offset !== state.size) throw new Error("Video upload is incomplete.");
        if (registerAttachment) {
          const path = join(staging, uploadId);
          await registerAttachment(uploadId, await readFile(path));
          this.pending.delete(uploadId);
          await unlink(path).catch(() => {});
          return { uploadId, offset: state.offset };
        }
        const handle = await open(join(staging, uploadId), "r");
        const header = Buffer.alloc(12);
        try {
          await handle.read(header, 0, 12, 0);
        } finally {
          await handle.close();
        }
        if (
          header.toString("ascii", 4, 8) !== "ftyp" &&
          !header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
        )
          throw new Error("Upload an MP4/WebM video. File extension alone is insufficient.");
        await this.authorize();
        if (registerVideo) {
          // copy(): a failed registration leaves the digest usable for a retried finish.
          const managed = await registerVideo(
            uploadId,
            join(staging, uploadId),
            state.size,
            state.digest.copy().digest("hex"),
          );
          this.pending.delete(uploadId);
          return { uploadId, offset: state.offset, managed };
        }
        await rename(join(staging, uploadId), join(this.directory, "media", uploadId));
        this.pending.delete(uploadId);
      } else throw new Error("Unsupported video upload step.");
      return { uploadId, offset: state.offset };
    } finally {
      state.busy = false;
    }
  }
  private async chunk(state: Upload, path: string, input: Record<string, unknown>): Promise<void> {
    const base64 = typeof input.base64 === "string" ? input.base64 : "";
    if (base64.length > 1_400_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
      throw new Error("Invalid video chunk.");
    const bytes = Buffer.from(base64, "base64");
    const offset = input.offset;
    if (
      !bytes.length ||
      bytes.length > MAX_CHUNK_BYTES ||
      typeof offset !== "number" ||
      !Number.isSafeInteger(offset) ||
      offset < state.offset ||
      offset - state.offset >= PIPELINE_WINDOW * MAX_CHUNK_BYTES ||
      offset + bytes.length > state.size
    )
      throw new Error("Video chunks must be bounded and sequential.");
    // Park until every earlier byte is committed, so the file digest stays sequential.
    const failures = state.failures;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      this.wake(state);
    }, CHUNK_WAIT_MS);
    try {
      while (state.writing || state.offset !== offset) {
        if (state.offset > offset) throw new Error("Video chunks must be bounded and sequential.");
        if (timedOut || state.failures !== failures)
          throw new Error("Video chunk arrived without its predecessors.");
        await new Promise<void>((resolve) => state.wake.add(resolve));
      }
    } finally {
      clearTimeout(timer);
    }
    state.writing = true;
    try {
      const handle = await open(path, "r+");
      try {
        let written = 0;
        while (written < bytes.length) {
          await this.authorize();
          const result = await handle.write(
            bytes,
            written,
            bytes.length - written,
            offset + written,
          );
          if (!result.bytesWritten) throw new Error("Video chunk could not be written.");
          written += result.bytesWritten;
        }
      } finally {
        await handle.close();
      }
      state.digest.update(bytes);
      state.offset += bytes.length;
      state.expires = Math.min(this.now() + IDLE_EXPIRY_MS, state.deadline);
    } catch (error) {
      state.failures++;
      throw error;
    } finally {
      state.writing = false;
      this.wake(state);
    }
  }
  private wake(state: Upload): void {
    const waiting = [...state.wake];
    state.wake.clear();
    for (const resolve of waiting) resolve();
  }
}
