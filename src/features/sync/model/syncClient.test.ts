import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CYCLE_INTERVAL_MS,
  MAX_PARALLEL_SYNCS,
  MIN_CYCLE_SPACING_MS,
  SYNC_BACKOFF_BASE_MS,
  SYNC_BACKOFF_MAX_MS,
  SYNC_CYCLE_DEADLINE_MS,
  SYNC_STOP_DRAIN_MS,
  SYNC_UNSUPPORTED_MESSAGE,
  boundedDrain,
  getSyncStatus,
  recordSyncStatus,
  runSyncCycle,
  startSyncLoop,
  subscribeSyncMerged,
  subscribeSyncStatus,
  syncBackoffMs,
  syncNow,
} from "./syncClient";
import { loadPeerState, peerRev, queueLocalChange } from "./syncPeerState";
import { loadProjectGroups, saveProjectGroups } from "../../projects/model/projectGroups";
import type { SyncRecord } from "./syncProtocol";

const { mockLocalStorage } = vi.hoisted(() => {
  const mockLocalStorage = () => {
    const data = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
        removeItem: (key: string) => void data.delete(key),
      },
      configurable: true,
    });
  };
  // Privacy storage is read when its module loads. Unreadable, it holds back every group.
  mockLocalStorage();
  return { mockLocalStorage };
});

const MACHINE = "host-1";

