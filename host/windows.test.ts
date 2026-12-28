import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { providerLaunch } from "./process";
import {
  powershellArgs,
  powershellErrorText,
  psQuote,
  PowerShellExitError,
  protectWindowsDirectory,
  runPowerShell,
  windowsTaskScript,
  windowsNodeSetupScript,
  windowsTaskStopScript,
  windowsUninstallScript,
  windowsUninstallPreflightScript,
} from "./windows";

const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temporary = () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-win-test-"));
  directories.push(dir);
  return dir;
};
const prepareLauncher = (entry: string) => {
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(join(dirname(entry), "bycoda-host-launcher.exe"), "packaged launcher");
};
const ownerDescriptor =
  "'O:' + $sid + 'G:' + $sid + 'D:(A;;FA;;;' + $sid + ')(A;;FA;;;BA)(A;;FA;;;SY)'";
// An elevated install leaves a task owned by Administrators and read-only for the
// user. The Administrators grants are left out so the descriptor refuses delete even
// when the test itself runs in an elevated token (as on CI runners).
const elevatedDescriptor = "'O:BAG:' + $sid + 'D:(A;;FR;;;' + $sid + ')'";
/** Stand in for the Task Scheduler COM API so tests never touch a real task. Requires $sid. */
const fakeScheduler = (descriptor: string) => `
$script:sddl = ${descriptor}
$script:descriptorSets = 0
$script:denyDescriptor = $false
$script:comTask = [PSCustomObject]@{ Definition = [PSCustomObject]@{ Principal = [PSCustomObject]@{ UserId = $sid } } }
$script:comTask | Add-Member -MemberType ScriptMethod -Name GetSecurityDescriptor -Value { param($flags) $script:sddl }
$script:comTask | Add-Member -MemberType ScriptMethod -Name SetSecurityDescriptor -Value {
  param($descriptor, $flags)
  if ($script:denyDescriptor) { throw 'Access is denied.' }
  $script:descriptorSets++
  $script:sddl = $descriptor
}
$script:comFolder = [PSCustomObject]@{}
$script:comFolder | Add-Member -MemberType ScriptMethod -Name GetTask -Value { param($taskName) $script:comTask }
$script:comScheduler = [PSCustomObject]@{}
$script:comScheduler | Add-Member -MemberType ScriptMethod -Name Connect -Value {}
$script:comScheduler | Add-Member -MemberType ScriptMethod -Name GetFolder -Value { param($path) $script:comFolder }
function New-Object { param($ComObject) if ($ComObject -ne 'Schedule.Service') { throw "Unexpected COM object $ComObject" }; $script:comScheduler }
function Get-ScheduledTaskInfo { param($TaskName, $ErrorAction) $null }
`;

it.skipIf(process.platform !== "win32")(
  "checks effective task deletion rights without changing permissions or stopping the host",
  async () => {
    // Exercise the actual Windows access check, including denied rights, rather
    // than assuming that membership in Administrators grants an unelevated token access.
    const script = windowsUninstallPreflightScript();
    const definitions = script.slice(0, script.lastIndexOf("\nAssert-BycodaTaskRemovalAccess"));
    const result = JSON.parse(
      await runPowerShell(`
${definitions}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$descriptor = 'O:' + $sid + 'G:' + $sid + 'D:'
Assert-BycodaTaskRemovalAccess ('Bycoda Missing Test-' + [Guid]::NewGuid().ToString('N'))
@{
  readOnly = [BycodaTaskAccess]::CanDelete($descriptor + '(A;;FR;;;' + $sid + ')')
  full = [BycodaTaskAccess]::CanDelete($descriptor + '(A;;FA;;;' + $sid + ')')
  denied = [BycodaTaskAccess]::CanDelete($descriptor + '(D;;SD;;;' + $sid + ')(A;;FA;;;' + $sid + ')')
} | ConvertTo-Json -Compress
`),
    );
    expect(result).toEqual({ readOnly: false, full: true, denied: false });
    // An Administrators-owned task is refused with the exact elevated repair command.
    const refusal = JSON.parse(
      await runPowerShell(`
${definitions}
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
${fakeScheduler(elevatedDescriptor)}
$message = ''
try { Assert-BycodaTaskRemovalAccess "Bycoda Host-$sid" } catch { $message = $_.Exception.Message }
@{ sid = $sid; message = $message; sets = $script:descriptorSets } | ConvertTo-Json -Compress
`),
    );
    const sid = refusal.sid as string;
    expect(refusal.sets).toBe(0);
    expect(refusal.message).toContain("cannot remove the bycoda Host scheduled task");
    expect(refusal.message).toContain("elevated");
    expect(refusal.message).toContain(
      `$s.GetFolder('\\').GetTask('Bycoda Host-${sid}').SetSecurityDescriptor('O:${sid}G:${sid}D:(A;;FA;;;${sid})(A;;FA;;;BA)(A;;FA;;;SY)', 0)`,
    );
  },
);

