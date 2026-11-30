import "./h1-env";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { HostEngine } from "../engine";
import { HostStore } from "../store";
import { createHostServer } from "../server";
import { DesktopSessions } from "../desktop/desktopSessions";
import { branchCache } from "../git/git-actions";
import { HostSubscriptionHub } from "../transport/ws/subscriptions";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import type { RemoteProvider } from "../../src/features/connections/model/protocol";
import { nowMs } from "./h1-util";

const require = createRequire(import.meta.url);
const repoRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)));

/** A turn the fake provider holds open until the harness finishes it. */
export type FakeTurn = {
  input: SendTurnInput;
  startedAt: number;
  finished: boolean;
  finish: () => void;
};

/**
 * The only provider: it never starts a process. `send` records the turn and holds it open;
 * the harness drives `input.onEvent` and calls `finish`.
 */
export class FakeProvider {
  readonly turns: FakeTurn[] = [];
  readonly bySession = new Map<string, FakeTurn[]>();
  onTurn?: (turn: FakeTurn) => void;
  readonly send = async (input: SendTurnInput): Promise<void> => {
    let finish!: () => void;
    const done = new Promise<void>((resolve) => (finish = resolve));
    const turn: FakeTurn = {
      input,
      startedAt: nowMs(),
      finished: false,
      finish: () => {
        turn.finished = true;
        finish();
      },
    };
    this.turns.push(turn);
    const list = this.bySession.get(input.sessionId) ?? [];
    list.push(turn);
    this.bySession.set(input.sessionId, list);
    this.onTurn?.(turn);
    await done;
  };
  readonly stop = async () => {};
  readonly cancel = async () => {};
  readonly bind = () => {};
  readonly approve = () => {};
  readonly answer = () => {};
  latest(sessionId: string): FakeTurn | undefined {
    return this.bySession.get(sessionId)?.at(-1);
  }
  finishAll(): void {
    for (const turn of this.turns) if (!turn.finished) turn.finish();
  }
}

// ---------------------------------------------------------------------------------------------
// Guards: the harness may start `git` (the Host's own project checks) and talk to 127.0.0.1 only.

export type GuardReport = {
  blockedSpawns: string[];
  allowedSpawns: Record<string, number>;
  blockedNetwork: string[];
};
export const guardReport: GuardReport = {
  blockedSpawns: [],
  allowedSpawns: {},
  blockedNetwork: [],
};
let guardsInstalled = false;

const commandName = (command: unknown): string =>
  String(command ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.(exe|cmd|bat)$/i, "")
    .toLowerCase();

export function installGuards(): void {
  if (guardsInstalled) return;
  guardsInstalled = true;
  const cp = require("node:child_process") as Record<string, (...a: unknown[]) => unknown>;
  for (const name of [
    "spawn",
    "spawnSync",
    "execFile",
    "execFileSync",
    "exec",
    "execSync",
    "fork",
  ]) {
    const original = cp[name];
    if (typeof original !== "function") continue;
    cp[name] = function (this: unknown, ...args: unknown[]) {
      const command = commandName(name === "fork" ? "node" : args[0]).split(" ")[0]!;
      if (command === "git") {
        guardReport.allowedSpawns.git = (guardReport.allowedSpawns.git ?? 0) + 1;
        return original.apply(this, args);
      }
      // The Host's own helper scripts (large session reads) live in this repository.
      const script = String(args[0] ?? "");
      if (/\.(?:mjs|cjs|js|ts)$/.test(script) && resolve(script).startsWith(repoRoot)) {
        const key = `repo-helper:${script.split(/[\\/]/).pop()}`;
        guardReport.allowedSpawns[key] = (guardReport.allowedSpawns[key] ?? 0) + 1;
        return original.apply(this, args);
      }
      const frames = (new Error().stack ?? "")
        .split("\n")
        .slice(2, 7)
        .map((line) =>
          line
            .trim()
            .replace(/^at /, "")
            .replace(/\(?[A-Za-z]:[\\/].*?[\\/](host|src)[\\/]/, "($1/"),
        );
      guardReport.blockedSpawns.push(`${command} <- ${frames.join(" < ")}`);
      throw new Error(`H1 guard blocked process start: ${command}`);
    };
  }
  const loopback = (host: unknown) =>
    host === undefined ||
    host === null ||
    host === "" ||
    host === "127.0.0.1" ||
    host === "localhost" ||
    host === "::1";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: unknown, init?: unknown) => {
    const url = new URL(
      typeof input === "string" || input instanceof URL ? String(input) : (input as Request).url,
    );
    if (!loopback(url.hostname)) {
      guardReport.blockedNetwork.push(url.hostname);
      return Promise.reject(new Error(`H1 guard blocked network: ${url.hostname}`));
    }
    return originalFetch(input as never, init as never);
  }) as typeof fetch;
  const net = require("node:net") as typeof import("node:net");
  const originalConnect = net.Socket.prototype.connect as (...a: unknown[]) => unknown;
  net.Socket.prototype.connect = function (this: unknown, ...args: unknown[]) {
    const first = args[0];
    const host =
      typeof first === "object" && first !== null
        ? (first as { host?: string; path?: string }).path
          ? undefined
          : (first as { host?: string }).host
        : typeof args[1] === "string"
          ? args[1]
          : undefined;
    if (!loopback(host)) {
      guardReport.blockedNetwork.push(String(host));
      throw new Error(`H1 guard blocked network: ${String(host)}`);
    }
    return originalConnect.apply(this, args);
  } as typeof net.Socket.prototype.connect;
  syncBuiltinESMExports();
}

