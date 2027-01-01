import { beforeEach, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    },
    configurable: true,
  });
  return data;
});
const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  isTauri: () => true,
  invoke: native.invoke,
}));

import {
  activateRoomPrivacyProjection,
  getRoomPrivacyStatus,
} from "../../group-lock/model/roomPrivacyProjection";
import { loadProjectGroups } from "../../projects/model/projectGroups";
import { rememberProject } from "../../projects/model/recents";
import { runSyncCycle } from "./syncClient";
import type { SyncOp, SyncRecord } from "./syncProtocol";

/** How often the Host's fence was closed; each time ends an assistant request that is running. */
let closed = 0;
let revision = 1;
native.invoke.mockImplementation(async (command: string) => {
  if (command === "control_privacy_projection_begin") closed += 1;
  if (command === "control_privacy_projection_transition") revision += 1;
  return { revision };
});

/** A Host that keeps what it is sent and returns it in the next pull, as the real one does. */
function host() {
  const records = new Map<string, SyncRecord>();
  let rev = 0;
  const put = (op: Pick<SyncOp, "table" | "id" | "value">) => {
    records.set(`${op.table}:${op.id}`, { ...op, rev: ++rev } as SyncRecord);
    return { table: op.table, id: op.id, rev };
  };
  const pushed: string[] = [];
  const request = async (method: string, params: unknown) => {
    if (method === "sync.push") {
      const { ops } = params as { ops: SyncOp[] };
      pushed.push(...ops.map((op) => op.table));
      return { applied: ops.map(put), rejected: [], rev };
    }
    const { sinceRev } = params as { sinceRev: number };
    return { rev, records: [...records.values()].filter((record) => record.rev > sinceRev) };
  };
  return { put, pushed, request };
}

beforeEach(async () => {
  storage.clear();
  activateRoomPrivacyProjection();
  await vi.waitFor(() => expect(getRoomPrivacyStatus()).toEqual({ pending: false, error: null }));
});

it("leaves the privacy fence open while sync has nothing new for this computer", async () => {
  await rememberProject("/code/shop");
  await rememberProject("/code/blog");
  const peer = host();
  const sync = () => runSyncCycle("open-fence", peer.request);
  await sync();
  await sync();

  closed = 0;
  await sync();
  await rememberProject("/code/shop");
  await sync();
  // A new order is sent, and comes back in the pull of the same round.
  storage.set("bycoda.projectRailOrder", JSON.stringify(["/code/blog", "/code/shop"]));
  await sync();
  expect(closed).toBe(0);

  // Another computer's group changes what this one shows.
  peer.put({ table: "group", id: "g1", value: { id: "g1", name: "Work" } as never });
  await sync();
  expect(loadProjectGroups().map(({ name }) => name)).toEqual(["Work"]);
  expect(closed).toBeGreaterThan(0);

  // So does a project that is new here.
  await sync();
  closed = 0;
  await rememberProject("/code/secret");
  const own = closed;
  await sync();
  expect(closed).toBeGreaterThan(own);
});
