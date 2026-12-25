import { spawn, type ChildProcess } from "node:child_process";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { createLogger } from "../../diagnostics/logger";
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
import { collectMcpList, collectMcpTools, type McpListKey } from "./tool-pages";
import { redactSecretValues } from "../../secrets/secret-redact";

type Rpc = Record<string, any>;
type Pending = {
  resolve: (message: Rpc) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
};

const log = createLogger("host.mcp-hub");
const LOG_REPEAT_MS = 5 * 60_000;
const MAX_LOG_KEYS = 500;
const logged = new Map<string, { at: number; suppressed: number }>();

/**
 * The Hub's one diagnostic line, at most once per server and reason in `LOG_REPEAT_MS`. Fields
 * hold names, classes, statuses and durations only: never arguments, results, URLs, headers,
 * tokens or environment values.
 */
export function logMcpIssue(
  level: "warn" | "error",
  server: string,
  reason: string,
  message: string,
  fields: Record<string, string | number | undefined>,
): void {
  const key = `${server}\0${reason}`;
  const last = logged.get(key);
  if (last && elapsedSince(last.at) < LOG_REPEAT_MS) {
    last.suppressed++;
    return;
  }
  if (!last && logged.size >= MAX_LOG_KEYS) logged.delete(logged.keys().next().value!);
  logged.set(key, { at: monotonicNow(), suppressed: 0 });
  log[level](message, { server, ...fields, ...(last?.suppressed && { repeats: last.suppressed }) });
}

/** A short class of a start or exit failure; messages may hold paths or arguments. */
function errorClass(error: unknown): string {
  const { code, message, name } = (error ?? {}) as NodeJS.ErrnoException;
  if (typeof code === "string") return code;
  const known = /spawn failed \((\w+)\)|(exited|timed out|stopped)/.exec(message ?? "");
  return known?.[1] ?? known?.[2] ?? name ?? "error";
}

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
  /** Called once a process exists, so the hub can watch its memory. */
  onSpawn?: () => void;
};

/** One start attempt: the wait for a slot is shared, so it is cancelled only when every
 * caller that joined it has given up. */
type StartAttempt = { ready: Promise<void>; waitAbort: AbortController; interested: number };

const rpcError = (id: unknown, code: number, message: string): Rpc => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

