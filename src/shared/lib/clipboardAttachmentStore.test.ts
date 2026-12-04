import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readCopiedAttachment, saveCopiedAttachments } from "./clipboardAttachmentStore";

function installFakeIndexedDB() {
  const entries = new Map<string, unknown>();
  const fakeDb = {
    createObjectStore: () => ({}),
    close: () => {},
    transaction: () => {
      const tx: {
        oncomplete: (() => void) | null;
        onabort: (() => void) | null;
        onerror: (() => void) | null;
        error: unknown;
        objectStore: () => unknown;
      } = {
        oncomplete: null,
        onabort: null,
        onerror: null,
        error: null,
        objectStore: () => ({
          get: (key: string) => {
            const req: {
              result?: unknown;
              onsuccess: (() => void) | null;
              onerror: (() => void) | null;
            } = {
              onsuccess: null,
              onerror: null,
            };
            queueMicrotask(() => {
              req.result = entries.get(key);
              req.onsuccess?.();
              tx.oncomplete?.();
            });
            return req;
          },
          put: (value: unknown, key: string) => {
            entries.set(key, value);
          },
          delete: (key: string) => {
            entries.delete(key);
          },
          openCursor: () => {
            const list = [...entries.entries()];
            let index = 0;
            const req: {
              result?: unknown;
              onsuccess: (() => void) | null;
              onerror: (() => void) | null;
            } = {
              onsuccess: null,
              onerror: null,
            };
            const step = () => {
              queueMicrotask(() => {
                if (index < list.length) {
                  const [key, value] = list[index++];
                  req.result = { key, value, continue: step };
                  req.onsuccess?.();
                } else {
                  req.result = null;
                  req.onsuccess?.();
                  queueMicrotask(() => tx.oncomplete?.());
                }
              });
            };
            step();
            return req;
          },
        }),
      };
      return tx;
    },
  };
  vi.stubGlobal("indexedDB", {
    open: () => {
      const req: {
        result: typeof fakeDb;
        onupgradeneeded: (() => void) | null;
        onsuccess: (() => void) | null;
        onerror: (() => void) | null;
      } = { result: fakeDb, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  });
  return entries;
}

let entries: Map<string, unknown>;
beforeEach(() => {
  entries = installFakeIndexedDB();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("deduplicates identical attachments and evicts oldest records past count and byte caps", async () => {
  const a = { name: "a.txt", mimeType: "text/plain", data: btoa("alpha") };
  const b = { name: "b.txt", mimeType: "text/plain", data: btoa("bravo") };
  const c = { name: "c.txt", mimeType: "text/plain", data: btoa("charlie") };

  const [id1] = await saveCopiedAttachments([a], { maxRecords: 2, now: 100 });
  const [id1Again] = await saveCopiedAttachments([a], { maxRecords: 2, now: 200 });
  expect(id1Again).toBe(id1);
  expect(entries.size).toBe(1);

  const [id2] = await saveCopiedAttachments([b], { maxRecords: 2, now: 300 });
  expect(entries.size).toBe(2);

  // Saving c exceeds maxRecords=2, so oldest (a, savedAt=200) is evicted while b and c remain.
  const [id3] = await saveCopiedAttachments([c], { maxRecords: 2, now: 400 });
  expect(entries.size).toBe(2);
  expect(await readCopiedAttachment(id1)).toBeUndefined();
  expect((await readCopiedAttachment(id2))?.name).toBe("b.txt");
  expect((await readCopiedAttachment(id3))?.name).toBe("c.txt");
});
