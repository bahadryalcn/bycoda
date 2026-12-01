import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { errorText } from "../../src/shared/lib/errors";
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

/**
 * Runs the allowlisted provider management commands. The client supplies a provider id, a fixed
 * operation and bounded parameters; binaries are resolved here and argv is fixed here.
 */
export class HarnessCommandService {
  private launchCheckClaimed = false;
  private readonly paths: ProviderBinaryPaths;
  private readonly operations: ProviderOperations;

  constructor(private readonly runtime: HarnessCommandRuntime) {
    this.paths = new ProviderBinaryPaths(runtime.directory, runtime.activeBinaries);
    this.operations = new ProviderOperations(
      runtime.operationRunner ?? hostProviderOperationRunner,
    );
  }

  /** Host shutdown: stops the provider operations still running. */
  close(): void {
    this.operations.close();
  }

  private backend<T>(command: string, args: Record<string, unknown>, label: string): Promise<T> {
    return withTimeout(this.runtime.backend.invoke<T>(command, args), BACKEND_DEADLINE_MS, label);
  }

  private resolve(provider: HarnessBinaryProvider, binaryPath?: string) {
    const configured = binaryPath?.trim();
    return configured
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
  }

  private async inspect(
    provider: HarnessBinaryProvider,
    binaryPath?: string,
  ): Promise<HarnessBinaryInspection> {
    const resolved = await this.resolve(provider, binaryPath);
    if (provider === "antigravity")
      return {
        path: resolved.path,
        version: resolved.transport === "stream-json" ? "agy CLI (stream-json)" : "ACP server",
      };
    try {
      const launch = await providerLaunch(resolved.path, ["--version"]);
      const { stdout } = await execFileAsync(launch.command, launch.args, {
        timeout: VERSION_DEADLINE_MS,
        maxBuffer: VERSION_MAX_BYTES,
        windowsHide: true,
        encoding: "utf8",
      });
      const version = String(stdout).trim();
      return /\d+\.\d+\.\d+/.test(version)
        ? { path: resolved.path, version: truncateGraphemes(version, 200) }
        : { path: resolved.path, error: "CLI returned no valid version." };
    } catch (error) {
      return { path: resolved.path, error: truncateGraphemes(errorText(error), ERROR_MAX_CHARS) };
    }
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
      case "binary.paths.save":
        return this.paths.save(params.args.provider, params.args.path);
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
        return {
          detail: await runProviderUpdate({ provider, command: resolved.path, targetVersion }),
        };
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