it.skipIf(process.platform !== "win32")(
  "reuses the firewall executable across releases, replaces Node atomically and restores older engines",
  async () => {
    const directory = temporary();
    const first = join(directory, "first-node.exe");
    const second = join(directory, "second-node.exe");
    const stable = join(directory, "engine", "node.exe");
    writeFileSync(first, "engine one");
    writeFileSync(second, "engine two");
    await runPowerShell(windowsNodeSetupScript(first, directory));
    // Identical Node bytes must be reusable even while a process locks the file.
    const result = await runPowerShell(`
$lock = [IO.File]::Open(${psQuote(stable)}, 'Open', 'Read', 'Read')
try {
  ${windowsNodeSetupScript(first, directory)}
  try {
    ${windowsNodeSetupScript(second, directory)}
    throw 'Unexpected engine replacement'
  } catch {
    if ($_.Exception.Message -eq 'Unexpected engine replacement') { throw }
  }
  [IO.File]::ReadAllText(${psQuote(stable)})
} finally { $lock.Dispose() }
`);
    expect(result.trim()).toBe("engine one");
    await runPowerShell(windowsNodeSetupScript(second, directory));
    expect(readFileSync(stable, "utf8")).toBe("engine two");
    await runPowerShell(windowsNodeSetupScript(first, directory));
    expect(readFileSync(stable, "utf8")).toBe("engine one");
  },
);

it("runs npm provider entry points directly with literal arguments and bundled Node", async () => {
  const directory = temporary();
  const entry = join(directory, "node_modules/@openai/codex/bin/codex.js");
  mkdirSync(join(directory, "node_modules/@openai/codex/bin"), {
    recursive: true,
  });
  writeFileSync(entry, "console.log(JSON.stringify(process.argv.slice(2)))");
  const args = [
    "path with spaces",
    "a&b",
    "a|b",
    "%USERPROFILE%",
    "$(whoami)",
    'a"b',
    "line\nbreak",
  ];
  const launch = await providerLaunch(join(directory, "codex.cmd"), args, "win32");
  expect(launch.command).toBe(process.execPath);
  expect(JSON.parse(execFileSync(launch.command, launch.args, { encoding: "utf8" }))).toEqual(args);
  await expect(providerLaunch(join(directory, "unknown.cmd"), args, "win32")).rejects.toThrow(
    "Unsupported",
  );
});

it("uses an unlimited, unelevated per-user task and preserves literal paths", () => {
  const options = {
    directory: "C:\\Users\\bahadryalcn's $PC\\.bycoda-host",
    executable: "C:\\Runtime\\node.exe",
    entry: "C:\\Runtime\\host.mjs",
    port: 3774,
  };
  const script = windowsTaskScript(options, "C:\\bin;C:\\User's tools");
  expect(script).toContain("-LogonType Interactive -RunLevel Limited");
  expect(script).toContain("-ExecutionTimeLimit ([TimeSpan]::Zero)");
  expect(script).toContain("-MultipleInstances IgnoreNew");
  expect(script).toContain("-Priority 4");
  expect(script).not.toMatch(/Add-Type|EncodedCommand|ScriptBlock|service\.ps1/);
  expect(script).toContain("bycoda-host-launcher.exe");
  expect(script).toContain("service-launcher.json");
  expect(script).toContain("Set-ScheduledTask -TaskName $name @taskUpdate");
  expect(script).not.toMatch(/Stop-ScheduledTask|Unregister-ScheduledTask|S4U|RunLevel Highest/);
  // The descriptor must not depend on whether the registering token was elevated.
  const secured = script.indexOf(
    '.SetSecurityDescriptor("O:${sid}G:${sid}D:(A;;FA;;;${sid})(A;;FA;;;BA)(A;;FA;;;SY)", 0)',
  );
  expect(secured).toBeGreaterThan(script.indexOf("Register-ScheduledTask -TaskName $name"));
  expect(secured).toBeLessThan(script.indexOf("Start-ScheduledTask -TaskName $name"));
  expect(script).toContain("New-Object -ComObject Schedule.Service");
  expect(script).toContain("could not be secured for its owner");
  // #1856: a refused start (no desktop session) fails at once, not after the start wait.
  expect(script.indexOf("'800710E0'")).toBeGreaterThan(
    script.indexOf("Start-ScheduledTask -TaskName $name"),
  );
  expect(script).toContain("Sign in to the Windows desktop as the SSH user");
  expect(windowsUninstallPreflightScript()).toContain(
    "SetSecurityDescriptor('O:${sid}G:${sid}D:(A;;FA;;;${sid})(A;;FA;;;BA)(A;;FA;;;SY)', 0)",
  );
  expect(psQuote("bahadryalcn's $PC")).toBe("'bahadryalcn''s $PC'");
  expect(Buffer.from(powershellArgs("$x = '日本語'").at(-1)!, "base64").toString("utf16le")).toBe(
    "$x = '日本語'",
  );
});

