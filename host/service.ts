import { execFileAsync as exec } from "../src/shared/lib/processExecution.node";
import { spawn } from "node:child_process";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import {
  runPowerShell,
  WINDOWS_SERVICE_INSTALL_TIMEOUT_MS,
  windowsCoreModulesImport,
  windowsScheduledTasksImport,
  windowsUninstallPreflightScript,
  windowsTaskScript,
  windowsTaskStopScript,
  windowsUninstallScript,
} from "./windows";
import { elapsedSince, monotonicNow } from "../src/shared/lib/time/timestamps";
import { preparePosixNode } from "./node-engine";
import {
  HOST_START_WAIT_ATTEMPTS,
  HOST_START_WAIT_POLL_MS,
  verifyHostStopped,
} from "./lifecycle-state";
import { probeHostOwner } from "./owner";
import windowsRegistration from "./service/registration.ps1?raw";

const LABEL = "com.bycoda.host";

export async function serviceRegistered(): Promise<boolean> {
  if (process.platform === "win32") {
    const result = await runPowerShell(windowsRegistration);
    if (result.trim() === "registered") return true;
    if (result.trim() === "absent") return false;
    throw new Error("Unknown Windows Host service registration");
  }
  if (process.platform === "darwin") {
    const domain = `gui/${process.getuid!()}`;
    try {
      await exec("launchctl", ["print", `${domain}/${LABEL}`], { timeout: 15_000 });
      return true;
    } catch (error) {
      if (!missingLaunchAgent(error)) throw error;
    }
    return readFile(join(homedir(), "Library/LaunchAgents", `${LABEL}.plist`)).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
  }
  const { stdout } = await exec(
    "systemctl",
    ["--user", "show", "bycoda-host.service", "--property=LoadState", "--value"],
    { env: systemdEnvironment(userInfo().uid), timeout: 15_000 },
  );
  if (stdout.trim() === "loaded") return true;
  if (stdout.trim() === "not-found") return false;
  throw new Error("Unknown systemd Host service registration");
}
type ServiceOptions = {
  directory: string;
  port: number;
  executable: string;
  entry: string;
};

