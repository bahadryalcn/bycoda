import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { SocialMedia } from "../../../src/features/social/model/social";
import type { HostStore } from "../../store";
import { SocialMediaCustody } from "../media-custody";

export type ClipMediaStore = { store: HostStore; directory: string };

/** The file of an uploaded video the owner still has. Inbox attachments are not owner uploads. */
export async function ownedVideo(
  { store, directory }: ClipMediaStore,
  media: SocialMedia,
): Promise<{ path: string; bytes: number }> {
  const unavailable = "This video is no longer available on this Host. Upload it again.";
  if (media.kind !== "video" || !media.uploadId || !/^[a-f0-9-]{36}$/.test(media.uploadId))
    throw new Error("Choose a video that was uploaded to this Host.");
  const row = await store.db
    .prepare("SELECT account_id,state FROM social_media_files WHERE id=?")
    .get(media.uploadId);
  if (!row || row.state !== "active" || !String(row.account_id).startsWith("owner:"))
    throw new Error(unavailable);
  const path = join(directory, "media", media.uploadId);
  const file = await stat(path).catch(() => undefined);
  if (!file?.isFile()) throw new Error(unavailable);
  return { path, bytes: file.size };
}

/** Copies in blocks and stops at `maximum`, so a file that grows cannot fill the disk. */
export async function copyBounded(
  source: string,
  target: string,
  maximum: number,
  signal?: AbortSignal,
): Promise<void> {
  let size = 0;
  await pipeline(
    createReadStream(source),
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        callback(size > maximum ? new Error("The file is too large.") : null, chunk);
      },
    }),
    createWriteStream(target, { flags: "wx", mode: 0o600 }),
    { signal },
  );
}

/** What the first bytes say a file is; its name proves nothing. */
export async function mediaType(
  path: string,
): Promise<"jpeg" | "png" | "webp" | "video" | undefined> {
  const file = await open(path, "r");
  try {
    const head = Buffer.alloc(12);
    await file.read(head, 0, 12, 0);
    if (head[0] === 0xff && head[1] === 0xd8) return "jpeg";
    if (head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png";
    if (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP")
      return "webp";
    if (
      head.toString("latin1", 4, 8) === "ftyp" ||
      head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
    )
      return "video";
    return undefined;
  } finally {
    await file.close();
  }
}

/** Moves a finished file into media custody as an upload of this owner. */
export async function registerOwnedFile(
  { store, directory }: ClipMediaStore,
  actorId: string,
  path: string,
): Promise<string> {
  const digest = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    digest.update(chunk as Buffer);
    size += (chunk as Buffer).length;
  }
  const id = randomUUID();
  await new SocialMediaCustody(store, directory).registerStagedUpload(
    { accountId: `owner:${actorId}` },
    id,
    path,
    size,
    digest.digest("hex"),
  );
  return id;
}