describe("runSyncCycle", () => {
  beforeEach(mockLocalStorage);
  it.each([70_000, 1_100_000])(
    "quarantines an invalid %i-byte local group so valid pushes and pulls keep running without throwing",
    async (size) => {
      let revision = 3;
      const records: SyncRecord[] = [
        { table: "group", id: "large", rev: 1, value: { id: "large", name: "Original" } },
        { table: "group", id: "edited", rev: 2, value: { id: "edited", name: "Before" } },
        { table: "group", id: "deleted", rev: 3, value: { id: "deleted", name: "Delete me" } },
      ];
      const pushedIds: string[] = [];
      const request = vi.fn(async (method: string, params: any) => {
        if (method === "sync.pull")
          return {
            rev: revision,
            records: records.filter((record) => record.rev > params.sinceRev),
          };
        const applied = [];
        const invalid = [];
        for (const op of params.ops) {
          pushedIds.push(op.id);
          if (op.id === "large" && op.value?.name.length > 64 * 1024)
            invalid.push({ table: op.table, id: op.id, error: "too large" });
          else applied.push({ table: op.table, id: op.id, rev: ++revision });
        }
        return { rev: revision, applied, invalid, rejected: [] };
      });
      await runSyncCycle(MACHINE, request);
      const name = "x".repeat(size);
      saveProjectGroups([
        ...loadProjectGroups().map((group) => (group.id === "large" ? { ...group, name } : group)),
        { id: "valid-local", name: "Still syncs", collapsed: false },
      ]);
      const log = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        for (const cycle of [1, 2]) {
          records.push({
            table: "group",
            id: "edited",
            rev: ++revision,
            value: { id: "edited", name: `Remote ${cycle}` },
          });
          records.push({
            table: "group",
            id: "large",
            rev: ++revision,
            value: { id: "large", name: "Must not overwrite pending" },
          });
          if (cycle === 1)
            records.push({ table: "group", id: "deleted", rev: ++revision, value: null });
          request.mockClear();
          pushedIds.length = 0;
          await runSyncCycle(MACHINE, request);
          expect(request.mock.calls.filter(([method]) => method === "sync.pull")).toHaveLength(1);
          // Valid local edit pushed in cycle 1; quarantined op is not re-sent in cycle 2.
          if (cycle === 1) expect(pushedIds).toContain("valid-local");
          else expect(pushedIds).not.toContain("large");
          const groups = loadProjectGroups();
          expect(groups.find((group) => group.id === "edited")?.name).toBe(`Remote ${cycle}`);
          expect(groups.some((group) => group.id === "deleted")).toBe(false);
          expect(groups.find((group) => group.id === "large")?.name).toBe(name);
          expect(
            loadPeerState(MACHINE).outbox.find((op) => op.id === "large")?.value,
          ).toMatchObject({ name });
          expect(getSyncStatus(MACHINE).state).toBe("ok");
          expect(getSyncStatus(MACHINE).pendingOps).toBe(1);
        }

        // Fixing the oversized group clears quarantine and syncs it on the next cycle.
        saveProjectGroups(
          loadProjectGroups().map((group) =>
            group.id === "large" ? { ...group, name: "Fixed" } : group,
          ),
        );
        pushedIds.length = 0;
        await runSyncCycle(MACHINE, request);
        expect(pushedIds).toContain("large");
        expect(getSyncStatus(MACHINE).pendingOps).toBe(0);
      } finally {
        log.mockRestore();
      }
    },
  );
  it("keeps host group order when its referenced groups arrive on later pages", async () => {
    let revision = 3;
    const request = async (method: string, params: any) => {
      if (method === "sync.push")
        return {
          rev: revision,
          rejected: [],
          applied: params.ops.map((op: any) => ({
            table: op.table,
            id: op.id,
            rev: ++revision,
          })),
        };
      if (params.sinceRev === 0)
        return {
          rev: 2,
          more: true,
          untilRev: 3,
          records: [
            {
              table: "groupOrder",
              id: "groups",
              rev: 1,
              value: { order: ["b", "a"] },
            },
            { table: "group", id: "a", rev: 2, value: { id: "a", name: "A" } },
          ],
        };
      if (params.sinceRev === 2)
        return {
          rev: 3,
          more: false,
          untilRev: 3,
          records: [{ table: "group", id: "b", rev: 3, value: { id: "b", name: "B" } }],
        };
      return { rev: revision, records: [] };
    };
    await runSyncCycle(MACHINE, request);
    expect(loadProjectGroups().map((group) => group.id)).toEqual(["b", "a"]);
  });

  it("stops paging with a visible error when the checkpoint cannot be saved", async () => {
    const write = localStorage.setItem;
    const storage = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.startsWith("bycoda.sync.peer")) throw new Error("quota");
      write.call(localStorage, key, value);
    });
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    const request = vi.fn(async (_method: string, params: any) => ({
      rev: Math.min(params.sinceRev + 1, 2),
      more: params.sinceRev === 0,
      untilRev: 2,
      records: [],
    }));
    try {
      await expect(runSyncCycle(MACHINE, request)).rejects.toThrow("progress could not be saved");
      expect(request.mock.calls.some(([method]) => method === "sync.push")).toBe(false);
      expect(peerRev(MACHINE)).toBe(0);
      expect(getSyncStatus(MACHINE).state).toBe("error");
    } finally {
      storage.mockRestore();
      log.mockRestore();
    }
  });

  it("migrates a peer checkpoint and pending edits when localStorage is full", async () => {
    const legacyKey = `bycoda.sync.peer.v2:${MACHINE}`;
    localStorage.setItem(
      legacyKey,
      JSON.stringify({
        rev: 7,
        pulled: true,
        recordValues: {
          "railLayout:rail": '{"order":[],"pinned":[]}',
          "groupOrder:groups": '{"order":[]}',
        },
        outbox: [{ table: "group", id: "queued", baseRev: 2, value: null }],
      }),
    );
    let saved: unknown;
    let failCommit = true;
    const database = {
      transaction: () => {
        const transaction = {
          oncomplete: () => {},
          onabort: () => {},
          error: new DOMException("Write failed", "QuotaExceededError"),
          objectStore: () => ({
            get: () => {
              const request = { result: structuredClone(saved), onsuccess: () => {} };
              queueMicrotask(() => {
                request.onsuccess();
                transaction.oncomplete();
              });
              return request;
            },
            put: (value: unknown, key: string) => {
              queueMicrotask(() => {
                if (failCommit) transaction.onabort();
                else {
                  saved = structuredClone(value);
                  transaction.oncomplete();
                }
              });
              return { result: key };
            },
          }),
        };
        return transaction;
      },
    };
    vi.stubGlobal("indexedDB", {
      open: () => {
        const request = { result: database, onsuccess: () => {} };
        queueMicrotask(() => request.onsuccess());
        return request;
      },
    });
    const write = localStorage.setItem;
    // Group details still need their own small entries; only the checkpoint does not fit.
    const storage = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
      if (key.startsWith("bycoda.sync.peer")) throw new DOMException("Full", "QuotaExceededError");
      write.call(localStorage, key, value);
    });
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    let revision = 8;
    const request = vi.fn(async (method: string) =>
      method === "sync.push"
        ? { rev: 8, applied: [{ table: "group", id: "queued", rev: 8 }], rejected: [] }
        : { rev: revision, records: [] },
    );
    try {
      await expect(runSyncCycle(MACHINE, request)).rejects.toThrow("could not be saved");
      expect(localStorage.getItem(legacyKey)).not.toBeNull();
      expect(request).not.toHaveBeenCalled();
      failCommit = false;
      await runSyncCycle(MACHINE, request);
      expect(localStorage.getItem(legacyKey)).toBeNull();
      expect(request).toHaveBeenCalledWith(
        "sync.push",
        expect.objectContaining({
          ops: [{ table: "group", id: "queued", baseRev: 2, value: null }],
        }),
      );
      expect(request).toHaveBeenCalledWith("sync.pull", expect.objectContaining({ sinceRev: 7 }));
      request.mockClear();
      await runSyncCycle(MACHINE, request);
      expect(request).toHaveBeenCalledTimes(1);
      expect(request).toHaveBeenCalledWith("sync.pull", expect.objectContaining({ sinceRev: 8 }));
      revision = 9;
      failCommit = true;
      await expect(runSyncCycle(MACHINE, request)).rejects.toThrow("could not be saved");
      failCommit = false;
      request.mockClear();
      await runSyncCycle(MACHINE, request);
      expect(request).toHaveBeenCalledExactlyOnceWith(
        "sync.pull",
        expect.objectContaining({ sinceRev: 8 }),
      );
    } finally {
      (database as { onclose?: () => void }).onclose?.();
      vi.unstubAllGlobals();
      storage.mockRestore();
      log.mockRestore();
    }
  });
  it("splits a large UTF-8 outbox into bounded requests without dropping its records", async () => {
    for (let i = 0; i < 100; i++)
      queueLocalChange(MACHINE, "group", `batch${i}`, {
        id: `batch${i}`,
        name: "漢".repeat(20_000),
      });
    let revision = 0;
    const received = new Set<string>();
    const request = vi.fn(async (method: string, params: any) => {
      if (method === "sync.push") {
        expect(new TextEncoder().encode(JSON.stringify(params)).byteLength).toBeLessThan(
          1024 * 1024,
        );
        for (const op of params.ops) received.add(op.id);
        return {
          rev: revision,
          rejected: [],
          applied: params.ops.map((op: any) => ({
            table: op.table,
            id: op.id,
            rev: ++revision,
          })),
        };
      }
      return { rev: revision, records: [] };
    });
    await runSyncCycle(MACHINE, request);
    expect([...received].filter((id) => id.startsWith("batch"))).toHaveLength(100);
    expect(request.mock.calls.filter(([method]) => method === "sync.push").length).toBeGreaterThan(
      1,
    );
    expect(getSyncStatus(MACHINE).pendingOps).toBe(0);
  });
  it("finishes all pull pages before marking the initial pull complete and resumes a failed page", async () => {
    let failed = true;
    const request = vi.fn(async (method: string, params: any) => {
      if (method === "sync.push") return { rev: 2, applied: [], rejected: [] };
      if (params.sinceRev === 0)
        return {
          environmentId: "db-1",
          rev: 1,
          more: true,
          untilRev: 2,
          records: [
            {
              table: "group",
              id: "page-one",
              rev: 1,
              value: { id: "page-one", name: "First" },
            },
          ],
        };
      if (failed) throw new Error("page disconnected");
      if (params.sinceRev === 2) return { environmentId: "db-1", rev: 2, records: [] };
      return {
        environmentId: "db-1",
        rev: 2,
        more: false,
        untilRev: 2,
        records: [
          {
            table: "group",
            id: "page-two",
            rev: 2,
            value: { id: "page-two", name: "Second" },
          },
        ],
      };
    });
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(runSyncCycle(MACHINE, request)).rejects.toThrow("page disconnected");
      expect(loadPeerState(MACHINE).pulled).toBe(false);
      // Nothing shows yet: a later page may hide or lock this group.
      expect(loadProjectGroups()).toEqual([]);
      expect(request.mock.calls.some(([method]) => method === "sync.push")).toBe(false);
      failed = false;
      request.mockClear();
      await runSyncCycle(MACHINE, request);
      expect(request.mock.calls[0]).toMatchObject(["sync.pull", { sinceRev: 1 }]);
      expect(peerRev(MACHINE)).toBe(2);
      expect(loadProjectGroups().map((group) => group.name)).toEqual(
        expect.arrayContaining(["First", "Second"]),
      );
    } finally {
      log.mockRestore();
    }
  });

  it("quarantines rejected oversized changes without failing the cycle or blocking later cycles", async () => {
    queueLocalChange(MACHINE, "group", "large", {
      id: "large",
      name: "😀".repeat(20_000),
    });
    const request = vi.fn(async (method: string, params: any) =>
      method === "sync.push"
        ? {
            rev: 0,
            applied: params.ops
              .filter((op: any) => op.id !== "large")
              .map((op: any) => ({ table: op.table, id: op.id, rev: 1 })),
            rejected: [],
            invalid: [{ table: "group", id: "large", error: "too large" }],
          }
        : { rev: 0, records: [] },
    );
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await runSyncCycle(MACHINE, request);
      expect(getSyncStatus(MACHINE).state).toBe("ok");
      expect(getSyncStatus(MACHINE).pendingOps).toBe(1);

      // Next cycle does not re-send the unchanged quarantined op.
      request.mockClear();
      await runSyncCycle(MACHINE, request);
      expect(request.mock.calls.some(([method]) => method === "sync.push")).toBe(false);
      expect(getSyncStatus(MACHINE).state).toBe("ok");
    } finally {
      log.mockRestore();
    }
  });

  it("pushes the outbox, then pulls and applies what the host returns", async () => {
    saveProjectGroups([{ id: "g1", name: "Mine", collapsed: false }]);
    queueLocalChange(MACHINE, "group", "g1", {
      id: "g1",
      name: "Mine",
      collapsed: false,
    });
    const request = vi.fn(async (method: string, params: any) => {
      if (method === "sync.push") {
        expect(params.ops).toEqual(
          expect.arrayContaining([
            {
              table: "group",
              id: "g1",
              baseRev: 0,
              value: { id: "g1", name: "Mine" },
            },
          ]),
        );
        return {
          rev: 5,
          applied: [{ table: "group", id: "g1", rev: 5 }],
          rejected: [],
        };
      }
      if (method === "sync.pull") {
        if (params.sinceRev !== 0) return { rev: 6, records: [] };
        return {
          rev: 6,
          records: [
            {
              table: "group",
              id: "g2",
              rev: 6,
              value: { id: "g2", name: "Theirs", collapsed: false },
            },
          ],
        };
      }
      throw new Error(`unexpected method ${method}`);
    });

    await runSyncCycle(MACHINE, request);

    expect(request).toHaveBeenCalledWith(
      "sync.push",
      expect.objectContaining({
        ops: expect.any(Array),
      }),
    );
    // First contact pulls before pushing, then pulls again after the push.
    expect(
      request.mock.calls.map(([method, params]) => `${method}:${params.sinceRev ?? ""}`),
    ).toEqual(["sync.pull:0", "sync.push:", "sync.pull:6"]);
    expect(
      loadProjectGroups()
        .map((g) => g.id)
        .sort(),
    ).toEqual(["g1", "g2"]);
    expect(peerRev(MACHINE)).toBe(6);
  });

  it("skips the push call when the outbox is empty", async () => {
    const accept = vi.fn(async (method: string, params: any) => {
      if (method === "sync.push") {
        return {
          rev: 1,
          applied: params.ops.map((op: any) => ({
            table: op.table,
            id: op.id,
            rev: 1,
          })),
          rejected: [],
        };
      }
      return { rev: 1, records: [] };
    });
    await runSyncCycle(MACHINE, accept);

    const request = vi.fn(async (method: string) => {
      if (method === "sync.pull") return { rev: 1, records: [] };
      throw new Error(`unexpected method ${method}`);
    });
    await runSyncCycle(MACHINE, request);
    expect(request).not.toHaveBeenCalledWith("sync.push", expect.anything());
  });

  it("starts over with a host whose revisions restarted after it was replaced", async () => {
    const first = vi.fn(async (method: string) => {
      if (method === "sync.pull") return { rev: 40, records: [] };
      return { rev: 40, applied: [], rejected: [] };
    });
    await runSyncCycle(MACHINE, first);
    expect(peerRev(MACHINE)).toBe(40);

    // A new host database: its history begins again below this desktop's cursor.
    const pulls: number[] = [];
    const replaced = vi.fn(async (method: string, params?: unknown) => {
      if (method === "sync.pull") {
        const since = (params as { sinceRev: number }).sinceRev;
        pulls.push(since);
        return {
          rev: 3,
          records: [
            {
              table: "group",
              id: "g9",
              rev: 3,
              value: { id: "g9", name: "From new host", collapsed: false },
            },
          ],
        };
      }
      return { rev: 3, applied: [], rejected: [] };
    });
    await runSyncCycle(MACHINE, replaced);

    expect(pulls.slice(0, 2)).toEqual([40, 0]);
    expect(peerRev(MACHINE)).toBe(3);
    expect(getSyncStatus(MACHINE)?.state).toBe("ok");
    expect(loadProjectGroups().some((group) => group.name === "From new host")).toBe(true);
  });

  it("re-pulls everything when the machine answers as a new host environment", async () => {
    const pull = (rev: number) =>
      vi.fn(async (method: string, params?: unknown) => {
        if (method !== "sync.pull") return { rev, applied: [], rejected: [] };
        return {
          rev,
          records:
            (params as { sinceRev: number }).sinceRev === 0
              ? [
                  {
                    table: "group",
                    id: "g7",
                    rev: 2,
                    value: { id: "g7", name: "Early on new host", collapsed: false },
                  },
                ]
              : [],
        };
      });
    await runSyncCycle(MACHINE, pull(40), "env-old");
    expect(peerRev(MACHINE)).toBe(40);

    // Same saved machine, replaced host: its revisions are higher than ours,
    // so only the environment shows that earlier records were never seen.
    const replaced = pull(500);
    await runSyncCycle(MACHINE, replaced, "env-new");
    expect(replaced).toHaveBeenCalledWith("sync.pull", expect.objectContaining({ sinceRev: 0 }));
    expect(loadPeerState(MACHINE).environmentId).toBe("env-new");
    expect(loadProjectGroups().some((group) => group.name === "Early on new host")).toBe(true);
  });

  it("keeps an older cache that has no environment and records the current one", async () => {
    await runSyncCycle(MACHINE, async (method: string) =>
      method === "sync.pull" ? { rev: 12, records: [] } : { rev: 12, applied: [], rejected: [] },
    );
    const later = vi.fn(async (method: string) =>
      method === "sync.pull" ? { rev: 12, records: [] } : { rev: 12, applied: [], rejected: [] },
    );
    await runSyncCycle(MACHINE, later, "env-a");
    expect(later).toHaveBeenCalledWith("sync.pull", expect.objectContaining({ sinceRev: 12 }));
    expect(loadPeerState(MACHINE).environmentId).toBe("env-a");
  });

  it("still refuses a host whose revision keeps going backwards", async () => {
    await runSyncCycle(MACHINE, async (method: string) =>
      method === "sync.pull" ? { rev: 40, records: [] } : { rev: 40, applied: [], rejected: [] },
    );
    let rev = 30;
    await expect(
      runSyncCycle(MACHINE, async (method: string, params?: unknown) => {
        if (method !== "sync.pull") return { rev, applied: [], rejected: [] };
        const since = (params as { sinceRev: number }).sinceRev;
        rev = since - 1;
        return { rev, records: [] };
      }),
    ).rejects.toThrow("invalid revision");
  });

  it("applies the host's current value for a rejected push and clears the outbox", async () => {
    saveProjectGroups([{ id: "g1", name: "Mine", collapsed: false }]);
    queueLocalChange(MACHINE, "group", "g1", {
      id: "g1",
      name: "Mine",
      collapsed: false,
    });
    const request = vi.fn(async (method: string) => {
      if (method === "sync.push") {
        return {
          rev: 7,
          applied: [],
          rejected: [
            {
              table: "group",
              id: "g1",
              current: {
                table: "group",
                id: "g1",
                rev: 7,
                value: { id: "g1", name: "Theirs", collapsed: false },
              },
            },
          ],
        };
      }
      if (method === "sync.pull") return { rev: 7, records: [] };
      throw new Error(`unexpected method ${method}`);
    });

    await runSyncCycle(MACHINE, request);

    expect(loadProjectGroups().find((g) => g.id === "g1")?.name).toBe("Theirs");
    expect(
      loadPeerState(MACHINE).outbox.find((op) => op.table === "group" && op.id === "g1"),
    ).toBeUndefined();
  });

  it("notifies listeners when a rejected push overwrites a differing local edit, not on a plain pull", async () => {
    saveProjectGroups([{ id: "g1", name: "Mine", collapsed: false }]);
    queueLocalChange(MACHINE, "group", "g1", {
      id: "g1",
      name: "Mine",
      collapsed: false,
    });
    const listener = vi.fn();
    const off = subscribeSyncMerged(listener);
    const rejecting = async (method: string) =>
      method === "sync.push"
        ? {
            rev: 7,
            applied: [],
            rejected: [
              {
                table: "group",
                id: "g1",
                current: {
                  table: "group",
                  id: "g1",
                  rev: 7,
                  value: { id: "g1", name: "Theirs", collapsed: false },
                },
              },
            ],
          }
        : { rev: 7, records: [] };
    await runSyncCycle(MACHINE, rejecting);
    expect(listener).toHaveBeenCalledTimes(1);
    const pulling = async () => ({
      rev: 9,
      records: [
        {
          table: "group",
          id: "g1",
          rev: 9,
          value: { id: "g1", name: "Again", collapsed: false },
        },
      ],
      applied: [],
      rejected: [],
    });
    await runSyncCycle(MACHINE, pulling);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });

  it("ignores malformed pulled records", async () => {
    const request = vi.fn(async (method: string, params: any) => {
      if (method === "sync.push") {
        return {
          rev: 0,
          applied: params.ops.map((op: any) => ({
            table: op.table,
            id: op.id,
            rev: 1,
          })),
          rejected: [],
        };
      }
      if (method === "sync.pull") {
        return {
          rev: 3,
          records: [
            null,
            { table: "nope", id: "x", rev: 2, value: {} },
            {
              table: "group",
              id: "g9",
              rev: 3,
              value: { id: "g9", name: "Ok", collapsed: false },
            },
          ],
        };
      }
      throw new Error(`unexpected method ${method}`);
    });

    await runSyncCycle(MACHINE, request);

    expect(loadProjectGroups().map((g) => g.id)).toEqual(["g9"]);
    expect(peerRev(MACHINE)).toBe(3);
  });

  it("throws when the host returns a non-object result", async () => {
    const request = vi.fn(async () => "garbage");
    await expect(runSyncCycle(MACHINE, request)).rejects.toThrow();
  });
});

