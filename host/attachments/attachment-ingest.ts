import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, lstat, mkdir, rename, stat, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Attachment } from "../../src/features/sessions/model/session";
import { HOST_ATTACHMENT_ID as UUID } from "../../src/shared/model/hostAttachmentId";
import type { HostStore } from "../store";
import { MAX_REMOTE_ATTACHMENT_BYTES } from "./attachments";

/**
 * Copies files a session recorded only by local path (pasted images and screenshots the desktop
 * wrote to a temp folder, picked files) into the Host store under their own UUID. Reads try the
 * store copy first (`readAttachmentChunk`), so the attachment stays readable from every client
 * after the original is cleaned up; the recorded path stays as the fallback. Store files outside
 * the ownership ledger are never collection candidates, and the session row keeps naming the ID.
 * Best effort: a missing, changed or oversized source is left as it is. Returns the copied IDs.
 */
export async function ingestRecordedAttachments(
  store: HostStore,
  blocks: readonly { attachments?: readonly Pick<Attachment, "id" | "size" | "path">[] }[],
): Promise<string[]> {
  const storeDir = resolve(store.attachmentDir);
  const copied: string[] = [];
  for (const block of blocks)
    for (const file of block.attachments ?? []) {
      const source = file.path;
      if (
        !UUID.test(file.id) ||
        file.id !== file.id.toLowerCase() ||
        !source ||
        source.includes("\0") ||
        !isAbsolute(source) ||
        dirname(resolve(source)) === storeDir ||
        !Number.isSafeInteger(file.size) ||
        file.size < 0 ||
        file.size > MAX_REMOTE_ATTACHMENT_BYTES ||
        copied.includes(file.id)
      )
        continue;
      const target = join(storeDir, file.id);
      if (await lstat(target).catch(() => undefined)) continue;
      const info = await stat(source).catch(() => undefined);
      if (!info?.isFile() || info.size !== file.size) continue;
      // Copy beside the target and rename it in: a partial file never takes the UUID name, which
      // reads would serve before the recorded path. Collection and reads ignore other names.
      const partial = `${target}.ingest-${randomBytes(6).toString("hex")}`;
      try {
        await mkdir(storeDir, { recursive: true, mode: 0o700 });
        await copyFile(source, partial, constants.COPYFILE_EXCL);
        await chmod(partial, 0o600);
        if ((await stat(partial)).size !== file.size) continue;
        if (await lstat(target).catch(() => undefined)) continue;
        await rename(partial, target);
        copied.push(file.id);
      } catch {
        // The recorded path remains the fallback; a later import or read finds the same state.
      } finally {
        await unlink(partial).catch(() => undefined);
      }
    }
  return copied;
}
