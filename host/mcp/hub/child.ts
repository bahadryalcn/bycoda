import { spawn, type ChildProcess } from "node:child_process";
import { recordDuration } from "../../diagnostics/perf-metrics";
import { resolveHubLaunch } from "./launch";
import {
  hubChildLeadsGroup,
  killProcessTree,
  reapProcessGroup,
  TREE_KILL_DEADLINE_MS,
} from "./process-tree";
import { splitStdoutLines } from "./stdout-lines";
import type { InventoryDefinition } from "./inventory";
import type { HubCache } from "./cache";
import { collectMcpTools } from "./tool-pages";
import { redactSecretValues } from "../../secrets/secret-redact";

type Rpc = Record<string, any>;
type Pending = {
  resolve: (message: Rpc) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

export const REQUEST_TIMEOUT_MS = 120_000;
export const STOP_GRACE_MS = 3_000;
const DEFAULT_CLIENT = {
  protocolVersion: "2025-06-18",
  capabilities: {},
  clientInfo: { name: "bycoda-mcp-hub", version: "1" },
};
const LIST_METHODS = new Set(["resources/list", "resources/templates/list", "prompts/list"]);

export type ChildOptions = {
  definition: InventoryDefinition;
  projectEnv?: Record<string, string>;
  /** "shared", `project:<account>` or the session id: which callers share this process. */
  scopeKey: string;
  cwd: string;
  idleMs: number;
  requestTimeoutMs?: number;
  stopGraceMs?: number;
  now: () => number;
  loadCache: () => Promise<HubCache | undefined>;
  saveCache: (cache: HubCache) => Promise<void>;
  /** Called before a process is spawned so the hub can free capacity. It may wait for a slot;
   * `signal` aborts that wait. The returned claim is released once the spawn attempt settles. */
  beforeStart: (child: McpChild, signal: AbortSignal) => Promise<{ release(): void }>;
  /** Called whenever a slot may have opened: exit, stop, or a child idle again after a reply. */
  onCapacityChange?: () => void;
};

/** One start attempt: the wait for a slot is shared, so it is cancelled only when every
 * caller that joined it has given up. */
type StartAttempt = { ready: Promise<void>; waitAbort: AbortController; interested: number };

const rpcError = (id: unknown, code: number, message: string): Rpc => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

const cancelled = (signal?: AbortSignal) =>
  signal?.reason instanceof Error ? signal.reason : new Error("MCP request cancelled.");

/** One stdio server process for one (name, scope). Requests are remapped to internal ids
 * so concurrent clients keep their own ids; the process starts only when a request needs it. */
export class McpChild {
  proc?: ChildProcess;
  private ready?: Promise<void>;
  private readonly pending = new Map<string, Pending>();
  private attempt?: StartAttempt;
  private spawnedAt?: number;
  private clientParams?: Record<string, unknown>;
  private initResult?: Rpc;
  private idleTimer?: NodeJS.Timeout;
  private seq = 0;
  private handshaken = false;
  lastUsed: number;
  startedAt?: number;

  constructor(private readonly options: ChildOptions) {
    this.lastUsed = options.now();
  }

  get name(): string {
    return this.options.definition.name;
  }

  get scopeKey(): string {
    return this.options.scopeKey;
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  /** Returns the response for requests, or undefined for notifications. `signal` cancels the
   * wait for a process slot or the shared start; a request already written to the child runs on. */
  async handle(message: Rpc, signal?: AbortSignal, live = false): Promise<Rpc | undefined> {
    this.touch();
    const method = typeof message.method === "string" ? message.method : "";
    if (message.id === undefined) {
      // The client's initialized notification is replayed to each child on start.
      if (method === "notifications/initialized" || !this.proc) return undefined;
      this.write({ jsonrpc: "2.0", method, ...(message.params ? { params: message.params } : {}) });
      return undefined;
    }
    const cache = live ? undefined : await this.options.loadCache();
    if (method === "initialize") {
      this.clientParams = (message.params ?? {}) as Record<string, unknown>;
      if (cache && this.cacheUsable(cache))
        return { jsonrpc: "2.0", id: message.id, result: cache.initialize };
      try {
        await this.start(!live, signal);
        return { jsonrpc: "2.0", id: message.id, result: this.initResult };
      } catch (error) {
        return this.startFailure(message.id, error, signal);
      }
    }
    if (!this.proc && cache) {
      if (method === "ping") return { jsonrpc: "2.0", id: message.id, result: {} };
      if (method === "tools/list" && message.params?.cursor === undefined)
        return { jsonrpc: "2.0", id: message.id, result: { tools: cache.tools } };
      if (LIST_METHODS.has(method) && cache.lists[method] !== undefined)
        return { jsonrpc: "2.0", id: message.id, result: cache.lists[method] };
    }
    try {
      await this.start(false, signal);
    } catch (error) {
      return this.startFailure(message.id, error, signal);
    }
    const reply = await this.send(message).catch((error: unknown) =>
      rpcError(message.id, -32603, `${this.name} MCP request failed: ${reason(error)}`),
    );
    return { ...reply, id: message.id };
  }

  private startFailure(id: unknown, error: unknown, signal?: AbortSignal): Rpc {
    if (signal?.aborted) return rpcError(id, -32800, "MCP request cancelled.");
    return rpcError(id, -32603, `${this.name} MCP failed to start: ${reason(error)}`);
  }

  private cacheUsable(cache: HubCache): boolean {
    return cache.protocolVersion === this.clientParams?.protocolVersion;
  }

  /** Joins the shared start (beginning it if needed). A caller that is cancelled stops waiting;
   * the slot wait itself is aborted only when no joined caller is left. */
  private start(fill: boolean, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(cancelled(signal));
    const attempt = this.ready && this.attempt ? this.attempt : this.begin(fill);
    attempt.interested++;
    return new Promise<void>((resolve, reject) => {
      let joined = true;
      const leave = () => {
        if (!joined) return false;
        joined = false;
        signal?.removeEventListener("abort", onAbort);
        attempt.interested--;
        return true;
      };
      const onAbort = () => {
        if (!leave()) return;
        if (attempt.interested === 0) attempt.waitAbort.abort(cancelled(signal));
        reject(cancelled(signal));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      attempt.ready.then(
        () => {
          if (leave()) resolve();
        },
        (error: unknown) => {
          if (leave()) reject(error);
        },
      );
    });
  }

  /** Starts the process and handshake once. `fill` waits for listings to be cached. */
  private begin(fill: boolean): StartAttempt {
    const began = performance.now();
    const waitAbort = new AbortController();
    // Deferred so the shared `ready` is set before any await can let a second caller in.
    const ready: Promise<void> = Promise.resolve().then(async () => {
      const claim = await this.options.beforeStart(this, waitAbort.signal);
      try {
        await this.spawnProcess();
      } finally {
        claim.release();
      }
      const init = (await this.request("initialize", this.clientParams ?? DEFAULT_CLIENT)) as Rpc;
      this.write({ jsonrpc: "2.0", method: "notifications/initialized" });
      this.initResult = init;
      this.startedAt = this.options.now();
      this.handshaken = true;
      recordDuration("mcp.ext.start", performance.now() - began);
      // No capacity notice here: this child is about to serve the call that started it, and a
      // waiter must not evict it before that call is written.
      this.touch();
      const refresh = this.refreshCache(init);
      if (fill) await refresh;
      else void refresh.catch(() => undefined);
    });
    const attempt: StartAttempt = { ready, waitAbort, interested: 0 };
    this.ready = ready;
    this.attempt = attempt;
    ready.catch(() => {
      // Only this attempt's own failure cleans up: a stop() or exit already cleared `ready`, and
      // a newer attempt's process must not be killed by an older attempt's late rejection.
      if (this.ready !== ready) return;
      this.ready = undefined;
      this.stop();
    });
    return attempt;
  }

  /** True while the process is spawned but its handshake has not finished. */
  get starting(): boolean {
    return !!this.proc && !this.handshaken;
  }

  /** Milliseconds until a starting child has had `graceMs` to finish its handshake. */
  startupLeftMs(graceMs: number): number | undefined {
    if (!this.starting || this.spawnedAt === undefined) return undefined;
    return Math.max(0, this.spawnedAt + graceMs - this.options.now());
  }

  /** The hub may stop it to free capacity: handshaken and idle, or still starting after the
   * grace period. A child with a request in flight is never evictable. */
  canEvict(graceMs: number): boolean {
    if (!this.proc) return false;
    return this.handshaken ? this.pending.size === 0 : this.startupLeftMs(graceMs) === 0;
  }

  private async spawnProcess(): Promise<void> {
    const { definition, cwd, projectEnv } = this.options;
    if (definition.kind !== "stdio" || !definition.command)
      throw new Error("Only stdio servers run as hub children.");
    const env = { ...process.env, ...definition.env };
    if (process.platform === "win32" && projectEnv) {
      // Windows treats env names case-insensitively. Node otherwise keeps the first sorted key.
      const names = new Set(Object.keys(projectEnv).map((name) => name.toUpperCase()));
      for (const inherited of Object.keys(env))
        if (names.has(inherited.toUpperCase())) delete env[inherited];
    }
    Object.assign(env, projectEnv);
    // Bare `npx`/`uvx` definitions resolve on PATH; Windows .cmd shims need cmd.exe.
    const launch = await resolveHubLaunch(definition.command, definition.args ?? [], env);
    const proc = spawn(launch.shell?.command ?? launch.command, launch.shell?.args ?? launch.args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      // Its own process group on POSIX, so npx/uvx grandchildren die with the launcher.
      detached: hubChildLeadsGroup(),
      ...(launch.shell ? { windowsVerbatimArguments: true } : {}),
    });
    this.proc = proc;
    this.spawnedAt = this.options.now();
    // Errors carry paths and arguments, so only the code is kept.
    proc.on("error", (error) =>
      this.childGone(proc, `spawn failed (${(error as NodeJS.ErrnoException).code ?? "error"})`),
    );
    proc.on("exit", () => {
      // Whether it exited on its own or after stop(), it may have left descendants behind.
      reapProcessGroup(proc);
      this.childGone(proc, "exited");
    });
    proc.stdin?.on("error", () => undefined);
    const lines = splitStdoutLines(
      (line) => this.onLine(proc, line),
      () => this.onOversizedLine(proc),
    );
    proc.stdout?.on("data", (chunk: Buffer) => lines.push(chunk));
    proc.stdout?.on("end", () => lines.end());
  }

  /** A line past the cap cannot be tied to one request id, so the child is stopped and its pending requests fail. */
  private onOversizedLine(proc: ChildProcess): void {
    if (this.proc !== proc) return;
    this.stop();
  }

  private onLine(proc: ChildProcess, line: string): void {
    if (this.proc !== proc || !line.trim()) return;
    let message: Rpc;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    if (message.method === undefined && message.id !== undefined) {
      const key = String(message.id);
      const waiting = this.pending.get(key);
      if (!waiting) return;
      this.pending.delete(key);
      clearTimeout(waiting.timer);
      const secrets = Object.values({
        ...this.options.definition.env,
        ...this.options.projectEnv,
      }).map((value) => ({ name: "mcp", value }));
      waiting.resolve(redactSecretValues(message, secrets));
      this.touch();
      // Idle again, so the hub may reuse its slot for a waiting caller.
      if (this.pending.size === 0) this.options.onCapacityChange?.();
      return;
    }
    // Server-to-client requests cannot be answered over stateless HTTP.
    if (message.method !== undefined && message.id !== undefined)
      this.write({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Unsupported client request." },
      });
  }

  private childGone(proc: ChildProcess, why: string): void {
    if (this.proc !== proc) return;
    this.proc = undefined;
    this.ready = undefined;
    this.handshaken = false;
    this.spawnedAt = undefined;
    clearTimeout(this.idleTimer);
    this.rejectAll(new Error(`${this.name} MCP server ${why}`));
    this.options.onCapacityChange?.();
  }

  private rejectAll(error: Error): void {
    for (const [key, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      this.pending.delete(key);
      waiting.reject(error);
    }
  }

  private write(message: Rpc): void {
    this.proc?.stdin?.write(JSON.stringify(message) + "\n");
  }

  /** Internal request (handshake, listings) that is not tied to a client id. */
  private async request(method: string, params: unknown): Promise<unknown> {
    const reply = await this.send({ jsonrpc: "2.0", method, params });
    if (reply.error) throw new Error(String(reply.error.message ?? "request failed"));
    return reply.result;
  }

  /** Remaps the id, writes one line, and resolves with the child's full reply. */
  private send(message: Rpc): Promise<Rpc> {
    const id = `hub-${++this.seq}`;
    return new Promise<Rpc>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("request timed out"));
        if (this.pending.size === 0) this.options.onCapacityChange?.();
      }, this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ ...message, id });
    });
  }

  private async refreshCache(init: Rpc): Promise<void> {
    const caps = (init?.capabilities ?? {}) as Rpc;
    const listing = async (method: string, enabled: unknown) => {
      if (!enabled) return undefined;
      try {
        return await this.request(method, {});
      } catch {
        return undefined;
      }
    };
    const tools = caps.tools
      ? await collectMcpTools((params) => this.request("tools/list", params)).catch(() => undefined)
      : [];
    if (!tools) return;
    const lists: Record<string, unknown> = {};
    for (const [method, enabled] of [
      ["resources/list", caps.resources],
      ["resources/templates/list", caps.resources],
      ["prompts/list", caps.prompts],
    ] as const) {
      const value = await listing(method, enabled);
      if (value !== undefined) lists[method] = value;
    }
    await this.options.saveCache({
      version: 2,
      protocolVersion: String(init.protocolVersion ?? ""),
      initialize: init,
      tools,
      lists,
      savedAt: this.options.now(),
    });
  }

  private touch(): void {
    this.lastUsed = this.options.now();
    clearTimeout(this.idleTimer);
    if (this.proc) this.idleTimer = setTimeout(() => this.onIdle(), this.options.idleMs);
  }

  private onIdle(): void {
    if (this.pending.size > 0) return this.touch();
    recordDuration("mcp.ext.idleStop", 0);
    this.stop();
  }

  /** Closes stdin, then kills the process tree if it has not exited after the grace period. */
  stop(): void {
    this.end(false, () => undefined);
  }

  /**
   * The Host is exiting: resolves once the launcher has exited or its tree was killed, with the
   * kill timer referenced so the exit cannot skip it. A detached POSIX child gets no signal when
   * the Host ends, and a Windows tree cannot be found once its launcher is gone, so Windows kills
   * the tree before closing stdin.
   */
  stopForShutdown(): Promise<void> {
    return new Promise((resolve) => this.end(true, resolve));
  }

  /** `done` runs once the launcher has exited or its tree was killed. */
  private end(shutdown: boolean, done: () => void): void {
    const proc = this.proc;
    if (!proc) return done();
    this.proc = undefined;
    this.ready = undefined;
    this.handshaken = false;
    this.startedAt = undefined;
    this.spawnedAt = undefined;
    clearTimeout(this.idleTimer);
    this.rejectAll(new Error(`${this.name} MCP server stopped`));
    if (proc.exitCode !== null || proc.signalCode !== null) done();
    else {
      const treeFirst = shutdown && !hubChildLeadsGroup();
      if (treeFirst) killProcessTree(proc);
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      const kill = setTimeout(() => {
        if (!treeFirst) killProcessTree(proc);
        // The exit below reports the kill; a launcher that survives it must not hold shutdown.
        giveUp = setTimeout(done, TREE_KILL_DEADLINE_MS);
        if (!shutdown) giveUp.unref();
      }, this.options.stopGraceMs ?? STOP_GRACE_MS);
      if (!shutdown) kill.unref();
      proc.once("exit", () => {
        clearTimeout(kill);
        clearTimeout(giveUp);
        done();
      });
    }
    try {
      proc.stdin?.end();
    } catch {
      // The process is already gone; the kill timer above is harmless.
    }
    this.options.onCapacityChange?.();
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}
