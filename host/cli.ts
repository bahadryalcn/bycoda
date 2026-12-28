import "./suppress-sqlite-warning";
import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { version } from "../package.json";
import { parsePairCommand } from "./mobile/cli-pair";
import { BYWIRE } from "../src/shared/model/bycoda-tool-guidance";
import { elapsedSince, monotonicNow } from "../src/shared/lib/time/timestamps";
import { readHostBuildIdentity } from "./build-identity";
import { createNativeAuthorityBootstrap } from "./native-authority/bootstrap";
import { writeFileAtomic } from "./storage/atomic-write";
import {
  HOST_STOP_WAIT_MS,
  hostShutdownComplete,
  hostStateReleased,
  readHostRecord,
  readRunningHost,
  verifyHostStopped,
  type RunningHost as Running,
} from "./lifecycle-state";
import { acquireHostOwner, probeHostOwner } from "./owner";
import { startHostDiagnostics, type HostDiagnostics } from "./diagnostics/host-lifecycle";
import { createBootTimer } from "./server/boot-phases";
import { withHostRuntimeLast } from "./execution/runtime-path";
import { hostGitExec } from "./git/git-exec-pool";
import { registerHostProcessExecution } from "./git/host-process-execution";
import {
  commitServiceMode,
  hostParentAlive,
  readLifecycleMode,
  watchHostParent,
} from "./service/lifecycle-mode";