it("keeps only the text of a PowerShell error written as CLIXML", () => {
  const privilege =
    "The process does not possess the 'SeSecurityPrivilege' privilege which is required for this operation.";
  expect(
    powershellErrorText(
      `#< CLIXML\r\n<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04"><Obj S="progress" RefId="0"><TN RefId="0"><T>System.Management.Automation.PSCustomObject</T></TN><MS><PR N="Record"><AV>Preparing modules for first use.</AV></PR></MS></Obj></Objs>${privilege}\r\n`,
    ),
  ).toBe(privilege);
  expect(powershellErrorText("Access denied.\r\n")).toBe("Access denied.");
});

it("retries protecting the Host directory once when PowerShell ends without an error", async () => {
  // After a Windows restart the first start's PowerShell missed its deadline: exit code 1.
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const calls: (number | undefined)[] = [];
  const flaky = (async (_script: string, options?: { timeoutMs?: number }) => {
    calls.push(options?.timeoutMs);
    if (calls.length === 1) throw new PowerShellExitError("PowerShell did not finish within 30 s.");
    return "";
  }) as typeof runPowerShell;
  await protectWindowsDirectory("C:\\data", flaky, 0);
  expect(calls).toEqual([undefined, 120_000]);

  // A PowerShell error (a refused ACL change) is an answer, not a start failure.
  let attempts = 0;
  const refused = (async () => {
    attempts++;
    throw new Error("Access denied.");
  }) as typeof runPowerShell;
  await expect(protectWindowsDirectory("C:\\data", refused, 0)).rejects.toThrow("Access denied.");
  expect(attempts).toBe(1);
});

it.skipIf(process.platform !== "win32")(
  "refuses incomplete packages before writing a runtime or registering a task",
  async () => {
    const directory = temporary();
    const entry = join(directory, "incomplete", "host.mjs");
    const script = windowsTaskScript(
      { directory, entry, executable: process.execPath, port: 3776 },
      "",
    );
    await expect(
      runPowerShell(`
function Get-ScheduledTask { param($TaskName, $ErrorAction) $null }
function Register-ScheduledTask { throw 'Must not register an incomplete package' }
${script}
`),
    ).rejects.toThrow("packaged Windows Host launcher is missing");
    expect(existsSync(join(directory, "engine"))).toBe(false);
    expect(existsSync(join(directory, "service-launcher.json"))).toBe(false);
  },
);

