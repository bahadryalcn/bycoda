import { invoke } from "@tauri-apps/api/core";
import {
  downloadRemoteChunks,
  isTransientFinishError,
  retryTransient,
  type RemoteChunk,
} from "./remoteFileCopy";
import { openPathWithDefaultApp } from "../fs";

export type AttachmentInfo = { size: number; mime: string; version: string; name: string };
const types = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpeg"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["application/pdf", "pdf"],
  ["audio/wav", "wav"],
  ["audio/mp4", "mp4"],
  ["audio/aac", "aac"],
  ["video/quicktime", "mov"],
  ["video/x-msvideo", "avi"],
  ["video/ogg", "ogv"],
]);

/** Open only a completed, typed local copy. Never pass a remote path or file name to the OS. */
export async function openAttachmentCopy(
  info: AttachmentInfo,
  read: (offset: number) => Promise<RemoteChunk>,
  signal: AbortSignal,
) {
  const ext = types.get(info.mime);
  if (!ext || !Number.isSafeInteger(info.size) || info.size <= 0)
    throw new Error("Unsupported file.");
  signal.throwIfAborted();
  const id = await invoke<string>("begin_remote_file_copy", {
    name: "attachment." + ext,
    size: info.size,
    key: crypto.randomUUID(),
  });
  try {
    await downloadRemoteChunks({
      size: info.size,
      read,
      signal,
      isTransient: () => false,
      append: (offset, data) => invoke<void>("append_remote_file_copy", { id, offset, data }),
    });
    signal.throwIfAborted();
    const path = await retryTransient(() => invoke<string>("finish_remote_file_copy", { id }), {
      signal,
      isTransient: isTransientFinishError,
    });
    signal.throwIfAborted();
    await openPathWithDefaultApp(path);
  } catch (error) {
    await invoke("cancel_remote_file_copy", { id }).catch(() => undefined);
    throw error;
  }
}
