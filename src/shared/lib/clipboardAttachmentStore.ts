import { decodeBase64 } from "./base64";
import { withTimeout } from "./withTimeout";

type CopiedAttachment = { name: string; mimeType: string; data: string };
type StoredCopiedAttachment = CopiedAttachment & {
  savedAt?: number;
  hash?: string;
  size?: number;
};
export type ClipboardStoreLimits = {
  maxRecords?: number;
  maxTotalBytes?: number;
  maxAgeMs?: number;
  now?: number;
};

const STORE = "attachments";
const DEADLINE_MS = 5000;
const DEFAULT_MAX_RECORDS = 100;
const DEFAULT_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

async function contentHash(file: CopiedAttachment): Promise<string> {
  const input = `${file.name}\0${file.mimeType}\0${file.data}`;
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    );
  }
  // Fallback FNV-1a + length for non-secure contexts without crypto.subtle.
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv:${input.length}:${h >>> 0}`;
}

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

export async function saveCopiedAttachments(
  files: CopiedAttachment[],
  limits: ClipboardStoreLimits = {},
): Promise<string[]> {
  if (files.length === 0) return [];
  const maxRecords = limits.maxRecords ?? DEFAULT_MAX_RECORDS;
  const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const maxAgeMs = limits.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const now = limits.now ?? Date.now();
  const hashes = await Promise.all(files.map(contentHash));

  const save = async (): Promise<string[]> => {
    const db = await openClipboardStore();
    try {
      return await new Promise<string[]>((resolve, reject) => {
        const write = db.transaction(STORE, "readwrite");
        let resolvedIds: string[] = [];
        write.oncomplete = () => resolve(resolvedIds);
        write.onabort = () =>
          reject(write.error ?? new Error("Could not retain copied attachments."));
        write.onerror = () =>
          reject(write.error ?? new Error("Could not retain copied attachments."));
        const store = write.objectStore(STORE);
        const existing: { key: string; savedAt: number; hash?: string; size: number }[] = [];
        const byHash = new Map<string, string>();
        const cursorReq = store.openCursor();
        cursorReq.onerror = () =>
          reject(cursorReq.error ?? new Error("Could not inspect copied attachments."));
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const key = String(cursor.key);
            const value = cursor.value as StoredCopiedAttachment | undefined;
            const size = value?.size ?? value?.data?.length ?? 0;
            const savedAt = typeof value?.savedAt === "number" ? value.savedAt : 0;
            existing.push({ key, savedAt, hash: value?.hash, size });
            if (value?.hash && !byHash.has(value.hash)) byHash.set(value.hash, key);
            cursor.continue();
            return;
          }

          const protectedKeys = new Set<string>();
          const ids = files.map((file, index) => {
            const hash = hashes[index];
            const size = file.data.length;
            const reused = byHash.get(hash);
            const id = reused ?? "bycoda-" + crypto.randomUUID();
            byHash.set(hash, id);
            protectedKeys.add(id);
            const record: StoredCopiedAttachment = { ...file, savedAt: now, hash, size };
            store.put(record, id);
            const entry = existing.find((item) => item.key === id);
            if (entry) {
              entry.savedAt = now;
              entry.size = size;
              entry.hash = hash;
            } else {
              existing.push({ key: id, savedAt: now, hash, size });
            }
            return id;
          });
          resolvedIds = ids;

          // Evict expired entries first, then oldest-first until within record and byte caps.
          let totalRecords = existing.length;
          let totalBytes = existing.reduce((sum, item) => sum + item.size, 0);
          const evictable = existing
            .filter((item) => !protectedKeys.has(item.key))
            .sort((a, b) => a.savedAt - b.savedAt);
          for (const item of evictable) {
            const expired = now - item.savedAt > maxAgeMs;
            if (!expired && totalRecords <= maxRecords && totalBytes <= maxTotalBytes) break;
            store.delete(item.key);
            totalRecords--;
            totalBytes -= item.size;
          }
        };
      });
    } finally {
      db.close();
    }
  };
  return await withTimeout(save(), DEADLINE_MS, "Retain copied attachments");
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