it.skipIf(process.platform !== "win32")(
  "stages literal JSON configuration across successive runtime upgrades",
  async () => {
    const directory = join(temporary(), "bahadryalcn's $PC 日本語 &");
    mkdirSync(directory);
    for (const version of ["0.6.35", "0.6.36"]) {
      const runtime = join(directory, "runtime", version);
      mkdirSync(runtime, { recursive: true });
      const entry = join(runtime, "host.cjs");
      prepareLauncher(entry);
      await runPowerShell(`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$script:task = [PSCustomObject]@{ Principal = [PSCustomObject]@{ UserId = $sid }; State = 'Ready'; Actions = @([PSCustomObject]@{ Execute = 'old'; Arguments = 'old' }) }
function Get-ScheduledTask { param($TaskName, $ErrorAction) $script:task }
function Set-ScheduledTask { param($TaskName, $Action, $ErrorAction) $script:task.Actions = @($Action) }
function Start-ScheduledTask { param($TaskName) }
${fakeScheduler(ownerDescriptor)}
${windowsTaskScript({ directory, entry, executable: process.execPath, port: 3776 }, process.env.PATH ?? "")}
if ($script:descriptorSets -ne 0) { throw 'An owner-secured task must not be rewritten.' }
`);
      const config = JSON.parse(readFileSync(join(directory, "service-launcher.json"), "utf8"));
      expect(config).toEqual({
        directory,
        entry,
        executable: join(directory, "engine", "node.exe"),
        port: 3776,
        path: process.env.PATH ?? "",
      });
      expect(readFileSync(join(directory, "engine", "bycoda-host-launcher.exe"), "utf8")).toBe(
        "packaged launcher",
      );
      expect(existsSync(join(directory, "service.ps1"))).toBe(false);
    }
  },
  90_000,
);

it.skipIf(process.platform !== "win32")(
  "refreshes a stopped task's runner and refuses to replace a running one",
  async () => {
    const directory = temporary();
    const options = {
      directory,
      executable: process.execPath,
      entry: join(directory, "new-host.mjs"),
      port: 3776,
    };
    const runner = join(directory, "service-launcher.json");
    prepareLauncher(options.entry);
    writeFileSync(runner, "old runtime");
    const result = JSON.parse(
      await runPowerShell(`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$script:task = [PSCustomObject]@{ Principal = [PSCustomObject]@{ UserId = $sid }; State = 'Ready'; Actions = @([PSCustomObject]@{ Execute = 'old'; Arguments = 'old' }) }
function Get-ScheduledTask { param($TaskName, $ErrorAction) $script:task }
function Set-ScheduledTask { param($TaskName, $Action, $ErrorAction) $script:task.Actions = @($Action) }
function Start-ScheduledTask { param($TaskName) }
${fakeScheduler(elevatedDescriptor)}
${windowsTaskScript(options, process.env.PATH ?? "")}
$repaired = $script:sddl
$updated = [IO.File]::ReadAllText(${psQuote(runner)})
$script:sddl = ${elevatedDescriptor}
$script:denyDescriptor = $true
$securedRejected = $false
try { ${windowsTaskScript(options, process.env.PATH ?? "")} } catch {
  if ($_.Exception.Message -notlike '*could not be secured for its owner: Access is denied.*') { throw }
  $securedRejected = $true
}
$script:denyDescriptor = $false
$script:task.State = 'Running'
[IO.File]::WriteAllText(${psQuote(runner)}, 'live runtime')
$rejected = $false
try { ${windowsTaskScript(options, process.env.PATH ?? "")} } catch { $rejected = $true }
$script:task.State = 'Queued'
$queuedRejected = $false
try { ${windowsTaskScript(options, process.env.PATH ?? "")} } catch {
  if ($_.Exception.Message -notlike '*has not settled*') { throw }
  $queuedRejected = $true
}
@{ sid = $sid; repaired = $repaired; securedRejected = $securedRejected; updated = $updated; rejected = $rejected; queuedRejected = $queuedRejected; preserved = [IO.File]::ReadAllText(${psQuote(runner)}) } | ConvertTo-Json -Compress
`),
    );
    // An existing Administrators-owned task is repaired for its owner; a refused repair fails loudly.
    expect(result.repaired).toBe(
      `O:${result.sid}G:${result.sid}D:(A;;FA;;;${result.sid})(A;;FA;;;BA)(A;;FA;;;SY)`,
    );
    expect(result.securedRejected).toBe(true);
    expect(result.updated).toContain("new-host.mjs");
    expect(result.rejected).toBe(true);
    expect(result.queuedRejected).toBe(true);
    expect(result.preserved).toBe("live runtime");
  },
);

it.skipIf(process.platform !== "win32")(
  "refuses to stop another user's task during service removal",
  async () => {
    const result = await runPowerShell(`
function Get-ScheduledTask { param($TaskName, $ErrorAction) [PSCustomObject]@{ Principal = [PSCustomObject]@{ UserId = 'S-1-5-18' } } }
function Stop-ScheduledTask { throw 'Should never stop another user' }
try { ${windowsUninstallScript()} } catch { $_.Exception.Message }
try { ${windowsTaskStopScript()} } catch { $_.Exception.Message }
`);
    expect(result.match(/different user/g)).toHaveLength(2);
  },
);

