import { beforeEach, describe, expect, it } from "vitest";
import {
  SESSION_APPEARANCE_KEY,
  loadSessionAppearance,
  saveSessionAppearance,
} from "../../sessions/model/sessionAppearance";
import { applyPushResult, markPulled, takeOutbox } from "./syncPeerState";
import { hostSessionId } from "./syncProjectId";
import { setLocalHostEnvironmentId } from "./syncProjects";
import {
  applyRemoteSessionAppearanceRecords,
  captureLocalSessionAppearanceChanges,
} from "./syncSessionAppearance";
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
const ENV_W = "env-win";
const ENV_M = "env-mac";
const ops = () => takeOutbox(MACHINE).filter((op) => op.table === "sessionAppearance");

function pushAll(rev: number): void {
  const sent = takeOutbox(MACHINE);
  applyPushResult(
    MACHINE,
    { rev, applied: sent.map((op) => ({ table: op.table, id: op.id, rev })), rejected: [] },
    sent,
  );
}

function pull(records: SyncRecord[]): void {
  applyRemoteSessionAppearanceRecords(MACHINE, records);
  markPulled(MACHINE, records);
}

describe("syncSessionAppearance", () => {
  beforeEach(mockLocalStorage);

  it("captures color, tag, icon and background presets keyed by owning Host and session id, never logo", () => {
    setLocalHostEnvironmentId(ENV_W);
    saveSessionAppearance("s1", {
      color: "#AABBCC",
      tag: "work",
      icon: "fox",
      background: { color: "#112233", opacity: 40 },
      logo: "C:/logos/local.png",
    });
    captureLocalSessionAppearanceChanges(MACHINE);
    const id = hostSessionId(ENV_W, "s1");
    expect(ops()).toEqual([
      {
        table: "sessionAppearance",
        id,
        baseRev: 0,
        value: {
          hostEnvironmentId: ENV_W,
          sessionId: "s1",
          color: "#aabbcc",
          tag: "work",
          icon: "fox",
          background: { color: "#112233", opacity: 40 },
        },
      },
    ]);
  });

  it("keeps same-id sessions on two Hosts isolated and preserves local logo on apply and tombstone", () => {
    setLocalHostEnvironmentId(ENV_M);
    saveSessionAppearance("shared-id", { color: 2, logo: "/Users/me/local.png" });
    captureLocalSessionAppearanceChanges(MACHINE);
    pushAll(1);

    const winId = hostSessionId(ENV_W, "shared-id");
    pull([
      {
        table: "sessionAppearance",
        id: winId,
        rev: 2,
        value: {
          hostEnvironmentId: ENV_W,
          sessionId: "shared-id",
          color: 4,
          tag: "work",
          icon: "cat",
          background: { color: "#223344", opacity: 50 },
        },
      },
    ]);
    expect(loadSessionAppearance("shared-id")).toEqual({ color: 2, logo: "/Users/me/local.png" });
    expect(loadSessionAppearance("shared-id", ENV_W)).toEqual({
      color: 4,
      tag: "work",
      icon: "cat",
      background: { color: "#223344", opacity: 50 },
    });

    // Updating local session from remote preserves local logo.
    const macId = hostSessionId(ENV_M, "shared-id");
    pull([
      {
        table: "sessionAppearance",
        id: macId,
        rev: 3,
        value: { hostEnvironmentId: ENV_M, sessionId: "shared-id", tag: "personal" },
      },
    ]);
    expect(loadSessionAppearance("shared-id")).toEqual({
      tag: "personal",
      logo: "/Users/me/local.png",
    });

    // Tombstone clears presets while keeping local logo.
    pull([{ table: "sessionAppearance", id: macId, rev: 4, value: null }]);
    expect(loadSessionAppearance("shared-id")).toEqual({ logo: "/Users/me/local.png" });
    captureLocalSessionAppearanceChanges(MACHINE);
    expect(ops()).toEqual([]);
  });

  it("pushes a tombstone when all presets are cleared locally (entry deleted from storage)", () => {
    setLocalHostEnvironmentId(ENV_W);
    saveSessionAppearance("s1", { color: 3, tag: "work" });
    captureLocalSessionAppearanceChanges(MACHINE);
    pushAll(1);

    saveSessionAppearance("s1", {});
    captureLocalSessionAppearanceChanges(MACHINE);
    expect(ops()).toEqual([
      { table: "sessionAppearance", id: hostSessionId(ENV_W, "s1"), baseRev: 1, value: null },
    ]);
  });

  it("migrates own-Host entries pulled before localHostEnvironmentId was learned", () => {
    const winId = hostSessionId(ENV_W, "s1");
    pull([
      {
        table: "sessionAppearance",
        id: winId,
        rev: 1,
        value: { hostEnvironmentId: ENV_W, sessionId: "s1", color: 1, icon: "fox" },
      },
    ]);
    expect(loadSessionAppearance("s1", ENV_W)).toEqual({ color: 1, icon: "fox" });

    setLocalHostEnvironmentId(ENV_W);
    captureLocalSessionAppearanceChanges(MACHINE);
    expect(loadSessionAppearance("s1")).toEqual({ color: 1, icon: "fox" });
    expect(loadSessionAppearance("s1", ENV_W)).toBeUndefined();
    expect(ops()).toEqual([]);
  });

  it("a changed or unreadable Host identity deletes nothing, and a real removal still syncs", () => {
    setLocalHostEnvironmentId(ENV_W);
    saveSessionAppearance("s1", { color: 3 });
    captureLocalSessionAppearanceChanges(MACHINE);
    pushAll(1);
    const id = hostSessionId(ENV_W, "s1");
    const deleted = () => ops().filter((op) => op.value === null);

    localStorage.removeItem("bycoda.sync.localHostEnvironmentId");
    captureLocalSessionAppearanceChanges(MACHINE);
    expect(ops()).toEqual([]);
    // Removed while the identity is unreadable: sent once it is known again.
    saveSessionAppearance("s1", {});
    captureLocalSessionAppearanceChanges(MACHINE);
    expect(ops()).toEqual([]);
    setLocalHostEnvironmentId(ENV_W);
    captureLocalSessionAppearanceChanges(MACHINE);
    expect(deleted()).toMatchObject([{ id }]);

    pushAll(2);
    saveSessionAppearance("s1", { color: 4 });
    captureLocalSessionAppearanceChanges(MACHINE);
    pushAll(3);
    setLocalHostEnvironmentId("env-reinstalled");
    captureLocalSessionAppearanceChanges(MACHINE);
    expect(deleted()).toEqual([]);
    // The earlier identity's record no longer names this entry.
    pull([{ table: "sessionAppearance", id, rev: 4, value: null }]);
    expect(loadSessionAppearance("s1")).toEqual({ color: 4 });
  });

  it("ignores corrupt storage without queuing tombstones", () => {
    setLocalHostEnvironmentId(ENV_W);
    saveSessionAppearance("s1", { color: 3 });
    captureLocalSessionAppearanceChanges(MACHINE);
    pushAll(1);

    localStorage.setItem(SESSION_APPEARANCE_KEY, "{ broken");
    captureLocalSessionAppearanceChanges(MACHINE);
    expect(ops()).toEqual([]);
  });
});
