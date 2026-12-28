import { join } from "node:path";
import { execFileAsync } from "../src/shared/lib/processExecution.node";
import aclScript from "./windows-acl.ps1?raw";
import taskAccessScript from "./windows-task-access.ps1?raw";
export { windowsTaskScript, windowsNodeSetupScript } from "./service/windows-task";
export type { WindowsServiceOptions } from "./service/windows-task";

export const psQuote = (value: string) => `'${value.replaceAll("'", "''")}'`;
export const powershellArgs = (script: string) => [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-EncodedCommand",
  Buffer.from(script, "utf16le").toString("base64"),
];
export const powershell = () =>
  join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );

// Node may inherit PowerShell 7's module paths. Windows PowerShell 5.1 must
// build its own paths at startup so it can load its compatible system modules.
export const powershellEnvironment = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  // Cast: Expo's global types (mobile typecheck) make NODE_ENV required on ProcessEnv.
  Object.fromEntries(
    Object.entries(env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH"),
  ) as NodeJS.ProcessEnv;

/** Windows PowerShell writes progress records to a redirected stderr as
 * CLIXML. A message that starts with that marker also makes a parent
 * PowerShell, such as the scheduled task's runner, try to parse it as XML. */
export function powershellErrorText(stderr: string): string {
  return stderr
    .replace(/#< CLIXML\r?\n?/g, "")
    .replace(/<Objs [\s\S]*?<\/Objs>/g, "")
    .trim();
}

/** PowerShell ended without writing an error: it missed its deadline or never started. */
export class PowerShellExitError extends Error {}

export async function runPowerShell(
  script: string,
  options: { timeoutMs?: number } = {},
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  // Send script contents through stdin, avoiding Windows' command-line limit
  // when the user's PATH or profile directory is long.
  try {
    const { stdout } = await execFileAsync(
      powershell(),
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference = 'Stop'; [Console]::InputEncoding = [Text.UTF8Encoding]::new($false); [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); try { & ([ScriptBlock]::Create([Console]::In.ReadToEnd())) } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
      ],
      {
        env: powershellEnvironment(),
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 128 * 1024,
        input: script,
      },
    );
    return stdout;
  } catch (caught) {
    const error = caught as {
      killed?: boolean;
      code?: unknown;
      signal?: unknown;
      stderr?: unknown;
    };
    const text = powershellErrorText(typeof error?.stderr === "string" ? error.stderr : "");
    // Without error text, execFile's message is only the whole command line; name the
    // outcome instead, so a log says whether the deadline or the process start failed.
    if (text) throw new Error(text);
    throw new PowerShellExitError(
      error?.killed
        ? `PowerShell did not finish within ${Math.round(timeoutMs / 1000)} s.`
        : `PowerShell exited without an error message (code ${String(error?.code ?? "none")}${error?.signal ? `, signal ${String(error.signal)}` : ""}).`,
    );
  }
}

/** Windows PowerShell 5.1 autoloads even its own Management/Utility/Security
 * modules by first analysing every module on PSModulePath. That analysis is
 * cached only under the LocalApplicationData known folder; when it is cold or
 * unresolvable (an isolated or fresh profile), each launch rescans all installed
 * modules, which takes tens of seconds on machines with large module sets.
 * Importing the in-box modules by their $PSHOME path skips that discovery. */
export const windowsCoreModulesImport =
  'Import-Module -Name "$PSHOME\\Modules\\Microsoft.PowerShell.Management", "$PSHOME\\Modules\\Microsoft.PowerShell.Utility", "$PSHOME\\Modules\\Microsoft.PowerShell.Security"';
/** The scheduled-task cmdlets come from their own in-box module, imported by path for the same
 * reason; falling back to autoloading keeps a system without it working. */
export const windowsScheduledTasksImport =
  'Import-Module -Name "$PSHOME\\Modules\\ScheduledTasks" -ErrorAction SilentlyContinue';
/** Installing the service runs more cmdlets and file hashing than the ACL step; give a cold
 * module cache the same longer deadline the ACL retry uses. */
export const WINDOWS_SERVICE_INSTALL_TIMEOUT_MS = 120_000;

/**
 * Every Host start runs this before serving. Right after a Windows restart, PowerShell can miss
 * its 30 s deadline or fail to start without a message; the Host then exited with code 1 and
 * the launcher restarted it (three such starts since 2026-11-26, each after a reboot or
 * sign-in). One later attempt with a longer deadline succeeds; a real PowerShell error is
 * never retried.
 */
export async function protectWindowsDirectory(
  directory: string,
  run: typeof runPowerShell = runPowerShell,
  retryDelayMs = 2_000,
): Promise<void> {
  const script = `${windowsCoreModulesImport}\n${aclScript}\nProtect-BycodaDirectory ${psQuote(directory)}`;
  try {
    await run(script);
  } catch (error) {
    if (!(error instanceof PowerShellExitError)) throw error;
    console.warn(`Protecting the Host directory failed once; retrying: ${error.message}`);
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    await run(script, { timeoutMs: 120_000 });
  }
}

export function windowsUninstallPreflightScript(): string {
  return `${taskAccessScript}\nAssert-BycodaTaskRemovalAccess ("Bycoda Host-" + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)`;
}

export async function preflightWindowsHostUninstall(): Promise<void> {
  await runPowerShell(windowsUninstallPreflightScript());
}

/** Ends this user's Host task and its launcher tree, then runs `afterStop` on `$task`. */
function taskReleaseScript(afterStop: string): string {
  return `
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$name = "Bycoda Host-$sid"
$task = Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue
if ($null -ne $task) {
  $taskSid = [string] $task.Principal.UserId
  if ($taskSid -notmatch '^S-1-') {
    $taskSid = ([Security.Principal.NTAccount]::new($taskSid)).Translate([Security.Principal.SecurityIdentifier]).Value
  }
  if ($taskSid -ne $sid) { throw 'The existing Bycoda task belongs to a different user.' }
  foreach ($action in $task.Actions) {
    # Match the exact registered executable AND literal arguments, never a name.
    $owners = @(Get-CimInstance Win32_Process | Where-Object {
      $_.ExecutablePath -eq $action.Execute -and $action.Arguments -and $_.CommandLine -and
      $_.CommandLine.EndsWith($action.Arguments, [StringComparison]::Ordinal)
    })
    foreach ($owner in $owners) {
      & "$env:SystemRoot\\System32\\taskkill.exe" /PID $owner.ProcessId /T /F | Out-Null
      if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $owner.ProcessId -ErrorAction SilentlyContinue)) {
        throw 'The old host service process tree did not stop.'
      }
    }
  }
  Stop-ScheduledTask -TaskName $name -ErrorAction Stop
${afterStop}
}
`;
}

/** Called after graceful host shutdown. Release the entire owned launcher tree,
 * including legacy hosts that finished cleanup but retained native handles. */
export function windowsUninstallScript(): string {
  return taskReleaseScript("  Unregister-ScheduledTask -TaskName $name -Confirm:$false");
}

/**
 * The same release for an upgrade, but the task stays registered for `windowsTaskScript`, which
 * refuses a task that still runs. The scheduler reports a finished task a moment later.
 */
export function windowsTaskStopScript(): string {
  return taskReleaseScript(`  for ($attempt = 0; $attempt -lt 60; $attempt++) {
    $state = (Get-ScheduledTask -TaskName $name -ErrorAction Stop).State
    if ($state -notin @('Running', 'Queued')) { break }
    if ($attempt -eq 59) { throw 'The old host task did not stop.' }
    Start-Sleep -Milliseconds 250
  }
  if ($state -eq 'Disabled') { Enable-ScheduledTask -TaskName $name -ErrorAction Stop | Out-Null }`);
}
