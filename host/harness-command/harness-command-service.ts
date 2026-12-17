import { stat } from "node:fs/promises";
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
import { providerLaunch } from "../process";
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
const INSPECT_CACHE_TTL_MS = 60_000;
const MAX_INSPECT_CACHE = 32;

async function binaryFileSignature(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path, { bigint: true });
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  } catch {
    return undefined;
  }
}

/**
 * Runs the allowlisted provider management commands. The client supplies a provider id, a fixed
 * operation and bounded parameters; binaries are resolved here and argv is fixed here.
 */
export class HarnessCommandService {
  private launchCheckClaimed = false;
  private readonly paths: ProviderBinaryPaths;
  private readonly operations: ProviderOperations;
  private readonly resolving = new Map<string, Promise<HarnessResolvedBinary>>();
  private readonly inspecting = new Map<string, Promise<HarnessBinaryInspection>>();
  private readonly inspectCache = new Map<
    string,
    { at: number; signature: string; result: HarnessBinaryInspection }
  >();
  private inspectGeneration = 0;

  constructor(private readonly runtime: HarnessCommandRuntime) {
    this.paths = new ProviderBinaryPaths(runtime.directory, runtime.activeBinaries);
    this.operations = new ProviderOperations(
      runtime.operationRunner ?? hostProviderOperationRunner,
    );
  }

  /** Host shutdown: stops the provider operations still running. */
  close(): void {
    this.operations.close();
    this.inspectGeneration++;
    this.resolving.clear();
    this.inspecting.clear();
    this.inspectCache.clear();
  }

  private invalidateInspect(provider: HarnessBinaryProvider): void {
    this.inspectGeneration++;
    const prefix = `${provider}\0`;
    for (const key of this.resolving.keys()) {
      if (key.startsWith(prefix)) this.resolving.delete(key);
    }
    for (const key of this.inspectCache.keys()) {
      if (key.startsWith(prefix)) this.inspectCache.delete(key);
    }
    for (const key of this.inspecting.keys()) {
      if (key.startsWith(prefix)) this.inspecting.delete(key);
    }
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
    const resolved = await this.resolve(provider, binaryPath);
    if (provider === "antigravity")
      return {
        path: resolved.path,
        version: resolved.transport === "stream-json" ? "agy CLI (stream-json)" : "ACP server",
      };
    const cacheKey = `${provider}\0${resolved.path}`;
    const signature = await binaryFileSignature(resolved.path);
    if (signature) {
      const cached = this.inspectCache.get(cacheKey);
      if (
        cached &&
        cached.signature === signature &&
        elapsedSince(cached.at) < INSPECT_CACHE_TTL_MS
      )
        return cached.result;
    }
    const flightKey = `${cacheKey}\0${signature ?? ""}\0${generation}`;
    const inFlight = this.inspecting.get(flightKey);
    if (inFlight) return inFlight;
    const pending = (async (): Promise<HarnessBinaryInspection> => {
      try {
        const launch = await providerLaunch(resolved.path, ["--version"]);
        const { stdout } = await execFileAsync(launch.command, launch.args, {
          timeout: VERSION_DEADLINE_MS,
          maxBuffer: VERSION_MAX_BYTES,
          windowsHide: true,
          encoding: "utf8",
        });
        const version = String(stdout).trim();
        const result: HarnessBinaryInspection = /\d+\.\d+\.\d+/.test(version)
          ? { path: resolved.path, version: truncateGraphemes(version, 200) }
          : { path: resolved.path, error: "CLI returned no valid version." };
        if (result.version && !result.error && signature && generation === this.inspectGeneration) {
          this.inspectCache.delete(cacheKey);
          while (this.inspectCache.size >= MAX_INSPECT_CACHE)
            this.inspectCache.delete(this.inspectCache.keys().next().value!);
          this.inspectCache.set(cacheKey, { at: monotonicNow(), signature, result });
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
        this.invalidateInspect(params.args.provider);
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
        this.invalidateInspect(provider);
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
