import { expect, vi } from "vitest";
import { pathKey } from "../../../../shared/lib/paths";
import { SYNC_TABLES } from "../syncProtocol";

export const HOST = "host-1";

/** What the desktop's Rust transport does to every JSON value passing
 * through it: object keys come out alphabetically sorted. */
function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, sortDeep(item)]),
  );
}

const throughTransport = (value: unknown): any => sortDeep(JSON.parse(JSON.stringify(value)));

export type Row = { table: string; id: string; rev: number; value: unknown };

/** A deliberately naive host: every accepted op bumps the revision, even a
 * redundant one, so a stable revision proves the clients stopped pushing. */
export function fakeHost(
  unknownTables: readonly string[] = [],
  options: { legacyNoTables?: boolean; maxIdLength?: number; environmentId?: string } = {},
) {
  let workspaceLayout = !unknownTables.includes("workspaceLayout");
  const blocked = new Set(unknownTables);
  let advertiseTables = !options.legacyNoTables;
  const maxIdLength = options.maxIdLength ?? 200;
  let rev = 0;
  const rows = new Map<string, Row>();
  const pushedOps: { table: string; id: string; value: unknown }[] = [];
  const request = async (method: string, rawParams: unknown): Promise<unknown> => {
    const params = throughTransport(rawParams);
    if (method === "sync.pull") {
      const until = Math.min(params.untilRev ?? rev, rev);
      const records = [...rows.values()]
        .filter((row) => row.rev > params.sinceRev && row.rev <= until)
        .sort((a, b) => a.rev - b.rev);
      return throughTransport({
        rev: until,
        ...(options.environmentId ? { environmentId: options.environmentId } : {}),
        records,
        workspaceLayout,
        ...(advertiseTables ? { tables: SYNC_TABLES.filter((table) => !blocked.has(table)) } : {}),
      });
    }
    const applied: unknown[] = [];
    const rejected: unknown[] = [];
    const invalid: unknown[] = [];
    for (const op of params.ops) {
      pushedOps.push(op);
      // An older host skips an op for a table it does not know (and rejects ids > 200).
      if (blocked.has(op.table)) {
        if (options.legacyNoTables)
          invalid.push({ table: op.table, id: op.id, error: "Invalid sync op" });
        continue;
      }
      if (typeof op.id !== "string" || op.id.length === 0 || op.id.length > maxIdLength) {
        invalid.push({ table: op.table, id: op.id, error: "Invalid sync id length" });
        continue;
      }
      const key = `${op.table}:${op.id}`;
      const existing = rows.get(key);
      if ((existing?.rev ?? 0) !== op.baseRev) {
        rejected.push({
          table: op.table,
          id: op.id,
          current: existing ?? { table: op.table, id: op.id, rev: 0, value: null },
        });
        continue;
      }
      rev += 1;
      rows.set(key, { table: op.table, id: op.id, rev, value: op.value });
      applied.push({ table: op.table, id: op.id, rev });
    }
    return throughTransport({ rev, applied, rejected, ...(invalid.length ? { invalid } : {}) });
  };
  return {
    request,
    enableWorkspaceLayout: () => {
      workspaceLayout = true;
      blocked.delete("workspaceLayout");
    },
    upgradeHost: () => {
      workspaceLayout = true;
      blocked.clear();
      advertiseTables = true;
    },
    rev: () => rev,
    /** Puts a record on the host as an earlier client left it. */
    seed: (table: string, id: string, value: unknown) => {
      rev += 1;
      rows.set(`${table}:${id}`, { table, id, rev, value });
      return rev;
    },
    ids: (table: string) =>
      [...rows.values()]
        .filter((row) => row.table === table)
        .map((row) => row.id)
        .sort(),
    pushedOps,
    value: (table: string, id: string) => rows.get(`${table}:${id}`)?.value,
    tables: () => new Set([...rows.values()].map((row) => row.table)),
  };
}

/** One desktop: its own localStorage and its own instances of every module
 * that keeps state in memory (machine id, lock settings). */
