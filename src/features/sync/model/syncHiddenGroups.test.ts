import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getGroupLockView,
  hideGroup,
  restoreHiddenGroup,
  retryGroupLockStorage,
} from "../../group-lock/model/groupLock";
import { saveProjectGroups } from "../../projects/model/projectGroups";
import { applyRemoteHiddenGroupRecords, captureLocalHiddenGroupChanges } from "./syncHiddenGroups";
import { applyPushResult, markPulled, takeOutbox } from "./syncPeerState";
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
  mockLocalStorage();
  return { mockLocalStorage };
});

const MACHINE = "host-1";
const hiddenOps = () => takeOutbox(MACHINE).filter((op) => op.table === "hiddenGroup");

function pushAll(rev: number): void {
  const sent = takeOutbox(MACHINE);
  applyPushResult(
    MACHINE,
    { rev, applied: sent.map((op) => ({ table: op.table, id: op.id, rev })), rejected: [] },
    sent,
  );
}

function pull(records: SyncRecord[]): void {
  applyRemoteHiddenGroupRecords(MACHINE, records);
  markPulled(MACHINE, records);
}

describe("syncHiddenGroups", () => {
  beforeEach(() => {
    mockLocalStorage();
    retryGroupLockStorage();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("syncs permanent hide and permanent restore, never temporary visibility", async () => {
    saveProjectGroups([{ id: "g-secret", name: "Secret", collapsed: false }]);
    await hideGroup("g-secret");
    captureLocalHiddenGroupChanges(MACHINE);
    expect(hiddenOps()).toEqual([
      {
        table: "hiddenGroup",
        id: "g-secret",
        baseRev: 0,
        value: { groupId: "g-secret", hidden: true },
      },
    ]);
    pushAll(1);

    // Temporary restore stays local to this window and does not unhide elsewhere.
    await restoreHiddenGroup("g-secret", true);
    expect(getGroupLockView().hiddenGroupIds.has("g-secret")).toBe(false);
    expect(getGroupLockView().savedHiddenGroupIds.has("g-secret")).toBe(true);
    captureLocalHiddenGroupChanges(MACHINE);
    expect(hiddenOps()).toEqual([]);

    // Permanent restore queues a tombstone.
    await restoreHiddenGroup("g-secret", false);
    captureLocalHiddenGroupChanges(MACHINE);
    expect(hiddenOps()).toEqual([
      { table: "hiddenGroup", id: "g-secret", baseRev: 1, value: null },
    ]);
  });

  it("applies incoming hidden records even before the group record arrives", () => {
    pull([
      { table: "hiddenGroup", id: "g-late", rev: 2, value: { groupId: "g-late", hidden: true } },
    ]);
    saveProjectGroups([{ id: "g-late", name: "Late", collapsed: false }]);
    expect(getGroupLockView().hiddenGroupIds.has("g-late")).toBe(true);
    captureLocalHiddenGroupChanges(MACHINE);
    expect(hiddenOps()).toEqual([]);

    pull([{ table: "hiddenGroup", id: "g-late", rev: 3, value: null }]);
    expect(getGroupLockView().hiddenGroupIds.has("g-late")).toBe(false);
  });

  it("does not let an old tombstone on first contact unhide a locally hidden group", async () => {
    saveProjectGroups([{ id: "g-mine", name: "Mine", collapsed: false }]);
    await hideGroup("g-mine");
    pull([{ table: "hiddenGroup", id: "g-mine", rev: 4, value: null }]);
    expect(getGroupLockView().hiddenGroupIds.has("g-mine")).toBe(true);
    captureLocalHiddenGroupChanges(MACHINE);
    expect(hiddenOps()).toEqual([
      {
        table: "hiddenGroup",
        id: "g-mine",
        baseRev: 4,
        value: { groupId: "g-mine", hidden: true },
      },
    ]);
  });

  it("queues no tombstones when hidden-group storage is unreadable", () => {
    saveProjectGroups([{ id: "g-secret", name: "Secret", collapsed: false }]);
    pull([
      {
        table: "hiddenGroup",
        id: "g-secret",
        rev: 1,
        value: { groupId: "g-secret", hidden: true },
      },
    ]);
    localStorage.setItem("bycoda.groupLock.hiddenGroups.v1", "{ corrupt");
    retryGroupLockStorage();
    captureLocalHiddenGroupChanges(MACHINE);
    expect(hiddenOps()).toEqual([]);
  });
});
