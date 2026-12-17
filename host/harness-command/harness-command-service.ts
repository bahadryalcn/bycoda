import { stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { errorText } from "../../src/shared/lib/errors";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import type {
  HarnessBinaryInspection,
  HarnessBinaryPaths,
  HarnessBinaryProvider,
  HarnessCommandParams,
  HarnessResolvedBinary,
} from "../../src/shared/model/host-contracts/harness-command";
import { codexNativeBinary, providerLaunch } from "../process";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import { removeProviderAccountCredentials } from "./account-credentials";
import { ProviderBinaryPaths } from "./binary-paths";
import { readProviderTextFile } from "./provider-files";
import { hostProviderOperationRunner } from "./provider-operation-runner";
import { ProviderOperations, type ProviderOperationRunner } from "./provider-operations";
import { cancelProviderUpdate, latestProviderVersion, runProviderUpdate } from "./provider-updates";

/** The Host's provider backend (`HostChildBackend`); every command below goes through it. */
export type HarnessCommandBackend = {
  invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
};

export type HarnessCommandRuntime = {
  backend: HarnessCommandBackend;
  /** Host data directory holding `provider-binaries.json`. */
  directory: string;
  /** Overrides the running backend was constructed with. */
  activeBinaries: () => HarnessBinaryPaths;
  /** Runs the provider operations of `provider.start`; the Host's adapters by default. */
  operationRunner?: ProviderOperationRunner;
};

const BACKEND_DEADLINE_MS = 15_000;
const VERSION_DEADLINE_MS = 10_000;
const VERSION_MAX_BYTES = 256 * 1024;
const ERROR_MAX_CHARS = 500;
const INSPECT_CACHE_FILE = "binary-inspect-cache.json";
const INSPECT_CACHE_VERSION = 1;
const INSPECT_CACHE_TTL_MS = 24 * 60 * 60_000;
const INSPECT_CACHE_FUTURE_SKEW_MS = 60_000;
const MAX_INSPECT_CACHE = 32;
/** Cap concurrent cold `--version` spawns so Windows Defender stays unsaturated and `hostGitExec`'s default lane keeps slots free for Git/checkpoints. */
const INSPECT_EXEC_CONCURRENCY = 3;
const SEMVER_PATTERN = /\d+\.\d+\.\d+/;

type CachedInspectEntry = {
  at: number;
  savedAt: number;
  signature: string;
  result: HarnessBinaryInspection;
};

type PersistedInspectEntry = {
  path: string;
  signature: string;
  version: string;
  savedAt: number;
};

type PersistedInspectCache = {
  version: number;
  entries: Record<string, PersistedInspectEntry>;
};

async function binaryFileSignature(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path, { bigint: true });
    if (!info.isFile()) return undefined;
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  } catch {
    return undefined;
  }
}