describe("sync status", () => {
  beforeEach(mockLocalStorage);

  it("releases browser ownership after a stopped cycle's response settles", async () => {
    let finish!: (value: unknown) => void;
    const request = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          finish = resolve;
        }),
    );
    const loop = startSyncLoop(
      () => ["stop-settled"],
      () => request,
    );
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const stopped = loop.stop();
    let drained = false;
    void stopped.then(() => {
      drained = true;
    });
    await Promise.resolve();
    expect(drained).toBe(false);
    finish({ rev: 0, records: [] });
    await expect(stopped).resolves.toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("releases ownership after a rejected first pull followed by success, but holds it after an uncertain push", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let pullLoop: ReturnType<typeof startSyncLoop> | undefined;
    let pushLoop: ReturnType<typeof startSyncLoop> | undefined;
    try {
      // 1. Settled first-pull rejection (read-only) must not poison drain ownership.
      let pullCalls = 0;
      pullLoop = startSyncLoop(
        () => ["pull-reject-then-ok"],
        () => async (method) => {
          if (method === "sync.pull") {
            pullCalls += 1;
            if (pullCalls === 1) throw new Error("[RPC_TIMEOUT] timed out");
            return { rev: 1, records: [] };
          }
          return { accepted: [], rejected: [], rev: 1 };
        },
      );
      await vi.waitFor(() => expect(getSyncStatus("pull-reject-then-ok").state).toBe("error"));
      await syncNow("pull-reject-then-ok");
      expect(getSyncStatus("pull-reject-then-ok").state).toBe("ok");
      await expect(pullLoop.stop()).resolves.toBe(true);
      pullLoop = undefined;

      // 2. An uncertain sync.push rejection retains ownership even after a later cycle succeeds.
      saveProjectGroups([{ id: "g-push", name: "Push Group", collapsed: false }]);
      let pushAttempts = 0;
      pushLoop = startSyncLoop(
        () => ["push-uncertain"],
        () => async (method) => {
          if (method === "sync.pull") return { rev: 1, records: [] };
          if (method === "sync.push") {
            pushAttempts += 1;
            if (pushAttempts === 1) throw new Error("[RPC_TIMEOUT] push timed out");
            return { accepted: ["g-push"], rejected: [], rev: 2 };
          }
          return { rev: 1, records: [] };
        },
      );
      await vi.waitFor(() => expect(getSyncStatus("push-uncertain").state).toBe("error"));
      expect(pushAttempts).toBe(1);
      await syncNow("push-uncertain");
      expect(getSyncStatus("push-uncertain").state).toBe("ok");
      await expect(pushLoop.stop()).resolves.toBe(false);
      pushLoop = undefined;
    } finally {
      await pullLoop?.stop();
      await pushLoop?.stop();
      warn.mockRestore();
    }
  });

  it("releases ownership when local commitPeerState fails after a confirmed push, but holds it on an unparseable push reply", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let checkpointLoop: ReturnType<typeof startSyncLoop> | undefined;
    let unparseableLoop: ReturnType<typeof startSyncLoop> | undefined;
    try {
      // 1. Confirmed push followed by a local checkpoint save failure is not an uncertain remote effect.
      saveProjectGroups([{ id: "g-ckpt", name: "Checkpoint Group", collapsed: false }]);
      let storedCheckpoint: unknown;
      let failNextPeerPut = false;
      const database = {
        transaction: () => {
          const transaction = {
            oncomplete: () => {},
            onabort: () => {},
            error: new DOMException("Write failed", "QuotaExceededError"),
            objectStore: () => ({
              get: () => {
                const request = { result: structuredClone(storedCheckpoint), onsuccess: () => {} };
                queueMicrotask(() => {
                  request.onsuccess();
                  transaction.oncomplete();
                });
                return request;
              },
              put: (value: unknown, key: string) => {
                queueMicrotask(() => {
                  if (failNextPeerPut) {
                    failNextPeerPut = false;
                    transaction.onabort();
                  } else {
                    storedCheckpoint = structuredClone(value);
                    transaction.oncomplete();
                  }
                });
                return { result: key };
              },
            }),
          };
          return transaction;
        },
      };
      vi.stubGlobal("indexedDB", {
        open: () => {
          const request = { result: database, onsuccess: () => {} };
          queueMicrotask(() => request.onsuccess());
          return request;
        },
      });
      try {
        let pushed = 0;
        checkpointLoop = startSyncLoop(
          () => ["push-local-ckpt-fail"],
          () => async (method) => {
            if (method === "sync.pull") return { rev: 1, records: [] };
            if (method === "sync.push") {
              pushed += 1;
              if (pushed === 1) failNextPeerPut = true;
              return {
                applied: [{ table: "group", id: "g-ckpt", rev: 2 }],
                rejected: [],
                rev: 2,
              };
            }
            return { rev: 1, records: [] };
          },
        );
        await vi.waitFor(() => expect(getSyncStatus("push-local-ckpt-fail").state).toBe("error"));
        expect(pushed).toBe(1);
        await syncNow("push-local-ckpt-fail");
        expect(getSyncStatus("push-local-ckpt-fail").state).toBe("ok");
        await expect(checkpointLoop.stop()).resolves.toBe(true);
        checkpointLoop = undefined;
      } finally {
        (database as { onclose?: () => void }).onclose?.();
        vi.unstubAllGlobals();
      }

      // 2. An unparseable push reply remains an uncertain remote effect and retains ownership.
      saveProjectGroups([{ id: "g-bad-reply", name: "Bad Reply Group", collapsed: false }]);
      let badCalls = 0;
      unparseableLoop = startSyncLoop(
        () => ["push-unparseable"],
        () => async (method) => {
          if (method === "sync.pull") return { rev: 1, records: [] };
          if (method === "sync.push") {
            badCalls += 1;
            if (badCalls === 1) return "not-a-push-result";
            return {
              applied: [{ table: "group", id: "g-bad-reply", rev: 2 }],
              rejected: [],
              rev: 2,
            };
          }
          return { rev: 1, records: [] };
        },
      );
      await vi.waitFor(() => expect(getSyncStatus("push-unparseable").state).toBe("error"));
      expect(badCalls).toBe(1);
      await syncNow("push-unparseable");
      expect(getSyncStatus("push-unparseable").state).toBe("ok");
      await expect(unparseableLoop.stop()).resolves.toBe(false);
      unparseableLoop = undefined;
    } finally {
      await checkpointLoop?.stop();
      await unparseableLoop?.stop();
      warn.mockRestore();
    }
  });

  it("goes syncing -> ok and notifies subscribers", async () => {
    const seen: string[] = [];
    const off = subscribeSyncStatus(() => seen.push(getSyncStatus("st-ok").state));
    await runSyncCycle("st-ok", async () => ({ rev: 1, records: [] }));
    off();
    expect(seen).toEqual(["syncing", "ok"]);
    const status = getSyncStatus("st-ok");
    expect(status.lastSyncAt).toBeGreaterThan(0);
    expect(status.pendingOps).toBeGreaterThanOrEqual(0);
  });

  it("records the real error text and warns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(
      runSyncCycle("st-err", async () => {
        throw new Error("Machine is unreachable");
      }),
    ).rejects.toThrow();
    expect(getSyncStatus("st-err")).toMatchObject({
      state: "error",
      lastError: "Machine is unreachable",
    });
    // The warning names the request that failed so an interruption can be traced.
    expect(warn).toHaveBeenCalledWith(
      "[sync]",
      "st-err",
      expect.stringMatching(/^method=sync\.\w+ requestMs=\d+ cycleMs=\d+ requests=1 pending=\d+$/),
      expect.any(Error),
    );
    warn.mockRestore();
  });

  it("clears a timeout after a successful retry", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(
      runSyncCycle("st-retry", async () => {
        throw new Error("[RPC_TIMEOUT] timed out");
      }),
    ).rejects.toThrow("[RPC_TIMEOUT]");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('"deadline":"http","host":"no response"');
    expect(getSyncStatus("st-retry")).toMatchObject({ state: "error" });

    await runSyncCycle("st-retry", async () => ({ rev: 1, records: [] }));
    expect(getSyncStatus("st-retry")).toMatchObject({ state: "ok", lastError: undefined });
    warn.mockRestore();
  });

  it("logs one slow response with the transmitted call id and Host timings", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const timings = { dbWaitMs: 1700 };
    let clock = performance.now();
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    // The first request itself takes 2.1 s: queue time alone never makes a call slow.
    const request = vi.fn(async (_method: string, _params: unknown) => {
      if (request.mock.calls.length === 1) clock += 2_100;
      return { rev: 1, records: [], timings };
    });
    try {
      await runSyncCycle("st-slow", request);
      expect(warn).toHaveBeenCalledTimes(1);
      const line = String(warn.mock.calls[0]?.[0]);
      expect(JSON.parse(line.slice("[sync] ".length))).toMatchObject({
        method: "sync.pull",
        callId: (request.mock.calls[0]![1] as { syncCallId: string }).syncCallId,
        host: timings,
      });
    } finally {
      now.mockRestore();
      warn.mockRestore();
    }
  });

  it("does not log a fast call that only waited in the cycle queue", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await runSyncCycle(
        "st-queued",
        async () => ({ rev: 1, records: [] }),
        undefined,
        undefined,
        performance.now() - 5_000,
      );
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("syncNow is a no-op without a loop and runs a cycle through a running one", async () => {
    await syncNow("st-now");
    expect(getSyncStatus("st-now").state).toBe("idle");
    const request = vi.fn(async () => ({ rev: 1, records: [] }));
    const loop = startSyncLoop(
      () => ["st-now"],
      () => request,
    );
    await syncNow("st-now");
    expect(getSyncStatus("st-now").state).toBe("ok");
    loop.stop();
  });

  it("syncNow marks a machine the loop does not sync as unsupported, replacing a stale error", async () => {
    recordSyncStatus("st-gone", {
      state: "error",
      lastError: "Machine is unreachable",
    });
    const request = vi.fn(async () => ({ rev: 1, records: [] }));
    const loop = startSyncLoop(
      () => [],
      () => request,
    );
    await syncNow();
    await syncNow("st-gone");
    loop.stop();
    expect(getSyncStatus("st-gone")).toMatchObject({
      state: "unsupported",
      lastError: SYNC_UNSUPPORTED_MESSAGE,
    });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("sync loop pacing", () => {
  beforeEach(() => {
    mockLocalStorage();
    vi.useFakeTimers();
    // Pacing runs on the monotonic clock; keep it moving with the fake timers.
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("skips a closed SSH tunnel on background rounds, allowing manual sync and recovery", async () => {
    const { recordRemoteConnection, notifyRemoteRecovered, resetRemoteHealth } =
      await import("../../connections/model/remoteHealth");
    recordRemoteConnection("down-env", new Error("Machine is unreachable. No active SSH tunnel."));
    const down = vi.fn(async () => ({ rev: 1, records: [] }));
    const up = vi.fn(async () => ({ rev: 1, records: [] }));
    const loop = startSyncLoop(
      () => ["up", "down"],
      (id) => (id === "up" ? up : down),
      (id) => id + "-env",
    );
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(up).toHaveBeenCalled();
      expect(down).not.toHaveBeenCalled();
      await syncNow("down");
      expect(down).toHaveBeenCalled();
      down.mockClear();
      notifyRemoteRecovered("down-env");
      loop.recover("down");
      await vi.advanceTimersByTimeAsync(4_000);
      expect(down).toHaveBeenCalled();
    } finally {
      await loop.stop();
      resetRemoteHealth();
    }
  });

  it("keeps cycles at least 3 s apart, collapses nudges into one trailing run, and idles at 30 s", async () => {
    const request = async () => ({
      rev: 1,
      records: [],
      applied: [],
      rejected: [],
    });
    const cycles = vi.fn(() => ["pace-1"]);
    const loop = startSyncLoop(cycles, () => request);
    await vi.advanceTimersByTimeAsync(0);
    expect(cycles).toHaveBeenCalledTimes(1);

    loop.nudge();
    loop.nudge();
    loop.nudge();
    await vi.advanceTimersByTimeAsync(MIN_CYCLE_SPACING_MS - 1);
    expect(cycles).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(cycles).toHaveBeenCalledTimes(2);

    // No nudge: nothing until the 30 s poll.
    await vi.advanceTimersByTimeAsync(CYCLE_INTERVAL_MS - MIN_CYCLE_SPACING_MS - 1);
    expect(cycles).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(cycles).toHaveBeenCalledTimes(3);
    expect(CYCLE_INTERVAL_MS).toBe(30_000);
    expect(MIN_CYCLE_SPACING_MS).toBe(3_000);

    loop.nudge();
    loop.stop();
    await vi.advanceTimersByTimeAsync(CYCLE_INTERVAL_MS * 2);
    expect(cycles).toHaveBeenCalledTimes(3);
  });

  it("a nudge during a running cycle schedules exactly one trailing run after the spacing", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const request = async () => {
      await gate;
      return { rev: 1, records: [], applied: [], rejected: [] };
    };
    const cycles = vi.fn(() => ["pace-2"]);
    const loop = startSyncLoop(cycles, () => request);
    await vi.advanceTimersByTimeAsync(10);
    loop.nudge();
    loop.nudge();
    expect(cycles).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(MIN_CYCLE_SPACING_MS - 1);
    expect(cycles).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(cycles).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(MIN_CYCLE_SPACING_MS * 2);
    expect(cycles).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("keeps spacing when the wall clock moves backwards", async () => {
    let monotonic = 0;
    vi.mocked(performance.now).mockImplementation(() => monotonic);
    const request = async () => ({ rev: 1, records: [], applied: [], rejected: [] });
    const cycles = vi.fn(() => ["pace-clock"]);
    const loop = startSyncLoop(cycles, () => request);
    await vi.advanceTimersByTimeAsync(0);
    expect(cycles).toHaveBeenCalledTimes(1);

    // Exactly the spacing passes on the monotonic clock while the wall clock jumps an hour back.
    monotonic = MIN_CYCLE_SPACING_MS;
    vi.setSystemTime(Date.now() - 3_600_000);
    loop.nudge();
    await vi.advanceTimersByTimeAsync(0);
    expect(cycles).toHaveBeenCalledTimes(2);
    loop.stop();
  });

  it("skips the 30 s poll while the window is hidden but keeps nudges, explicit syncs and catch-up", async () => {
    const page = Object.assign(new EventTarget(), { hidden: true });
    vi.stubGlobal("document", page);
    const request = async () => ({ rev: 1, records: [], applied: [], rejected: [] });
    const cycles = vi.fn(() => ["pace-hidden"]);
    const loop = startSyncLoop(cycles, () => request);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(cycles).toHaveBeenCalledTimes(0);

      // Hidden: no periodic round, however long the window stays hidden.
      await vi.advanceTimersByTimeAsync(CYCLE_INTERVAL_MS * 4);
      expect(cycles).toHaveBeenCalledTimes(0);

      // A local-change nudge still syncs, and so does an explicit refresh.
      loop.nudge();
      await vi.advanceTimersByTimeAsync(0);
      expect(cycles).toHaveBeenCalledTimes(1);
      const explicit = syncNow();
      await vi.advanceTimersByTimeAsync(0);
      await explicit;
      expect(cycles).toHaveBeenCalledTimes(2);

      // Back in view: visibility catches up and the poll resumes.
      page.hidden = false;
      page.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(MIN_CYCLE_SPACING_MS);
      expect(cycles).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(CYCLE_INTERVAL_MS);
      expect(cycles.mock.calls.length).toBeGreaterThanOrEqual(4);
    } finally {
      loop.stop();
      vi.unstubAllGlobals();
    }
  });
});

describe("per-machine scheduling", () => {
  beforeEach(() => {
    mockLocalStorage();
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const ok = { rev: 1, records: [], applied: [], rejected: [] };

  it("blocks automatic and explicit sync while this workspace lacks ownership", async () => {
    let automatic = false;
    const request = vi.fn(async () => ok);
    const loop = startSyncLoop(
      () => ["focus-peer"],
      () => request,
      undefined,
      () => automatic,
    );
    try {
      await vi.advanceTimersByTimeAsync(CYCLE_INTERVAL_MS);
      expect(request).not.toHaveBeenCalled();
      await syncNow("focus-peer");
      expect(request).not.toHaveBeenCalled();
      request.mockClear();
      await vi.advanceTimersByTimeAsync(CYCLE_INTERVAL_MS);
      expect(request).not.toHaveBeenCalled();
      automatic = true;
      loop.nudge();
      await vi.advanceTimersByTimeAsync(MIN_CYCLE_SPACING_MS);
      expect(request).toHaveBeenCalled();
    } finally {
      loop.stop();
    }
  });

  it("an offline machine does not delay a healthy one", async () => {
    let fail: (error: Error) => void = () => undefined;
    const hang = new Promise<never>((_, reject) => (fail = reject));
    const loop = startSyncLoop(
      () => ["par-a", "par-b"],
      (id) => (id === "par-a" ? () => hang : async () => ok),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(getSyncStatus("par-a").state).toBe("syncing");
    expect(getSyncStatus("par-b").state).toBe("ok");
    fail(new Error("timed out"));
    await vi.advanceTimersByTimeAsync(0);
    expect(getSyncStatus("par-a").state).toBe("error");
    loop.stop();
  });

  it("runs at most MAX_PARALLEL_SYNCS machines at once", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const started: string[] = [];
    const ids = ["lim-1", "lim-2", "lim-3", "lim-4", "lim-5"];
    const loop = startSyncLoop(
      () => ids,
      (id) => async () => {
        if (!started.includes(id)) started.push(id);
        await gate;
        return ok;
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(MAX_PARALLEL_SYNCS);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toEqual(ids);
    loop.stop();
  });

  it("syncNow(machine) during a running sync resolves only after a later sync of that machine", async () => {
    const gates: Array<() => void> = [];
    let starts = 0;
    const loop = startSyncLoop(
      () => ["now-b"],
      () => {
        const gate = new Promise<void>((resolve) => gates.push(resolve));
        starts += 1;
        return async () => {
          await gate;
          return ok;
        };
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toBe(1);
    let done = false;
    const asked = syncNow("now-b").then(() => (done = true));
    const askedAgain = syncNow("now-b");
    gates[0]();
    await vi.advanceTimersByTimeAsync(0);
    // The sync that was running when asked finished; a new one has started.
    expect(starts).toBe(2);
    expect(done).toBe(false);
    gates[1]();
    await Promise.all([asked, askedAgain]);
    expect(done).toBe(true);
    // Both callers shared exactly one follow-up.
    expect(starts).toBe(2);
    loop.stop();
  });

  it("a failing machine backs off on its own while healthy machines keep the normal cadence", async () => {
    const counts = new Map<string, number>();
    const loop = startSyncLoop(
      () => ["bo-bad", "bo-good"],
      (id) => {
        counts.set(id, (counts.get(id) ?? 0) + 1);
        return id === "bo-bad"
          ? async () => {
              throw new Error("unreachable");
            }
          : async () => ok;
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect([counts.get("bo-bad"), counts.get("bo-good")]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(CYCLE_INTERVAL_MS);
    expect([counts.get("bo-bad"), counts.get("bo-good")]).toEqual([1, 2]);
    // Past the longest first backoff (60 s + 20 % jitter).
    await vi.advanceTimersByTimeAsync(SYNC_BACKOFF_BASE_MS * 1.2);
    expect(counts.get("bo-bad")).toBe(2);
    expect(counts.get("bo-good")).toBeGreaterThan(2);
    loop.stop();
  });

  it("a verified recovery clears only that peer's backoff and coalesces wakeups", async () => {
    const counts = new Map<string, number>();
    let online = false;
    const loop = startSyncLoop(
      () => ["recover-peer", "still-offline"],
      (id) => {
        counts.set(id, (counts.get(id) ?? 0) + 1);
        return async () => {
          if (!online || id === "still-offline") throw new Error("host offline");
          return { rev: 0, records: [] };
        };
      },
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(counts.get("recover-peer")).toBe(1);
      online = true;
      loop.recover("recover-peer");
      loop.recover("recover-peer");
      await vi.advanceTimersByTimeAsync(MIN_CYCLE_SPACING_MS);
      expect(counts.get("recover-peer")).toBe(2);
      expect(counts.get("still-offline")).toBe(1);
      expect(getSyncStatus("recover-peer").state).toBe("ok");
    } finally {
      loop.stop();
    }
    loop.recover("recover-peer");
    await vi.advanceTimersByTimeAsync(MIN_CYCLE_SPACING_MS);
    expect(counts.get("recover-peer")).toBe(2);
  });

  it("an explicit syncNow ignores the failure backoff", async () => {
    let starts = 0;
    const loop = startSyncLoop(
      () => ["ex-bad"],
      () => {
        starts += 1;
        return async () => {
          throw new Error("unreachable");
        };
      },
    );
    await vi.advanceTimersByTimeAsync(0);
    await syncNow("ex-bad");
    expect(starts).toBe(2);
    loop.stop();
  });
});

describe("sync cycle deadline", () => {
  beforeEach(() => {
    mockLocalStorage();
    vi.useFakeTimers();
    vi.spyOn(performance, "now").mockImplementation(() => Date.now());
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const ok = { rev: 1, records: [], applied: [], rejected: [] };
  /** A request that stays pending until `settle` is called. */
  function hangingRequest() {
    let settle: (value: unknown) => void = () => undefined;
    const request = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          settle = resolve;
        }),
    );
    return { request, settle: (value: unknown) => settle(value) };
  }

  it("frees the slot of a cycle that never settles so waiting machines still sync", async () => {
    const ids = ["dl-1", "dl-2", "dl-3", "dl-4", "dl-5"];
    const started: string[] = [];
    const loop = startSyncLoop(
      () => ids,
      (id) => () => {
        if (!started.includes(id)) started.push(id);
        return id <= "dl-3" ? new Promise<never>(() => undefined) : Promise.resolve(ok);
      },
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(started).toEqual(["dl-1", "dl-2", "dl-3"]);
      await vi.advanceTimersByTimeAsync(SYNC_CYCLE_DEADLINE_MS - 1);
      expect(started).toEqual(["dl-1", "dl-2", "dl-3"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(started).toEqual(ids);
      expect(getSyncStatus("dl-1")).toMatchObject({ state: "error" });
      expect(getSyncStatus("dl-1").lastError).toMatch(/timed out/i);
      expect(getSyncStatus("dl-5").state).toBe("ok");
    } finally {
      void loop.stop();
    }
  });

  it("describes a refused completion in words instead of its native owner code", async () => {
    const loop = startSyncLoop(
      () => ["dl-complete"],
      () => () => Promise.resolve(ok),
      undefined,
      undefined,
      undefined,
      () => Promise.resolve(),
      () => Promise.reject("SYNC_OWNER_UNKNOWN"),
    );
    try {
      await vi.advanceTimersByTimeAsync(0);
      const status = getSyncStatus("dl-complete");
      expect(status.state).toBe("error");
      expect(status.lastError).toMatch(/earlier run/);
      expect(status.lastError).not.toMatch(/SYNC_OWNER_/);
    } finally {
      void loop.stop();
    }
  });

  it("drops a response that arrives after the deadline", async () => {
    const { request, settle } = hangingRequest();
    const loop = startSyncLoop(
      () => ["dl-late"],
      () => request,
    );
    await vi.advanceTimersByTimeAsync(SYNC_CYCLE_DEADLINE_MS);
    expect(getSyncStatus("dl-late").state).toBe("error");
    settle({
      rev: 4,
      records: [{ table: "group", id: "late", rev: 4, value: { id: "late", name: "Late" } }],
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(peerRev("dl-late")).toBe(0);
    expect(loadProjectGroups().map((group) => group.id)).not.toContain("late");
    expect(getSyncStatus("dl-late").state).toBe("error");
    void loop.stop();
  });

  it("backs the machine off after a timeout instead of retrying at once", async () => {
    const { request } = hangingRequest();
    const loop = startSyncLoop(
      () => ["dl-backoff"],
      () => request,
    );
    await vi.advanceTimersByTimeAsync(SYNC_CYCLE_DEADLINE_MS);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(CYCLE_INTERVAL_MS);
    expect(request).toHaveBeenCalledTimes(1);
    void loop.stop();
  });

  it("bounds shutdown while a cycle is stuck and reports ownership as unproven", async () => {
    const { request } = hangingRequest();
    const loop = startSyncLoop(
      () => ["dl-stop"],
      () => request,
    );
    await vi.advanceTimersByTimeAsync(0);
    let result: boolean | undefined;
    void loop.stop().then((settled) => {
      result = settled;
    });
    await vi.advanceTimersByTimeAsync(SYNC_STOP_DRAIN_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
  });

  it("keeps reporting an abandoned cycle as unsettled until its request settles", async () => {
    const { request, settle } = hangingRequest();
    const loop = startSyncLoop(
      () => ["dl-keep"],
      () => request,
    );
    await vi.advanceTimersByTimeAsync(SYNC_CYCLE_DEADLINE_MS);
    let result: boolean | undefined;
    void loop.stop().then((settled) => {
      result = settled;
    });
    await vi.advanceTimersByTimeAsync(SYNC_STOP_DRAIN_MS);
    expect(result).toBe(false);

    // Settling after the bound proves nothing for a drain that already answered.
    settle({ rev: 0, records: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(result).toBe(false);
  });

  it("allows releasing ownership once the abandoned request has settled", async () => {
    const { request, settle } = hangingRequest();
    const loop = startSyncLoop(
      () => ["dl-release"],
      () => request,
    );
    await vi.advanceTimersByTimeAsync(SYNC_CYCLE_DEADLINE_MS);
    settle({ rev: 0, records: [] });
    await vi.advanceTimersByTimeAsync(0);
    await expect(loop.stop()).resolves.toBe(true);
  });

  it("completes a native cycle only after its abandoned request settles", async () => {
    const { request, settle } = hangingRequest();
    const cycleIds: string[] = [];
    const begin = vi.fn(async (...args: unknown[]) => {
      cycleIds.push(String(args[1]));
    });
    const complete = vi.fn(async (...args: unknown[]) => void args);
    const loop = startSyncLoop(
      () => ["dl-native"],
      () => request,
      undefined,
      undefined,
      undefined,
      begin,
      complete,
    );
    await vi.advanceTimersByTimeAsync(SYNC_CYCLE_DEADLINE_MS);
    expect(begin).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();

    settle({ rev: 0, records: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith("dl-native", cycleIds[0], expect.anything());
    await expect(loop.stop()).resolves.toBe(true);
  });

  it("keeps ownership when completing an abandoned native cycle fails", async () => {
    const { request, settle } = hangingRequest();
    const loop = startSyncLoop(
      () => ["dl-native-fail"],
      () => request,
      undefined,
      undefined,
      undefined,
      async () => undefined,
      async () => {
        throw new Error("owner still holds the cycle");
      },
    );
    await vi.advanceTimersByTimeAsync(SYNC_CYCLE_DEADLINE_MS);
    settle({ rev: 0, records: [] });
    await vi.advanceTimersByTimeAsync(0);
    await expect(loop.stop()).resolves.toBe(false);
  });
});

describe("boundedDrain", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("passes the drain result through and leaves no timer behind", async () => {
    await expect(boundedDrain(Promise.resolve(true), 1_000)).resolves.toBe(true);
    await expect(boundedDrain(Promise.resolve(false), 1_000)).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("answers false when the drain is slow or fails", async () => {
    const slow = boundedDrain(new Promise<boolean>(() => undefined), 1_000);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(slow).resolves.toBe(false);
    await expect(boundedDrain(Promise.reject(new Error("x")), 1_000)).resolves.toBe(false);
  });
});

describe("syncBackoffMs", () => {
  it("grows exponentially, is capped, and jitters by +-20%", () => {
    expect(syncBackoffMs(0)).toBe(0);
    expect(syncBackoffMs(1, () => 0.5)).toBe(SYNC_BACKOFF_BASE_MS);
    expect(syncBackoffMs(2, () => 0.5)).toBe(SYNC_BACKOFF_BASE_MS * 2);
    expect(syncBackoffMs(30, () => 1)).toBe(SYNC_BACKOFF_MAX_MS);
    expect(syncBackoffMs(1, () => 0)).toBe(SYNC_BACKOFF_BASE_MS * 0.8);
    expect(syncBackoffMs(1, () => 1)).toBe(SYNC_BACKOFF_BASE_MS * 1.2);
  });
});
