import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const bash = process.platform === "win32" ? "C:/Program Files/Git/usr/bin/bash.exe" : "/bin/bash";

it.skipIf(process.platform !== "win32")(
  "the Windows guard checks the serving version under the install lock and permits repair",
  () => {
    const template = readFileSync("src-tauri/src/remote_bootstrap.ps1", "utf8");
    const start = template.indexOf("if ($env:BYCODA_HOST_SSH_UPGRADE");
    const end = template.indexOf("# The installer this one waited for", start);
    expect(start).toBeGreaterThan(template.indexOf("if ($null -eq $lock) { throw"));
    expect(end).toBeGreaterThan(start);
    const guard = template.slice(start, end).replace("'node.exe'", "'node.cmd'");
    const dir = mkdtempSync(join(tmpdir(), "bycoda-windows-switch-"));
    try {
      writeFileSync(join(dir, "host.mjs"), "");
      writeFileSync(
        join(dir, "node.cmd"),
        [
          "@echo off",
          'if "%~2"=="--version" echo %TEST_VERSION%',
          'if "%~2"=="connection-info" echo ready',
          "exit /b 0",
        ].join("\r\n"),
      );
      const events = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `
        $ErrorActionPreference = 'Stop'
        $env:BYCODA_HOST_SSH_UPGRADE = '1'
        $previousRuntime = $PWD.Path
        $version = '1.2.3'
        function Test-Switch([string]$installed, [bool]$repair) {
          $env:TEST_VERSION = $installed
          ${guard}
          Write-Output 'replace'
        }
        Test-Switch '1.2.3' $false
        Test-Switch '1.10.0' $false
        Test-Switch '1.2.2' $false
        Test-Switch '1.2.3' $true
      `,
        ],
        { cwd: dir, encoding: "utf8", windowsHide: true, timeout: 20000 },
      );
      expect(events.trim().split(/\r?\n/)).toEqual(["ready", "ready", "replace", "replace"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  25000,
);

it.skipIf(!existsSync(bash))(
  "an SSH upgrade decided before the local switch does not stop the healthy replacement again",
  () => {
    const dir = mkdtempSync(join(tmpdir(), "bycoda-switch-"));
    const template = readFileSync("src-tauri/src/remote_bootstrap.sh", "utf8").replaceAll(
      "\r\n",
      "\n",
    );
    expect(template).toContain('BASE="$HOME/.bycoda-host"');
    // Stop at the start of package extraction. No real installer, service, download or home directory.
    const boundary = template.indexOf('if [ ! -x "$ENTRY" ] ||');
    expect(boundary).toBeGreaterThan(0);
    const script = template
      .slice(0, boundary)
      .replace("@@VERSION@@", "1.2.3")
      .replace("@@RELEASE@@", "''");
    try {
      const events = execFileSync(bash, ["--noprofile", "--norc", "-s"], {
        cwd: dir,
        encoding: "utf8",
        windowsHide: true,
        timeout: 55000,
        input: `set -eu
export HOME="$PWD" PATH="/usr/bin:/bin"
mkdir -p .bycoda-host/bin
printf '%s\\n' '#!/bin/sh' '[ -f "$HOME/.bycoda-host/app-install.lock" ] || exit 1' 'case "$1" in' '--version) echo "$TEST_VERSION" ;;' 'connection-info) echo ready ;;' 'esac' > .bycoda-host/bin/bycoda-host
chmod +x .bycoda-host/bin/bycoda-host
echo "$PWD/.bycoda-host/bin" > .bycoda-host/runtime-path
export BYCODA_HOST_FORCE_UPGRADE=1 BYCODA_HOST_SSH_UPGRADE=1 TEST_VERSION=1.2.3
switch_host() (
${script}
echo replace
)
switch_host
echo $$ > .bycoda-host/app-install.lock
if switch_host 2>/dev/null; then echo wrong; else echo busy; fi
echo 99999999 > .bycoda-host/app-install.lock
export TEST_VERSION=1.10.0
switch_host
export TEST_VERSION=1.2.2
switch_host
export TEST_VERSION=1.2.3
export BYCODA_HOST_REPAIR=1
switch_host
test ! -e .bycoda-host/app-install.lock
`,
      });
      // A live installer's lock is respected; the lock of a killed one is reclaimed.
      expect(events.trim().split(/\r?\n/)).toEqual([
        "ready",
        "busy",
        "ready",
        "replace",
        "replace",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  60000,
);