// ---------------------------------------------------------------------------------------------
// Taps: counters installed by wrapping objects inside the harness. No production code changes.

export type FsStats = {
  writes: number;
  writeBytes: number;
  fsyncs: number;
  fsyncMs: number;
  /** Files of the delegation store (`delegation/messages.json`, records) only. */
  delegationWrites: number;
  delegationFsyncs: number;
  delegationBytes: number;
  /** False when the path of an open handle could not be learned (every file is then "other"). */
  pathsKnown: boolean;
};

export type LoadStats = Map<
  string,
  { loads: number; unchanged: number; missing: number; ms: number[] }
>;

export const globalTap = {
  fs: {
    writes: 0,
    writeBytes: 0,
    fsyncs: 0,
    fsyncMs: 0,
    delegationWrites: 0,
    delegationFsyncs: 0,
    delegationBytes: 0,
    pathsKnown: false,
  } as FsStats,
  loads: new Map() as LoadStats,
  loadErrors: [] as string[],
  installed: false,
};

export function installGlobalTaps(): void {
  if (globalTap.installed) return;
  globalTap.installed = true;
  // Stream loads: every physical read of a subscription goes through the hub's `load` option.
  const proto = HostSubscriptionHub.prototype as unknown as {
    refresh: (...args: unknown[]) => Promise<void>;
  };
  const originalRefresh = proto.refresh;
  proto.refresh = function (this: { options: Record<string, unknown> }, ...args: unknown[]) {
    const options = this.options;
    if (!options.__h1) {
      options.__h1 = true;
      const load = options.load as (
        target: { kind: string },
        ...rest: unknown[]
      ) => Promise<{ kind?: string } | null>;
      options.load = async (target: { kind: string }, ...rest: unknown[]) => {
        const start = nowMs();
        let result: { kind?: string } | null;
        try {
          result = await load(target, ...rest);
        } catch (error) {
          globalTap.loadErrors.push(`${target.kind}: ${(error as Error).message}`.slice(0, 300));
          if (process.env.H1_DEBUG)
            process.stderr.write(`[h1:debug] stream load failed: ${(error as Error).stack}\n`);
          throw error;
        }
        const entry = globalTap.loads.get(target.kind) ?? {
          loads: 0,
          unchanged: 0,
          missing: 0,
          ms: [],
        };
        entry.loads++;
        if (result === null) entry.missing++;
        else if (result.kind === "unchanged") entry.unchanged++;
        entry.ms.push(nowMs() - start);
        globalTap.loads.set(target.kind, entry);
        return result;
      };
    }
    return originalRefresh.apply(this, args);
  };
}

/**
 * Counts file writes and fsyncs made through `fs/promises` handles (the Host's atomic state
 * files). The FileHandle class is not exported, so its prototype is taken from a scratch handle.
 * SQLite's own writes happen inside the database workers and are not visible here.
 */
