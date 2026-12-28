import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyPushResult,
  batchLocalChanges,
  forgetRemovedSyncMachines,
  hasPendingOp,
  hasPulled,
  hostSupportsTable,
  knownRecordIds,
  loadPeerState,
  markInvalidOps,
  markPulled,
  peerRev,
  queueLocalChange,
  resetPeerHistory,
  setPeerRev,
  takeOutbox,
  takePushableOutbox,
} from "./syncPeerState";
import { settleRecords } from "./syncSettle";

function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
      key: (index: number) => [...data.keys()][index] ?? null,
      get length() {
        return data.size;
      },
    },
    configurable: true,
  });
}

const MACHINE = "host-1";

describe("syncPeerState", () => {
  beforeEach(mockLocalStorage);

  it("forgets every sync key of removed machines and keeps saved ones", () => {
    for (const machine of ["kept", "removed"])
      for (const prefix of [
        "bycoda.sync.peer.v2:",
        "bycoda.sync.seenAppearance.v2:",
        "bycoda.sync.seenAssignments.v2:",
        "bycoda.sync.seenGroups:",
        "bycoda.sync.seenHiddenGroups:",
        "bycoda.sync.seenProjectKinds.v1:",
        "bycoda.sync.seenSessionAppearance.v1:",
        "bycoda.sync.railOwned.v2:",
      ])
        localStorage.setItem(`${prefix}${machine}`, "{}");
    localStorage.setItem("bycoda.sync.machineId", "self");
    expect(forgetRemovedSyncMachines([])).toBe(0);
    expect(forgetRemovedSyncMachines(["kept"])).toBe(8);
    expect(localStorage.getItem("bycoda.sync.peer.v2:kept")).toBe("{}");
    expect(localStorage.getItem("bycoda.sync.railOwned.v2:kept")).toBe("{}");
    expect(localStorage.getItem("bycoda.sync.peer.v2:removed")).toBeNull();
    expect(localStorage.getItem("bycoda.sync.seenGroups:removed")).toBeNull();
    expect(localStorage.getItem("bycoda.sync.machineId")).toBe("self");
  });

  it("starts at revision 0 with an empty outbox", () => {
    expect(peerRev(MACHINE)).toBe(0);
    expect(takeOutbox(MACHINE)).toEqual([]);
  });

  it("captures a library from one snapshot without writing unchanged records", () => {
    const records = Array.from({ length: 100 }, (_, index) => ({
      table: "group" as const,
      id: `g-${index}`,
      rev: index + 1,
      value: { id: `g-${index}`, name: `Group ${index}` },
    }));
    markPulled(MACHINE, records);
    const read = vi.spyOn(localStorage, "getItem");
    const write = vi.spyOn(localStorage, "setItem");
    try {
      batchLocalChanges(MACHINE, () => {
        for (const record of records)
          queueLocalChange(MACHINE, record.table, record.id, record.value);
      });
      expect(read).toHaveBeenCalledTimes(1);
      expect(write).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });

  it("persists one captured batch and reads another window's revision on the next capture", () => {
    const write = vi.spyOn(localStorage, "setItem");
    batchLocalChanges(MACHINE, () => {
      queueLocalChange(MACHINE, "group", "a", { id: "a", name: "First" });
      batchLocalChanges(MACHINE, () =>
        queueLocalChange(MACHINE, "group", "b", { id: "b", name: "Second" }),
      );
    });
    expect(write).toHaveBeenCalledTimes(1);
    write.mockRestore();
    expect(takeOutbox(MACHINE).map((op) => op.id)).toEqual(["a", "b"]);
    localStorage.setItem(
      "bycoda.sync.peer.v2:host-1",
      JSON.stringify({
        rev: 20,
        pulled: true,
        recordRevs: { "group:c": 20 },
        recordValues: { "group:c": JSON.stringify({ id: "c", name: "Remote" }) },
        outbox: [],
      }),
    );
    batchLocalChanges(MACHINE, () =>
      queueLocalChange(MACHINE, "group", "c", { id: "c", name: "Local" }),
    );
    expect(takeOutbox(MACHINE)).toEqual([
      { table: "group", id: "c", baseRev: 20, value: { id: "c", name: "Local" } },
    ]);
  });

  it("does not rewrite durable state on unchanged polls but persists cursor advances", () => {
    markPulled(MACHINE, [], { rev: 7, complete: true });
    const write = vi.spyOn(localStorage, "setItem");
    try {
      expect(markPulled(MACHINE, [], { rev: 7, complete: false })).toBe(true);
      expect(write).not.toHaveBeenCalled();
      expect(markPulled(MACHINE, [], { rev: 8, complete: false })).toBe(true);
      expect(write).toHaveBeenCalledTimes(1);
      expect(peerRev(MACHINE)).toBe(8);
    } finally {
      write.mockRestore();
    }
  });

  it("settles a batch while preserving newer edits, refused and unsent records in queue order", () => {
    for (const id of ["a", "b", "c", "d"])
      queueLocalChange(MACHINE, "group", id, { id, name: "sent" });
    const sent = takeOutbox(MACHINE);
    queueLocalChange(MACHINE, "group", "a", { id: "a", name: "newer" });
    queueLocalChange(MACHINE, "group", "c", { id: "c", name: "newer" });
    queueLocalChange(MACHINE, "group", "e", { id: "e", name: "unsent" });
    const current = (id: string, rev: number) => ({
      table: "group" as const,
      id,
      rev,
      value: { id, name: "host" },
    });
    applyPushResult(
      MACHINE,
      {
        applied: [
          { table: "group", id: "b", rev: 11 },
          { table: "group", id: "a", rev: 12 },
        ],
        rejected: [],
        rev: 12,
      },
      sent,
    );
    const received = [current("c", 13), current("d", 14)];
    const refused = sent.filter((op) => op.id === "c" || op.id === "d");
    const settled = settleRecords(MACHINE, received, refused);
    expect(settled).toMatchObject({ write: [current("d", 14)], lost: true });
    // A refused change waits as it is until the Host's value is written here.
    expect(takeOutbox(MACHINE).map((op) => op.baseRev)).toEqual([12, 0, 0, 0]);
    markPulled(MACHINE, received, undefined, settled.rebased);
    expect(takeOutbox(MACHINE)).toEqual([
      { table: "group", id: "a", baseRev: 12, value: { id: "a", name: "newer" } },
      { table: "group", id: "c", baseRev: 13, value: { id: "c", name: "newer" } },
      { table: "group", id: "e", baseRev: 0, value: { id: "e", name: "unsent" } },
    ]);
  });

  it("queues a local change with baseRev 0 for a record never seen before", () => {
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "Work", collapsed: false });
    expect(takeOutbox(MACHINE)).toEqual([
      { table: "group", id: "g1", baseRev: 0, value: { id: "g1", name: "Work", collapsed: false } },
    ]);
  });

  it("a second local edit before pushing replaces the value but keeps the original baseRev", () => {
    markPulled(MACHINE, [
      { table: "group", id: "g1", rev: 5, value: { id: "g1", name: "Old", collapsed: false } },
    ]);
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "First edit", collapsed: false });
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "Second edit", collapsed: false });
    expect(takeOutbox(MACHINE)).toEqual([
      {
        table: "group",
        id: "g1",
        baseRev: 5,
        value: { id: "g1", name: "Second edit", collapsed: false },
      },
    ]);
  });

  it("markPulled advances the peer revision and remembers each record's revision", () => {
    markPulled(MACHINE, [{ table: "group", id: "g1", rev: 2, value: null }]);
    expect(peerRev(MACHINE)).toBe(2);
    // A local edit made after this pull is based on the pulled revision.
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "New", collapsed: false });
    expect(takeOutbox(MACHINE)[0].baseRev).toBe(2);
  });

  it("re-queueing a value identical to the last pulled value is a no-op", () => {
    const value = { id: "g1", name: "Same", collapsed: false };
    markPulled(MACHINE, [{ table: "group", id: "g1", rev: 3, value }]);
    queueLocalChange(MACHINE, "group", "g1", { ...value });
    expect(takeOutbox(MACHINE)).toEqual([]);
  });

  it("treats values that differ only in key order as identical", () => {
    markPulled(MACHINE, [
      { table: "railLayout", id: "rail", rev: 3, value: { order: ["a", "b"], pinned: [] } },
      { table: "lock", id: "lock", rev: 4, value: { record: { v: 1, alg: "x" } } },
    ]);
    queueLocalChange(MACHINE, "railLayout", "rail", { pinned: [], order: ["a", "b"] });
    queueLocalChange(MACHINE, "lock", "lock", { record: { alg: "x", v: 1 } });
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "A", colorIndex: undefined });
    expect(takeOutbox(MACHINE).map((op) => op.id)).toEqual(["g1"]);
    // Array order still matters.
    queueLocalChange(MACHINE, "railLayout", "rail", { pinned: [], order: ["b", "a"] });
    expect(takeOutbox(MACHINE).map((op) => op.id)).toEqual(["g1", "rail"]);
  });

  it("canonicalizes a non-canonical value stored by an older build on read", () => {
    localStorage.setItem(
      "bycoda.sync.peer.v2:host-1",
      JSON.stringify({
        rev: 3,
        recordRevs: { "group:g1": 3 },
        recordValues: { "group:g1": '{"name":"A","id":"g1"}' },
        outbox: [],
      }),
    );
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "A" });
    expect(takeOutbox(MACHINE)).toEqual([]);
    expect(hasPulled(MACHINE)).toBe(true);
  });

  it("clears an in-flight op whose value differs from the sent one only in key order", () => {
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "A" });
    const sent = takeOutbox(MACHINE).map((op) => ({ ...op, value: { name: "A", id: "g1" } }));
    applyPushResult(
      MACHINE,
      { rev: 4, applied: [{ table: "group", id: "g1", rev: 4 }], rejected: [] },
      sent,
    );
    expect(takeOutbox(MACHINE)).toEqual([]);
    expect(loadPeerState(MACHINE).recordValues["group:g1"]).toBe('{"id":"g1","name":"A"}');
  });

  it("knows whether a pull has ever completed", () => {
    expect(hasPulled(MACHINE)).toBe(false);
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "A" });
    expect(hasPulled(MACHINE)).toBe(false);
    markPulled(MACHINE, []);
    expect(hasPulled(MACHINE)).toBe(true);
  });

  it("keeps an edit made while a push was in flight, rebased onto the applied revision", () => {
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "A", collapsed: false });
    const sent = takeOutbox(MACHINE);
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "B", collapsed: false });
    applyPushResult(
      MACHINE,
      { rev: 4, applied: [{ table: "group", id: "g1", rev: 4 }], rejected: [] },
      sent,
    );
    expect(takeOutbox(MACHINE)).toEqual([
      { table: "group", id: "g1", baseRev: 4, value: { id: "g1", name: "B", collapsed: false } },
    ]);
  });

  it("reverting an edit back to the host value keeps the entry with the reverted value", () => {
    const value = { id: "g1", name: "Host", collapsed: false };
    markPulled(MACHINE, [{ table: "group", id: "g1", rev: 2, value }]);
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "Edited", collapsed: false });
    queueLocalChange(MACHINE, "group", "g1", { ...value });
    expect(takeOutbox(MACHINE)).toEqual([{ table: "group", id: "g1", baseRev: 2, value }]);
  });

  it("keeps a revert made while a push was in flight", () => {
    const host = { id: "g1", name: "Host", collapsed: false };
    markPulled(MACHINE, [{ table: "group", id: "g1", rev: 2, value: host }]);
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "X", collapsed: false });
    const sent = takeOutbox(MACHINE);
    queueLocalChange(MACHINE, "group", "g1", { ...host });
    applyPushResult(
      MACHINE,
      { rev: 5, applied: [{ table: "group", id: "g1", rev: 5 }], rejected: [] },
      sent,
    );
    expect(takeOutbox(MACHINE)).toEqual([{ table: "group", id: "g1", baseRev: 5, value: host }]);
  });

  it("applyPushResult does not advance the pull watermark; setPeerRev is monotonic", () => {
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "A", collapsed: false });
    const sent = takeOutbox(MACHINE);
    applyPushResult(
      MACHINE,
      { rev: 9, applied: [{ table: "group", id: "g1", rev: 9 }], rejected: [] },
      sent,
    );
    expect(peerRev(MACHINE)).toBe(0);
    setPeerRev(MACHINE, 9);
    setPeerRev(MACHINE, 4);
    expect(peerRev(MACHINE)).toBe(9);
  });

  it("hasPendingOp and knownRecordIds report outbox and host state", () => {
    markPulled(MACHINE, [
      { table: "group", id: "g1", rev: 1, value: { id: "g1", name: "A", collapsed: false } },
      { table: "group", id: "g2", rev: 2, value: null },
    ]);
    expect(knownRecordIds(MACHINE, "group")).toEqual(["g1"]);
    expect(hasPendingOp(MACHINE, "group", "g1")).toBe(false);
    queueLocalChange(MACHINE, "group", "g1", { id: "g1", name: "B", collapsed: false });
    expect(hasPendingOp(MACHINE, "group", "g1")).toBe(true);
  });

  it("quarantines invalid ops from takePushableOutbox until edited or the Host upgrades", () => {
    queueLocalChange(MACHINE, "group", "bad", { id: "bad", name: "x".repeat(70_000) });
    queueLocalChange(MACHINE, "group", "good", { id: "good", name: "Valid" });
    const sent = takePushableOutbox(MACHINE);
    expect(sent.map((op) => op.id)).toEqual(["bad", "good"]);

    expect(markInvalidOps(MACHINE, [{ table: "group", id: "bad", error: "too large" }], sent)).toBe(
      true,
    );
    // Repeated marking with the same reason is a no-op.
    expect(markInvalidOps(MACHINE, [{ table: "group", id: "bad", error: "too large" }], sent)).toBe(
      false,
    );
    // Still in outbox (protects pending local edit), but skipped by takePushableOutbox.
    expect(takeOutbox(MACHINE).map((op) => op.id)).toEqual(["bad", "good"]);
    expect(takePushableOutbox(MACHINE).map((op) => op.id)).toEqual(["good"]);

    // Editing the quarantined op clears quarantine immediately.
    queueLocalChange(MACHINE, "group", "bad", { id: "bad", name: "Short" });
    expect(takePushableOutbox(MACHINE).map((op) => op.id)).toEqual(["bad", "good"]);

    // Quarantine is also cleared when the Host advertises upgraded tables or resets history.
    const nextSent = takePushableOutbox(MACHINE);
    markInvalidOps(MACHINE, [{ table: "group", id: "bad", error: "too large" }], nextSent);
    expect(takePushableOutbox(MACHINE).map((op) => op.id)).toEqual(["good"]);
    markPulled(MACHINE, [], {
      rev: 1,
      complete: true,
      supportedTables: ["group", "hiddenGroup"],
    });
    expect(takePushableOutbox(MACHINE).map((op) => op.id)).toEqual(["bad", "good"]);

    markInvalidOps(MACHINE, [{ table: "group", id: "bad", error: "too large" }], nextSent);
    resetPeerHistory(MACHINE);
    expect(takePushableOutbox(MACHINE).map((op) => op.id)).toEqual(["bad", "good"]);
  });

  it("gates new sync tables on Host-advertised supportedTables while keeping legacy tables enabled", () => {
    expect(hostSupportsTable(MACHINE, "group")).toBe(true);
    expect(hostSupportsTable(MACHINE, "appearance")).toBe(true);
    expect(hostSupportsTable(MACHINE, "workspaceLayout")).toBe(false);
    expect(hostSupportsTable(MACHINE, "hiddenGroup")).toBe(false);
    expect(hostSupportsTable(MACHINE, "projectKind")).toBe(false);
    expect(hostSupportsTable(MACHINE, "sessionAppearance")).toBe(false);

    markPulled(MACHINE, [], { rev: 1, complete: true, supportsWorkspaceLayout: true });
    expect(hostSupportsTable(MACHINE, "workspaceLayout")).toBe(true);
    expect(hostSupportsTable(MACHINE, "hiddenGroup")).toBe(false);

    markPulled(MACHINE, [], {
      rev: 2,
      complete: true,
      supportsWorkspaceLayout: true,
      supportedTables: ["hiddenGroup", "projectKind", "sessionAppearance"],
    });
    expect(hostSupportsTable(MACHINE, "hiddenGroup")).toBe(true);
    expect(hostSupportsTable(MACHINE, "projectKind")).toBe(true);
    expect(hostSupportsTable(MACHINE, "sessionAppearance")).toBe(true);
  });

  it("drops a queued op with an id that no Host accepts, and keeps the others", () => {
    const op = (id: string) => ({ table: "group", id, baseRev: 0, value: null });
    localStorage.setItem(
      `bycoda.sync.peer.v2:${MACHINE}`,
      JSON.stringify({ rev: 1, pulled: true, outbox: [op("x".repeat(201)), op("kept")] }),
    );
    expect(takeOutbox(MACHINE).map(({ id }) => id)).toEqual(["kept"]);
  });
});