async function findEnclosingPackageManifest(filePath: string): Promise<string | undefined> {
  if (!/[\\/]node_modules[\\/]/i.test(filePath)) return undefined;
  let dir = dirname(filePath);
  for (let hop = 0; hop < 4; hop += 1) {
    if (basename(dir).toLowerCase() === "node_modules") return undefined;
    const manifest = join(dir, "package.json");
    if (await binaryFileSignature(manifest)) return manifest;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

/**
 * Signatures every file in the launch chain (launcher, shim target/script, optional native binary,
 * and enclosing npm `package.json`) so an in-place package upgrade invalidates cached versions even
 * when the `.cmd` shim itself is untouched.
 */
async function inspectLaunchSignature(
  resolvedPath: string,
  launch: { command: string; args: string[] },
  nativeTarget?: string,
): Promise<string | undefined> {
  const extras = new Set<string>();
  const addExtra = (candidate?: string) => {
    if (!candidate || candidate === resolvedPath || !isAbsolute(candidate)) return;
    extras.add(candidate);
  };
  if (launch.command !== process.execPath) addExtra(launch.command);
  const scriptArg = launch.args.length >= 2 ? launch.args[0] : undefined;
  if (scriptArg && scriptArg !== "--version") addExtra(scriptArg);
  addExtra(nativeTarget);
  const manifestAnchor =
    scriptArg ?? (launch.command !== process.execPath ? launch.command : undefined);
  const manifest = manifestAnchor ? await findEnclosingPackageManifest(manifestAnchor) : undefined;
  addExtra(manifest);
  const paths = [resolvedPath, ...extras];
  const signatures = await Promise.all(paths.map(binaryFileSignature));
  if (signatures.some((sig) => !sig)) return undefined;
  return signatures.join("|");
}

function parsePersistedInspectCache(text: string): PersistedInspectCache {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Invalid binary inspect cache");
  const record = parsed as { version?: unknown; entries?: unknown };
  if (
    record.version !== INSPECT_CACHE_VERSION ||
    !record.entries ||
    typeof record.entries !== "object" ||
    Array.isArray(record.entries)
  )
    throw new Error("Unsupported binary inspect cache format");
  const entries: Record<string, PersistedInspectEntry> = {};
  for (const [key, value] of Object.entries(record.entries as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const entry = value as Record<string, unknown>;
    if (
      typeof entry.path === "string" &&
      entry.path.length > 0 &&
      typeof entry.signature === "string" &&
      entry.signature.length > 0 &&
      typeof entry.version === "string" &&
      entry.version.length <= 200 &&
      SEMVER_PATTERN.test(entry.version) &&
      typeof entry.savedAt === "number" &&
      Number.isFinite(entry.savedAt) &&
      entry.savedAt > 0
    ) {
      entries[key] = {
        path: entry.path,
        signature: entry.signature,
        version: entry.version,
        savedAt: entry.savedAt,
      };
    }
  }
  return { version: INSPECT_CACHE_VERSION, entries };
}

/**
 * Runs the allowlisted provider management commands. The client supplies a provider id, a fixed
 * operation and bounded parameters; binaries are resolved here and argv is fixed here.
 */
export class HarnessCommandService {
  private launchCheckClaimed = false;
  private closed = false;
  private readonly closeController = new AbortController();
  private readonly paths: ProviderBinaryPaths;
  private readonly operations: ProviderOperations;
  private readonly inspectCachePath: string;
  private readonly resolving = new Map<string, Promise<HarnessResolvedBinary>>();
  private readonly inspecting = new Map<string, Promise<HarnessBinaryInspection>>();
  private readonly inspectCache = new Map<string, CachedInspectEntry>();
  private readonly invalidatedBeforeLoad = new Set<HarnessBinaryProvider>();
  private inspectCacheLoad?: Promise<void>;
  private persistQueue: Promise<void> = Promise.resolve();
  private persistPending?: Promise<void>;
  private activeInspectExecs = 0;
  private readonly inspectExecQueue: Array<() => void> = [];
  private inspectGeneration = 0;

  constructor(private readonly runtime: HarnessCommandRuntime) {
    this.paths = new ProviderBinaryPaths(runtime.directory, runtime.activeBinaries);
    this.operations = new ProviderOperations(
      runtime.operationRunner ?? hostProviderOperationRunner,
    );
    this.inspectCachePath = join(runtime.directory, INSPECT_CACHE_FILE);
  }

  /** Host shutdown: stops the provider operations still running. */
  close(): void {
    this.closed = true;
    this.closeController.abort(new DOMException("Host stopping", "AbortError"));
    this.operations.close();
    this.inspectGeneration++;
    this.resolving.clear();
    this.inspecting.clear();
    this.inspectCache.clear();
    while (this.inspectExecQueue.length > 0) this.inspectExecQueue.shift()!();
  }

  private async withInspectExecSlot<T>(work: () => Promise<T>): Promise<T> {
    while (this.activeInspectExecs >= INSPECT_EXEC_CONCURRENCY && !this.closed) {
      await new Promise<void>((resolve) => {
        this.inspectExecQueue.push(resolve);
      });
    }
    if (this.closed) throw new DOMException("Host stopping", "AbortError");
    this.activeInspectExecs += 1;
    try {
      return await work();
    } finally {
      this.activeInspectExecs -= 1;
      const next = this.inspectExecQueue.shift();
      if (next) next();
    }
  }

  private loadInspectCache(): Promise<void> {
    if (this.inspectCacheLoad) return this.inspectCacheLoad;
    this.inspectCacheLoad = (async () => {
      try {
        const state = await readStateFile(this.inspectCachePath, parsePersistedInspectCache, {
          quarantine: false,
        });
        if (state.status !== "ok" || this.closed) return;
        const nowWall = Date.now();
        const nowMono = monotonicNow();
        let droppedInvalidated = false;
        for (const [key, entry] of Object.entries(state.value.entries)) {
          const provider = key.split("\0")[0] as HarnessBinaryProvider;
          if (this.invalidatedBeforeLoad.has(provider)) {
            droppedInvalidated = true;
            continue;
          }
          if (
            entry.savedAt > nowWall + INSPECT_CACHE_FUTURE_SKEW_MS ||
            nowWall - entry.savedAt >= INSPECT_CACHE_TTL_MS
          )
            continue;
          if (this.inspectCache.has(key)) continue;
          if (this.inspectCache.size >= MAX_INSPECT_CACHE) break;
          this.inspectCache.set(key, {
            at: nowMono,
            savedAt: entry.savedAt,
            signature: entry.signature,
            result: { path: entry.path, version: entry.version },
          });
        }
        if (droppedInvalidated) await this.persistInspectCache();
      } catch {
        /* A missing or unreadable cache simply rebuilds from live probes. */
      }
    })();
    return this.inspectCacheLoad;
  }

  private persistInspectCache(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.persistPending) return this.persistPending;
    const write = this.persistQueue
      .then(async () => {
        if (this.persistPending === write) this.persistPending = undefined;
        if (this.closed) return;
        const entries: Record<string, PersistedInspectEntry> = {};
        for (const [key, cached] of this.inspectCache) {
          if (!cached.result.version || cached.result.error) continue;
          entries[key] = {
            path: cached.result.path,
            signature: cached.signature,
            version: cached.result.version,
            savedAt: cached.savedAt,
          };
        }
        const payload: PersistedInspectCache = { version: INSPECT_CACHE_VERSION, entries };
        await writeFileAtomic(this.inspectCachePath, `${JSON.stringify(payload, null, 2)}\n`);
      })
      .catch(() => undefined);
    this.persistPending = write;
    this.persistQueue = write;
    return write;
  }

  private async invalidateInspect(provider: HarnessBinaryProvider): Promise<void> {
    this.inspectGeneration++;
    this.invalidatedBeforeLoad.add(provider);
    const prefix = `${provider}\0`;
    for (const key of this.resolving.keys()) {
      if (key.startsWith(prefix)) this.resolving.delete(key);
    }
    let removed = false;
    for (const key of this.inspectCache.keys()) {
      if (key.startsWith(prefix)) {
        this.inspectCache.delete(key);
        removed = true;
      }
    }
    for (const key of this.inspecting.keys()) {
      if (key.startsWith(prefix)) this.inspecting.delete(key);
    }
    if (removed) await this.persistInspectCache();
    else await this.loadInspectCache();
  }

  private backend<T>(command: string, args: Record<string, unknown>, label: string): Promise<T> {
    return withTimeout(this.runtime.backend.invoke<T>(command, args), BACKEND_DEADLINE_MS, label);
  }

  private resolve(provider: HarnessBinaryProvider, binaryPath?: string) {
    const configured = binaryPath?.trim();
    const key = `${provider}\0${configured ?? ""}`;
    const inFlight = this.resolving.get(key);
    if (inFlight) return inFlight;
    const pending = configured
      ? this.backend<HarnessResolvedBinary>(
          "harness_resolve_configured",
          { provider, binaryPath: configured },
          "Provider binary check",
        )
      : this.backend<HarnessResolvedBinary>(
          `harness_resolve_${provider}`,
          {},
          "Provider binary lookup",
        );
    this.resolving.set(key, pending);
    const done = () => {
      if (this.resolving.get(key) === pending) this.resolving.delete(key);
    };
    pending.then(done, done);
    return pending;
  }

  private async inspect(
    provider: HarnessBinaryProvider,
    binaryPath?: string,
  ): Promise<HarnessBinaryInspection> {
    const generation = this.inspectGeneration;
    await this.loadInspectCache();
    const resolved = await this.resolve(provider, binaryPath);
    if (provider === "antigravity")
      return {
        path: resolved.path,
        version: resolved.transport === "stream-json" ? "agy CLI (stream-json)" : "ACP server",
      };
    let launch: { command: string; args: string[] };
    let execLaunch: { command: string; args: string[] };
    let nativeTarget: string | undefined;
    try {
      launch = await providerLaunch(resolved.path, ["--version"]);
      execLaunch = launch;
      if (
        provider === "codex" &&
        launch.command === process.execPath &&
        launch.args[0] &&
        typeof codexNativeBinary === "function"
      ) {
        nativeTarget = await codexNativeBinary(launch.args[0]);
        if (nativeTarget) execLaunch = { command: nativeTarget, args: ["--version"] };
      }
    } catch (error) {
      return {
        path: resolved.path,
        error: truncateGraphemes(errorText(error), ERROR_MAX_CHARS),
      };
    }
    const cacheKey = `${provider}\0${resolved.path}`;
    const signature = await inspectLaunchSignature(resolved.path, launch, nativeTarget);
    if (signature) {
      const cached = this.inspectCache.get(cacheKey);
      if (
        cached &&
        cached.signature === signature &&
        cached.result.path === resolved.path &&
        elapsedSince(cached.at) < INSPECT_CACHE_TTL_MS
      )
        return cached.result;
    }
    const flightKey = `${cacheKey}\0${signature ?? ""}\0${generation}`;
    const inFlight = this.inspecting.get(flightKey);
    if (inFlight) return inFlight;
    const pending = (async (): Promise<HarnessBinaryInspection> => {
      try {
        const { stdout } = await this.withInspectExecSlot(() =>
          execFileAsync(execLaunch.command, execLaunch.args, {
            timeout: VERSION_DEADLINE_MS,
            maxBuffer: VERSION_MAX_BYTES,
            windowsHide: true,
            encoding: "utf8",
            signal: this.closeController.signal,
          }),
        );
        const version = String(stdout).trim();
        const result: HarnessBinaryInspection = SEMVER_PATTERN.test(version)
          ? { path: resolved.path, version: truncateGraphemes(version, 200) }
          : { path: resolved.path, error: "CLI returned no valid version." };
        if (
          result.version &&
          !result.error &&
          signature &&
          generation === this.inspectGeneration &&
          !this.closed
        ) {
          this.inspectCache.delete(cacheKey);
          while (this.inspectCache.size >= MAX_INSPECT_CACHE)
            this.inspectCache.delete(this.inspectCache.keys().next().value!);
          this.inspectCache.set(cacheKey, {
            at: monotonicNow(),
            savedAt: Date.now(),
            signature,
            result,
          });
          await this.persistInspectCache();
        }
        return result;
      } catch (error) {
        return {
          path: resolved.path,
          error: truncateGraphemes(errorText(error), ERROR_MAX_CHARS),
        };
      }
    })();
    this.inspecting.set(flightKey, pending);
    const done = () => {
      if (this.inspecting.get(flightKey) === pending) this.inspecting.delete(flightKey);
    };
    pending.then(done, done);
    return pending;
  }

  /** `params` is already validated by `HarnessCommandParamsSchema`. */
  async execute(params: HarnessCommandParams): Promise<unknown> {
    switch (params.command) {
      case "binary.resolve":
        return this.resolve(params.args.provider, params.args.binaryPath);
      case "binary.inspect":
        return this.inspect(params.args.provider, params.args.binaryPath);
      case "binary.paths.read":
        return this.paths.read();
      case "binary.paths.save": {
        const saved = await this.paths.save(params.args.provider, params.args.path);
        await this.invalidateInspect(params.args.provider);
        return saved;
      }
      case "auth.status":
        return this.backend("harness_auth_status", params.args, "Provider sign-in check");
      case "account.credentials.remove":
        // No outer deadline: the stop and each removal step have their own.
        return this.runtime.backend.invoke("harness_with_account_stopped", {
          account: { provider: params.args.provider, id: params.args.accountId },
          work: () =>
            removeProviderAccountCredentials(
              params.args,
              async (provider) => (await this.resolve(provider)).path,
            ),
        });
      case "update.claimLaunchCheck": {
        const first = !this.launchCheckClaimed;
        this.launchCheckClaimed = true;
        return first;
      }
      case "update.latestVersion":
        return latestProviderVersion(params.args.provider);
      case "update.run": {
        const { provider, targetVersion } = params.args;
        const resolved = await this.resolve(provider);
        const detail = await runProviderUpdate({
          provider,
          command: resolved.path,
          targetVersion,
        });
        await this.invalidateInspect(provider);
        return { detail };
      }
      case "update.cancel":
        return cancelProviderUpdate((await this.resolve(params.args.provider)).path);
      case "claude.workflow.resolve":
        return this.backend(
          "harness_claude_workflow_resolve",
          params.args,
          "Claude workflow lookup",
        );
      case "claude.workflow.artifacts":
        return this.backend(
          "harness_claude_workflow_artifacts",
          params.args,
          "Claude workflow artifacts read",
        );
      case "claude.taskOutput.read":
        return this.backend("harness_read_task_output", params.args, "Claude task output read");
      case "provider.start":
        return this.operations.start(params.args.operation);
      case "provider.poll":
        return this.operations.poll(params.args.id, params.args.after, params.args.waitMs);
      case "provider.cancel":
        return this.operations.cancel(params.args.id);
      case "file.readProviderText":
        return withTimeout(
          readProviderTextFile(params.args.path),
          BACKEND_DEADLINE_MS,
          "Provider file read",
        );
    }
  }
}