type Stopping = { done: Promise<void>; forShutdown(): void };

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
  /** Set once the Hub dropped this child or is closing: it may never spawn again. */
  private retired = false;
  private relisting?: { again: boolean };
  /** Launchers stopped but not yet exited or killed; Host shutdown must still wait for them. */
  private readonly stopping = new Set<Stopping>();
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

  get scopeKind(): "shared" | "project" | "session" {
    if (this.scopeKey === "shared") return "shared";
    return this.scopeKey.startsWith("project:") ? "project" : "session";
  }

  get pendingCount(): number {
    return this.pending.size;
  }

  private assertNotRetired(): void {
    if (this.retired) throw new Error(`${this.name} MCP server was closed.`);
  }

  /** Returns the response for requests, or undefined for notifications. `signal` cancels the
   * wait for a process slot, the shared start, or an in-flight request (sending
   * `notifications/cancelled`). */
  async handle(
    message: Rpc,
    signal?: AbortSignal,
    live = false,
    onDispatch?: () => void,
  ): Promise<Rpc | undefined> {
    this.touch();
    const method = typeof message.method === "string" ? message.method : "";
    if (message.id === undefined) {
      // The client's initialized notification is replayed to each child on start.
      if (method === "notifications/initialized" || !this.proc) return undefined;
      this.write({ jsonrpc: "2.0", method, ...(message.params ? { params: message.params } : {}) });
      return undefined;
    }
    if (signal?.aborted) return rpcError(message.id, -32800, "MCP request cancelled.");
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
    if (signal?.aborted) return rpcError(message.id, -32800, "MCP request cancelled.");
    // Stopped between the start and here: nothing can be written.
    if (!this.proc) return this.startFailure(message.id, new Error("it was stopped."), signal);
    // No await between reserving the write and sending it to the initialized child.
    onDispatch?.();
    const reply = await this.send(message, signal).catch((error: unknown) => {
      // The gateway must distinguish transport loss from a server error reply.
      if (onDispatch) throw error;
      return signal?.aborted
        ? rpcError(message.id, -32800, "MCP request cancelled.")
        : rpcError(message.id, -32603, `${this.name} MCP request failed: ${reason(error)}`);
    });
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
    if (this.retired) return Promise.reject(new Error(`${this.name} MCP server was closed.`));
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
      let init: Rpc;
      try {
        try {
          await this.spawnProcess();
        } finally {
          claim.release();
        }
        init = (await this.request("initialize", this.clientParams ?? DEFAULT_CLIENT)) as Rpc;
      } catch (error) {
        if (!this.retired)
          logMcpIssue("warn", this.name, "start-failed", "MCP server failed to start.", {
            scope: this.scopeKind,
            error: errorClass(error),
            durationMs: Math.round(performance.now() - began),
          });
        throw error;
      }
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
    // Shutdown or a released probe may have happened while the slot or launcher was awaited.
    this.assertNotRetired();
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
    this.options.onSpawn?.();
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
    if (message.id === undefined && message.method === "notifications/tools/list_changed") {
      this.relist();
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

  /** Replaces the saved listings after the server says they changed. Changes during a listing
   * cause one more; a server that announces on every listing therefore cannot loop. */
  private relist(): void {
    if (this.relisting) {
      this.relisting.again = true;
      return;
    }
    const init = this.initResult;
    if (!this.handshaken || !init) return;
    const state = (this.relisting = { again: false });
    const proc = this.proc;
    void (async () => {
      await this.refreshCache(init);
      if (state.again && this.proc === proc) await this.refreshCache(init);
    })()
      .catch(() => undefined)
      .finally(() => (this.relisting = undefined));
  }

  private childGone(proc: ChildProcess, why: string): void {
    if (this.proc !== proc) return;
    // Only an exit nobody asked for reaches here; a failed start is logged by `begin`.
    if (this.handshaken)
      logMcpIssue("warn", this.name, "exited", "MCP server exited unexpectedly.", {
        scope: this.scopeKind,
        error: proc.signalCode ?? errorClass({ message: why }),
        status: proc.exitCode ?? undefined,
        durationMs: this.startedAt && this.options.now() - this.startedAt,
      });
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
  private send(message: Rpc, signal?: AbortSignal): Promise<Rpc> {
    if (signal?.aborted) return Promise.reject(cancelled(signal));
    const id = `hub-${++this.seq}`;
    return new Promise<Rpc>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const notifyCancelled = (why: string) => {
        if (!this.proc) return;
        this.write({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: id, reason: why },
        });
      };
      const onAbort = () => {
        if (!this.pending.delete(id)) return;
        cleanup();
        notifyCancelled("Request cancelled.");
        reject(cancelled(signal));
        if (this.pending.size === 0) this.options.onCapacityChange?.();
      };
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        cleanup();
        notifyCancelled("Request timed out.");
        reject(new Error("request timed out"));
        if (this.pending.size === 0) this.options.onCapacityChange?.();
      }, this.options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        resolve: (reply) => {
          cleanup();
          resolve(reply);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
        timer,
      });
      this.write({ ...message, id });
    });
  }

  private async refreshCache(init: Rpc): Promise<void> {
    const caps = (init?.capabilities ?? {}) as Rpc;
    const listing = async (method: string, key: McpListKey, label: string, enabled: unknown) => {
      if (!enabled) return undefined;
      try {
        const items = await collectMcpList(key, label, (params) => this.request(method, params));
        return { [key]: items };
      } catch {
        return undefined;
      }
    };
    const tools = caps.tools
      ? await collectMcpTools((params) => this.request("tools/list", params)).catch(() => undefined)
      : [];
    if (!tools) return;
    const lists: Record<string, unknown> = {};
    for (const [method, key, label, enabled] of [
      ["resources/list", "resources", "resource list", caps.resources],
      ["resources/templates/list", "resourceTemplates", "resource template list", caps.resources],
      ["prompts/list", "prompts", "prompt list", caps.prompts],
    ] as const) {
      const value = await listing(method, key, label, enabled);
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

  /** Closes stdin, then kills the process tree if it has not exited after the grace period.
   * `reason` is appended to the error that requests in flight fail with. */
  stop(reason?: string): void {
    // Only the memory watch gives a reason.
    if (reason && this.proc)
      logMcpIssue("warn", this.name, "memory-cap", "MCP server stopped for its memory use.", {
        scope: this.scopeKind,
        durationMs: this.startedAt && this.options.now() - this.startedAt,
      });
    // `end` only resolves; shutdown waits on the same stop through `stopped()`.
    void this.end(false, reason).catch(() => undefined);
  }

  /** Stops for good: a start still waiting for a slot or launcher will not spawn. */
  retire(): void {
    this.retired = true;
    this.stop();
  }

  /**
   * The Host is exiting: resolves once the launcher has exited or its tree was killed, with the
   * kill timer referenced so the exit cannot skip it. A detached POSIX child gets no signal when
   * the Host ends, and a Windows tree cannot be found once its launcher is gone, so Windows kills
   * the tree before closing stdin. Launchers an earlier `stop()` left in their grace period are
   * held to the same terms.
   */
  stopForShutdown(): Promise<void> {
    this.retired = true;
    for (const stopping of this.stopping) stopping.forShutdown();
    return Promise.all([this.end(true), this.stopped()]).then(() => undefined);
  }

  /** Resolves once every launcher this child stopped has exited or had its tree killed. */
  stopped(): Promise<void> {
    return Promise.all([...this.stopping].map((stopping) => stopping.done)).then(() => undefined);
  }

  /** Resolves once the launcher has exited or its tree was killed. */
  private end(shutdown: boolean, reason?: string): Promise<void> {
    const proc = this.proc;
    if (!proc) return Promise.resolve();
    this.proc = undefined;
    this.ready = undefined;
    this.handshaken = false;
    this.startedAt = undefined;
    this.spawnedAt = undefined;
    clearTimeout(this.idleTimer);
    this.rejectAll(new Error(`${this.name} MCP server stopped${reason ? `: ${reason}` : ""}`));
    let done = Promise.resolve();
    if (proc.exitCode === null && proc.signalCode === null) {
      let finish!: () => void;
      done = new Promise((resolve) => (finish = resolve));
      let kill: ReturnType<typeof setTimeout> | undefined;
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      let treeKilled = false;
      const killTree = () => {
        if (treeKilled) return;
        treeKilled = true;
        killProcessTree(proc);
      };
      const stopping: Stopping = {
        done,
        forShutdown: () => {
          if (shutdown) return;
          shutdown = true;
          if (!hubChildLeadsGroup()) killTree();
          kill?.ref();
          giveUp?.ref();
        },
      };
      const settle = () => {
        clearTimeout(kill);
        clearTimeout(giveUp);
        this.stopping.delete(stopping);
        finish();
      };
      if (shutdown && !hubChildLeadsGroup()) killTree();
      kill = setTimeout(() => {
        killTree();
        // The exit below reports the kill; a launcher that survives it must not hold shutdown.
        giveUp = setTimeout(settle, TREE_KILL_DEADLINE_MS);
        if (!shutdown) giveUp.unref();
      }, this.options.stopGraceMs ?? STOP_GRACE_MS);
      if (!shutdown) kill.unref();
      this.stopping.add(stopping);
      proc.once("exit", settle);
    }
    try {
      proc.stdin?.end();
    } catch {
      // The process is already gone; the kill timer above is harmless.
    }
    this.options.onCapacityChange?.();
    return done;
  }
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}
