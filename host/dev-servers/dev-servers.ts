import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { isAbsolute, relative, resolve, win32 } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { EventEmitter } from "node:events";
import type { Readable } from "node:stream";
import { monotonicNow } from "../../src/shared/lib/time/timestamps";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import { prepareDevServerGuardian } from "../dev-server-guardian";
import { spawnOffMainThread } from "../execution/spawn-worker";
import { addLaunchStage, awaitedOperation, operationStage } from "../execution/awaited-operation";
import type { NativeGuardianChild } from "../provider-guardian";
import type {
  DevProcess,
  DevProcessIdentity,
  DevServer,
  DevServerDetails,
  DevServerEndpoint,
  DevServerScan,
  DevServerStartResult,
  DevServerStop,
} from "../../src/features/host-tools/devServerTypes";
import { DevServerDiscovery } from "./dev-server-discovery";
import { DevPortLeases, portLeaseEnvironment } from "./dev-port-leases";
import {
  commandWithPort,
  fallbackShell,
  freePortAfter,
  freePortHint,
  portConflictError,
  type CommandShell,
} from "./port-guidance";
import type { TreeTermination, TreeTerminationResult } from "./windows-tree-termination";
import type { WorkspacePortKind, WorkspacePortLease } from "../workspaces/workspace-contracts";
import {
  resolveShellProfile,
  shellInvocation,
  type ShellProfile,
} from "../execution/shellProfiles";
import type {
  RuntimeLogLevel,
  RuntimeLogSource,
} from "../../src/features/host-tools/runtimeLogTypes";
import {
  RuntimeLogLineRedactor,
  scrubRuntimeLogText,
  type RuntimeLogsService,
} from "../execution/runtime-logs";

export type DevServerProject = { id: string; name: string; path: string };
export type DevServerSessionAttribution = {
  sessionId: string;
  sessionTitle?: string;
  projectId?: string;
  projectName?: string;
  cwd?: string;
};
export type WorkspaceDevServerRequest = {
  workspaceId: string;
  runId: string;
  kinds: WorkspacePortKind[];
  preferred?: Partial<Record<WorkspacePortKind, number>>;
  command: string;
  cwd: string;
  projectId?: string;
  name?: string;
};
export interface DevServerProcessDiscovery {
  listeners(): Promise<{ process: DevProcess; endpoints: DevServerEndpoint[] }[]>;
  processes(): Promise<DevProcess[]>;
  /** A fast answer without owners, where the platform has one. */
  listeningPorts?(): Promise<ReadonlySet<number> | undefined>;
  identity(pid: number): Promise<DevProcess | undefined>;
  signal(identity: DevProcessIdentity, force: boolean): Promise<void>;
  /** Ends processes the Host started in one step, where the platform has one. */
  terminateTree?(request: TreeTermination): Promise<TreeTerminationResult>;
  consoleMembers?(root: DevProcessIdentity): Promise<DevProcessIdentity[]>;
  invalidate?(): void;
}

type DevServerChild = Pick<EventEmitter, "on" | "once" | "off"> & {
  readonly pid?: number;
  readonly stdout: Readable | null;
  readonly stderr: Readable | null;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
};
/** The conversation that calls. Its starts may move to a free port and are its own to clean up. */
export type DevServerAgent = { owner: string };
type AgentStart = DevServerAgent & { command: unknown; expectedPort: unknown };
type ManagedServer = {
  server: DevServer;
  /** Set only for a server an agent started; the owner's own starts never carry it. */
  agent?: AgentStart;
  child: DevServerChild;
  guardian?: NativeGuardianChild;
  identities: Map<number, DevProcess>;
  output: RedactedOutput;
  expectedPort?: number;
  failedPort?: number;
  /** The port conflict text this service wrote to `server.error`; other errors never match it. */
  conflictError?: string;
  exitCode?: number | null;
  exited?: boolean;
  shutdownUnverified?: boolean;
  treeRetired?: boolean;
};

export type DevServersOptions = {
  discovery?: DevServerProcessDiscovery;
  spawnProcess?: typeof spawn;
  prepareGuardian?: typeof prepareDevServerGuardian;
  shellProfile?: ShellProfile | null;
  graceMs?: number;
  pollMs?: number;
  /**
   * How long a start waits for a late port conflict or its first endpoint. Default 750, or
   * 3000 while a cheap port read can tell that the expected port is not open yet.
   */
  startSettleMs?: number;
  /** How long a start waits for a scan after spawning before it answers without one. Default 4000. */
  startScanMs?: number;
  cacheMs?: number;
  scanTimeoutMs?: number;
  maxConcurrent?: number;
  queueTimeoutMs?: number;
  closeTimeoutMs?: number;
  runtimeLogs?: RuntimeLogsService;
  portLeases?: DevPortLeases;
  startActivity?(cwd: string, ownerId: string): Promise<() => Promise<void>>;
  workspaceIdForDirectory?(cwd: string): Promise<string | undefined>;
  /** Maps live provider child PIDs to their owning Host session and project metadata. */
  sessionOwners?(): Promise<ReadonlyMap<number, DevServerSessionAttribution>>;
};

const same = (a: DevProcessIdentity | undefined, b: DevProcessIdentity | undefined) =>
  !!a && !!b && a.pid > 0 && !!a.startedAt && a.pid === b.pid && a.startedAt === b.startedAt;
const externalId = (process: DevProcessIdentity) =>
  `external:${process.pid}:${encodeURIComponent(process.startedAt)}`;
const failure = (error: unknown) => (error instanceof Error ? error.message : String(error));
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const MAX_LOG = 256 * 1024;
const STALE_LIST_MS = 60_000;
const MAX_MANAGED = 100;
const MAX_LINE = 8192;
const DEFAULT_GRACE_MS = 1_500;
const CONFLICT_OUTPUT_LINES = 12;
const CONFLICT_OUTPUT_LINE = 200;
/** Moves of one agent start to another port; a command that ignores PORT fails every time. */
const PORT_MOVES = 3;
/** An agent waits longer for the endpoint or a port error than the Servers panel does. */
const AGENT_SETTLE_MS = 3_000;

class RedactedOutput {
  private parts: string[] = [];
  private head = 0;
  private length = 0;
  private tail = "";

  append(chunk: string) {
    let scrubbed = scrubRuntimeLogText(this.tail + chunk, Number.MAX_SAFE_INTEGER);
    if (scrubbed.length > MAX_LOG) {
      // Copy the retained suffix so V8 cannot keep a huge discarded parent string alive.
      scrubbed = Buffer.from(scrubbed.slice(-MAX_LOG), "utf16le").toString("utf16le");
    }
    const boundary = Math.max(0, scrubbed.length - MAX_LINE);
    const prefix = scrubbed.slice(0, boundary);
    this.tail = scrubbed.slice(boundary);
    if (prefix) {
      this.parts.push(prefix);
      this.length += prefix.length;
    }
    let excess = this.length + this.tail.length - MAX_LOG;
    while (excess > 0 && this.head < this.parts.length) {
      const part = this.parts[this.head];
      if (part.length <= excess) {
        excess -= part.length;
        this.length -= part.length;
        this.parts[this.head] = "";
        this.head++;
      } else {
        this.parts[this.head] = part.slice(excess);
        this.length -= excess;
        excess = 0;
      }
    }
    if (this.head > 1024 && this.head * 2 > this.parts.length) {
      this.parts = this.parts.slice(this.head);
      this.head = 0;
    }
  }

  read() {
    return this.parts.slice(this.head).join("") + this.tail;
  }

  /** The last few non-empty lines without stack frames, short enough for an error text. */
  lastLines() {
    return (
      this.tail
        // oxlint-disable-next-line no-control-regex -- Strip ANSI controls from process output.
        .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
        .split(/\r?\n/)
        .filter((line) => line.trim() && !/^\s+at\s/.test(line))
        .slice(-CONFLICT_OUTPUT_LINES)
        .map((line) => truncateGraphemes(line, CONFLICT_OUTPUT_LINE))
        .join("\n")
    );
  }
}

function serverLogLevel(line: string): RuntimeLogLevel {
  if (
    /(?:\b(?:error|fatal|panic|exception|EADDRINUSE)\b|^\s*(?:TypeError|ReferenceError|SyntaxError):)/i.test(
      line,
    )
  )
    return "error";
  if (/\b(?:warn(?:ing)?|deprecated|deprecation)\b/i.test(line)) return "warn";
  if (/^\s*(?:\[debug\]|debug\s*[:\]])/i.test(line)) return "debug";
  // Toolchains often write successful builds and progress to stderr.
  return "info";
}