export async function installFileHandleTap(root: string): Promise<void> {
  installOpenTap();
  const fsp = await import("node:fs/promises");
  const probePath = join(root, "handle-probe");
  const handle = await fsp.open(probePath, "w");
  const proto = Object.getPrototypeOf(handle) as {
    writeFile: (data: unknown, ...rest: unknown[]) => Promise<void>;
    write: (...args: unknown[]) => Promise<unknown>;
    sync: () => Promise<void>;
  };
  await handle.close();
  const delegation = (path: string | undefined) => !!path && /[\\/]delegation[\\/]/.test(path);
  const pathOf = (self: object): string | undefined => handlePaths.get(self);
  const originalWriteFile = proto.writeFile;
  const originalWrite = proto.write;
  const originalSync = proto.sync;
  proto.writeFile = async function (this: object, data: unknown, ...rest: unknown[]) {
    const bytes =
      typeof data === "string"
        ? Buffer.byteLength(data)
        : ((data as { byteLength?: number })?.byteLength ?? 0);
    globalTap.fs.writes++;
    globalTap.fs.writeBytes += bytes;
    if (delegation(pathOf(this))) {
      globalTap.fs.delegationWrites++;
      globalTap.fs.delegationBytes += bytes;
    }
    return originalWriteFile.call(this, data, ...rest);
  };
  proto.write = async function (this: object, ...args: unknown[]) {
    globalTap.fs.writes++;
    const data = args[0] as { byteLength?: number } | string;
    const bytes = typeof data === "string" ? Buffer.byteLength(data) : (data?.byteLength ?? 0);
    globalTap.fs.writeBytes += bytes;
    if (delegation(pathOf(this))) {
      globalTap.fs.delegationWrites++;
      globalTap.fs.delegationBytes += bytes;
    }
    return originalWrite.apply(this, args);
  };
  proto.sync = async function (this: object) {
    const start = nowMs();
    try {
      return await originalSync.call(this);
    } finally {
      globalTap.fs.fsyncs++;
      globalTap.fs.fsyncMs += nowMs() - start;
      if (delegation(pathOf(this))) globalTap.fs.delegationFsyncs++;
    }
  };
}

const handlePaths = new WeakMap<object, string>();
/** Wraps `fs.promises.open` so handles carry their path. Must run before the Host opens files. */
export function installOpenTap(): void {
  const fsp = require("node:fs/promises") as {
    open: (path: string, ...rest: unknown[]) => Promise<object>;
  };
  const originalOpen = fsp.open;
  fsp.open = async (path: string, ...rest: unknown[]) => {
    const handle = await originalOpen(path, ...rest);
    handlePaths.set(handle, String(path));
    globalTap.fs.pathsKnown = true;
    return handle;
  };
  syncBuiltinESMExports();
}

// ---------------------------------------------------------------------------------------------

export type DbTap = {
  statements: number;
  commits: number;
  commitMs: number[];
  queueWaitMs: number[];
  holdMs: number[];
  sql: Map<string, { count: number; sample: string }>;
};

const normalizeSql = (sql: string): string =>
  sql
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\((?:\?,\s*)+\?\)/g, "(?...)");

export function tapDatabase(store: HostStore): DbTap {
  const db = store.db as unknown as Record<string, (...args: unknown[]) => unknown> & {
    ownsScope: boolean;
  };
  const tap: DbTap = {
    statements: 0,
    commits: 0,
    commitMs: [],
    queueWaitMs: [],
    holdMs: [],
    sql: new Map(),
  };
  const count = (sql: unknown) => {
    if (typeof sql !== "string") return;
    tap.statements++;
    const key = normalizeSql(sql);
    const entry = tap.sql.get(key);
    if (entry) entry.count++;
    else tap.sql.set(key, { count: 1, sample: sql });
  };
  const query = db.query!.bind(db);
  db.query = (method: unknown, sql: unknown, params: unknown) => {
    count(sql);
    return query(method, sql, params);
  };
  const exec = db.exec!.bind(db);
  db.exec = (sql: unknown) => {
    count(sql);
    if (typeof sql === "string" && /^\s*COMMIT\s*;?\s*$/i.test(sql)) {
      const start = nowMs();
      tap.commits++;
      return (exec(sql) as Promise<unknown>).finally(() => tap.commitMs.push(nowMs() - start));
    }
    return exec(sql);
  };
  const runMany = db.runMany!.bind(db);
  db.runMany = (sql: unknown, rows: unknown) => {
    count(sql);
    return runMany(sql, rows);
  };
  const scope = db.scope!.bind(db);
  db.scope = (work: unknown, signal: unknown, options: unknown) => {
    // Only a top-level entry waits in the FIFO; nested scopes join their owner at once.
    if (db.ownsScope) return scope(work, signal, options);
    const asked = nowMs();
    return scope(
      () => {
        const entered = nowMs();
        tap.queueWaitMs.push(entered - asked);
        const result = (work as () => unknown)();
        if (result && typeof (result as Promise<unknown>).then === "function")
          return (result as Promise<unknown>).finally(() => tap.holdMs.push(nowMs() - entered));
        tap.holdMs.push(nowMs() - entered);
        return result;
      },
      signal,
      options,
    );
  };
  return tap;
}