process.umask(0o077);
process.env.PATH = withHostRuntimeLast();
const args = process.argv.slice(2);
const command = args[0] ?? "help";
// The packaged MCP dispatcher imports this bundle for ordinary host commands.
// Relaunch and report the public host.mjs entry, not the implementation bundle.
const entryPath = resolve(process.argv[1] ?? fileURLToPath(import.meta.url));
const option = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  if (!args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`Missing --${name} value`);
  return args[i + 1];
};
const directory = resolve(
  option("data-dir", process.env.BYCODA_HOST_DIR ?? join(homedir(), ".bycoda-host")),
);
const port = Number(option("port", process.env.BYCODA_DEV_HOST_PORT ?? "3776"));
const statePath = join(directory, "running.json");
const readRunning = (): Running | undefined => readRunningHost(directory);
class HostUnreachableError extends Error {}
const safeEqual = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};
const readStdinText = async (limit?: number, message = "Input is too large."): Promise<string> => {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    bytes += buffer.length;
    if (limit !== undefined && bytes > limit) throw new Error(message);
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
};
const lifecycle = async (state: Running, action: "status" | "stop", ifIdle = false) => {
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${state.port}/lifecycle`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${state.secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action, ifIdle }),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new HostUnreachableError("Host is unreachable");
  }
  if (response.status === 409) throw new Error("The Host is still running work.");
  if (!response.ok) throw new Error("Could not verify the running host");
};

async function stopAppHost(ifIdle: boolean): Promise<void> {
  const started = monotonicNow();
  let stoppingPid: number | undefined;
  while (elapsedSince(started) < HOST_STOP_WAIT_MS) {
    if (
      (await probeHostOwner(directory)) === "stopped" &&
      (!stoppingPid || !hostParentAlive(stoppingPid))
    )
      return;
    const state = !stoppingPid && readRunning();
    if (state) {
      try {
        await lifecycle(state, "stop", ifIdle);
        stoppingPid = state.pid;
      } catch (error) {
        if (!(error instanceof HostUnreachableError)) throw error;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await verifyHostStopped(directory);
  if (stoppingPid && hostParentAlive(stoppingPid))
    throw new Error("The app-owned Host has not exited after its shutdown.");
}

/**
 * Stops the live Host and waits until its process released the data directory. Windows checks
 * first that this user may change the scheduled task, while the Host still serves. Returns the
 * stopped Host, or undefined when none was running.
 */
async function stopHostForServiceChange(): Promise<Running | undefined> {
  const { preflightWindowsHostUninstall } = await import("./windows");
  const { stopPosixHostForUninstall, stopWindowsHostForUninstall } = await import("./service");
  const state = readRunning();
  if (!state) {
    await verifyHostStopped(directory);
    return undefined;
  }
  // An already stopped Host gets the same access check inside the service script instead,
  // which avoids another PowerShell launch.
  if (process.platform === "win32") await preflightWindowsHostUninstall();
  let exited = false;
  const ifIdle = args.includes("--if-idle");
  if (process.platform === "win32") {
    const stopped = await stopWindowsHostForUninstall(state.pid, () =>
      lifecycle(state, "stop", ifIdle),
    );
    if (!stopped) {
      if (readHostRecord(directory)?.pid !== state.pid)
        throw new Error("The host restarted during shutdown; retry service uninstall.");
      exited = true;
    }
  } else {
    await stopPosixHostForUninstall(() => lifecycle(state, "stop", ifIdle), {
      ifIdle,
      isUnreachable: (error) => error instanceof HostUnreachableError,
    });
  }
  const stopStarted = monotonicNow();
  while (
    !exited &&
    elapsedSince(stopStarted) < HOST_STOP_WAIT_MS &&
    !hostStateReleased(directory, state.pid)
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  if (!exited && !hostStateReleased(directory, state.pid))
    throw new Error("The old host did not finish shutting down; service paths were preserved.");
  return state;
}

/** A Host that exited without its cleanup (forced exit) leaves its record behind. */
function clearStoppedHostRecord(state: Running | undefined): void {
  if (state && existsSync(statePath) && hostStateReleased(directory, state.pid))
    rmSync(statePath, { force: true });
}

/** Keeps host.log bounded: past 10 MB it becomes host.log.old (one copy) before a new log starts. */
function rotateHostLog(path: string): void {
  try {
    if (statSync(path).size > 10 * 1024 * 1024) renameSync(path, `${path}.old`);
  } catch {
    // No log yet, or it is in use: keep appending.
  }
}

async function main() {
  if (command === "tunnel-worker") {
    if (!process.send) throw new Error("Tunnel worker requires host IPC.");
    const { runTunnelWorker } = await import("./tunnels/tunnel-process");
    runTunnelWorker();
    return;
  }
  if (command === "--version") {
    console.log(version);
    return;
  }
  if (command === "build-info") {
    console.log(
      JSON.stringify({
        version,
        buildIdentity: readHostBuildIdentity(entryPath),
        sourceIdentity: readHostBuildIdentity(entryPath) ? "known" : "source identity unknown",
      }),
    );
    return;
  }
  if (command === "help" || command === "--help") {
    console.log(`Bycoda Host (experimental; Node 24+; Windows/Linux/macOS)
  serve                 Run in foreground on 127.0.0.1
  start                 Run detached from this terminal
  service install       Install/start the persistent user service
  service uninstall     Stop the host and remove its service; keeps data
  service status --json Print lifecycle mode and service registration
  connection-info       Print the running host's port (JSON)
  build-info            Print packaged source identity (no service access)
  status                Check the running host
  stop                  Stop the host and interrupt its running turns
  pair --name <device>  Issue a device credential (shown once); --proof-key <x> binds it to a client key; --replaces-key <x> retires the credential of that key once the new one is in use
  devices               List paired devices
  revoke <device-id>    Revoke a device credential
  session list          List a project's conversations; --project <path|id> --json
  session start <prompt|->    Start a conversation and print its id; --project --title --harness --model --effort --wait --json
  session send <session-id> <text|->    Send a message, queued if a turn runs; --wait --json
  session show <session-id>   Print recent messages; --messages <n> --json
  session wait <session-id...>    Wait for replies; --any --timeout <seconds> --json
                        Waiting exits 0 finished, 1 failed or stopped, 2 needs your answer, 3 timeout
  compact-events        Report superseded command output in the event log; --apply removes it (stopped Host only)
  native-admission-preview-enroll   Review native installation key enrollment
  native-admission-enroll           Apply reviewed enrollment
  native-admission-preview-revoke   Review native installation key revocation
  native-admission-revoke           Apply reviewed revocation
Options: --data-dir <directory> --port <port> (default 3776) --parent-pid <pid> (serve only)
Connect another computer using an SSH forward to the loopback port.`);
    return;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid port");
  const parentOption = option("parent-pid", "");
  const parentPid = Number(parentOption);
  if (
    parentOption &&
    (command !== "serve" ||
      !Number.isSafeInteger(parentPid) ||
      parentPid < 1 ||
      parentPid > 0x7fffffff ||
      parentPid === process.pid)
  )
    throw new Error("Invalid --parent-pid");
  if (parentPid && !hostParentAlive(parentPid)) return;
  let parentGone = false;
  let stopForParent: (() => void) | undefined;
  if (parentPid) {
    watchHostParent(parentPid, () => {
      parentGone = true;
      if (stopForParent) {
        stopForParent();
      } else {
        // The listener may still be booting. Start the normal drain as soon
        // as it is available and cap how long an orphan can remain in boot.
        setTimeout(() => process.exit(0), HOST_STOP_WAIT_MS).unref();
      }
    });
  }
  if (
    [
      "native-admission-preview-enroll",
      "native-admission-enroll",
      "native-admission-preview-revoke",
      "native-admission-revoke",
    ].includes(command)
  ) {
    const { previewNativeAdmission, applyNativeAdmission } = await import("./native-admission-cli");
    const action = command.endsWith("enroll") ? ("enroll" as const) : ("revoke" as const);
    const hostId = option("host-id", "");
    const installationId = option("installation-id", "");
    const change =
      action === "enroll"
        ? { action, hostId, installationId, publicKeyPath: option("public-key", "") }
        : { action, hostId, installationId };
    const result = command.includes("preview")
      ? await previewNativeAdmission(directory, change)
      : await applyNativeAdmission(
          directory,
          change,
          option("reviewed-hash", ""),
          option("revision", ""),
        );
    console.log(JSON.stringify(result));
    return;
  }
  const { protectWindowsDirectory } = await import("./windows");
  const {
    connectionInfo,
    HOST_NOT_STOPPED_EXIT,
    installService,
    serviceRegistered,
    uninstallService,
    stopHostWithServicePolicy,
    posixHostPath,
  } = await import("./service");
  if (parentPid && process.platform !== "win32")
    process.env.PATH = withHostRuntimeLast(posixHostPath());
  if (command === "service" && args[1] === "status") {
    const state = await readLifecycleMode(directory);
    const registered = await serviceRegistered();
    console.log(
      JSON.stringify({ ...state, registered, mismatch: registered !== (state.mode === "service") }),
    );
    return;
  }
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") await protectWindowsDirectory(directory);
  else chmodSync(directory, 0o700);
  if (command === "app-runtime-prepare") {
    await verifyHostStopped(directory);
    if ((await readLifecycleMode(directory)).mode !== "app")
      throw new Error("Host runtime preparation requires app mode.");
    if (process.platform === "win32") {
      const { runPowerShell, windowsNodeSetupScript } = await import("./windows");
      await runPowerShell(windowsNodeSetupScript(process.execPath, directory));
    } else {
      const { preparePosixNode } = await import("./node-engine");
      await preparePosixNode(process.execPath, directory);
    }
    return;
  }
  if (command === "app-stop") {
    if ((await readLifecycleMode(directory)).mode !== "app")
      throw new Error("Host is in service mode.");
    await stopAppHost(args.includes("--if-idle"));
    return;
  }
  if (command === "native-authority-deploy") {
    try {
      // Local installer/native-owned child only. No HTTP route can select an
      // executable or write this deployment permission.
      const chunks: Buffer[] = [];
      let bytes = 0;
      const input = await new Promise<Buffer>((resolve, reject) => {
        const timer = setTimeout(() => {
          process.stdin.destroy();
          reject(new Error("Native deployment input deadline"));
        }, 10_000);
        process.stdin.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        process.stdin.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 8192) {
            clearTimeout(timer);
            process.stdin.destroy();
            reject(new Error("Native deployment input too large"));
            return;
          }
          chunks.push(chunk);
        });
        process.stdin.once("end", () => {
          clearTimeout(timer);
          resolve(Buffer.concat(chunks, bytes));
        });
      });
      const { writeNativeHelperDeployment } = await import("./native-authority/deployment");
      const record = await writeNativeHelperDeployment(
        directory,
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input)),
      );
      console.log(
        JSON.stringify({
          version: 1,
          deploymentId: record.sourceProfileId,
          generation: record.generation,
          qualified: false,
        }),
      );
      return;
    } catch {
      // Parsing/IO failures must not echo private native profile input.
      throw new Error("Native helper deployment unavailable");
    }
  }
  if (command === "connection-info") {
    console.log(
      JSON.stringify({
        ...(await connectionInfo(directory, entryPath)),
        ...(args.includes("--background-service-enabled")
          ? { enabledBackgroundService: true }
          : {}),
      }),
    );
    return;
  }
  if (command === "service" && args[1] === "uninstall") {
    if (args.includes("--initialize-app")) {
      if ((await readLifecycleMode(directory)).mode !== "app")
        throw new Error("Existing Host installation requires a lifecycle switch.");
      const owner = await probeHostOwner(directory);
      if (owner !== "stopped") throw new Error("Host ownership could not be cleared.");
      await commitServiceMode(directory, "app", serviceRegistered);
      return;
    }
    // Windows owns a launcher tree and its log handle. Drain work first.
    // Also stops a manually started host, or one the service manager left.
    const state = await stopHostForServiceChange();
    const notes = await uninstallService({ preflightStoppedTask: !state });
    clearStoppedHostRecord(state);
    await verifyHostStopped(directory);
    if (!args.includes("--preserve-mode"))
      await commitServiceMode(directory, "app", serviceRegistered);
    console.log(
      [
        (await probeHostOwner(directory)) === "stopped"
          ? "The host is stopped and will not start automatically."
          : "The host service was removed, but Host shutdown is not confirmed. Inspect its status before further changes.",
        `Sessions, logs and device credentials are kept in ${directory}. Delete that directory only if you want to erase them.`,
        ...notes,
      ].join("\n"),
    );
    return;
  }
  if (command === "service") {
    if (args[1] !== "install")
      throw new Error("Use: service install, service uninstall, or service status --json");
    // An upgrade keeps the Windows task and changes its runtime in one step. Removing and
    // registering it again took several more process starts while no Host was serving.
    let replaced: { stopped: Running | undefined; stopMs: number } | undefined;
    if (args.includes("--replace")) {
      if (process.platform !== "win32")
        throw new Error("service install --replace is only for Windows.");
      const started = monotonicNow();
      try {
        const stopped = await stopHostForServiceChange();
        replaced = { stopped, stopMs: Math.round(elapsedSince(started)) };
      } catch (error) {
        // The installer must not roll back here: the old Host may still be serving.
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = HOST_NOT_STOPPED_EXIT;
        return;
      }
    }
    const state = args.includes("--ssh-setup") ? await readLifecycleMode(directory) : undefined;
    const takingFence = state?.mode === "app" && state.persisted;
    const fence = join(directory, "app-install.lock");
    if (takingFence) {
      const fd = openSync(fence, "wx", 0o600);
      try {
        const pid = String(process.pid);
        if (writeSync(fd, pid) !== pid.length)
          throw new Error("Could not write the Host install lock.");
      } catch (error) {
        rmSync(fence, { force: true });
        throw error;
      } finally {
        closeSync(fd);
      }
    }
    try {
      const enabling = takingFence && (await readLifecycleMode(directory)).mode === "app";
      const servicePort = enabling ? (readHostRecord(directory)?.port ?? port) : port;
      if (enabling) await stopAppHost(true);
      try {
        const connection = await installService({
          directory,
          port: servicePort,
          executable: process.execPath,
          entry: entryPath,
          ...(replaced
            ? {
                replace: {
                  preflight: !replaced.stopped,
                  stopMs: replaced.stopMs,
                  released: () => clearStoppedHostRecord(replaced?.stopped),
                },
              }
            : {}),
        });
        const registered = await serviceRegistered();
        if (registered) await commitServiceMode(directory, "service", async () => registered);
        else if (enabling || args.includes("--require-registration"))
          throw new Error("The running Host is not a registered service.");
        console.log(
          JSON.stringify({
            ...connection,
            ...(enabling ? { enabledBackgroundService: true } : {}),
          }),
        );
      } catch (error) {
        if (enabling) {
          try {
            const installed = await serviceRegistered();
            if (installed) {
              await stopAppHost(false);
              await uninstallService();
              await commitServiceMode(directory, "app", serviceRegistered);
            }
          } catch (rollback) {
            throw new AggregateError(
              [error, rollback],
              "SSH setup failed and could not restore app mode",
            );
          }
        }
        throw error;
      }
    } finally {
      if (takingFence) rmSync(fence, { force: true });
    }
    return;
  }
  if (command === "status" || command === "stop") {
    const state = readRunning();
    if (!state) {
      await verifyHostStopped(directory);
      console.log("Host is stopped");
      return;
    }
    try {
      if (command === "stop")
        await stopHostWithServicePolicy(state.pid, async () => {
          await lifecycle(state, "stop");
          if (process.platform !== "darwin") return;
          // The record can disappear while the store still holds the directory lease.
          for (let i = 0; i < 200; i++) {
            if (await hostShutdownComplete(directory, state.pid)) return;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          throw new Error(
            "The host is still draining work; its service was not unloaded. Retry stop shortly.",
          );
        });
      else await lifecycle(state, command);
    } catch (error) {
      if (!(error instanceof HostUnreachableError)) throw error;
      await verifyHostStopped(directory);
      console.log("Host is stopped");
      return;
    }
    console.log(
      command === "stop"
        ? "Host is stopping"
        : `Host is running (PID ${state.pid}, port ${state.port})`,
    );
    return;
  }
  if (command === "start") {
    rotateHostLog(join(directory, "host.log"));
    const log = openSync(join(directory, "host.log"), "a", 0o600);
    const child = spawn(
      process.execPath,
      [entryPath, "serve", "--data-dir", directory, "--port", String(port)],
      {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", log, log],
        env: process.env,
      },
    );
    child.unref();
    closeSync(log);
    for (let i = 0; i < (process.platform === "win32" ? 150 : 50); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const state = readRunning();
      if (state && state.pid === child.pid) {
        console.log(
          `Host started on 127.0.0.1:${state.port}. It will continue after this terminal closes.`,
        );
        return;
      }
    }
    throw new Error(`Host did not start. See ${join(directory, "host.log")}`);
  }
  if (command === "serve" && process.platform === "win32") {
    // Use Windows trust for outbound TLS, preserving bundled and explicitly configured CAs.
    setDefaultCACertificates([...getCACertificates("default"), ...getCACertificates("system")]);
  }
  const unregisterProcessExecution =
    command === "serve" ? registerHostProcessExecution() : undefined;
  const diagnostics: HostDiagnostics | undefined =
    command === "serve" ? startHostDiagnostics({ dataDir: directory, version }) : undefined;
  const boot = command === "serve" ? createBootTimer() : undefined;
  // `serve` claims the kernel owner lease before the database open and migration, which
  // dominate start-up. A second starter then loses at once without opening the database,
  // and a prober reads a booting Host as a live owner, never as a stopped one.
  let releaseOwner: () => void = () => undefined;
  // `compact-events` rewrites stored rows, so it takes the same lease: no Host runs beside it.
  if (command === "serve" || command === "compact-events") {
    // A missing database would be created empty and reported as already compact.
    if (command === "compact-events" && !existsSync(join(directory, "host.db")))
      throw new Error("No Host database in this data directory.");
    boot?.phase("owner-lease");
    try {
      releaseOwner = await acquireHostOwner(directory);
    } catch (error) {
      boot?.failed();
      throw error;
    }
  }
  boot?.phase("db-open");
  const { HostStore } = await import("./store");
  const { armShutdownDeadline, shutdownExitCode, DATABASE_FAILED_STOP, readLifecycleActivity } =
    await import("./server/lifecycle");
  const store = new HostStore(join(directory, "host.db"));
  try {
    await store.ready;
  } catch (error) {
    boot?.failed();
    releaseOwner();
    throw error;
  }
  if (command === "pair") {
    const pair = parsePairCommand(args, option);
    const device = await store.issueDevice(
      pair.name,
      "desktop",
      pair.localDesktop,
      pair.proofKey,
      pair.replacement,
    );
    console.log(
      JSON.stringify(
        { ...device, environmentId: store.environmentId },
        null,
        args.includes("--json") ? undefined : 2,
      ),
    );
    await store.close();
    return;
  }
  if (command === "devices") {
    console.log(
      JSON.stringify(
        await store.db.prepare("SELECT id, name, kind, paired_at, last_seen_at FROM devices").all(),
        null,
        2,
      ),
    );
    await store.close();
    return;
  }
  if (command === "revoke") {
    if (!args[1] || args[1].startsWith("--")) throw new Error("Provide a device ID to revoke");
    const revoked = await store.revokeDevice(args[1]);
    await store.close();
    if (!revoked) throw new Error("Device not found");
    console.log("Device revoked");
    return;
  }
  if (command === "compact-events") {
    try {
      const { compactSupersededToolUpdates } = await import("./storage/event-compaction");
      const result = await compactSupersededToolUpdates(store, {
        apply: args.includes("--apply"),
        // The Host is stopped, so only another reader can hold the file briefly.
        busyTimeoutMs: 5000,
      });
      console.log(JSON.stringify(result, null, 2));
    } finally {
      await store.close();
      releaseOwner();
    }
    return;
  }
  if (command !== "serve") {
    await store.close();
    throw new Error("Unknown command; run with --help");
  }
  // Keep the forwarding commands independent of the host's engine and providers.
  // esbuild keeps these initializers lazy even in the single-file runtime package.
  boot?.phase("modules");
  const { configureChildBackend, acquireHarnessBridge } =
    await import("../src/integrations/harness/core/child");
  const { HostChildBackend } = await import("./child-backend");
  const { readProviderBinaryOverrides } = await import("./providers/provider-binary");
  const { GenericAcpService } = await import("./providers/generic-acp");
  const { ensureGenericAcpRegistered } =
    await import("../src/integrations/harness/providers/generic-acp/genericAcpAdapter");
  const { HostEngine } = await import("./engine");
  const { hostProviders } = await import("./providers/providers");
  const { createHostServer } = await import("./server");
  const { recordStoppedTurns } = await import("./sessions/update-resume");
  if (command === "serve") {
    const { applyStoredStallProfiles } = await import("./diagnostics/stall-profile-setting");
    // A failed read keeps profiles off, the default.
    await applyStoredStallProfiles(store).catch((error: unknown) =>
      console.warn("Could not read the stall profile setting:", error),
    );
  }
  boot?.phase("app-skills");
  try {
    const { installAppSkills } = await import("./app-skills/app-skills");
    installAppSkills();
  } catch (error) {
    console.error("Could not install the bycoda app skills:", error);
  }
  boot?.phase("provider-backend");
  const { HostRunWriters } = await import("./execution/run-writers");
  const runWriters = new HostRunWriters();
  const { clearConversationToolsBridgeCache } =
    await import("../src/integrations/harness/core/conversationToolsBridge");
  const { McpHub } = await import("./mcp/hub/hub");
  const { memberMcpHub } = await import("./mcp/hub/member-hub");
  const { mcpDelegation } = await import("./mcp/hub/approval-policy");
  // The delegation store exists once the server is built; until then only the settings marker tells a child.
  let delegationOf = async (
    _sessionId: string,
    settings?: Readonly<Record<string, string>>,
  ): Promise<ReturnType<typeof mcpDelegation>> => mcpDelegation(settings);
  const mcpHub = new McpHub({
    dataDir: dirname(store.attachmentDir),
    projectCwd: async (id) => (await store.project(id).catch(() => undefined))?.cwd,
  });
  mcpHub.onConnectionReset(() => clearConversationToolsBridgeCache());
  const backend = new HostChildBackend(
    // An unreadable overrides file fails provider resolution instead of falling back to PATH.
    await readProviderBinaryOverrides(directory).catch((error: Error) => {
      console.error(error.message);
      return error;
    }),
    store.attachmentDir,
    undefined,
    runWriters,
    undefined,
    memberMcpHub(
      mcpHub,
      async (sessionId) => {
        // Only a session this Host does not know is unrestricted.
        const found = await store.session(sessionId).catch((error: unknown) => {
          if (error instanceof Error && /not found/i.test(error.message)) return undefined;
          throw error;
        });
        return found?.session.modelSettings;
      },
      (sessionId, settings) => delegationOf(sessionId, settings),
    ),
  );
  let cleanup = async () => {
    rmSync(statePath, { force: true });
    try {
      await store.close();
    } finally {
      releaseOwner();
    }
  };
  try {
    backend.setGenericAcpService(new GenericAcpService(dirname(store.attachmentDir)));
    configureChildBackend(backend);
    // Adapters ask for the home folder through the desktop's Tauri command; in Node it is this.
    (await import("../src/platform/tauri/fs")).setHostHomeDir(homedir);
    ensureGenericAcpRegistered();
    const release = await acquireHarnessBridge();
    const { subscribeCodexQuotaObservations } =
      await import("../src/integrations/harness/providers/codex/codexQuotaObservations");
    const { observeCodexQuota } = await import("./usage/limits-report");
    const unsubscribeQuota = subscribeCodexQuotaObservations((accountId, limits) =>
      observeCodexQuota(store.environmentId, accountId, limits),
    );
    boot?.phase("providers");
    const { discoverAvailableProviders } = await import("./providers/provider-discovery");
    const available = await discoverAvailableProviders((provider) => backend.resolve(provider));
    boot?.phase("engine-scan");
    const engine = new HostEngine(store, hostProviders, undefined, undefined, runWriters);
    backend.desktopControlEnabled = async (sessionId) => {
      const found = await store.session(sessionId.replace(/#\d+$/, "")).catch(() => undefined);
      if (!found || found.session.modelSettings?.delegationParent) return false;
      return (await engine.desktopToolEnabled?.(found.session)) === true;
    };
    const { resolveBykitMcpLaunch } = await import("./bykit/bykit-mcp");
    const { readBykitEnabled } = await import("./bykit/bykit-hint");
    const { bycodaMcpOnly, nativeReadOnly } =
      await import("../src/integrations/harness/core/nativeToolLimits");
    backend.bykitMcp = async (sessionId) => {
      const found = await store.session(sessionId.replace(/#\d+$/, "")).catch(() => undefined);
      const settings = found?.session.modelSettings;
      if (nativeReadOnly(settings) || bycodaMcpOnly(settings)) return undefined;
      const cwd = found?.session.worktreeCwd || found?.session.cwd;
      return resolveBykitMcpLaunch(store, {
        cwd,
        child: !!settings?.delegationParent,
        harness: found?.session.harness,
        providerAccountId: found?.session.providerAccountId,
      });
    };
    backend.bykitHooksEnabled = async (sessionId) => {
      const found = await store.session(sessionId.replace(/#\d+$/, "")).catch(() => undefined);
      const settings = found?.session.modelSettings;
      if (nativeReadOnly(settings) || bycodaMcpOnly(settings)) return false;
      return readBykitEnabled(store).catch(() => true);
    };
    await engine.ready;
    boot?.phase("runtimes");
    const { createSessionIdleGate } = await import("./providers/provider-children-idle");
    backend.setIdleGate(createSessionIdleGate(engine, store));
    const secret = randomBytes(32).toString("base64url");
    const { NativeSourceRegistry } = await import("./native-authority/source-registry");
    const { createNativeSourceHelperProvider } = await import("./native-authority/deployment");
    const nativeSources = new NativeSourceRegistry({
      provider: createNativeSourceHelperProvider({ directory }),
      environmentId: store.environmentId,
    });
    // version.json sits next to this runtime and never changes while it runs; the desktop polls
    // lifecycle status, so it is read once instead of on the event loop per poll.
    const buildIdentity = readHostBuildIdentity(entryPath);
    let stopping: Promise<void> | undefined;
    let stop: (reason?: string) => Promise<void>;
    // A separate local administrative credential cannot be used as a paired
    // client credential, and is never sent to the desktop.
    const server = await createHostServer(
      engine,
      available,
      {
        lifecycle: (request, response) => {
          if (
            request.method !== "POST" ||
            request.headers.origin ||
            !safeEqual(request.headers.authorization ?? "", `Bearer ${secret}`)
          ) {
            response.writeHead(403).end();
            return;
          }
          const bodyChunks: Buffer[] = [];
          let bodyBytes = 0;
          request.on("data", (chunk: Buffer) => {
            bodyBytes += chunk.length;
            if (bodyBytes > 128) request.destroy();
            else bodyChunks.push(chunk);
          });
          const respond = async () => {
            try {
              const { action, ifIdle } = JSON.parse(Buffer.concat(bodyChunks).toString("utf8"));
              if (action !== "status" && action !== "stop") {
                response.writeHead(400).end();
                return;
              }
              const read =
                action === "status" || ifIdle === true
                  ? await readLifecycleActivity(store.db, action === "status")
                  : undefined;
              const activity = read?.activity;
              if (
                action === "stop" &&
                ifIdle === true &&
                (!activity ||
                  Number(activity.sessions) +
                    Number(activity.shells) +
                    Number(activity.automations) !==
                    0)
              ) {
                response.writeHead(409).end();
                return;
              }
              response.end(
                JSON.stringify({
                  pid: process.pid,
                  version,
                  runtime: entryPath,
                  buildIdentity,
                  activity,
                  ...(read?.runningSessions ? { runningSessions: read.runningSessions } : {}),
                }),
              );
              if (action === "stop")
                stop().catch((error) => console.error("Host shutdown failed:", error));
            } catch {
              response.writeHead(400).end();
            }
          };
          request.on("end", () => {
            respond().catch((error) => console.error("Host lifecycle request failed:", error));
          });
        },
        nativeAuthorityBootstrap: createNativeAuthorityBootstrap({
          secret,
          environmentId: store.environmentId,
          registry: nativeSources,
          provisioningLauncher: { nodeExecutable: process.execPath, entryPath },
        }),
      },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      mcpHub,
    );
    delegationOf = (sessionId, settings) =>
      server.conversationDelegation.mcpDelegation(sessionId, settings);
    const { automations, tasks, stewards } = server;
    backend.setSocialAccess(server.social, `http://127.0.0.1:${port}`);
    backend.setRuntimeLogAccess(server.runtimeLogAccess, `http://127.0.0.1:${port}`);
    backend.setConversationAccess(server.conversationAccess, `http://127.0.0.1:${port}`);
    stop = (reason = "lifecycle") =>
      (stopping ??= (async () => {
        diagnostics?.stopping(reason);
        let failed = false;
        try {
          recordStoppedTurns(directory, version, engine.runningTurns());
        } catch (error) {
          console.error("Could not record the turns this stop interrupts:", error);
        }
        backend.prepareShutdown();
        const pendingSteps = new Set<string>();
        // A drain that never settles must not keep a dead listener alive.
        armShutdownDeadline(
          () => [
            ...pendingSteps,
            ...(pendingSteps.has("server resources")
              ? server.closeResources().pendingDrains()
              : []),
            ...(pendingSteps.has("engine") || pendingSteps.has("provider backend")
              ? backend.pendingShutdown()
              : []),
          ],
          { exitCode: shutdownExitCode(reason, true) },
        );
        const drain = async (name: string, work: () => Promise<unknown>) => {
          pendingSteps.add(name);
          try {
            await work();
          } catch (error) {
            failed = true;
            const detail =
              error instanceof AggregateError
                ? error.message
                : error instanceof Error
                  ? error.name
                  : "unknown";
            console.error(`Host shutdown could not drain ${name}: ${detail}`);
          }
          pendingSteps.delete(name);
        };
        pendingSteps.add("schedulers");
        const schedulers = Promise.allSettled([
          automations.close(),
          tasks.close(),
          stewards.close(),
          server.desktopImport.close(),
          Promise.resolve(server.sessionSearch.close()),
          server.reminderDelivery.close(),
          Promise.resolve(server.harnessCommands.close()),
        ]).finally(() => pendingSteps.delete("schedulers"));
        // Start closing resources immediately so `closing=true` aborts held RPC polls in parallel
        // with listener teardown and scheduler drains.
        const resources = server.closeResources();
        server.close();
        server.closeAllConnections();
        await drain("server resources", () => resources);
        const schedulerResults = await schedulers;
        if (schedulerResults.some((result) => result.status === "rejected")) {
          failed = true;
          console.error("Host shutdown could not drain every scheduler.");
        }
        await drain("engine", () => engine.close());
        await drain("provider backend", () => backend.close());
        unregisterProcessExecution?.();
        await drain("git workers", () => hostGitExec.close());
        unsubscribeQuota();
        release();
        await drain("database", cleanup);
        // Native/provider handles can outlive close(). All work has now drained;
        // exit so the service also releases its inherited pipes and log handle.
        process.exit(shutdownExitCode(reason, failed));
      })());
    boot?.phase("listen");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
    boot?.phase("publish");
    mcpHub.warm(port);
    automations.start();
    tasks.start();
    // One-time copy of the desktop app's old database; a receipt row in host.db ends it.
    if (process.env.BYCODA_DESKTOP_IMPORT !== "0") server.desktopImport.start();
    server.sessionSearch.start();
    server.reminderDelivery.start();
    store.startMaintenance();
    await writeFileAtomic(statePath, JSON.stringify({ pid: process.pid, port, secret }), {
      mode: 0o600,
    });
    // A failed database worker never recovers in place; exit non-zero so the service
    // supervisor restarts the Host instead of leaving it serving a dead store.
    store.db.onFatal = () => {
      console.error("Host database failed; shutting down so the supervisor restarts the Host.");
      stop(DATABASE_FAILED_STOP).catch((error) => console.error("Host shutdown failed:", error));
    };
    if (store.db.restartRequired) store.db.onFatal();
    process.once("SIGTERM", () => {
      stop("SIGTERM").catch((error) => console.error("Host shutdown failed:", error));
    });
    process.once("SIGINT", () => {
      stop("SIGINT").catch((error) => console.error("Host shutdown failed:", error));
    });
    boot?.ready();
    console.log(`bycoda Host ${store.environmentId} listening on 127.0.0.1:${port}`);
    console.log(
      `Providers: ${available.join(", ") || "none found; install and authenticate a supported provider on this host"}`,
    );
    cleanup = async () => {
      rmSync(statePath, { force: true });
      try {
        await store.close();
      } finally {
        releaseOwner();
      }
    };
    stopForParent = () => {
      stop("parent-exit").catch((error) => console.error("Host shutdown failed:", error));
    };
    if (parentGone) stopForParent();
  } catch (error) {
    boot?.failed();
    const failures: unknown[] = [error];
    for (const close of [() => backend.close(), cleanup]) {
      try {
        await close();
      } catch (failure) {
        failures.push(failure);
      }
    }
    if (failures.length > 1)
      throw new AggregateError(failures, "Host initialization and cleanup failed.");
    throw error;
  }
}