function legacyChunkRedactor() {
  let tail = "";
  let pemTail = "";
  let pem = false;
  let continuation: "line" | "bare" | '"' | "'" | undefined;
  return (chunk: string) => {
    const pemRaw = pemTail + chunk;
    const begin = /-----BEGIN [^-]*(?:PRIVATE KEY|CERTIFICATE)-----/.exec(pemRaw);
    if (pem || begin) {
      const end = /-----END [^-]*(?:PRIVATE KEY|CERTIFICATE)-----/.exec(
        pemRaw.slice(begin?.index ?? 0),
      );
      pemTail = pemRaw.slice(-128);
      pem = !end;
      tail = "";
      continuation = undefined;
      if (!end) return "[REDACTED]";
      const suffix = (begin?.index ?? 0) + end.index + end[0].length;
      pemTail = "";
      return `[REDACTED]${scrubRuntimeLogText(pemRaw.slice(suffix))}`;
    }
    pemTail = pemRaw.slice(-128);
    const raw = tail + chunk;
    let safe = chunk;
    if (continuation) {
      const end =
        continuation === "line"
          ? chunk.search(/[\r\n]/)
          : continuation === "bare"
            ? chunk.search(/[\s,;&}\]\r\n]/)
            : chunk.indexOf(continuation);
      safe = end < 0 ? "[REDACTED]" : `[REDACTED]${chunk.slice(end)}`;
      if (end >= 0) continuation = undefined;
    }
    if (
      /\b(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*:\s*[^\r\n]*$/i.test(
        raw,
      )
    ) {
      continuation = "line";
    } else {
      const value =
        /(?:\b(?:password|passwd|secret|client[_-]?secret|(?:access|refresh|id)[_-]?token|token|api[_-]?key)["']?\s*[:=]\s*|\b(?:Bearer|Basic)\s+)(?:"([^"\r\n]*)|'([^'\r\n]*)|([^\s,;&}\]\r\n]*))$/i.exec(
          raw,
        );
      if (value)
        continuation = value[1] !== undefined ? '"' : value[2] !== undefined ? "'" : "bare";
      else if (/\b(?:sk-|github_pat_|gh[pousr]_)[A-Za-z0-9_-]*$/.test(raw)) continuation = "bare";
    }
    tail = continuation ? "" : raw.slice(-128);
    return safe;
  };
}

function birthOrder(value: string): { namespace: string; time: bigint } | undefined {
  if (/^\d+$/.test(value)) return { namespace: "windows", time: BigInt(value) };
  const mac = /^(\d+):(\d+)$/.exec(value);
  if (mac) return { namespace: "mac", time: BigInt(mac[1]) * 1_000_000n + BigInt(mac[2]) };
  const linux = /^(.+):(\d+)$/.exec(value);
  if (linux) return { namespace: linux[1], time: BigInt(linux[2]) };
  return undefined;
}

/**
 * Walks a process's parent chain up to an active Host provider child PID, respecting
 * birth timestamps so a reused Windows PID can never spoof a session ancestor.
 */
export function devServerSessionOwner(
  target: DevProcess,
  processes: readonly DevProcess[],
  owners: ReadonlyMap<number, DevServerSessionAttribution>,
): DevServerSessionAttribution | undefined {
  if (!owners.size || target.pid <= 0) return undefined;
  const byPid = new Map(processes.map((process) => [process.pid, process]));
  let current: DevProcess | undefined = byPid.get(target.pid) ?? target;
  const seen = new Set<number>([current.pid]);
  for (let depth = 0; depth < 64 && current; depth++) {
    const owner = owners.get(current.pid);
    if (owner) return owner;
    if (current.parentPid === undefined || current.parentPid <= 0 || seen.has(current.parentPid))
      break;
    const parent = byPid.get(current.parentPid);
    if (!parent) {
      // The provider child itself may not appear in a filtered snapshot; only match directly
      // when we have no conflicting birth timestamp.
      const directOwner = owners.get(current.parentPid);
      if (directOwner) return directOwner;
      break;
    }
    const parentBirth = birthOrder(parent.startedAt);
    const childBirth = birthOrder(current.startedAt);
    if (
      parentBirth &&
      childBirth &&
      parentBirth.namespace === childBirth.namespace &&
      childBirth.time < parentBirth.time
    )
      break;
    seen.add(parent.pid);
    current = parent;
  }
  return undefined;
}

/** Match only a known working directory. Command text is never project evidence. */
export function devServerProject(cwd: string | undefined, projects: DevServerProject[]) {
  if (!cwd) return undefined;
  const paths = /^[a-z]:[\\/]/i.test(cwd) ? win32 : { resolve, relative, isAbsolute };
  const normalized = paths.resolve(cwd);
  return projects
    .filter((project) => {
      const difference = paths.relative(paths.resolve(project.path), normalized);
      return (
        !difference ||
        (difference !== ".." && !/^\.\.[\\/]/.test(difference) && !paths.isAbsolute(difference))
      );
    })
    .sort((a, b) => b.path.length - a.path.length)[0];
}

/** A bounded traversal, starting at the selected process, never its terminal/parent. */
export function devServerDescendants(root: DevProcessIdentity, processes: DevProcess[]) {
  const selected: DevProcess[] = [];
  const seen = new Set([root.pid]);
  const identities = new Map(processes.map((process) => [process.pid, process]));
  identities.set(root.pid, { ...root, name: "" });
  let parents = [root.pid];
  while (parents.length && selected.length < 4096) {
    const next: number[] = [];
    for (const process of processes) {
      if (
        process.parentPid !== undefined &&
        parents.includes(process.parentPid) &&
        !seen.has(process.pid)
      ) {
        // On Windows a child can retain an exited parent's reused PID. It is
        // unrelated to the younger process currently holding that parent PID.
        const parentBirth = birthOrder(identities.get(process.parentPid)!.startedAt);
        const childBirth = birthOrder(process.startedAt);
        if (
          parentBirth &&
          childBirth &&
          parentBirth.namespace === childBirth.namespace &&
          childBirth.time < parentBirth.time
        )
          continue;
        seen.add(process.pid);
        selected.push(process);
        next.push(process.pid);
      }
    }
    parents = next;
  }
  return selected;
}

/** Host-local service. Remote RPC runs this same service on the selected host. */
export class DevServersService {
  private readonly discovery: DevServerProcessDiscovery;
  private readonly options: DevServersOptions;
  private readonly managed = new Map<string, ManagedServer>();
  private readonly observed = new Map<string, DevServer>();
  private readonly busy = new Set<string>();
  private readonly operations = new Set<Promise<unknown>>();
  private closing = false;
  private closePromise?: Promise<void>;
  readonly portLeases: DevPortLeases;
  private readonly serverLeases = new Map<string, string>();
  private readonly workspaceLaunches = new Map<string, WorkspaceDevServerRequest>();
  private readonly activityReleases = new Map<string, () => Promise<void>>();
  private readonly resourceCleanups = new Map<string, Promise<void>>();
  private readonly closeVerifications = new Map<string, Promise<void>>();
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private cache?: { key: string; at: number; until: number; result: DevServerScan };
  private scanning?: { key: string; generation: number; promise: Promise<DevServerScan> };
  private generation = 0;
  private logSourcesRefresh?: { key: string; nextAt: number; promise: Promise<void> };

  constructor(options: DevServersOptions = {}) {
    this.options = options;
    this.discovery = options.discovery ?? new DevServerDiscovery();
    this.portLeases = options.portLeases ?? new DevPortLeases();
  }

  /** The project recorded when this service started the server; undefined for any other process. */
  managedProjectId(id: unknown): string | undefined {
    return typeof id === "string" ? this.managed.get(id)?.server.projectId : undefined;
  }

  /** Internal workspace adapter. The authenticated Host resolves cwd before invoking this method. */
  async startWorkspace(
    request: WorkspaceDevServerRequest,
    projects: DevServerProject[],
    authorize?: () => Promise<void>,
  ): Promise<{ lease: WorkspacePortLease; result: DevServerStartResult }> {
    return this.exclusive("start", async () => {
      await authorize?.();
      return this.startWorkspaceUnlocked(request, projects, authorize);
    });
  }

  private async startWorkspaceUnlocked(
    request: WorkspaceDevServerRequest,
    projects: DevServerProject[],
    authorize?: () => Promise<void>,
  ) {
    const launched = await this.portLeases.launchWithRetry(request, async (lease) => {
      await authorize?.();
      let result: DevServerStartResult;
      try {
        result = await this.start(
          { ...request, expectedPort: lease.ports.vite ?? lease.ports.host },
          projects,
          portLeaseEnvironment(lease),
          authorize,
        );
      } catch (error) {
        const id = (error as { devServerId?: unknown })?.devServerId;
        const uncertain = typeof id === "string" ? this.managed.get(id) : undefined;
        if (!uncertain) throw error;
        this.serverLeases.set(uncertain.server.id, lease.id);
        this.workspaceLaunches.set(uncertain.server.id, structuredClone(request));
        return { server: { ...uncertain.server } };
      }
      if (
        result.conflict ||
        (result.server?.state === "error" && /already in use/i.test(result.server.error ?? ""))
      ) {
        if (result.server) {
          const stopped = await this.stop(
            { id: result.server.id, tree: true },
            projects,
            false,
            authorize,
          );
          if (stopped.requiresForce)
            throw new Error(
              "The failed development process is still running; stop it before retrying.",
            );
        }
        throw Object.assign(
          new Error(
            ["Development port bind race.", result.server?.error].filter(Boolean).join(" "),
          ),
          { code: "EADDRINUSE" },
        );
      }
      if (!result.server || result.server.state === "error" || result.server.state === "stopped")
        throw new Error(result.server?.error ?? "Development process did not start.");
      this.serverLeases.set(result.server.id, lease.id);
      this.workspaceLaunches.set(result.server.id, structuredClone(request));
      const record = this.managed.get(result.server.id);
      if (record && this.isProvenRetired(record)) {
        await this.releaseRetiredResources(record);
      } else if (record && !record.guardian && record.exitCode !== undefined) {
        this.scheduleUnguardedCloseVerification(record);
      }
      return result;
    });
    return { lease: launched.lease, result: launched.value };
  }

  /** Call without awaiting from log polling. The first poll schedules discovery;
   * subsequent polls reuse the same work for at least fifteen seconds. */
  refreshLogSources(projects: DevServerProject[]): Promise<void> {
    const key = JSON.stringify(projects);
    if (this.logSourcesRefresh?.key === key && this.logSourcesRefresh.nextAt > Date.now())
      return this.logSourcesRefresh.promise;
    const promise = this.list(projects).then(() => {});
    this.logSourcesRefresh = { key, nextAt: Date.now() + 15_000, promise };
    return promise;
  }

  async handle(
    method: string,
    params: Record<string, unknown>,
    projects: DevServerProject[],
    authorize?: () => Promise<void>,
    agent?: DevServerAgent,
  ) {
    const run = () => this.handleNow(method, params, projects, authorize, agent);
    return /\.(?:start|stop|kill|restart)$/.test(method)
      ? await awaitedOperation(method, run)
      : await run();
  }

  private async handleNow(
    method: string,
    params: Record<string, unknown>,
    projects: DevServerProject[],
    authorize?: () => Promise<void>,
    agent?: DevServerAgent,
  ) {
    if (this.closing) throw new Error("Development server service is closing.");
    if (this.active >= (this.options.maxConcurrent ?? 4)) {
      if (this.waiting.length >= 16)
        throw new Error("Dev server operations are busy; try again shortly.");
      await operationStage(
        "slot",
        () =>
          new Promise<void>((resolve, reject) => {
            const resume = () => {
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(() => {
              const index = this.waiting.indexOf(resume);
              if (index !== -1) this.waiting.splice(index, 1);
              reject(new Error("Timed out waiting for a dev server operation slot."));
            }, this.options.queueTimeoutMs ?? 10_000);
            timer.unref?.();
            this.waiting.push(resume);
          }),
      );
    } else this.active++;
    try {
      if (this.closing) throw new Error("Development server service is closing.");
      await authorize?.();
      switch (method) {
        case "devServers.list":
          return await this.list(projects, params.refresh === true);
        case "devServers.details":
          return await this.details(params, projects);
        case "devServers.start":
          const { workspaceIdForDirectory } = this.options;
          if (workspaceIdForDirectory) {
            const project = projects.find((entry) => entry.id === params.projectId);
            const cwd =
              typeof params.cwd === "string" && params.cwd.trim() ? params.cwd : project?.path;
            const workspaceId = cwd
              ? await operationStage("workspaceLookup", () => workspaceIdForDirectory(cwd))
              : undefined;
            if (workspaceId && cwd) {
              const { result } = await this.startWorkspace(
                {
                  workspaceId,
                  cwd,
                  projectId: project?.id,
                  runId: randomUUID(),
                  kinds: ["vite", "hmr", "host", "cdp"],
                  command: String(params.command ?? ""),
                  ...(typeof params.name === "string" ? { name: params.name } : {}),
                },
                projects,
                authorize,
              );
              if (agent) this.own(result, params, agent);
              return result;
            }
          }
          return await this.exclusive("start", () =>
            agent
              ? this.startForAgent(params, projects, authorize, agent)
              : this.start(params, projects, undefined, authorize),
          );
        case "devServers.stop":
        case "devServers.kill":
          return await this.exclusive(this.id(params), () =>
            this.stop(params, projects, method === "devServers.kill", authorize),
          );
        case "devServers.restart":
          return await this.exclusive(this.id(params), () =>
            this.exclusive("start", () => this.restart(params, projects, authorize, agent)),
          );
        case "devServers.logs": {
          const managed = this.managed.get(this.id(params));
          return { available: !!managed, output: managed?.output.read() ?? "" };
        }
        default:
          throw new Error(`Unknown dev server method: ${method}`);
      }
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  private async exclusive<T>(key: string, work: () => Promise<T>) {
    if (this.closing) throw new Error("Development server service is closing.");
    if (this.busy.has(key)) throw new Error("This dev server operation is already in progress.");
    this.busy.add(key);
    const operation = Promise.resolve().then(work);
    this.operations.add(operation);
    try {
      return await operation;
    } finally {
      this.operations.delete(operation);
      this.busy.delete(key);
    }
  }

  private isProvenRetired(record: ManagedServer): boolean {
    if (record.shutdownUnverified) return false;
    if (record.guardian) return record.guardian.retirementVerified === true;
    return record.treeRetired === true;
  }

  private releaseRetiredResources(
    record: ManagedServer,
    options: { throwOnFailure?: boolean; bound?: <T>(work: Promise<T>) => Promise<T> } = {},
  ): Promise<void> {
    const id = record.server.id;
    const previous = this.resourceCleanups.get(id) ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(async () => {
        if (!this.isProvenRetired(record)) return;
        let firstError: unknown;
        const leaseId = this.serverLeases.get(id);
        if (leaseId !== undefined) {
          try {
            const work = Promise.resolve(this.portLeases.release(leaseId));
            await (options.bound ? options.bound(work) : work);
            if (this.serverLeases.get(id) === leaseId) this.serverLeases.delete(id);
          } catch (error) {
            firstError ??= error;
          }
        }
        const releaseActivity = this.activityReleases.get(id);
        if (releaseActivity) {
          try {
            const work = Promise.resolve(releaseActivity());
            await (options.bound ? options.bound(work) : work);
            if (this.activityReleases.get(id) === releaseActivity) this.activityReleases.delete(id);
          } catch (error) {
            firstError ??= error;
          }
        }
        if (firstError !== undefined && options.throwOnFailure) throw firstError;
      });
    const tracked = run.then(
      () => undefined,
      () => undefined,
    );
    const cleanup = tracked.finally(() => {
      if (this.resourceCleanups.get(id) === cleanup) this.resourceCleanups.delete(id);
    });
    this.resourceCleanups.set(id, cleanup);
    return options.bound ? options.bound(run) : run;
  }

  private scheduleUnguardedCloseVerification(record: ManagedServer): void {
    if (
      this.closing ||
      record.guardian ||
      record.shutdownUnverified ||
      record.treeRetired ||
      !record.server.process
    )
      return;
    const id = record.server.id;
    if (this.closeVerifications.has(id)) return;
    const root = record.server.process;
    const verification = (async () => {
      if (this.closing || record.shutdownUnverified || record.treeRetired) return;
      const processes = await withTimeout(
        this.discovery.processes(),
        this.options.scanTimeoutMs ?? 12_000,
        "Dev server close verification",
      );
      if (record.shutdownUnverified) return;
      const samePidAsRoot = processes.find((process) => process.pid === root.pid);
      const liveRoot = samePidAsRoot && same(root, samePidAsRoot) ? samePidAsRoot : undefined;
      // An unreadable root identity cannot prove retirement; keep fenced.
      if (samePidAsRoot && !samePidAsRoot.startedAt) return;
      const rootPidReused = !!samePidAsRoot && !liveRoot;
      // Never adopt children of a reused root PID; only inspect orphans while root.pid is free or live.
      const descendants = liveRoot
        ? devServerDescendants(liveRoot, processes)
        : rootPidReused
          ? []
          : devServerDescendants(root, processes);
      let hasUncertainDescendant = false;
      for (const child of descendants) {
        if (child.startedAt) record.identities.set(child.pid, child);
        else hasUncertainDescendant = true;
      }
      for (const process of processes) {
        if (!same(record.identities.get(process.pid), process)) continue;
        for (const child of devServerDescendants(process, processes)) {
          if (child.startedAt) record.identities.set(child.pid, child);
          else hasUncertainDescendant = true;
        }
      }
      const hasUncertainKnown = processes.some(
        (process) => !process.startedAt && record.identities.has(process.pid),
      );
      const owned = processes.filter((process) =>
        same(record.identities.get(process.pid), process),
      );
      if (hasUncertainKnown || hasUncertainDescendant || owned.length > 0) return;
      record.treeRetired = true;
      await this.releaseRetiredResources(record);
    })()
      .catch(() => undefined)
      .finally(() => {
        if (this.closeVerifications.get(id) === verification) this.closeVerifications.delete(id);
      });
    this.closeVerifications.set(id, verification);
  }

  /** Drain only children admitted by this service; discovery alone grants no ownership. */
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      const errors: Error[] = [];
      const deadline = monotonicNow() + (this.options.closeTimeoutMs ?? 20_000);
      const bounded = async <T>(work: Promise<T>, ms: number): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            work,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () =>
                  reject(
                    new Error("Development server shutdown timed out; ownership remains unknown."),
                  ),
                ms,
              );
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      try {
        await bounded(Promise.allSettled(this.operations), Math.max(1, deadline - monotonicNow()));
      } catch (error) {
        errors.push(new Error(failure(error)));
      }
      for (const [id, record] of this.managed) {
        try {
          if (this.busy.has(id) || this.busy.has("start"))
            throw new Error("An owned operation is still running; shutdown is unverified.");
          if (monotonicNow() >= deadline)
            throw new Error("Development server shutdown timed out; ownership remains unknown.");
          if (record.guardian) {
            await bounded(record.guardian.stop(), Math.max(1, deadline - monotonicNow()));
            if (!record.guardian.retirementVerified)
              throw new Error("Guardian did not verify process tree retirement.");
            record.shutdownUnverified = false;
            record.treeRetired = true;
            record.server.state = "stopped";
            await this.releaseRetiredResources(record, {
              throwOnFailure: true,
              bound: (work) => bounded(work, Math.max(1, deadline - monotonicNow())),
            });
            continue;
          }
          if (!record.server.process) {
            throw new Error("Owned process identity is unavailable; shutdown is unverified.");
          }
          const root = await bounded(
            this.discovery.identity(record.server.process.pid),
            Math.max(1, deadline - monotonicNow()),
          );
          if (!same(root, record.server.process) && !record.treeRetired)
            throw new Error(
              "Owned process tree is no longer observable; descendant shutdown is unverified.",
            );
          if (
            record.treeRetired &&
            (record.exited || record.child.exitCode != null || record.child.signalCode != null)
          ) {
            await this.releaseRetiredResources(record, {
              throwOnFailure: true,
              bound: (work) => bounded(work, Math.max(1, deadline - monotonicNow())),
            });
            continue;
          }
          const result = await bounded(
            this.stop({ id, tree: true }, [], false, undefined, true),
            Math.max(1, deadline - monotonicNow()),
          );
          if (result.requiresForce) {
            if (monotonicNow() >= deadline)
              throw new Error("Development server shutdown timed out; ownership remains unknown.");
            const forced = await bounded(
              this.stop({ id, tree: true }, [], true, undefined, true),
              Math.max(1, deadline - monotonicNow()),
            );
            if (forced.requiresForce) throw new Error("Owned process shutdown remains unverified.");
          }
          if (!record.exited && record.child.exitCode == null && record.child.signalCode == null) {
            await new Promise<void>((resolve) => {
              const timer = setTimeout(
                done,
                Math.max(1, Math.min(this.options.graceMs ?? 3_000, deadline - monotonicNow())),
              );
              function done() {
                clearTimeout(timer);
                record.child.off("exit", done);
                resolve();
              }
              record.child.once("exit", done);
              if (record.exited || record.child.exitCode != null || record.child.signalCode != null)
                done();
            });
            if (!record.exited && record.child.exitCode == null && record.child.signalCode == null)
              throw new Error("Owned child exit was not observed; shutdown is unverified.");
          }
          await this.releaseRetiredResources(record, {
            throwOnFailure: true,
            bound: (work) => bounded(work, Math.max(1, deadline - monotonicNow())),
          });
        } catch (error) {
          record.shutdownUnverified = true;
          record.server.state = "error";
          record.server.error = failure(error);
          errors.push(new Error(`${id}: ${failure(error)}`));
        }
      }
      if (errors.length)
        throw new AggregateError(errors, "Development server shutdown was not fully verified.");
    })();
    return this.closePromise;
  }

  private id(params: Record<string, unknown>) {
    if (typeof params.id !== "string" || !params.id)
      throw new Error("A dev server ID is required.");
    return params.id;
  }

  private invalidate() {
    this.cache = undefined;
    this.generation++;
    this.discovery.invalidate?.();
  }

  private async snapshot() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        Promise.all([this.discovery.listeners(), this.discovery.processes()]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Dev server discovery timed out.")),
            this.options.scanTimeoutMs ?? 12_000,
          );
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async list(projects: DevServerProject[], refresh = false): Promise<DevServerScan> {
    const key = JSON.stringify(projects);
    if (!refresh && this.cache?.key === key && this.cache.until > Date.now())
      return this.cache.result;
    // A read that is not a refresh may show the last good scan while a fresh one runs: a
    // Windows CIM walk takes seconds, so the screen must not wait on it every time.
    const stale =
      !refresh && this.cache?.key === key && Date.now() - this.cache.at < STALE_LIST_MS
        ? this.cache.result
        : undefined;
    if (this.scanning?.key === key && this.scanning.generation === this.generation)
      return stale ?? this.scanning.promise;
    const generation = this.generation;
    const promise = this.scan(projects, generation);
    this.scanning = { key, generation, promise };
    if (stale) {
      void this.finishScan(key, generation, promise).catch(() => {});
      return stale;
    }
    return this.finishScan(key, generation, promise);
  }

  private async finishScan(key: string, generation: number, promise: Promise<DevServerScan>) {
    try {
      const result = await promise;
      if (generation === this.generation && result.status === "ok")
        this.cache = {
          key,
          at: Date.now(),
          until: Date.now() + (this.options.cacheMs ?? 1500),
          result,
        };
      return result;
    } finally {
      if (this.scanning?.promise === promise) this.scanning = undefined;
    }
  }

  /** Takes up the server's processes that the parent links no longer reach. */
  private async adoptConsole(record: ManagedServer, processes: DevProcess[]) {
    const root = record.server.process;
    if (!root?.startedAt || record.guardian || record.treeRetired) return;
    // Without an answer the parent links alone decide, as on a Host without the helper.
    const members = await this.discovery
      .consoleMembers?.({ pid: root.pid, startedAt: root.startedAt })
      .catch(() => undefined);
    for (const member of members ?? []) {
      const process = processes.find((item) => same(member, item));
      if (process) record.identities.set(process.pid, process);
    }
  }

  private async scan(projects: DevServerProject[], generation: number): Promise<DevServerScan> {
    try {
      const [listeners, processes] = await this.snapshot();
      await Promise.all(
        [...this.managed.values()].map((record) => this.adoptConsole(record, processes)),
      );
      if (generation !== this.generation) return this.list(projects, true);
      const used = new Set<string>();
      const servers: DevServer[] = [];
      for (const record of this.managed.values()) {
        const root = record.server.process;
        const samePidAsRoot = root
          ? processes.find((process) => process.pid === root.pid)
          : undefined;
        const liveRoot = samePidAsRoot && same(root, samePidAsRoot) ? samePidAsRoot : undefined;
        const rootPidReused = !!samePidAsRoot && !liveRoot;
        const rootIdentityUncertain = !!samePidAsRoot && !samePidAsRoot.startedAt;
        // A quick identity lookup may know only the birth; the scan adds name and command.
        if (liveRoot) record.server.process = liveRoot;
        const children = liveRoot
          ? devServerDescendants(liveRoot, processes)
          : root && !rootPidReused && !record.treeRetired
            ? devServerDescendants(root, processes)
            : [];
        let hasUncertainDescendant = false;
        for (const child of children) {
          if (child.startedAt) record.identities.set(child.pid, child);
          else hasUncertainDescendant = true;
        }
        for (const process of processes) {
          if (!same(record.identities.get(process.pid), process)) continue;
          for (const child of devServerDescendants(process, processes)) {
            if (child.startedAt) record.identities.set(child.pid, child);
            else hasUncertainDescendant = true;
          }
        }
        const hasUncertainProcess =
          rootIdentityUncertain ||
          hasUncertainDescendant ||
          processes.some((process) => !process.startedAt && record.identities.has(process.pid));
        const owned = processes.filter((process) =>
          same(record.identities.get(process.pid), process),
        );
        for (const [pid, identity] of record.identities) {
          if (
            pid !== root?.pid &&
            !owned.some((process) => same(identity, process)) &&
            !processes.some((process) => process.pid === pid && !process.startedAt)
          )
            record.identities.delete(pid);
        }
        const endpoints: DevServerEndpoint[] = [];
        for (const listener of listeners) {
          if (owned.some((process) => same(process, listener.process))) {
            used.add(externalId(listener.process));
            endpoints.push(...listener.endpoints);
          }
        }
        if (owned.length) {
          if (
            record.server.state === "error" &&
            record.conflictError !== undefined &&
            record.server.error === record.conflictError &&
            !record.shutdownUnverified &&
            !record.exited &&
            endpoints.some(({ port }) => port === record.failedPort || port === record.expectedPort)
          ) {
            record.server.state = "running";
            record.server.error = undefined;
            record.failedPort = undefined;
            record.conflictError = undefined;
          }
          if (record.server.state !== "stopping" && record.server.state !== "error") {
            record.server.state = endpoints.length ? "running" : "starting";
          }
        } else if (
          record.guardian &&
          !record.guardian.retirementVerified &&
          record.server.state !== "error"
        ) {
          record.server.state = "starting";
        } else if (root && !hasUncertainProcess && record.server.state !== "error") {
          record.server.state =
            record.exitCode === undefined || record.exitCode === 0 ? "stopped" : "error";
        }
        const scanVerifiedRetired =
          !owned.length &&
          !hasUncertainProcess &&
          !record.shutdownUnverified &&
          (record.guardian
            ? record.guardian.retirementVerified
            : !!root && record.exitCode !== undefined);
        if (scanVerifiedRetired) {
          record.treeRetired = true;
          await this.releaseRetiredResources(record);
        } else if (this.isProvenRetired(record)) {
          await this.releaseRetiredResources(record);
        }
        record.server.endpoints = this.endpoints(endpoints);
        servers.push({ ...record.server, endpoints: [...record.server.endpoints] });
      }
      const sessionOwners = this.options.sessionOwners
        ? await this.options
            .sessionOwners()
            .catch(() => new Map<number, DevServerSessionAttribution>())
        : undefined;
      const external = new Map<string, DevServer>();
      for (const listener of listeners) {
        const id =
          listener.process.pid > 0
            ? externalId(listener.process)
            : `unidentified:${listener.endpoints[0]?.address}:${listener.endpoints[0]?.port}`;
        if (used.has(id)) continue;
        const sessionOwner = sessionOwners?.size
          ? devServerSessionOwner(listener.process, processes, sessionOwners)
          : undefined;
        const effectiveCwd = listener.process.cwd ?? sessionOwner?.cwd;
        const project =
          (sessionOwner?.projectId
            ? projects.find((entry) => entry.id === sessionOwner.projectId)
            : undefined) ?? devServerProject(effectiveCwd, projects);
        const previous = external.get(id);
        if (previous)
          previous.endpoints = this.endpoints([...previous.endpoints, ...listener.endpoints]);
        else
          external.set(id, {
            id,
            process: listener.process,
            endpoints: this.endpoints(listener.endpoints),
            managed: false,
            state: "running",
            name: listener.process.name,
            command: listener.process.command,
            cwd: effectiveCwd,
            projectId: project?.id ?? sessionOwner?.projectId,
            projectName: project?.name ?? sessionOwner?.projectName,
            ...(sessionOwner
              ? {
                  sessionId: sessionOwner.sessionId,
                  ...(sessionOwner.sessionTitle ? { sessionTitle: sessionOwner.sessionTitle } : {}),
                }
              : {}),
            association: sessionOwner ? "session" : project ? "cwd" : "uncertain",
            logsAvailable: false,
          });
      }
      servers.push(...external.values());
      for (const previous of this.observed.values()) {
        if (!servers.some((server) => server.id === previous.id))
          this.options.runtimeLogs?.setSource({
            ...this.logSource(previous),
            available: false,
            reason: "This server is no longer observed on the host.",
          });
      }
      for (const server of servers) this.options.runtimeLogs?.setSource(this.logSource(server));
      this.observed.clear();
      for (const server of servers) this.observed.set(server.id, server);
      return { status: "ok", servers, scannedAt: Date.now() };
    } catch (error) {
      return { status: "error", servers: [], scannedAt: Date.now(), error: failure(error) };
    }
  }

  private endpoints(endpoints: DevServerEndpoint[]) {
    return [
      ...new Map(
        endpoints.map((endpoint) => [`${endpoint.address}:${endpoint.port}`, endpoint]),
      ).values(),
    ].sort((a, b) => a.port - b.port || a.address.localeCompare(b.address));
  }

  private logSource(server: DevServer): RuntimeLogSource {
    return {
      id: `server:${server.id}`,
      kind: "server",
      label: server.name,
      projectId: server.projectId,
      url: server.endpoints[0]?.url,
      available: server.managed && !["stopped", "error"].includes(server.state),
      reason: !server.managed
        ? "This process was started outside bycoda; its stdout and stderr history are unavailable."
        : ["stopped", "error"].includes(server.state)
          ? "The managed process has stopped. Retained logs remain available."
          : undefined,
    };
  }

  private async server(
    params: Record<string, unknown>,
    projects: DevServerProject[],
    mutation = false,
  ) {
    const id = this.id(params);
    const managed = this.managed.get(id);
    let server = managed?.server ?? this.observed.get(id);
    if (!server) {
      const scan = await this.list(projects, true);
      if (scan.status === "error") throw new Error(scan.error);
      server = scan.servers.find((entry) => entry.id === id);
    }
    if (!server) throw new Error("The selected server is no longer available; refresh the list.");
    if (mutation && (!managed || params.identity !== undefined)) {
      const identity = params.identity as Partial<DevProcessIdentity> | undefined;
      if (!identity || !server.process || !same(server.process, identity as DevProcessIdentity)) {
        throw new Error(
          "The selected process identity is missing or changed; refresh before stopping it.",
        );
      }
    }
    return { server, managed };
  }

  private async selection(
    params: Record<string, unknown>,
    projects: DevServerProject[],
    mutation: boolean,
  ) {
    const selected = await this.server(params, projects, mutation);
    const root = selected.server.process;
    if (!root)
      return {
        ...selected,
        targets: [] as DevProcess[],
        descendants: [] as DevProcess[],
        affectedPorts: [] as number[],
      };
    // Impact confirmation must not be checked against a discovery cache.
    if (mutation) this.discovery.invalidate?.();
    const [listeners, processes] = await this.snapshot();
    if (mutation) {
      const protectedPids = new Set([process.pid]);
      let ancestor = processes.find((entry) => entry.pid === process.pid);
      while (ancestor?.parentPid && !protectedPids.has(ancestor.parentPid)) {
        const parent = processes.find((entry) => entry.pid === ancestor!.parentPid);
        // On Windows, an exited ancestor's PID can be recycled for a newly spawned child.
        // A true ancestor never starts after its child and is never a direct child of this process.
        if (parent) {
          if (parent.parentPid === process.pid) break;
          if (
            /^\d+$/.test(parent.startedAt) &&
            /^\d+$/.test(ancestor.startedAt) &&
            BigInt(parent.startedAt) > BigInt(ancestor.startedAt)
          ) {
            break;
          }
        }
        protectedPids.add(ancestor.parentPid);
        ancestor = parent;
      }
      if (protectedPids.has(root.pid))
        throw new Error("The host process or its terminal parent cannot be stopped.");
      const tree = params.tree === true || (!!selected.managed && params.tree !== false);
      if (
        tree &&
        devServerDescendants(root, processes).some((entry) => protectedPids.has(entry.pid))
      ) {
        throw new Error(
          "The selected process tree contains the host or its terminal parent and cannot be stopped.",
        );
      }
    }
    let current = processes.find((process) => process.pid === root.pid);
    if (current && !same(root, current)) {
      if (selected.managed) current = undefined;
      else throw new Error("The PID now belongs to a different process; refresh the server list.");
    }
    const descendants = current ? devServerDescendants(current, processes) : [];
    if (selected.managed) await this.adoptConsole(selected.managed, processes);
    const known = selected.managed
      ? processes.filter((process) => {
          const observed = selected.managed!.identities.get(process.pid);
          return !!observed && same(observed, process) && process.pid !== root.pid;
        })
      : [];
    const tree = params.tree === true || (!!selected.managed && params.tree !== false);
    const children = [
      ...new Map([...known, ...descendants].map((process) => [process.pid, process])).values(),
    ];
    if (selected.managed)
      for (const child of descendants) selected.managed.identities.set(child.pid, child);
    const targets = [...(current ? [current] : []), ...(tree ? children : [])];
    const listenersForServer = selected.managed
      ? [...(current ? [current] : []), ...children]
      : current
        ? [current]
        : [];
    const freshServer = {
      ...selected.server,
      endpoints: this.endpoints(
        listeners
          .filter((listener) =>
            listenersForServer.some((process) => same(process, listener.process)),
          )
          .flatMap((listener) => listener.endpoints),
      ),
    };
    const affectedPorts = [
      ...new Set(
        listeners
          .filter((listener) => targets.some((process) => same(process, listener.process)))
          .flatMap((listener) => listener.endpoints.map((endpoint) => endpoint.port)),
      ),
    ].sort((a, b) => a - b);
    return { ...selected, server: freshServer, targets, descendants: children, affectedPorts };
  }

  private async details(
    params: Record<string, unknown>,
    projects: DevServerProject[],
  ): Promise<DevServerDetails> {
    // Details show the impact of an explicit tree stop as well as the listener's own ports.
    const selected = await this.selection(
      { ...params, tree: params.tree !== false },
      projects,
      false,
    );
    return {
      expectedImpact: this.impact(selected),
      // Only a list scan stores the state; its own listener already proves a start finished.
      server:
        selected.server.state === "starting" && selected.server.endpoints.length
          ? { ...selected.server, state: "running" }
          : selected.server,
      descendants: selected.descendants,
      affectedPorts: selected.affectedPorts,
    };
  }

  private assertReviewed(
    params: Record<string, unknown>,
    selected: { server: DevServer; targets: DevProcess[]; affectedPorts: number[] },
  ) {
    if (params.expectedImpact !== undefined && params.expectedImpact !== this.impact(selected))
      throw new Error(
        "The reviewed process tree or ports changed; refresh and review before continuing. No process was signalled.",
      );
  }

  /** Records what a stop left behind; ports and activity are released only once nothing lives. */
  private async settleStop(
    id: string,
    alive: DevProcessIdentity[],
    rootStopped: boolean,
    retainUntilExit: boolean,
  ) {
    const record = this.managed.get(id);
    if (record && !record.shutdownUnverified)
      record.server.state = alive.length ? "running" : "stopped";
    if (alive.length) return;
    if (record && (rootStopped || record.exitCode !== undefined)) {
      record.shutdownUnverified = false;
      record.treeRetired = true;
    }
    if (retainUntilExit || !record) return;
    await this.releaseRetiredResources(record, { throwOnFailure: true });
  }

  /**
   * Stops a tree this service started, where the platform can verify and end it in one step.
   * The general path needs a full scan and several helper processes per member, which took over
   * 20 seconds on Windows. Undefined leaves the server to that path.
   */
  private async stopOwned(
    params: Record<string, unknown>,
    projects: DevServerProject[],
    force: boolean,
    authorize?: () => Promise<void>,
    retainUntilExit = false,
  ): Promise<DevServerStop | undefined> {
    const id = this.id(params);
    const record = this.managed.get(id);
    if (!record || record.guardian || !this.discovery.terminateTree) return undefined;
    await this.server(params, projects, true);
    if (
      !record.server.process &&
      record.child.pid &&
      !record.exited &&
      record.child.exitCode == null &&
      record.child.signalCode == null
    ) {
      // The start gave up on a slow identity lookup, but the child is still ours.
      const identity = await this.discovery.identity(record.child.pid);
      if (!identity?.startedAt)
        throw new Error("The process identity is unavailable; no process was signalled.");
      record.server.process = identity;
      record.identities.set(identity.pid, identity);
    }
    const root = record.server.process;
    if (!root) return undefined;
    if (params.expectedImpact !== undefined)
      this.assertReviewed(params, await this.selection(params, projects, true));
    const tree = params.tree !== false;
    const roots = new Map([[root.pid, root]]);
    if (tree)
      for (const known of record.identities.values())
        if (known.startedAt && !roots.has(known.pid)) roots.set(known.pid, known);
    if (roots.size > 128)
      throw new Error("The selected process tree is too large to stop safely in one operation.");
    record.server.state = "stopping";
    try {
      await authorize?.();
      const result = await operationStage("terminate", () =>
        this.discovery.terminateTree!({
          roots: [...roots.values()].map(({ pid, startedAt }) => ({ pid, startedAt })),
          tree,
          force,
          graceMs: this.options.graceMs ?? DEFAULT_GRACE_MS,
        }),
      );
      await this.settleStop(
        id,
        result.alive,
        result.stopped.some((process) => same(process, root)),
        retainUntilExit,
      );
      return {
        state: result.alive.length ? "running" : "stopped",
        requiresForce: result.alive.length > 0,
        affectedPorts: result.ports ?? [
          ...new Set(record.server.endpoints.map((endpoint) => endpoint.port)),
        ],
        message: result.alive.length
          ? this.stillRunning(record.server, result.alive, params)
          : undefined,
      };
    } catch (error) {
      record.server.state = "error";
      record.server.error = failure(error);
      throw error;
    } finally {
      this.invalidate();
    }
  }

  /** Spells out the next call, so the caller does not have to guess its name or fields. */
  private stillRunning(
    server: DevServer,
    alive: DevProcessIdentity[],
    params: Record<string, unknown>,
    reason = "The process is still running.",
  ) {
    const root = server.process;
    if (!server.managed && !alive.some((process) => same(process, root)))
      return `${reason} The selected process ended, but these it started did not: ${alive.map(({ pid }) => pid).join(", ")}. Next call: devServers.list {"refresh":true}, then stop them by their own IDs.`;
    const input = {
      id: server.id,
      ...(typeof params.tree === "boolean" ? { tree: params.tree } : {}),
      ...(!server.managed && root
        ? { identity: { pid: root.pid, startedAt: root.startedAt } }
        : {}),
    };
    return `${reason} Next call: devServers.kill ${JSON.stringify(input)} ends it by force.`;
  }

  private async stop(
    params: Record<string, unknown>,
    projects: DevServerProject[],
    force: boolean,
    authorize?: () => Promise<void>,
    retainUntilExit = false,
  ): Promise<DevServerStop> {
    const owned = await this.stopOwned(params, projects, force, authorize, retainUntilExit);
    if (owned) return owned;
    const selected = await operationStage("processScan", () =>
      this.selection(params, projects, true),
    );
    this.assertReviewed(params, selected);
    if (selected.targets.some((process) => !process.startedAt || process.pid <= 0))
      throw new Error(
        "A process birth identity in the selected tree is unavailable; no process was signalled.",
      );
    if (selected.targets.length > 128)
      throw new Error("The selected process tree is too large to stop safely in one operation.");
    if (selected.managed?.guardian) {
      const record = selected.managed;
      record.server.state = "stopping";
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await authorize?.();
        await Promise.race([
          record.guardian!.stop(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(new Error("Guardian retirement timed out; process ownership is unknown.")),
              20_000,
            );
          }),
        ]);
        if (!record.guardian!.retirementVerified)
          throw new Error("Guardian retirement is unknown.");
        record.shutdownUnverified = false;
        record.treeRetired = true;
        record.server.state = "stopped";
        if (!retainUntilExit) await this.releaseRetiredResources(record, { throwOnFailure: true });
        return { state: "stopped", requiresForce: false, affectedPorts: selected.affectedPorts };
      } catch (error) {
        record.shutdownUnverified = true;
        record.server.state = "error";
        record.server.error = failure(error);
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
        this.invalidate();
      }
    }
    const operationDeadline = Date.now() + 20_000;
    if (selected.managed) selected.managed.server.state = "stopping";
    this.invalidate();
    let signalError: string | undefined;
    const signalAll = async (targets: DevProcess[], forced: boolean) =>
      await operationStage("terminate", async () => {
        // Children first. Never ask the OS to kill an unverified process group/tree.
        for (const process of [...targets].reverse()) {
          if (Date.now() >= operationDeadline)
            throw new Error("Process shutdown timed out before every process could be signalled.");
          const current = await this.discovery.identity(process.pid);
          if (!current) continue;
          if (!same(process, current))
            throw new Error(
              `PID ${process.pid} belongs to a different process; it was not signalled.`,
            );
          if (Date.now() >= operationDeadline)
            throw new Error("Process shutdown timed out before every process could be signalled.");
          await authorize?.();
          try {
            await this.discovery.signal(process, forced);
          } catch (error) {
            // Graceful shutdown may be unavailable to a windowless external console process.
            if (forced) throw error;
            signalError = failure(error);
          }
        }
        const until = Date.now() + (this.options.graceMs ?? DEFAULT_GRACE_MS);
        for (;;) {
          const alive: DevProcess[] = [];
          for (const process of targets) {
            if (Date.now() >= operationDeadline)
              throw new Error(
                "Process shutdown verification timed out. Refresh the process details before continuing.",
              );
            const current = await this.discovery.identity(process.pid);
            if (same(process, current)) alive.push(current!);
          }
          if (!alive.length || Date.now() >= until) return alive;
          await sleep(this.options.pollMs ?? 100);
        }
      });
    try {
      let alive = await signalAll(selected.targets, force);
      // The Host started these itself, so ending them needs no second approval.
      if (alive.length && selected.managed && !force) alive = await signalAll(alive, true);
      await this.settleStop(
        selected.server.id,
        alive,
        selected.targets.some((process) => same(process, selected.managed?.server.process)),
        retainUntilExit,
      );
      return {
        state: alive.length ? "running" : "stopped",
        requiresForce: alive.length > 0,
        affectedPorts: selected.affectedPorts,
        message: alive.length
          ? this.stillRunning(selected.server, alive, params, signalError)
          : undefined,
      };
    } catch (error) {
      if (selected.managed) {
        selected.managed.server.state = "error";
        selected.managed.server.error = failure(error);
      }
      throw error;
    } finally {
      this.invalidate();
    }
  }

  private impact(selected: { server: DevServer; targets: DevProcess[]; affectedPorts: number[] }) {
    return createHash("sha256")
      .update(
        JSON.stringify({
          id: selected.server.id,
          command: selected.server.command,
          cwd: selected.server.cwd,
          targets: selected.targets
            .map(({ pid, startedAt }) => ({ pid, startedAt }))
            .sort((a, b) => a.pid - b.pid),
          ports: selected.affectedPorts,
        }),
      )
      .digest("hex");
  }

  private async start(
    params: Record<string, unknown>,
    projects: DevServerProject[],
    environment?: Record<string, string>,
    authorize?: () => Promise<void>,
    settleMs = 750,
  ): Promise<DevServerStartResult> {
    await authorize?.();
    const project = projects.find((entry) => entry.id === params.projectId);
    const cwd = typeof params.cwd === "string" && params.cwd.trim() ? params.cwd : project?.path;
    const release = cwd
      ? await operationStage("activity", () =>
          this.options.startActivity?.(cwd, `dev-server:${randomUUID()}`),
        )
      : undefined;
    try {
      const result = await this.startAdmitted(params, projects, environment, authorize, settleMs);
      const record = result.server ? this.managed.get(result.server.id) : undefined;
      const keepActivity =
        !!result.server &&
        (!["stopped", "error"].includes(result.server.state) ||
          !!record?.shutdownUnverified ||
          (!!record?.guardian && !record.guardian.retirementVerified));
      if (result.server && keepActivity) {
        if (release) {
          this.activityReleases.set(result.server.id, release);
          if (record && this.isProvenRetired(record)) {
            await this.releaseRetiredResources(record);
          } else if (record && !record.guardian && record.exitCode !== undefined) {
            this.scheduleUnguardedCloseVerification(record);
          }
        }
      } else await release?.();
      return result;
    } catch (error) {
      const id = (error as { devServerId?: unknown })?.devServerId;
      if (typeof id === "string" && release) this.activityReleases.set(id, release);
      else await release?.();
      throw error;
    }
  }

  private own(result: DevServerStartResult, start: Record<string, unknown>, agent: DevServerAgent) {
    const record = result.server && this.managed.get(result.server.id);
    if (record)
      record.agent = {
        owner: agent.owner,
        command: start.command,
        expectedPort: start.expectedPort,
      };
  }

  private live = (record: ManagedServer) =>
    record.exitCode === undefined || !["stopped", "error"].includes(record.server.state);

  /**
   * One call starts the server even when its port is taken: the command moves to a free port and
   * `note` says so. The process on the taken port is never touched.
   */
  private async startForAgent(
    params: Record<string, unknown>,
    projects: DevServerProject[],
    authorize: (() => Promise<void>) | undefined,
    agent: DevServerAgent,
  ): Promise<DevServerStartResult> {
    const { command, expectedPort } = params;
    // Repeating a start must not leave two copies on neighbouring ports.
    const running =
      expectedPort !== undefined &&
      [...this.managed.values()].find(
        (record) =>
          record.agent?.owner === agent.owner &&
          record.agent.command === command &&
          record.agent.expectedPort === expectedPort &&
          ["starting", "running"].includes(record.server.state),
      );
    if (running)
      return { server: { ...running.server }, note: "Already running from your earlier start." };
    const shell = this.shell().shell;
    let attempt = params;
    let from: number | undefined;
    for (let moves = PORT_MOVES; ; moves--) {
      const wanted = attempt.expectedPort as number | undefined;
      const used = wanted === undefined ? undefined : await this.discovery.listeningPorts?.();
      let taken = moves && wanted !== undefined && used?.has(wanted) ? wanted : undefined;
      let result: DevServerStartResult | undefined;
      if (taken === undefined) {
        result = await this.start(attempt, projects, undefined, authorize, AGENT_SETTLE_MS);
        this.own(result, params, agent);
        const record = result.server && this.managed.get(result.server.id);
        // A server that found its own port despite the conflict is what was asked for.
        const serving = record?.server.endpoints.length && record.server.state !== "error";
        if (!serving)
          taken = result.conflict?.port ?? (record?.conflictError ? record.failedPort : undefined);
      }
      // A command that missed its free expected port should get that one.
      const next =
        !moves || taken === undefined || typeof command !== "string" || !command.trim()
          ? undefined
          : wanted !== undefined && wanted !== taken
            ? wanted
            : await freePortAfter(
                taken,
                (port) => used?.has(port) === true || this.portLeases.used(port),
              );
      if (taken === undefined || next === undefined) {
        result ??= await this.start(attempt, projects, undefined, authorize, AGENT_SETTLE_MS);
        this.own(result, params, agent);
        if (from === undefined || taken !== undefined || !result.server) return result;
        return {
          server: result.server,
          note: `Port ${from} was in use and its process was left running, so this ran instead: ${attempt.command}`,
        };
      }
      if (result?.server) {
        const { id } = result.server;
        const stopped = await this.stop({ id }, projects, false, authorize);
        if (stopped.requiresForce) return result;
        this.managed.delete(id);
      }
      from ??= taken;
      attempt = {
        ...attempt,
        command: commandWithPort(String(attempt.command), next, shell, taken),
        expectedPort: next,
      };
    }
  }

  /** Ends every server this conversation started, and nothing else. */
  async stopStartedBy(
    agent: DevServerAgent,
    projects: DevServerProject[],
    authorize?: () => Promise<void>,
  ): Promise<{ id: string; name: string; state: string; message?: string }[]> {
    const stopped = [];
    for (const [id, record] of this.managed) {
      if (record.agent?.owner !== agent.owner || !this.live(record)) continue;
      const { name } = record.server;
      try {
        const { state, message } = (await this.handle(
          "devServers.stop",
          { id },
          projects,
          authorize,
        )) as DevServerStop;
        stopped.push({ id, name, state, ...(message ? { message } : {}) });
      } catch (error) {
        stopped.push({ id, name, state: "unknown", message: failure(error) });
      }
    }
    return stopped;
  }

  private shell() {
    const profile =
      this.options.shellProfile === undefined ? resolveShellProfile() : this.options.shellProfile;
    const shell: CommandShell = profile
      ? { name: profile.name, kind: profile.kind }
      : fallbackShell();
    return { profile, shell };
  }

  private async startAdmitted(
    params: Record<string, unknown>,
    projects: DevServerProject[],
    environment?: Record<string, string>,
    authorize?: () => Promise<void>,
    settleMs = 750,
  ): Promise<DevServerStartResult> {
    const command = typeof params.command === "string" ? params.command.trim() : "";
    if (!command) throw new Error("A dev server command is required.");
    const project = projects.find((entry) => entry.id === params.projectId);
    const cwd = typeof params.cwd === "string" && params.cwd.trim() ? params.cwd : project?.path;
    if (!cwd || !isAbsolute(cwd)) throw new Error("An absolute working directory is required.");
    this.validateDirectory(cwd);
    const expectedPort = params.expectedPort;
    if (
      expectedPort !== undefined &&
      (typeof expectedPort !== "number" ||
        !Number.isInteger(expectedPort) ||
        expectedPort < 1 ||
        expectedPort > 65535)
    ) {
      throw new Error("Expected port must be an integer between 1 and 65535.");
    }
    const { profile, shell } = this.shell();
    const usedPorts =
      expectedPort === undefined ? undefined : await this.discovery.listeningPorts?.();
    // A free port needs no process walk, which takes seconds on Windows and can time out under
    // load. Only a taken port, or a platform without the fast answer, waits for the full scan.
    if (expectedPort !== undefined && usedPorts?.has(expectedPort) !== false) {
      const scan = await operationStage("portScan", () => this.list(projects, true));
      if (scan.status === "error")
        throw new Error(
          usedPorts ? `Port ${expectedPort} is already in use. ${scan.error}` : scan.error,
        );
      const conflicts = scan.servers.filter((server) =>
        server.endpoints.some((endpoint) => endpoint.port === expectedPort),
      );
      if (conflicts.length)
        return {
          conflict: {
            port: expectedPort as number,
            servers: await this.withFreePort(
              conflicts,
              scan,
              expectedPort as number,
              command,
              shell,
            ),
          },
        };
    }
    if (this.managed.size >= MAX_MANAGED) {
      const retired = [...this.managed].find(
        ([, record]) =>
          record.exitCode !== undefined &&
          ["stopped", "error"].includes(record.server.state) &&
          this.isProvenRetired(record) &&
          !this.serverLeases.has(record.server.id) &&
          !this.activityReleases.has(record.server.id),
      );
      if (!retired) throw new Error("Too many managed dev servers are active.");
      // Only this exact verified-retired record loses restart metadata. Held
      // leases/releases remain authoritative and are never evicted for capacity.
      this.managed.delete(retired[0]);
      this.workspaceLaunches.delete(retired[0]);
    }
    const windows = process.platform === "win32";
    const invocation = profile
      ? shellInvocation(profile, command)
      : {
          file: windows ? "powershell.exe" : "/bin/sh",
          args: windows ? ["-NoProfile", "-Command", command] : ["-lc", command],
          env: {},
          verbatim: false,
        };
    const prepared =
      isAbsolute(invocation.file) &&
      !invocation.verbatim &&
      (!this.options.spawnProcess || this.options.prepareGuardian)
        ? await (this.options.prepareGuardian ?? prepareDevServerGuardian)()
        : undefined;
    try {
      await authorize?.();
      if (this.closing) throw new Error("Development server service is closing.");
    } catch (error) {
      await prepared?.dispose();
      throw error;
    }
    const env = { ...process.env, ...invocation.env, ...environment };
    let guardian: NativeGuardianChild | undefined;
    if (prepared) {
      try {
        guardian = prepared.spawn(
          {
            command: invocation.file,
            args: invocation.args,
            cwd,
            env,
          },
          async () => {
            await authorize?.();
          },
          () => {
            if (this.closing) throw new Error("Development server service is closing.");
          },
        );
      } finally {
        await prepared.dispose();
      }
    }
    const workerChild =
      windows && !guardian && !this.options.spawnProcess
        ? spawnOffMainThread(invocation.file, invocation.args, {
            cwd,
            env,
            windowsVerbatimArguments: invocation.verbatim,
            stdin: "ignore",
            // The caller waits for this answer; screen refreshes start their commands after it.
            priority: "urgent",
          })
        : undefined;
    const child: DevServerChild =
      guardian ??
      workerChild ??
      (this.options.spawnProcess ?? spawn)(invocation.file, invocation.args, {
        cwd,
        env,
        windowsVerbatimArguments: invocation.verbatim,
        windowsHide: true,
        // A dedicated command, separate from shared terminal tabs. No group-wide kills.
        detached: !windows,
        stdio: ["ignore", "pipe", "pipe"],
      });
    const record: ManagedServer = {
      child,
      guardian,
      identities: new Map(),
      output: new RedactedOutput(),
      expectedPort: expectedPort as number | undefined,
      server: {
        id: randomUUID(),
        name: typeof params.name === "string" && params.name.trim() ? params.name : command,
        command,
        cwd,
        managed: true,
        state: "starting",
        endpoints: [],
        association: "managed",
        projectId: project?.id,
        projectName: project?.name,
        logsAvailable: true,
      },
    };
    this.managed.set(record.server.id, record);
    this.options.runtimeLogs?.setSource(this.logSource(record.server));
    const stdout = new StringDecoder("utf8");
    const stderr = new StringDecoder("utf8");
    let diagnosticTail = "";
    let conflictPending = false;
    const append = (chunk: string) => {
      record.output.append(chunk);
      const diagnostic = diagnosticTail + chunk;
      const boundary = diagnosticTail.length;
      diagnosticTail = diagnostic.slice(-1024);
      const matches = [
        ...diagnostic.matchAll(
          /EADDRINUSE|address already in use|port .{0,25}(?:already in use|occupied)/gi,
        ),
      ];
      const newConflict = matches.some((match) => match.index + match[0].length > boundary);
      // Once reported, later output may still complete the address and the shown log lines.
      const reported =
        record.conflictError !== undefined &&
        record.server.state === "error" &&
        record.server.error === record.conflictError;
      if (!newConflict && !conflictPending && !reported) return;
      conflictPending = !reported && !/[\r\n]/.test(chunk);
      // The address on the error's own line first: servers also log the port they wanted.
      const explicit =
        /(?:EADDRINUSE|address already in use)[^\r\n]*:(\d{1,5})\b/i.exec(diagnostic) ??
        /(?:EADDRINUSE|address already in use)[^]*?\bport\s*[:=]\s*(\d{1,5})\b/i.exec(diagnostic) ??
        /\bport\s+(\d{1,5})\b.{0,25}(?:already in use|occupied)/i.exec(diagnostic);
      const parsed = explicit && Number(explicit[1]);
      if (parsed && parsed <= 65535) record.failedPort = parsed;
      const port = record.failedPort ?? record.expectedPort;
      if (
        port &&
        (reported || (record.server.state !== "stopping" && record.server.state !== "error"))
      ) {
        record.conflictError = portConflictError({
          port,
          expectedPort: record.expectedPort,
          command,
          shell,
          output: record.output.lastLines(),
        });
        record.server.state = "error";
        record.server.error = record.conflictError;
        conflictPending = false;
        if (!reported) this.invalidate();
      }
    };
    let closed = false;
    const capture = (stream: "stdout" | "stderr") => {
      const redactor = new RuntimeLogLineRedactor();
      let pending = "";
      let timestamp = 0;
      let truncated = false;
      // A `\r` ends the line only when `\n` follows; otherwise the next output redraws it.
      let carriageReturn = false;
      // oxlint-disable-next-line no-control-regex -- Strip ANSI controls from process output.
      const plain = () => pending.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
      const emit = () => {
        const line = redactor.redact(plain());
        if (line.trim()) {
          const stack = /^\s+at\s/.test(line) ? line : undefined;
          const frame =
            /(?:\(|\s)((?:[A-Za-z]:[\\/]|\/|file:\/\/|https?:\/\/)[^\s()]+):(\d+):(\d+)\)?/.exec(
              line,
            );
          this.options.runtimeLogs?.add(this.logSource(record.server), {
            timestamp,
            level: serverLogLevel(line),
            message: `${line}${truncated ? "… [truncated]" : ""}`,
            details: { stream },
            ...(stack ? { stack } : {}),
            ...(frame
              ? { location: { file: frame[1], line: Number(frame[2]), column: Number(frame[3]) } }
              : {}),
          });
        }
        pending = "";
        timestamp = 0;
        truncated = false;
      };
      const redraw = () => {
        const text = plain();
        const level = serverLogLevel(text);
        if (level === "error" || level === "warn") {
          emit();
          return;
        }
        // Still feed the redactor, so a PEM marker in the replaced text keeps its state.
        redactor.redact(text);
        pending = "";
        timestamp = 0;
        truncated = false;
      };
      return (text: string, flush = false) => {
        // A huge unterminated line is retained once, then discarded until a line
        // boundary. In particular, fragments of a long credential are never emitted.
        for (const part of text.split(/(\r\n|\n|\r)/)) {
          if (part === "\n" || part === "\r\n") {
            emit();
            carriageReturn = false;
          } else if (part === "\r") {
            carriageReturn = true;
          } else if (part) {
            if (carriageReturn) {
              redraw();
              carriageReturn = false;
            }
            if (!timestamp) timestamp = Date.now();
            const remaining = MAX_LINE - pending.length;
            pending += part.slice(0, remaining);
            if (part.length > remaining) {
              redactor.observeOverflow(part.slice(remaining), pending);
              truncated = true;
            }
          }
        }
        if (flush) emit();
      };
    };
    const captureStdout = capture("stdout");
    const captureStderr = capture("stderr");
    const redactStdout = legacyChunkRedactor();
    const redactStderr = legacyChunkRedactor();
    child.stdout?.on("data", (chunk: Buffer) => {
      if (closed) return;
      const text = stdout.write(chunk);
      append(redactStdout(text));
      captureStdout(text);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (closed) return;
      const text = stderr.write(chunk);
      append(redactStderr(text));
      captureStderr(text);
    });
    child.on("error", (error: Error) => {
      if (closed) return;
      record.server.state = "error";
      record.server.error = error.message;
      append(`${error.message}\n`);
      captureStderr(`${error.message}\n`);
      this.options.runtimeLogs?.setSource(this.logSource(record.server));
      this.invalidate();
    });
    child.once("exit", () => {
      record.exited = true;
    });
    child.on("close", (code: number | null) => {
      if (closed) return;
      closed = true;
      const stdoutEnd = stdout.end(),
        stderrEnd = stderr.end();
      append(redactStdout(stdoutEnd) + redactStderr(stderrEnd));
      captureStdout(stdoutEnd, true);
      captureStderr(stderrEnd, true);
      record.exitCode = code;
      if (guardian && !guardian.retirementVerified) {
        record.shutdownUnverified = true;
        record.server.state = "error";
        record.server.error = "Guardian process tree retirement is unknown.";
      } else {
        if (guardian?.retirementVerified) record.treeRetired = true;
        if (record.server.state !== "error" && record.server.state !== "stopping") {
          record.server.state = code === 0 ? "stopped" : "error";
          if (code !== 0) record.server.error = `Dev server exited (${code ?? "signal"}).`;
        }
      }
      this.options.runtimeLogs?.setSource({
        ...this.logSource(record.server),
        available: false,
        reason: "The managed process has stopped. Retained logs remain available.",
      });
      this.invalidate();
      if (guardian?.retirementVerified) {
        void this.releaseRetiredResources(record).catch(() => undefined);
      } else if (!guardian) {
        this.scheduleUnguardedCloseVerification(record);
      }
    });
    if (guardian) {
      try {
        await guardian.started;
      } catch (error) {
        record.server.state = "error";
        record.server.error = `Guardian startup outcome is unknown for ${record.server.id}; verify retirement before retrying.`;
        throw Object.assign(new Error(record.server.error, { cause: error }), {
          devServerId: record.server.id,
        });
      }
    }
    // Attach stream and exit listeners before waiting for the PID used for ownership.
    if (workerChild) {
      await workerChild.processSpawned;
      addLaunchStage("server", workerChild.launchTiming);
    }
    this.invalidate();
    const until = Date.now() + 2000;
    while (child.pid && record.exitCode === undefined && record.server.state !== "error") {
      const { pid } = child;
      const identity = await operationStage("identity", () => this.discovery.identity(pid));
      if (
        record.exitCode !== undefined ||
        (child.exitCode !== undefined && child.exitCode !== null) ||
        (child.signalCode !== undefined && child.signalCode !== null)
      )
        break;
      if (identity?.startedAt) {
        record.server.process = identity;
        record.identities.set(identity.pid, identity);
        break;
      }
      if (Date.now() >= until) {
        record.server.error =
          "Could not verify the new process identity. Refresh discovery before managing it.";
        break;
      }
      await sleep(this.options.pollMs ?? 100);
    }
    {
      const settled = () => record.exitCode !== undefined || record.server.state !== "starting";
      if (usedPorts && expectedPort !== undefined) {
        // Reading the ports is cheap, a scan is not: wait for the port, then scan once.
        const openUntil = Date.now() + (this.options.startSettleMs ?? 3_000);
        const opened = await operationStage("portWait", async () => {
          while (!settled() && Date.now() < openUntil) {
            if ((await this.discovery.listeningPorts?.())?.has(expectedPort as number)) return true;
            await sleep(this.options.pollMs ?? 100);
          }
          return false;
        });
        // The port was free right before this command and is open while it runs, so the caller can
        // use it. The scan takes seconds under load: it goes on, and the next list has its facts.
        if (opened && !settled() && record.server.process) {
          void this.list(projects, true).catch(() => undefined);
          const port = expectedPort as number;
          const endpoint = { address: "localhost", port, url: `http://localhost:${port}` };
          return { server: { ...record.server, state: "running", endpoints: [endpoint] } };
        }
      }
      // Catch bind races between the preflight scan and the command starting.
      const settleUntil = Date.now() + (this.options.startSettleMs ?? settleMs);
      for (;;) {
        // The command already runs: a slow scan must not hold back the answer. It goes on and
        // the next list shows its endpoints. A taken port still surfaces from the command's output.
        const scan = await operationStage("endpointScan", () =>
          withTimeout(
            this.list(projects, true),
            this.options.startScanMs ?? 4_000,
            "Dev server start scan",
          ).catch(() => undefined),
        );
        if (!scan) break;
        const current = scan.servers.find((server) => server.id === record.server.id);
        const conflictPort = record.failedPort ?? record.expectedPort;
        const conflicts = scan.servers.filter(
          (server) =>
            server.id !== record.server.id &&
            conflictPort !== undefined &&
            server.endpoints.some((endpoint) => endpoint.port === conflictPort),
        );
        if (conflicts.length)
          return {
            server: { ...record.server },
            conflict: {
              port: conflictPort!,
              servers: await this.withFreePort(
                conflicts,
                scan,
                conflictPort!,
                command,
                shell,
                record.expectedPort,
              ),
            },
          };
        if (
          current?.endpoints.length ||
          record.server.state === "error" ||
          record.server.state === "stopped" ||
          Date.now() >= settleUntil
        )
          break;
        await sleep(this.options.pollMs ?? 100);
      }
    }
    return { server: { ...record.server } };
  }

  /** Copies of the servers holding `port`, each naming a free port and the call that uses it. */
  private async withFreePort(
    conflicts: DevServer[],
    scan: DevServerScan,
    port: number,
    command: string,
    shell: CommandShell,
    expectedPort?: number,
  ): Promise<DevServer[]> {
    const listening = new Set(
      scan.servers.flatMap((server) => server.endpoints.map((endpoint) => endpoint.port)),
    );
    // A command that missed its expected port should get that one, which was free at the start.
    const suggested =
      expectedPort !== undefined && expectedPort !== port && !listening.has(expectedPort)
        ? expectedPort
        : await freePortAfter(
            port,
            (candidate) => listening.has(candidate) || this.portLeases.used(candidate),
          );
    if (suggested === undefined) return conflicts;
    const hint = freePortHint(port, suggested, command, shell);
    return conflicts.map((server) => ({ ...server, error: hint }));
  }

  private validateDirectory(cwd: string) {
    try {
      if (statSync(cwd).isDirectory()) return;
    } catch {
      /* Report the requested directory without running a replacement command. */
    }
    throw new Error("The working directory does not exist or is not a directory.");
  }

  private async restart(
    params: Record<string, unknown>,
    projects: DevServerProject[],
    authorize?: () => Promise<void>,
    agent?: DevServerAgent,
  ): Promise<DevServerStartResult> {
    const selected = await this.server(params, projects, true);
    // Restarting the owner's server does not make it the agent's.
    const own = agent && selected.managed?.agent?.owner === agent.owner ? agent : undefined;
    const workspaceLaunch = this.workspaceLaunches.get(selected.server.id);
    if (
      !selected.managed &&
      (typeof params.command !== "string" ||
        !params.command.trim() ||
        typeof params.cwd !== "string" ||
        !params.cwd.trim())
    ) {
      throw new Error(
        "Restarting an external server requires an explicit command and working directory.",
      );
    }
    // Validate replacement inputs before stopping the currently running command.
    const requestedCommand =
      params.command === undefined ? selected.managed?.server.command : params.command;
    const command = typeof requestedCommand === "string" ? requestedCommand.trim() : "";
    if (!command) throw new Error("A dev server command is required.");
    const replacement = {
      ...params,
      command,
      cwd: selected.managed?.server.cwd ?? params.cwd,
      projectId: selected.managed?.server.projectId ?? params.projectId,
      name: selected.managed?.server.name ?? params.name,
      expectedPort: params.expectedPort ?? selected.managed?.expectedPort,
    };
    if (typeof replacement.cwd !== "string" || !isAbsolute(replacement.cwd))
      throw new Error("An absolute working directory is required.");
    this.validateDirectory(replacement.cwd);
    if (
      replacement.expectedPort !== undefined &&
      (typeof replacement.expectedPort !== "number" ||
        !Number.isInteger(replacement.expectedPort) ||
        replacement.expectedPort < 1 ||
        replacement.expectedPort > 65535)
    ) {
      throw new Error("Expected port must be an integer between 1 and 65535.");
    }
    const result = await this.stop({ ...params, tree: true }, projects, false, authorize);
    if (result.requiresForce)
      throw new Error(
        "The previous process is still running. Stop it with force before restarting.",
      );
    if (workspaceLaunch) {
      const { result: started } = await this.startWorkspaceUnlocked(
        { ...workspaceLaunch, command, name: replacement.name as string | undefined },
        projects,
        authorize,
      );
      if (own) this.own(started, replacement, own);
      return started;
    }
    return own
      ? this.startForAgent(replacement, projects, authorize, own)
      : this.start(replacement, projects, undefined, authorize);
  }
}