export async function makeDesktop(
  machineId: string,
  /** The storage of an earlier desktop: the same app after a restart. */
  data = new Map<string, string>([["bycoda.sync.machineId", machineId]]),
) {
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  const activate = () =>
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  activate();
  vi.resetModules();
  const client = await import("../syncClient");
  const groups = await import("../../../projects/model/projectGroups");
  const recents = await import("../../../projects/model/recents");
  const lock = await import("../../../group-lock/model/groupLock");
  const projects = await import("../syncProjects");
  const remoteProjects = await import("../syncRemoteProjects");
  const appearance = await import("../../../workspace/model/tabGroups");
  const projectKinds = await import("../../../projects/model/projectKinds");
  const sessionAppearance = await import("../../../sessions/model/sessionAppearance");
  const peerState = await import("../syncPeerState");
  const cycle = async (host: Pick<ReturnType<typeof fakeHost>, "request">) => {
    activate();
    await client.runSyncCycle(HOST, host.request);
  };
  const assignmentFor = (path: string) => {
    activate();
    return groups.loadProjectGroupAssignments()[pathKey(path)];
  };
  const look = (path: string) => {
    activate();
    const key = pathKey(path);
    return {
      label: appearance.resolveTabGroupLabel(key, appearance.loadTabGroupLabels(), "folder name"),
      colorIndex: appearance.resolveTabGroupColorIndex(
        key,
        appearance.loadTabGroupColors(),
        appearance.loadTabGroupCustomColors(),
      ),
      mascot: appearance.resolveTabGroupMascot(key, appearance.loadTabGroupMascots()),
    };
  };
  return {
    activate,
    data,
    storage,
    cycle,
    assignmentFor,
    look,
    client,
    groups,
    recents,
    lock,
    projects,
    remoteProjects,
    appearance,
    projectKinds,
    sessionAppearance,
    peerState,
  };
}

type Request = (method: string, params: unknown) => Promise<any>;

export const openTarget = (environmentId: string) => ({
  environmentId,
  name: environmentId,
  request: async (_method: string, params: unknown) => {
    const { cwd } = params as { cwd: string };
    return { id: `host-${cwd}`, cwd, name: cwd.split("/").pop() };
  },
});

export const settles = async (
  host: ReturnType<typeof fakeHost>,
  desktops: { cycle: (h: typeof host) => Promise<void> }[],
) => {
  for (let round = 0; round < 4; round += 1)
    for (const desktop of desktops) await desktop.cycle(host);
  const rev = host.rev();
  const ops = host.pushedOps.length;
  for (let round = 0; round < 3; round += 1)
    for (const desktop of desktops) await desktop.cycle(host);
  expect(host.pushedOps.slice(ops)).toEqual([]);
  expect(host.rev()).toBe(rev);
};

/** The same host, whose pulls carry `size` records per page unless the client asks for one answer. */
export const paged = (
  host: { request: Request },
  onPull: (sinceRev: number) => void = () => {},
  size = 1,
) => ({
  request: async (method: string, params: any) => {
    if (method === "sync.pull") onPull(params.sinceRev);
    const result = await host.request(method, params);
    if (method !== "sync.pull" || !params.paginated || result.records.length <= size) return result;
    const records = result.records.slice(0, size);
    return { ...result, records, rev: records.at(-1).rev, more: true, untilRev: result.rev };
  },
});

/** The same host, which refuses the changes that `refused` picks as invalid. */
export const refusing = (
  host: { request: Request },
  refused: (op: { table: string; id: string; value: any }) => boolean,
) => ({
  request: async (method: string, params: any) => {
    if (method !== "sync.push") return host.request(method, params);
    const result = await host.request(method, {
      ops: params.ops.filter((op: any) => !refused(op)),
    });
    const invalid = params.ops
      .filter(refused)
      .map(({ table, id }: any) => ({ table, id, error: "not now" }));
    return invalid.length ? { ...result, invalid } : result;
  },
});

/** The same host; `edit` runs once, after it answered the first pull and before that arrives. */
export const duringPull = (host: { request: Request }, edit: () => unknown) => {
  let edited = false;
  return {
    request: async (method: string, params: unknown) => {
      const result = await host.request(method, params);
      if (method === "sync.pull" && !edited) {
        edited = true;
        await edit();
      }
      return result;
    },
  };
};

/** The same host as a build before these tables reads it: it skips them and never names tables. */
export const asOlderBuild = (host: { request: Request }) => ({
  request: async (method: string, params: unknown) => {
    const { tables: _tables, ...result } = await host.request(method, params);
    return {
      ...result,
      records: result.records?.filter(
        (row: Row) => !["hiddenGroup", "projectKind", "sessionAppearance"].includes(row.table),
      ),
    };
  },
});