export async function connectionInfo(
  directory: string,
  expectedRuntime?: string,
): Promise<{ port: number; pid: number }> {
  const state = JSON.parse(await readFile(join(directory, "running.json"), "utf8"));
  if (
    !Number.isInteger(state.port) ||
    state.port < 1 ||
    state.port > 65535 ||
    typeof state.secret !== "string" ||
    !/^[\w-]{43}$/.test(state.secret)
  ) {
    throw new Error("Invalid host state");
  }
  const response = await fetch(`http://127.0.0.1:${state.port}/lifecycle`, {
    method: "POST",
    headers: { Authorization: `Bearer ${state.secret}` },
    body: JSON.stringify({ action: "status" }),
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw new Error("Host is not ready");
  if (expectedRuntime) {
    const status = (await response.json()) as {
      pid?: number;
      runtime?: string;
    };
    if (status.pid !== state.pid || status.runtime !== expectedRuntime) {
      throw new Error("The installed host runtime is not the one serving requests");
    }
  }
  return { port: state.port, pid: state.pid };
}

const xml = (value: string) =>
  value.replace(
    /[<>&"']/g,
    (char) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
        "'": "&apos;",
      })[char]!,
  );

/**
 * Rotates an oversized LaunchAgent host.log (> 10 MiB) when macos-launch.sh is absent and reopens
 * inherited stdout/stderr onto the fresh file before exec'ing Node.
 */
export const MACOS_DIRECT_LOG_ROTATE =
  'log="$1"; shift; if [ -f "$log" ] && [ ! -L "$log" ]; then size=$(stat -f%z "$log" 2>/dev/null || stat -c%s "$log" 2>/dev/null || wc -c < "$log" 2>/dev/null | tr -d "[:space:]"); case "$size" in ""|*[!0-9]*) ;; *) if [ "$size" -gt 10485760 ] && mv -f "$log" "$log.old" 2>/dev/null; then umask 077; exec >>"$log" 2>&1; fi ;; esac; fi; exec "$@"';

/** `launcher` is the package's macos-launch.sh, which gives the Host the app's privacy access.
 * Without `ProcessType` launchd throttles the CPU and disk of the Host and every agent it runs. */
export function launchAgent(options: ServiceOptions, path: string, launcher?: string): string {
  const hostLog = join(options.directory, "host.log");
  const args = launcher
    ? [
        "/bin/sh",
        launcher,
        options.executable,
        options.entry,
        "serve",
        "--data-dir",
        options.directory,
        "--port",
        String(options.port),
      ]
    : [
        "/bin/sh",
        "-c",
        MACOS_DIRECT_LOG_ROTATE,
        "bycoda-host-launch",
        hostLog,
        options.executable,
        options.entry,
        "serve",
        "--data-dir",
        options.directory,
        "--port",
        String(options.port),
      ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>AssociatedBundleIdentifiers</key><string>com.bycoda.desktop</string>
<key>ProgramArguments</key><array>${args.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>10</integer>
<key>ProcessType</key><string>Interactive</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(path)}</string></dict>
<key>StandardOutPath</key><string>${xml(hostLog)}</string>
<key>StandardErrorPath</key><string>${xml(hostLog)}</string>
</dict></plist>\n`;
}

// systemd expands % specifiers in both settings; $ variables only in ExecStart.
const unitQuote = (value: string) =>
  `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("\n", "\\n")}"`;
export function systemdUnit(options: ServiceOptions, path: string): string {
  return `[Unit]
Description=Bycoda Host
After=network.target

[Service]
ExecStart=${[options.executable, options.entry, "serve", "--data-dir", options.directory, "--port", String(options.port)].map((value) => unitQuote(value.replaceAll("$", () => "$$"))).join(" ")}
Environment=${unitQuote(`PATH=${path}`)}
Restart=on-failure
RestartSec=5
UMask=0077
KillMode=control-group
TimeoutStopSec=20

[Install]
WantedBy=default.target
`;
}

// SSH sessions may lack the user bus variables systemctl --user needs.
const systemdEnvironment = (uid: number): NodeJS.ProcessEnv => {
  const runtime = process.env.XDG_RUNTIME_DIR ?? `/run/user/${uid}`;
  return {
    ...process.env,
    XDG_RUNTIME_DIR: runtime,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? `unix:path=${runtime}/bus`,
  };
};

type Run = (command: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<unknown>;

/** Only a confirmed exited PID can bypass an unavailable shutdown endpoint. */
export async function stopWindowsHostForUninstall(
  pid: number,
  stop: () => Promise<void>,
  probe: (pid: number) => unknown = (id) => process.kill(id, 0),
): Promise<boolean> {
  try {
    await stop();
    return true;
  } catch (cause) {
    try {
      probe(pid);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    }
    throw cause;
  }
}

/**
 * On macOS/Linux an upgrade's idle stop can already have closed the Host's HTTP listener
 * while the old process is still draining (leaving `running.json` on disk). When an
 * unconditional uninstall sees an unreachable lifecycle endpoint, fall through to waiting
 * for the PID/state release instead of aborting the upgrade immediately. `--if-idle` keeps
 * failing closed because an unreachable Host cannot confirm it is idle.
 */
export async function stopPosixHostForUninstall(
  stop: () => Promise<void>,
  options: { ifIdle: boolean; isUnreachable: (error: unknown) => boolean },
): Promise<boolean> {
  try {
    await stop();
    return true;
  } catch (error) {
    if (!options.ifIdle && options.isUnreachable(error)) return false;
    throw error;
  }
}

const commandOutput = (result: unknown): string =>
  typeof result === "object" && result !== null && "stdout" in result ? String(result.stdout) : "";

// Only launchd's explicit missing-job response proves absence. Missing domains,
// permissions, transport errors and timeouts must remain actionable failures.
const missingLaunchAgent = (error: unknown): boolean => {
  const details = error as { message?: string; stderr?: string } | undefined;
  return /Could not find service ["']com\.bycoda\.host["'] in domain/.test(
    `${details?.message ?? ""}\n${details?.stderr ?? ""}`,
  );
};

// bootout can return before launchd removes the job. Poll only a still-loaded
// job; permission, domain and transport failures must remain visible.
async function waitForLaunchAgentRemoval(target: string, run: Run): Promise<boolean> {
  for (let attempt = 0; attempt < 21; attempt++) {
    try {
      await run("launchctl", ["print", target]);
    } catch (error) {
      if (missingLaunchAgent(error)) return true;
      throw error;
    }
    if (attempt < 20) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/** The callback resolves after graceful work drain, before unloading launchd. */
export async function stopHostWithServicePolicy(
  pid: number,
  stop: () => Promise<void>,
  system: { platform?: NodeJS.Platform; uid?: number; run?: Run } = {},
): Promise<void> {
  if ((system.platform ?? process.platform) !== "darwin") return stop();
  const run: Run =
    system.run ??
    ((command, args) => exec(command, args, { timeout: 30_000, maxBuffer: 128 * 1024 }));
  const target = `gui/${system.uid ?? process.getuid?.() ?? userInfo().uid}/${LABEL}`;
  let job: string;
  try {
    job = commandOutput(await run("launchctl", ["print", target]));
  } catch (error) {
    if (!missingLaunchAgent(error)) throw error;
    return stop();
  }
  // A manually started host must not disable another host's registered job.
  // The job is the Host itself, or the desktop app's launcher as its parent.
  const jobPid = Number(job.match(/^\s*pid = (\d+)\s*$/m)?.[1]);
  if (jobPid !== pid) {
    const parent = await run("ps", ["-o", "ppid=", "-p", String(pid)]).then(
      (result) => Number(commandOutput(result).trim()),
      () => undefined,
    );
    if (!jobPid || parent !== jobPid) return stop();
  }
  await run("launchctl", ["disable", target]);
  try {
    await stop();
  } catch (cause) {
    // If graceful shutdown was rejected, retain the job's crash recovery.
    await run("launchctl", ["enable", target]);
    throw cause;
  }
  // Disable alone does not unload an already registered KeepAlive job. The host
  // has drained its work now, so bootout cannot interrupt active turns.
  let bootoutError: unknown;
  try {
    await run("launchctl", ["bootout", target]);
  } catch (error) {
    bootoutError = error;
  }
  if (await waitForLaunchAgentRemoval(target, run)) return;
  throw bootoutError ?? new Error("launchd still has the stopped host registered; retry stop");
}

/**
 * Removes the login service or scheduled task so the host no longer starts
 * automatically, stopping it where the service manager owns the process.
 * Never deletes the data directory: sessions, logs and device credentials stay
 * until the user removes them explicitly. Returns follow-up notes.
 */
export async function uninstallService(
  system: {
    platform?: NodeJS.Platform;
    home?: string;
    uid?: number;
    run?: Run;
    powershell?: (script: string) => Promise<unknown>;
    preflightStoppedTask?: boolean;
  } = {},
): Promise<string[]> {
  const platform = system.platform ?? process.platform;
  const home = system.home ?? homedir();
  const run: Run =
    system.run ??
    ((command, args, env = process.env) =>
      exec(command, args, { env, timeout: 30_000, maxBuffer: 128 * 1024 }));
  if (platform === "darwin") {
    const target = `gui/${system.uid ?? process.getuid?.() ?? userInfo().uid}/${LABEL}`;
    try {
      let bootoutError: unknown;
      try {
        await run("launchctl", ["bootout", target]);
      } catch (error) {
        bootoutError = error;
      }
      if (await waitForLaunchAgentRemoval(target, run)) {
        // A failed bootout is safe only once launchd confirms this job is absent.
        await rm(join(home, "Library/LaunchAgents", `${LABEL}.plist`), {
          force: true,
        });
        return [];
      }
      throw bootoutError ?? new Error("launchd still has the host registered");
    } catch (cause) {
      throw new Error(
        "Could not verify LaunchAgent removal; its definition was preserved. Check launchctl and retry service uninstall.",
        { cause },
      );
    }
  }
  if (platform === "linux") {
    const user = userInfo();
    const env = systemdEnvironment(system.uid ?? user.uid);
    const file = join(home, ".config/systemd/user/bycoda-host.service");
    const definition = await readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    const inspect = async () => {
      const output = commandOutput(
        await run(
          "systemctl",
          [
            "--user",
            "show",
            "bycoda-host.service",
            "--property=LoadState",
            "--property=ActiveState",
            "--property=UnitFileState",
          ],
          env,
        ),
      );
      const values = Object.fromEntries(
        output
          .trim()
          .split(/\r?\n/)
          .map((line) => line.split("=")),
      );
      if (values.ActiveState !== "inactive" && values.ActiveState !== "failed")
        throw new Error("systemd did not confirm the host is stopped");
      if (values.LoadState !== "not-found" && values.UnitFileState !== "disabled")
        throw new Error("systemd did not confirm the host is disabled");
      return values;
    };
    let removed = false;
    try {
      try {
        await run("systemctl", ["--user", "disable", "--now", "bycoda-host.service"], env);
      } catch (error) {
        // An already-absent unit is harmless only when the manager confirms it.
        if ((await inspect()).LoadState !== "not-found") throw error;
      }
      await inspect();
      await rm(file, { force: true });
      removed = true;
      await run("systemctl", ["--user", "daemon-reload"], env);
      if ((await inspect()).LoadState !== "not-found")
        throw new Error("systemd still has the host registered");
    } catch (cause) {
      if (removed && definition !== undefined) {
        await writeFile(file, definition, { mode: 0o600 });
      }
      throw new Error(
        "Could not verify systemd service removal; its definition was preserved. Check the user bus and systemctl, then retry service uninstall.",
        { cause },
      );
    }
    return [
      `Lingering is still enabled for ${user.username}; other user services may rely on it. To turn it off: loginctl disable-linger ${user.username}`,
    ];
  }
  if (platform === "win32") {
    const preflight = system.preflightStoppedTask ? windowsUninstallPreflightScript() : "";
    const script = `${windowsCoreModulesImport}\n${windowsScheduledTasksImport}\n${preflight}\n${windowsUninstallScript()}`;
    await (system.powershell ?? runPowerShell)(script);
    return [];
  }
  throw new Error("bycoda Host supports Windows, Linux and macOS");
}

/**
 * Whether a command exits successfully, with its output discarded. Use it for
 * probes whose listing may be large; a long listing is not a failure.
 */
export function commandSucceeds(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env,
      stdio: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), 15_000);
    child.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

export { HOST_START_WAIT_ATTEMPTS, HOST_START_WAIT_POLL_MS };

/** `service install --replace` ends with this when the old Host could not be stopped. */
export const HOST_NOT_STOPPED_EXIT = 3;

type ServiceReplacement = {
  /** Check access to the task first; the caller had no live Host to check it for. */
  preflight: boolean;
  /** How long stopping the old Host took, for the timing report. */
  stopMs: number;
  /** Called once the old process tree is gone. */
  released: () => void;
};

export async function installService({
  replace,
  ...options
}: ServiceOptions & { replace?: ServiceReplacement }): Promise<{ port: number; pid: number }> {
  if (replace) {
    // The caller stopped the Host. Clear a forced exit's record, which would read as an owner
    // of unknown state; the script below ends whatever the old launcher still holds.
    replace.released();
  } else {
    // Never replace a running host: connecting must not interrupt agent turns.
    try {
      return await connectionInfo(options.directory);
    } catch {
      /* install/start */
    }
    // A booting Host owns the lease before it can answer connection-info.
    if ((await probeHostOwner(options.directory)) === "active")
      return waitForServiceConnection(options, { installed: false });
    await verifyHostStopped(options.directory);
  }
  const serviceSwitchStarted = monotonicNow();
  const path = posixHostPath();
  const run = async (command: string, args: string[], env = process.env) =>
    exec(command, args, { env, timeout: 15_000, maxBuffer: 128 * 1024 });
  if (process.platform === "darwin") {
    const domain = `gui/${process.getuid!()}`;
    // The domain listing names every job of the login session and grows well
    // past a small exec buffer, so only its exit status says whether it exists.
    if (!(await commandSucceeds("launchctl", ["print", domain]))) {
      throw new Error(
        "Sign in at the Mac's desktop once, then reconnect. bycoda Host runs as a login service; keep the Mac signed in and awake.",
      );
    }
    const folder = join(homedir(), "Library/LaunchAgents");
    const file = join(folder, `${LABEL}.plist`);
    await mkdir(folder, { recursive: true });
    let loaded = false;
    try {
      await run("launchctl", ["print", `${domain}/${LABEL}`]);
      loaded = true;
    } catch {
      /* first install */
    }
    if (loaded) {
      // A loaded service already has an owner and executable. Start it without
      // rewriting its configuration or sending a kill/restart command.
      await run("launchctl", ["enable", `${domain}/${LABEL}`]);
      await run("launchctl", ["kickstart", `${domain}/${LABEL}`]);
    } else {
      const executable = await preparePosixNode(options.executable, options.directory);
      const script = join(dirname(options.entry), "macos-launch.sh");
      const launcher = await access(script).then(
        () => script,
        () => undefined,
      );
      await writeFile(file, launchAgent({ ...options, executable }, path, launcher), {
        mode: 0o600,
      });
      await run("launchctl", ["enable", `${domain}/${LABEL}`]);
      await run("launchctl", ["bootstrap", domain, file]);
    }
  } else if (process.platform === "linux") {
    const user = userInfo();
    const env = systemdEnvironment(user.uid);
    try {
      await run("loginctl", ["enable-linger", user.username, "--no-ask-password"], env);
      const linger = await run(
        "loginctl",
        ["show-user", user.username, "--property=Linger", "--value"],
        env,
      );
      if (linger.stdout.trim() !== "yes") throw new Error("linger disabled");
    } catch {
      throw new Error(
        `This host needs systemd user services and lingering to keep sessions running after SSH disconnects. An administrator can enable it with: sudo loginctl enable-linger ${user.username}`,
      );
    }
    const folder = join(homedir(), ".config/systemd/user");
    await mkdir(folder, { recursive: true });
    const file = join(folder, "bycoda-host.service");
    try {
      await readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const executable = await preparePosixNode(options.executable, options.directory);
      await writeFile(file, systemdUnit({ ...options, executable }, path), {
        mode: 0o600,
      });
    }
    await run("systemctl", ["--user", "daemon-reload"], env);
    await run("systemctl", ["--user", "enable", "--now", "bycoda-host.service"], env);
  } else if (process.platform === "win32") {
    const stopOld = replace
      ? `${replace.preflight ? windowsUninstallPreflightScript() : ""}\n${windowsTaskStopScript()}\n`
      : "";
    await runPowerShell(
      `${windowsCoreModulesImport}\n${windowsScheduledTasksImport}\n${stopOld}${windowsTaskScript(options, process.env.PATH ?? "")}`,
      { timeoutMs: WINDOWS_SERVICE_INSTALL_TIMEOUT_MS },
    );
  } else {
    throw new Error("bycoda Host supports Windows, Linux and macOS");
  }
  const serviceSwitchMs = Math.round(elapsedSince(serviceSwitchStarted));
  const listenStarted = monotonicNow();
  const connection = await waitForServiceConnection(options, { installed: true });
  const listenMs = Math.round(elapsedSince(listenStarted));
  if (process.env.BYCODA_HOST_REPORT_TIMING === "1") {
    process.stderr.write(
      `BYCODA_SERVICE_TIMING ${JSON.stringify({ ...(replace ? { stopMs: replace.stopMs } : {}), serviceSwitchMs, listenMs })}\n`,
    );
  }
  return connection;
}

export function posixHostPath(): string {
  return [
    ...new Set([
      process.env.PATH ?? "",
      join(homedir(), ".local/bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
    ]),
  ].join(":");
}

export function serviceStartTimeoutMessage(
  directory: string,
  options: { platform?: NodeJS.Platform; installed?: boolean } = {},
): string {
  const platform = options.platform ?? process.platform;
  const installed = options.installed ?? true;
  if (platform === "win32") {
    return installed
      ? `The host task did not start. Sign in to the Windows desktop as the SSH user and keep that account signed in (locking is fine), then reconnect. Check Task Scheduler and ${join(directory, "host.log")}.`
      : `The host did not become ready in time. Check Task Scheduler and ${join(directory, "host.log")}.`;
  }
  if (platform === "linux") {
    const structuredLog = join(directory, "logs", "host.log");
    return installed
      ? `The host service was installed but did not start. Check journalctl --user -u bycoda-host.service and ${structuredLog} if present.`
      : `The host did not become ready in time. Check journalctl --user -u bycoda-host.service and ${structuredLog} if present.`;
  }
  return installed
    ? `The host service was installed but did not start. Check ${join(directory, "host.log")}.`
    : `The host did not become ready in time. Check ${join(directory, "host.log")}.`;
}

export async function waitForServiceConnection(
  options: ServiceOptions,
  waitOptions: {
    installed?: boolean;
    platform?: NodeJS.Platform;
    attempts?: number;
    pollMs?: number;
    probe?: (directory: string) => Promise<{ port: number; pid: number }>;
  } = {},
) {
  const attempts = waitOptions.attempts ?? HOST_START_WAIT_ATTEMPTS;
  const pollMs = waitOptions.pollMs ?? HOST_START_WAIT_POLL_MS;
  const probe = waitOptions.probe ?? ((directory) => connectionInfo(directory));
  // A large Host database and the native buffer git store make a cold start slow: the
  // owner's host took about 90 s to listen (2026-11-09), and a 45 s wait made the local
  // installer roll back a host that was about to listen, leaving its launcher half switched.
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await probe(options.directory);
    } catch {
      /* starting */
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  throw new Error(
    serviceStartTimeoutMessage(options.directory, {
      platform: waitOptions.platform,
      installed: waitOptions.installed,
    }),
  );
}
