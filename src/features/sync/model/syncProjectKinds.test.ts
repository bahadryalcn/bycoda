import { beforeEach, describe, expect, it } from "vitest";
import { projectKind, setProjectKind } from "../../projects/model/projectKinds";
import { rememberProject } from "../../projects/model/recents";
import { applyPushResult, markPulled, takeOutbox } from "./syncPeerState";
import { machineProjectId } from "./syncProjectId";
import { applyRemoteProjectKindRecords, captureLocalProjectKindChanges } from "./syncProjectKinds";
import { captureLocalProjectChanges, localProjectIdsByPath } from "./syncProjects";
import { localMachineId } from "./syncMachineId";
import type { SyncRecord } from "./syncProtocol";

function mockLocalStorage() {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    },
    configurable: true,
  });
}

const MACHINE = "host-1";
const PATH = "/home/me/code/web-portal";
const ID = machineProjectId(localMachineId(), PATH);

function capture(): void {
  captureLocalProjectChanges(MACHINE);
  captureLocalProjectKindChanges(MACHINE, localProjectIdsByPath());
}

const kindOps = () => takeOutbox(MACHINE).filter((op) => op.table === "projectKind");

function pushAll(rev: number): void {
  const sent = takeOutbox(MACHINE);
  applyPushResult(
    MACHINE,
    { rev, applied: sent.map((op) => ({ table: op.table, id: op.id, rev })), rejected: [] },
    sent,
  );
}

function pull(records: SyncRecord[]): void {
  applyRemoteProjectKindRecords(MACHINE, records);
  markPulled(MACHINE, records);
}

const record = (rev: number, value: SyncRecord["value"], id = ID): SyncRecord => ({
  table: "projectKind",
  id,
  rev,
  value,
});

describe("syncProjectKinds", () => {
  beforeEach(mockLocalStorage);

  it("captures, applies and tombstones a project's Work/Personal tag", () => {
    rememberProject(PATH);
    setProjectKind(PATH, "work");
    capture();
    expect(kindOps()).toEqual([
      { table: "projectKind", id: ID, baseRev: 0, value: { projectId: ID, kind: "work" } },
    ]);
    pushAll(1);

    pull([record(2, { projectId: ID, kind: "personal" })]);
    expect(projectKind(PATH)).toBe("personal");
    capture();
    expect(kindOps()).toEqual([]);

    setProjectKind(PATH, undefined);
    capture();
    expect(kindOps()).toEqual([{ table: "projectKind", id: ID, baseRev: 2, value: null }]);
    pushAll(3);
    capture();
    expect(kindOps()).toEqual([]);
  });

  it("first contact: adopts the Host's tag instead of overwriting it with a stale local tag", () => {
    rememberProject(PATH);
    setProjectKind(PATH, "personal");
    // Pulled before this machine had mapped project ids.
    pull([record(5, { projectId: ID, kind: "work" })]);
    expect(projectKind(PATH)).toBe("personal");
    capture();
    expect(projectKind(PATH)).toBe("work");
    expect(kindOps()).toEqual([]);

    // Later explicit local changes push normally.
    setProjectKind(PATH, "personal");
    capture();
    expect(kindOps()).toEqual([
      { table: "projectKind", id: ID, baseRev: 5, value: { projectId: ID, kind: "personal" } },
    ]);
  });

  it("first contact: an old tombstone does not wipe a local tag", () => {
    rememberProject(PATH);
    setProjectKind(PATH, "work");
    captureLocalProjectChanges(MACHINE);
    pull([record(5, null)]);
    expect(projectKind(PATH)).toBe("work");
    capture();
    expect(kindOps()).toEqual([
      { table: "projectKind", id: ID, baseRev: 5, value: { projectId: ID, kind: "work" } },
    ]);
  });

  it("queues no tombstones when projectKinds storage is corrupt", () => {
    rememberProject(PATH);
    setProjectKind(PATH, "work");
    capture();
    pushAll(1);
    localStorage.setItem("bycoda.projectKinds", "{ corrupt");
    capture();
    expect(kindOps()).toEqual([]);
  });
});
