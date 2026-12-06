import { afterEach, expect, it, vi } from "vitest";
import { readCopiedAttachment, saveCopiedAttachments } from "./clipboardAttachmentStore";

type FakeRequest = {
  result?: unknown;
  error: unknown;
  transaction?: unknown;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onupgradeneeded?: (() => void) | null;
};

/** Minimal IndexedDB: named stores, versioned upgrades and transaction completion. */
function installFakeIndexedDB(initial: {
  version: number;
  stores: Record<string, [string, unknown][]>;
}) {
  const state = {
    version: initial.version,
    stores: new Map(
      Object.entries(initial.stores).map(([name, rows]) => [name, new Map(rows)] as const),
    ),
  };
  const cursorStores: string[] = [];

  function makeTx() {
    let pending = 0;
    let done = false;
    const tx = {
      oncomplete: null as (() => void) | null,
      onabort: null as (() => void) | null,
      onerror: null as (() => void) | null,
      error: null as unknown,
      objectStore: (name: string) => storeApi(name),
      settle: () =>
        queueMicrotask(() => {
          if (pending !== 0 || done) return;
          done = true;
          tx.oncomplete?.();
        }),
    };
    const newRequest = (): FakeRequest => ({ error: null, onsuccess: null, onerror: null });
    function storeApi(name: string) {
      const rows = () => {
        const rowsOf = state.stores.get(name);
        if (!rowsOf) throw new Error(`No object store ${name}`);
        return rowsOf;
      };
      return {
        get: (key: string) => {
          pending++;
          const req = newRequest();
          queueMicrotask(() => {
            req.result = rows().get(key);
            req.onsuccess?.();
            pending--;
            tx.settle();
          });
          return req;
        },
        put: (value: unknown, key: string) => {
          rows().set(key, structuredClone(value));
        },
        delete: (key: string) => {
          rows().delete(key);
        },
        openCursor: () => {
          cursorStores.push(name);
          pending++;
          const list = [...rows().entries()];
          let index = 0;
          const req = newRequest();
          const step = () =>
            queueMicrotask(() => {
              if (index < list.length) {
                let continued = false;
                const [key, value] = list[index++];
                req.result = {
                  key,
                  value,
                  continue: () => {
                    continued = true;
                    step();
                  },
                };
                req.onsuccess?.();
                if (continued) return;
              } else {
                req.result = null;
                req.onsuccess?.();
              }
              pending--;
              tx.settle();
            });
          step();
          return req;
        },
      };
    }
    return tx;
  }

  let upgradeTx: ReturnType<typeof makeTx> | undefined;
  const fakeDb = {
    objectStoreNames: { contains: (name: string) => state.stores.has(name) },
    createObjectStore: (name: string) => {
      state.stores.set(name, new Map());
      return upgradeTx!.objectStore(name);
    },
    close: () => {},
    transaction: () => makeTx(),
  };
  vi.stubGlobal("indexedDB", {
    open: (_name: string, version: number) => {
      const req: FakeRequest = {
        result: fakeDb,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        if (version <= state.version) {
          req.onsuccess?.();
          return;
        }
        const tx = makeTx();
        upgradeTx = tx;
        req.transaction = tx;
        tx.oncomplete = () => {
          state.version = version;
          req.transaction = null;
          upgradeTx = undefined;
          req.onsuccess?.();
        };
        req.onupgradeneeded?.();
        tx.settle();
      });
      return req;
    },
  });
  return { state, cursorStores };
}

async function contentHash(file: { name: string; mimeType: string; data: string }) {
  const input = new TextEncoder().encode(`${file.name}\0${file.mimeType}\0${file.data}`);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("deduplicates identical attachments and evicts oldest records past count and byte caps", async () => {
  const { state } = installFakeIndexedDB({ version: 0, stores: {} });
  const entries = () => state.stores.get("attachments")!;
  const a = { name: "a.txt", mimeType: "text/plain", data: btoa("alpha") };
  const b = { name: "b.txt", mimeType: "text/plain", data: btoa("bravo") };
  const c = { name: "c.txt", mimeType: "text/plain", data: btoa("charlie") };

  const [id1] = await saveCopiedAttachments([a], { maxRecords: 2, now: 100 });
  const [id1Again] = await saveCopiedAttachments([a], { maxRecords: 2, now: 200 });
  expect(id1Again).toBe(id1);
  expect(entries().size).toBe(1);

  const [id2] = await saveCopiedAttachments([b], { maxRecords: 2, now: 300 });
  expect(entries().size).toBe(2);

  // Saving c exceeds maxRecords=2, so oldest (a, savedAt=200) is evicted while b and c remain.
  const [id3] = await saveCopiedAttachments([c], { maxRecords: 2, now: 400 });
  expect(entries().size).toBe(2);
  expect(state.stores.get("meta")!.size).toBe(2);
  expect(await readCopiedAttachment(id1)).toBeUndefined();
  expect((await readCopiedAttachment(id2))?.name).toBe("b.txt");
  expect((await readCopiedAttachment(id3))?.name).toBe("c.txt");
});

it("saves by reading only eviction metadata, never the stored payloads", async () => {
  const { state, cursorStores } = installFakeIndexedDB({ version: 0, stores: {} });
  const a = { name: "a.txt", mimeType: "text/plain", data: btoa("alpha") };
  const b = { name: "b.txt", mimeType: "text/plain", data: btoa("bravo") };
  const [id1] = await saveCopiedAttachments([a], { now: 100 });
  cursorStores.length = 0;

  await saveCopiedAttachments([b], { now: 200 });

  expect(cursorStores).toEqual(["meta"]);
  expect(state.stores.get("meta")!.get(id1)).toEqual({
    savedAt: 100,
    hash: await contentHash(a),
    size: a.data.length,
  });
});

it("backfills metadata from version 1 payloads once and keeps deduplicating and evicting them", async () => {
  const old = { name: "old.txt", mimeType: "text/plain", data: btoa("old") };
  const kept = { name: "kept.txt", mimeType: "text/plain", data: btoa("kept") };
  const legacyOld = "bycoda-11111111-1111-4111-8111-111111111111";
  const legacyBare = "bycoda-22222222-2222-4222-8222-222222222222";
  const { state, cursorStores } = installFakeIndexedDB({
    version: 1,
    stores: {
      attachments: [
        [legacyOld, { ...old, savedAt: 100, hash: await contentHash(old), size: old.data.length }],
        // Records from before hashing carry no metadata at all.
        [legacyBare, { ...kept }],
      ],
    },
  });

  const [reused] = await saveCopiedAttachments([old], { maxRecords: 1, now: 500 });

  expect(state.version).toBe(2);
  expect(reused).toBe(legacyOld);
  // The legacy record without metadata counts as oldest (savedAt 0) and is evicted.
  expect(state.stores.get("attachments")!.has(legacyBare)).toBe(false);
  expect(state.stores.get("meta")!.has(legacyBare)).toBe(false);
  expect(state.stores.get("meta")!.get(legacyOld)).toMatchObject({ savedAt: 500 });
  expect((await readCopiedAttachment(legacyOld))?.name).toBe("old.txt");

  cursorStores.length = 0;
  await saveCopiedAttachments([kept], { now: 600 });
  expect(cursorStores).toEqual(["meta"]);
});
