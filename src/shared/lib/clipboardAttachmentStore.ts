import { decodeBase64 } from "./base64";
import { withTimeout } from "./withTimeout";

type CopiedAttachment = { name: string; mimeType: string; data: string };
const STORE = "attachments";
const DEADLINE_MS = 5000;

/** References address records created by Copy in this browser profile. */
export function copiedAttachmentId(token: string): string | undefined {
  return /; ref=(bycoda-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\]$/.exec(
    token,
  )?.[1];
}

function openClipboardStore(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("bycoda-copied-attachments", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveCopiedAttachments(files: CopiedAttachment[]): Promise<string[]> {
  const ids = files.map(() => "bycoda-" + crypto.randomUUID());
  const save = async () => {
    const db = await openClipboardStore();
    try {
      await new Promise<void>((resolve, reject) => {
        const write = db.transaction(STORE, "readwrite");
        write.oncomplete = () => resolve();
        write.onabort = () =>
          reject(write.error ?? new Error("Could not retain copied attachments."));
        const store = write.objectStore(STORE);
        files.forEach((file, index) => store.add(file, ids[index]));
      });
    } finally {
      db.close();
    }
  };
  await withTimeout(save(), DEADLINE_MS, "Retain copied attachments");
  return ids;
}

export async function readCopiedAttachment(id: string): Promise<File | undefined> {
  if (typeof indexedDB === "undefined") return;
  const read = async () => {
    const db = await openClipboardStore();
    try {
      const file = await new Promise<CopiedAttachment | undefined>((resolve, reject) => {
        const request = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return file && new File([decodeBase64(file.data)], file.name, { type: file.mimeType });
    } finally {
      db.close();
    }
  };
  return withTimeout(read(), DEADLINE_MS, "Read copied attachment");
}