it.skipIf(process.platform !== "win32")(
  "upgrades the runtime of a kept task once the scheduler reports it stopped",
  async () => {
    const directory = temporary();
    const entry = join(directory, "runtime", "host.cjs");
    mkdirSync(join(directory, "runtime"));
    prepareLauncher(entry);
    const result = JSON.parse(
      await runPowerShell(`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$script:reads = 0
$script:events = @()
$script:task = [PSCustomObject]@{ Principal = [PSCustomObject]@{ UserId = $sid }; State = 'Running'; Settings = [PSCustomObject]@{ Priority = 4 }; Actions = @([PSCustomObject]@{ Execute = 'C:\\no-such-launcher.exe'; Arguments = 'old' }) }
function Get-ScheduledTask {
  param($TaskName, $ErrorAction)
  # The scheduler still says Running for a moment after the stop.
  if ($script:events -contains 'stop' -and ++$script:reads -eq 3) { $script:task.State = 'Disabled' }
  $script:task
}
function Stop-ScheduledTask { param($TaskName, $ErrorAction) $script:events += 'stop' }
function Enable-ScheduledTask { param($TaskName, $ErrorAction) $script:events += 'enable'; $script:task.State = 'Ready' }
function Unregister-ScheduledTask { throw 'An upgrade must keep the task' }
function Register-ScheduledTask { throw 'An upgrade must keep the task' }
function Set-ScheduledTask { param($TaskName, $Action, $ErrorAction) $script:events += 'set'; $script:task.Actions = @($Action) }
function Start-ScheduledTask { param($TaskName) $script:events += 'start' }
${fakeScheduler(ownerDescriptor)}
${windowsTaskStopScript()}
${windowsTaskScript({ directory, entry, executable: process.execPath, port: 3776 }, "")}
@{ events = $script:events } | ConvertTo-Json -Compress
`),
    );
    expect(result.events).toEqual(["stop", "enable", "set", "start"]);
    expect(JSON.parse(readFileSync(join(directory, "service-launcher.json"), "utf8")).entry).toBe(
      entry,
    );
  },
);

it.skipIf(process.platform !== "win32")(
  "releases a legacy launcher's child tree without touching another process",
  async () => {
    const directory = temporary();
    const entry = join(directory, "legacy.cjs");
    const ready = join(directory, "ready.json");
    writeFileSync(
      entry,
      `const {spawn}=require('node:child_process'); const fs=require('node:fs');
const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true});
fs.writeFileSync(${JSON.stringify(ready)},JSON.stringify({pid:process.pid,child:child.pid}));
setInterval(()=>{},1000);`,
    );
    const owner = spawn(process.execPath, [entry], { windowsHide: true, stdio: "ignore" });
    const unrelated = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      windowsHide: true,
      stdio: "ignore",
    });
    let childPid: number | undefined;
    try {
      await vi.waitFor(() => expect(() => readFileSync(ready)).not.toThrow());
      childPid = JSON.parse(readFileSync(ready, "utf8")).child;
      await runPowerShell(`
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$process = Get-CimInstance Win32_Process -Filter 'ProcessId=${owner.pid}'
$arguments = $process.CommandLine.Substring($process.CommandLine.IndexOf(${psQuote(entry)}))
$script:fakeTask = [PSCustomObject]@{ Principal = [PSCustomObject]@{ UserId = $sid }; Actions = @([PSCustomObject]@{ Execute = $process.ExecutablePath; Arguments = $arguments }) }
function Get-ScheduledTask { param($TaskName,$ErrorAction) $script:fakeTask }
function Stop-ScheduledTask { param($TaskName,$ErrorAction) }
function Unregister-ScheduledTask { param($TaskName,$Confirm) }
${windowsUninstallScript()}
`);
      await vi.waitFor(() => expect(() => process.kill(owner.pid!, 0)).toThrow());
      await vi.waitFor(() => expect(() => process.kill(childPid!, 0)).toThrow());
      expect(() => process.kill(unrelated.pid!, 0)).not.toThrow();
    } finally {
      for (const pid of [owner.pid, childPid, unrelated.pid]) {
        if (pid) {
          try {
            process.kill(pid);
          } catch {
            /* already exited */
          }
        }
      }
    }
  },
);