async function entry() {
  if (command === "conversation-mcp") {
    const { runMcpProxy } = await import("./mcp/mcp-proxy");
    await runMcpProxy("conversation");
    return;
  }
  if (command === "pre-tool-hook") {
    const { runPreToolHookCli } = await import("./conversation/pre-tool-hook");
    await runPreToolHookCli(args[1]);
    return;
  }
  if (command === "conversation" || command === "social" || command === "runtime-logs") {
    const { hubCoreTools, HUB_SEARCH, HUB_DESCRIBE, HUB_CALL } =
      await import("./conversation/tool-management");
    // Agents without MCP support reach MCP servers through this command.
    const reachesMcp = command === "conversation" && !!process.env.BYCODA_CONVERSATION_TOKEN;
    if (!args[1] || args[1] === "--help") {
      const { bywireTool } = await import("./mcp/http/bywire");
      console.log(
        JSON.stringify({
          usage: `bycoda Host ${command} <search|describe|call${reachesMcp ? `|${BYWIRE}` : ""}> --input -`,
          tools: [...hubCoreTools(), ...(reachesMcp ? [bywireTool] : [])],
        }),
      );
      return;
    }
    try {
      if (args.includes("--input") && option("input", "-") !== "-")
        throw new Error("Hub CLI accepts JSON on stdin only.");
      const name =
        args[1] === "search"
          ? HUB_SEARCH
          : args[1] === "describe"
            ? HUB_DESCRIBE
            : args[1] === "call"
              ? HUB_CALL
              : args[1] === BYWIRE && reachesMcp
                ? BYWIRE
                : undefined;
      if (!name)
        throw new Error(
          `Unknown Hub command. Use search, describe${reachesMcp ? `, call or ${BYWIRE}` : " or call"}.`,
        );
      const raw = await readStdinText(
        command === "conversation" ? 8 * 1024 * 1024 : 1024 * 1024,
        "Hub input too large.",
      );
      const { Readable, Writable } = await import("node:stream");
      const { runMcpProxy } = await import("./mcp/mcp-proxy");
      const input = Readable.from([
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: JSON.parse(raw || "{}") },
        }) + "\n",
      ]);
      let reply = "";
      const output = new Writable({
        write(chunk, _, done) {
          reply += chunk.toString();
          done();
        },
      });
      if (
        command === "conversation" &&
        !process.env.BYCODA_CONVERSATION_TOKEN &&
        process.env.BYCODA_APP_TOKEN &&
        process.env.BYCODA_APP_ENDPOINT
      ) {
        const { runConversationMcp } = await import("./conversation/conversation-tools");
        await runConversationMcp(input, output);
      } else await runMcpProxy(command, input, output);
      const parsed = JSON.parse(reply);
      const result = parsed.result;
      if (parsed.error || result?.isError)
        throw new Error(parsed.error?.message ?? result?.content?.[0]?.text ?? "Hub tool failed.");
      console.log(
        JSON.stringify({
          ok: true,
          result:
            result?.structuredContent ??
            (result.content[0]?.type === "text" ? JSON.parse(result.content[0].text) : {}),
          ...(result.content.some((part: { type: string }) => part.type !== "text")
            ? { content: result.content.filter((part: { type: string }) => part.type !== "text") }
            : {}),
        }),
      );
    } catch (error) {
      console.log(
        JSON.stringify({
          ok: false,
          error: error instanceof Error ? error.message : "Hub tool failed.",
        }),
      );
      process.exitCode = 1;
    }
    return;
  }
  if (command === "runtime-logs-mcp") {
    const { runMcpProxy } = await import("./mcp/mcp-proxy");
    await runMcpProxy("runtime-logs");
    return;
  }
  if (command === "session") {
    const { runSessionCommand } = await import("./session-cli/command");
    process.exitCode = await runSessionCommand({
      args: args.slice(1),
      directory,
      cwd: process.cwd(),
      readStdin: readStdinText,
      stdout: (line) => process.stdout.write(`${line}\n`),
      stderr: (line) => process.stderr.write(`${line}\n`),
    });
    return;
  }
  if (command === "social-mcp") {
    const { runMcpProxy } = await import("./mcp/mcp-proxy");
    await runMcpProxy("social");
    return;
  }
  if (command === "ext-mcp") {
    const name = args[1];
    if (!name) throw new Error("External MCP server name required.");
    const { runExternalMcpProxy } = await import("./mcp/mcp-proxy");
    await runExternalMcpProxy(name);
    return;
  }
  await main();
}
entry().catch((error) => {
  // `serve` routes console.* into the diagnostic log; the exit reason must still reach the caller.
  const reason = `${error instanceof Error ? error.message : String(error)}\n`;
  process.exitCode = 1;
  // A Host that failed to start must exit even when a handle outlived its cleanup: the
  // service supervisor restarts only an exited process, and a lingering one holds the
  // database open without ever serving.
  if (command === "serve") process.stderr.write(reason, () => process.exit(1));
  else process.stderr.write(reason);
});