// ---------------------------------------------------------------------------------------------

export type H1Host = {
  label: string;
  dir: string;
  dbPath: string;
  store: HostStore;
  engine: HostEngine;
  server: Awaited<ReturnType<typeof createHostServer>>;
  provider: FakeProvider;
  port: number;
  base: string;
  wsBase: string;
  token: string;
  projectId: string;
  projectDir: string;
  tap: DbTap;
  openMs: { store: number; engine: number; listen: number };
  call: (
    method: string,
    params?: unknown,
    token?: string,
  ) => Promise<{ status: number; value: any; bytes: number }>;
  close: () => Promise<void>;
};

export type OpenOptions = {
  root: string;
  label: string;
  /** Copy this closed database (and its project folder) instead of starting empty. */
  template?: { dbPath: string; projectDir: string };
  /** Project folder when there is no template. */
  projectDir?: string;
  extraDevices?: number;
  /**
   * Start the schedulers host/cli.ts starts after listening (Work tasks 30 s tick, automations, store
   * maintenance). createHostServer does not start them. Idle, soak, crew and Work scenarios turn
   * them on; the others leave them off so a tick cannot land inside a short measurement.
   */
  productionTimers?: boolean;
};

export function copyDatabase(from: string, to: string): void {
  mkdirSync(join(to, ".."), { recursive: true });
  copyFileSync(from, to);
  for (const suffix of ["-wal", "-shm"])
    if (existsSync(from + suffix)) copyFileSync(from + suffix, to + suffix);
}

export function fileSize(path: string): number | null {
  try {
    return statSync(path).size;
  } catch {
    return null;
  }
}

export async function openH1Host(options: OpenOptions): Promise<H1Host> {
  installGuards();
  const dir = join(options.root, options.label);
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, "host.db");
  if (options.template) copyDatabase(options.template.dbPath, dbPath);
  const projectDir = options.template?.projectDir ?? options.projectDir ?? join(dir, "project");
  mkdirSync(projectDir, { recursive: true });
  // Branch labels would start `git` for every session row; a fixed label keeps the Host's own list path.
  (branchCache as unknown as { get: () => Promise<string> }).get = async () => "main";

  const t0 = nowMs();
  const store = new HostStore(dbPath);
  await store.ready;
  const tStore = nowMs();
  const provider = new FakeProvider();
  const engine = new HostEngine(store, { codex: provider as never });
  await engine.ready;
  const tEngine = nowMs();
  const tap = tapDatabase(store);
  const server = await createHostServer(
    engine,
    ["codex"] as RemoteProvider[],
    undefined,
    undefined,
    undefined,
    new DesktopSessions(),
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const tListen = nowMs();
  const port = (server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const token = (await store.issueDevice("h1 client")).token;
  const project = await engine.openProject(projectDir);
  if (options.productionTimers) {
    server.automations.start();
    server.tasks.start();
    store.startMaintenance();
  }
  let closed = false;
  const host: H1Host = {
    label: options.label,
    dir,
    dbPath,
    store,
    engine,
    server,
    provider,
    port,
    base,
    wsBase: `ws://127.0.0.1:${port}`,
    token,
    projectId: project.id,
    projectDir,
    tap,
    openMs: { store: tStore - t0, engine: tEngine - tStore, listen: tListen - tEngine },
    async call(method, params = {}, bearer = token) {
      const response = await fetch(`${base}/rpc`, {
        method: "POST",
        headers: { Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({ version: 1, environmentId: store.environmentId, method, params }),
      });
      const text = await response.text();
      return {
        status: response.status,
        value: JSON.parse(text) as any,
        bytes: Buffer.byteLength(text),
      };
    },
    async close() {
      if (closed) return;
      closed = true;
      if (options.productionTimers) {
        server.tasks.stop();
        server.automations.stop();
      }
      provider.finishAll();
      await engine.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await server.closeResources();
      await store.close();
    },
  };
  return host;
}