it.skipIf(process.platform !== "win32")(
  "protects Windows credentials and reuses only this user's unlimited task",
  async () => {
    const directory = temporary();
    await protectWindowsDirectory(directory);
    writeFileSync(join(directory, "credential.json"), "secret");
    const acl = JSON.parse(
      await runPowerShell(`
$acl = Get-Acl -LiteralPath ${psQuote(directory)}
$file = Get-Acl -LiteralPath ${psQuote(join(directory, "credential.json"))}
@{ protected = $acl.AreAccessRulesProtected; owner = $acl.Owner; rules = @($file.Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value }) } | ConvertTo-Json -Compress
`),
    );
    expect(acl.protected).toBe(true);
    expect(acl.rules).not.toContain("S-1-1-0");
    expect(acl.rules).not.toContain("S-1-5-32-545");
    // Use the real ScheduledTasks constructors but never register a task in the
    // developer's account. Capture the resulting definition for assertions.
    const options = {
      directory,
      port: 3774,
      executable: process.execPath,
      entry: join(directory, "host.mjs"),
    };
    prepareLauncher(options.entry);
    const result = JSON.parse(
      await runPowerShell(`
$script:registeredTask = $null
$script:registrations = 0
$script:starts = 0
$script:migrations = 0
$script:priorityRepairs = 0
function Get-ScheduledTask { param($TaskName, $ErrorAction) return $script:registeredTask }
function Set-ScheduledTask {
  param($TaskName, $Action, $Settings, $ErrorAction)
  if ($PSBoundParameters.ContainsKey('Action')) {
    $script:migrations++
    $script:registeredTask.Actions = @($Action)
  }
  if ($PSBoundParameters.ContainsKey('Settings')) {
    $script:priorityRepairs++
    $script:registeredTask.Settings = $Settings
  }
}
function Register-ScheduledTask {
  param($TaskName, $Action, $Principal, $Trigger, $Settings, $Description)
  $script:registrations++
  $script:registeredTask = [PSCustomObject]@{ Principal = $Principal; Actions = @($Action); State = 'Ready'; Settings = $Settings }
  @{ user = $Principal.UserId; sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value; logon = $Principal.LogonType.ToString(); limit = $Settings.ExecutionTimeLimit; instances = $Settings.MultipleInstances.ToString(); executable = $Action.Execute; action = $Action.Arguments; priority = $Settings.Priority } | ConvertTo-Json -Compress | Set-Content -LiteralPath ${psQuote(join(directory, "task.json"))}
}
function Start-ScheduledTask { param($TaskName) $script:starts++ }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
${fakeScheduler(elevatedDescriptor)}
${windowsTaskScript(options, process.env.PATH ?? "")}
$script:registeredTask.Actions = @([PSCustomObject]@{ Execute = 'powershell.exe'; Arguments = 'old' })
${windowsTaskScript(options, process.env.PATH ?? "")}
$script:registeredTask.Settings = New-ScheduledTaskSettingsSet -Priority 7 -WakeToRun
${windowsTaskScript(options, process.env.PATH ?? "")}
$repairedPriority = $script:registeredTask.Settings.Priority
$preservedWakeToRun = $script:registeredTask.Settings.WakeToRun
$script:registeredTask.Settings.Priority = 6
${windowsTaskScript(options, process.env.PATH ?? "")}
$customPriority = $script:registeredTask.Settings.Priority
$script:registeredTask.Settings.Priority = 7
$script:registeredTask.State = 'Running'
${windowsTaskScript(options, process.env.PATH ?? "")}
$runningPriority = $script:registeredTask.Settings.Priority
[IO.File]::WriteAllText(${psQuote(join(directory, "bycoda-host-launcher.exe"))}, 'changed launcher')
$liveRejected = $false
try { ${windowsTaskScript(options, process.env.PATH ?? "")} } catch {
  if ($_.Exception.Message -notlike '*Stop the existing host*') { throw }
  $liveRejected = $true
}
$definition = Get-Content -LiteralPath ${psQuote(join(directory, "task.json"))} -Raw | ConvertFrom-Json
$script:registeredTask = [PSCustomObject]@{ Principal = [PSCustomObject]@{ UserId = 'S-1-5-18' } }
$rejected = $false
try {
  ${windowsTaskScript(options, process.env.PATH ?? "")}
} catch {
  if ($_.Exception.Message -notlike '*different user*') { throw }
  $rejected = $true
}
@{ sid = $sid; sddl = $script:sddl; descriptorSets = $script:descriptorSets; definition = $definition; registrations = $script:registrations; migrations = $script:migrations; priorityRepairs = $script:priorityRepairs; repairedPriority = $repairedPriority; preservedWakeToRun = $preservedWakeToRun; customPriority = $customPriority; runningPriority = $runningPriority; starts = $script:starts; rejected = $rejected; liveRejected = $liveRejected; userSid = if ($definition.user -match '^S-1-') { $definition.user } else { ([Security.Principal.NTAccount]::new($definition.user)).Translate([Security.Principal.SecurityIdentifier]).Value } } | ConvertTo-Json -Compress
`),
    );
    expect(result.userSid).toBe(result.definition.sid);
    expect(result.registrations).toBe(1);
    // Registration secures the task for its owner exactly once; later runs leave it alone.
    expect(result.descriptorSets).toBe(1);
    expect(result.sddl).toBe(
      `O:${result.sid}G:${result.sid}D:(A;;FA;;;${result.sid})(A;;FA;;;BA)(A;;FA;;;SY)`,
    );
    expect(result.starts).toBe(5);
    expect(result.migrations).toBe(1);
    expect(result.definition.priority).toBe(4);
    expect(result.priorityRepairs).toBe(1);
    expect(result.repairedPriority).toBe(4);
    expect(result.preservedWakeToRun).toBe(true);
    expect(result.customPriority).toBe(6);
    expect(result.runningPriority).toBe(7);
    expect(result.rejected).toBe(true);
    expect(result.liveRejected).toBe(true);
    expect(["Interactive", "3"]).toContain(result.definition.logon);
    expect(result.definition.limit).toBe("PT0S");
    expect(["IgnoreNew", "2"]).toContain(result.definition.instances);
    expect(result.definition.executable).toBe(
      join(directory, "engine", "bycoda-host-launcher.exe"),
    );
    expect(result.definition.action).toBe('"' + join(directory, "service-launcher.json") + '"');
    expect(JSON.parse(readFileSync(join(directory, "service-launcher.json"), "utf8")).entry).toBe(
      options.entry,
    );
  },
  60_000,
);

it.skipIf(process.platform !== "win32")(
  "skips recursive ACL rewrites when the Host directory is already protected and repairs drift",
  async () => {
    const directory = temporary();
    const aclSource = readFileSync("host/windows-acl.ps1", "utf8");
    await protectWindowsDirectory(directory);

    const skipped = JSON.parse(
      await runPowerShell(`
${aclSource}
$realItem = Microsoft.PowerShell.Management\\Get-Item -LiteralPath ${psQuote(directory)} -Force
$script:rewrites = 0
function Get-Item {
  param($LiteralPath, [switch] $Force, $ErrorAction)
  $proxy = [PSCustomObject]@{ Attributes = $realItem.Attributes }
  $proxy | Add-Member -MemberType ScriptMethod -Name GetAccessControl -Value { param($sections) $realItem.GetAccessControl($sections) }
  $proxy | Add-Member -MemberType ScriptMethod -Name SetAccessControl -Value { param($acl) $script:rewrites++; $realItem.SetAccessControl($acl) }
  return $proxy
}
Protect-BycodaDirectory ${psQuote(directory)}
@{ rewrites = $script:rewrites } | ConvertTo-Json -Compress
`),
    );
    expect(skipped.rewrites).toBe(0);

    // Introduce permissive BUILTIN\Users access and confirm the next run repairs it.
    await runPowerShell(`
$item = Get-Item -LiteralPath ${psQuote(directory)} -Force
$acl = $item.GetAccessControl([Security.AccessControl.AccessControlSections]::Access)
$users = New-Object Security.Principal.SecurityIdentifier('S-1-5-32-545')
$rule = New-Object Security.AccessControl.FileSystemAccessRule($users, 'ReadAndExecute', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$acl.AddAccessRule($rule)
$item.SetAccessControl($acl)
`);
    await protectWindowsDirectory(directory);
    const repaired = JSON.parse(
      await runPowerShell(`
$acl = Get-Acl -LiteralPath ${psQuote(directory)}
@{
  protected = $acl.AreAccessRulesProtected
  rules = @($acl.Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value })
} | ConvertTo-Json -Compress
`),
    );
    expect(repaired.protected).toBe(true);
    expect(repaired.rules).not.toContain("S-1-5-32-545");
  },
  60_000,
);
