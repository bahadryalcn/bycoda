import { afterAll, beforeAll, expect, it, vi } from "vitest";
import {
  copyFileSync,
  readdirSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { powershell, powershellArgs, powershellEnvironment, psQuote } from "./windows";
import { version } from "../package.json";

const exec = promisify(execFile);
const windows = process.platform === "win32";
const shell = windows ? powershell() : process.env.BYCODA_TEST_PWSH;
let directory: string;
let archive: string;
const run = (script: string, env = {}) =>
  exec(shell!, powershellArgs(script), {
    env: powershellEnvironment({ ...process.env, ...env }),
    windowsHide: true,
    timeout: 90_000,
    maxBuffer: 128 * 1024,
  });

beforeAll(async () => {
  if (!shell) return;
  directory = mkdtempSync(join(tmpdir(), "bycoda-windows-bootstrap-"));
  const source = join(directory, "source");
  mkdirSync(source);
  copyFileSync(process.execPath, join(source, "node.exe"));
  writeFileSync(
    join(source, "host.mjs"),
    `import { appendFileSync } from 'node:fs';
const action = process.argv[2];
if (action === 'service' && process.argv[3] === 'install' && process.env.BYCODA_TEST_FAIL_INSTALL === '1') process.exit(9);
if (action === 'service' && process.argv.includes('--replace') && process.env.BYCODA_TEST_HOST_KEEPS_RUNNING === '1') process.exit(3);
if (action === '--version') console.log(${JSON.stringify(version)});
else if (action === 'service') appendFileSync(process.env.BYCODA_TEST_EVENTS, 'service ' + process.argv[3] + (process.argv.includes('--replace') ? ' --replace' : '') + '\\n');
else if (action === 'connection-info') console.log(JSON.stringify({ port: 3774, pid: 123 }));
else process.exit(1);
`,
  );
  archive = join(directory, "host.zip");
  await run(
    `$ErrorActionPreference = 'Stop'; Compress-Archive -Path ${psQuote(join(source, "*"))} -DestinationPath ${psQuote(archive)} -CompressionLevel Fastest`,
  );
}, 90_000);
afterAll(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
});

async function install(badChecksum: boolean) {
  const fixtureDirectory = mkdtempSync(join(directory, "install-"));
  const base = join(fixtureDirectory, badChecksum ? "broken" : "host with spaces ' $ 日本語");
  const checksum = join(fixtureDirectory, badChecksum ? "bad.sha256" : "good.sha256");
  writeFileSync(
    checksum,
    `${badChecksum ? "0".repeat(64) : createHash("sha256").update(readFileSync(archive)).digest("hex")}  host.zip\n`,
  );
  // The copy a desktop installer ships, with its checksum beside it.
  const bundled = join(fixtureDirectory, "bundled host.zip");
  copyFileSync(archive, bundled);
  copyFileSync(checksum, `${bundled}.sha256`);
  const events = join(fixtureDirectory, badChecksum ? "bad.events" : "events");
  const downloads = join(fixtureDirectory, badChecksum ? "bad.downloads" : "downloads");
  const overrides = `
function Download-Bycoda([string] $Url, [string] $Destination) {
  $source = if ($Url.EndsWith('.sha256')) { ${psQuote(checksum)} } else { ${psQuote(archive)} }
  Copy-Item -LiteralPath $source -Destination $Destination
  Add-Content -LiteralPath ${psQuote(downloads)} -Value 'download'
}
function Start-Sleep([int] $Milliseconds) {
  if ($env:BYCODA_TEST_WAITING) { [IO.File]::WriteAllText($env:BYCODA_TEST_WAITING, '') }
  [Threading.Thread]::Sleep($Milliseconds)
}
${windows ? "" : `function Protect-BycodaDirectory([string] $Path) { }`}
`;
  const script = readFileSync("src-tauri/src/remote_bootstrap.ps1", "utf8")
    .replace(
      "$base = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.bycoda-host'",
      `$base = ${psQuote(base)}`,
    )
    .replace("@@VERSION@@", psQuote(version))
    .replace("@@RELEASE@@", "'https://example.invalid'")
    .replace("@@ACL@@", readFileSync("host/windows-acl.ps1", "utf8"))
    .replace("[IO.Compression.ZipFile]::ExtractToDirectory($archiveSource, $unpacked)", (extract) =>
      windows ? extract : `${extract}\n      & chmod +x (Join-Path $unpacked 'node.exe')`,
    )
    .replace(
      "New-Item -ItemType Directory -Force -Path $base | Out-Null",
      overrides + "\nNew-Item -ItemType Directory -Force -Path $base | Out-Null",
    );
  const file = join(fixtureDirectory, badChecksum ? "bad.ps1" : "install.ps1");
  // Never execute the installer unless its real host directory was replaced.
  if (!script.includes(`$base = ${psQuote(base)}`)) {
    throw new Error("Windows bootstrap fixture did not isolate the host directory");
  }
  writeFileSync(file, script);
  const launch = `try { & ([ScriptBlock]::Create([IO.File]::ReadAllText(${psQuote(file)}))) } catch { [Console]::Error.WriteLine($_.Exception.Message); [Console]::Error.WriteLine($_.ScriptStackTrace); exit 1 }`;
  return {
    base,
    downloads,
    events,
    run: (forceUpgrade = false, useBundled = false, extraEnv: NodeJS.ProcessEnv = {}) =>
      run(launch, {
        PROCESSOR_ARCHITECTURE: "AMD64",
        BYCODA_TEST_EVENTS: events,
        BYCODA_HOST_FORCE_UPGRADE: forceUpgrade ? "1" : "0",
        BYCODA_HOST_PORT: "3774",
        ...(useBundled ? { BYCODA_HOST_ARCHIVE: bundled } : {}),
        ...extraEnv,
      }),
  };
}

it.skipIf(!windows)(
  "promotes a complete runtime after its staged node.exe is unlocked",
  async () => {
    const staged = mkdtempSync(join(directory, "promotion-"));
    const destination = `${staged}-ready`;
    writeFileSync(join(staged, "host.mjs"), "fixture entry");
    writeFileSync(join(staged, "node.exe"), "fixture engine");
    await run(`
$ErrorActionPreference = 'Stop'
$script = [IO.File]::ReadAllText('src-tauri/src/remote_bootstrap.ps1').Replace('@@VERSION@@', "'test'").Replace('@@RELEASE@@', "''").Replace('@@ACL@@', '')
$ast = [Management.Automation.Language.Parser]::ParseInput($script, [ref] $null, [ref] $null)
$move = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Move-BycodaRuntime' }, $false)
. ([ScriptBlock]::Create($move.Extent.Text))
$destination = ${psQuote(destination)}
$script:engineLock = [IO.File]::Open(${psQuote(join(staged, "node.exe"))}, 'Open', 'Read', 'None')
$script:waitedMs = 0
function Start-Sleep([int] $Milliseconds) {
  if (Test-Path -LiteralPath $destination) { throw 'Promotion exposed a partial runtime.' }
  # A scanner held the engine for more than five seconds on a loaded machine.
  $script:waitedMs += $Milliseconds
  if ($script:waitedMs -lt 20000) { return }
  $script:engineLock.Dispose()
  $script:engineLock = $null
}
try {
  Move-BycodaRuntime ${psQuote(staged)} $destination
  if ($null -ne $script:engineLock) { throw 'Promotion did not wait for the staged engine lock.' }
} finally {
  if ($null -ne $script:engineLock) { $script:engineLock.Dispose() }
}
`);
    expect(existsSync(staged)).toBe(false);
    expect(readFileSync(join(destination, "host.mjs"), "utf8")).toBe("fixture entry");
    expect(readFileSync(join(destination, "node.exe"), "utf8")).toBe("fixture engine");
  },
);

it.skipIf(!shell)(
  "runs the PowerShell installer, verifies its package, and reuses the installed runtime",
  async () => {
    const fixture = await install(false);
    const result = await fixture.run();
    expect(JSON.parse(result.stdout)).toEqual({ port: 3774, pid: 123 });
    expect(existsSync(join(fixture.base, "bin", "bycoda-host.cmd"))).toBe(true);
    const pointer = readFileSync(join(fixture.base, "runtime-path"), "utf8");
    expect(JSON.parse((await fixture.run()).stdout).port).toBe(3774);
    expect(readFileSync(join(fixture.base, "runtime-path"), "utf8")).toBe(pointer);
    expect(readFileSync(fixture.downloads, "utf8").trim().split(/\r?\n/)).toHaveLength(2);
    if (windows) {
      const launcher = join(fixture.base, "bin", "bycoda-host.cmd");
      const versionResult = await run(
        `& ${psQuote(launcher)} --version; if ($LASTEXITCODE -ne 0) { exit 1 }`,
      );
      expect(versionResult.stdout.trim()).toBe(version);
    }
  },
  90_000,
);

it.skipIf(!shell)(
  "updates an existing Windows host and restarts its service on request",
  async () => {
    const fixture = await install(false);
    await fixture.run();
    const oldRuntime = readFileSync(join(fixture.base, "runtime-path"), "utf8");
    await fixture.run(true);
    const newRuntime = readFileSync(join(fixture.base, "runtime-path"), "utf8");
    expect(newRuntime).not.toBe(oldRuntime);
    // The replaced runtime stays one install longer for sessions started from it.
    expect(existsSync(oldRuntime.trim())).toBe(true);
    expect(existsSync(newRuntime.trim())).toBe(true);
    expect(readFileSync(fixture.events, "utf8").trim().split(/\r?\n/)).toEqual([
      "service install",
      "service install --replace",
    ]);
    expect(readFileSync(fixture.downloads, "utf8").trim().split(/\r?\n/)).toHaveLength(4);
    // The next upgrade removes it once the new service answers.
    await fixture.run(true);
    expect(existsSync(oldRuntime.trim())).toBe(false);
    expect(existsSync(newRuntime.trim())).toBe(true);
  },
  90_000,
);

it.skipIf(!shell)(
  "reuses a verified package across failed desktop retries and then recovers",
  async () => {
    const fixture = await install(false);
    // Preserve an independently installed runtime and its rollback copy.
    await fixture.run(false, true);
    const previous = readFileSync(join(fixture.base, "runtime-path"), "utf8");
    const launcher = join(fixture.base, "bin/bycoda-host.cmd");
    const originalLauncher = readFileSync(launcher, "utf8");
    const originalEvents = readFileSync(fixture.events, "utf8");
    const stage = { BYCODA_HOST_STAGE_ONLY: "1", BYCODA_HOST_REUSE_PACKAGE: "1" };
    await fixture.run(false, true, stage);
    const stagedFolders = readdirSync(join(fixture.base, "runtime")).sort();
    expect(stagedFolders).toHaveLength(2);
    expect(readFileSync(join(fixture.base, "runtime-path"), "utf8")).toBe(previous);
    expect(readFileSync(launcher, "utf8")).toBe(originalLauncher);
    expect(readFileSync(fixture.events, "utf8")).toBe(originalEvents);
    expect(existsSync(join(fixture.base, "previous-runtime-path"))).toBe(false);
    const env = { BYCODA_HOST_REUSE_PACKAGE: "1", BYCODA_TEST_FAIL_INSTALL: "1" };
    await expect(fixture.run(true, true, env)).rejects.toThrow("Host service setup failed");
    const folders = readdirSync(join(fixture.base, "runtime")).sort();
    expect(folders).toEqual(stagedFolders);
    const cached = folders.find((name) => name.includes("-package-"))!;
    expect(folders).toHaveLength(2);
    expect(readFileSync(join(fixture.base, "runtime-path"), "utf8")).toBe(previous);
    await expect(fixture.run(true, true, env)).rejects.toThrow("Host service setup failed");
    expect(readdirSync(join(fixture.base, "runtime")).sort()).toEqual(folders);
    await fixture.run(true, true, { BYCODA_HOST_REUSE_PACKAGE: "1" });
    expect(readFileSync(join(fixture.base, "runtime-path"), "utf8")).toBe(
      join(fixture.base, "runtime", cached),
    );
    expect(existsSync(previous.trim())).toBe(true);
    // A modified cache must be rejected before executing any package code.
    writeFileSync(
      join(fixture.base, "runtime", cached, "host.mjs"),
      "throw new Error('must not execute')",
    );
    await expect(fixture.run(true, true, env)).rejects.toThrow("cached host package changed");
    await expect(fixture.run(false, true, stage)).rejects.toThrow("cached host package changed");
    expect(readdirSync(join(fixture.base, "runtime")).sort()).toEqual(folders);
  },
  90_000,
);

it.skipIf(!shell)(
  "rejects a bad Windows package before publishing or executing it",
  async () => {
    const fixture = await install(true);
    await expect(fixture.run()).rejects.toThrow("checksum mismatch");
    expect(existsSync(join(fixture.base, "runtime-path"))).toBe(false);
    expect(existsSync(fixture.events)).toBe(false);
  },
  90_000,
);

it.skipIf(!shell)(
  "leaves the old host and its service alone when it could not be stopped",
  async () => {
    const fixture = await install(false);
    await fixture.run();
    const previous = readFileSync(join(fixture.base, "runtime-path"), "utf8");
    await expect(fixture.run(true, false, { BYCODA_TEST_HOST_KEEPS_RUNNING: "1" })).rejects.toThrow(
      "Could not stop the old host service",
    );
    expect(readFileSync(join(fixture.base, "runtime-path"), "utf8")).toBe(previous);
    // No rollback: it would stop and register again a Host that may still be serving.
    expect(readFileSync(fixture.events, "utf8").trim()).toBe("service install");
  },
  90_000,
);

it.skipIf(!windows)(
  "does not install the same version again after waiting for the installer that did",
  async () => {
    const fixture = await install(false);
    await fixture.run();
    const pointer = join(fixture.base, "runtime-path");
    const installed = readFileSync(pointer, "utf8");
    writeFileSync(pointer, join(fixture.base, "runtime", "0.0.1-win32-x64-old"));
    const held = join(fixture.base, "held");
    const release = join(fixture.base, "release");
    const other = run(`
$lock = [IO.File]::Open(${psQuote(join(fixture.base, "install.lock"))}, 'OpenOrCreate', 'ReadWrite', 'None')
[IO.File]::WriteAllText(${psQuote(held)}, '')
for ($i = 0; $i -lt 300 -and -not [IO.File]::Exists(${psQuote(release)}); $i++) { Start-Sleep -Milliseconds 100 }
$lock.Dispose()
`);
    await vi.waitFor(() => expect(existsSync(held)).toBe(true), { timeout: 30_000 });
    const waitingMark = join(fixture.base, "waiting");
    const waiting = fixture.run(true, false, { BYCODA_TEST_WAITING: waitingMark });
    await vi.waitFor(() => expect(existsSync(waitingMark)).toBe(true), { timeout: 30_000 });
    // The other installer publishes this version, then lets go.
    writeFileSync(pointer, installed);
    writeFileSync(release, "");
    await other;
    expect(JSON.parse((await waiting).stdout)).toEqual({ port: 3774, pid: 123 });
    expect(readFileSync(join(fixture.base, "runtime-path"), "utf8")).toBe(installed);
    expect(readFileSync(fixture.events, "utf8")).not.toContain("--replace");
  },
  90_000,
);

it.skipIf(!shell)(
  "installs and upgrades from the package bundled with the desktop without downloading",
  async () => {
    const fixture = await install(false);
    expect(JSON.parse((await fixture.run(false, true)).stdout).port).toBe(3774);
    const oldRuntime = readFileSync(join(fixture.base, "runtime-path"), "utf8");
    const upgraded = await fixture.run(true, true, { BYCODA_HOST_REPORT_TIMING: "1" });
    expect(JSON.parse(upgraded.stdout).port).toBe(3774);
    const timingLine = upgraded.stderr
      .split(/\r?\n/)
      .find((line) => line.startsWith("BYCODA_TIMING "));
    expect(timingLine).toBeDefined();
    const timing = JSON.parse(timingLine!.slice("BYCODA_TIMING ".length));
    expect(typeof timing.verifyMs).toBe("number");
    expect(typeof timing.installMs).toBe("number");
    expect(typeof timing.connectMs).toBe("number");
    expect(readFileSync(join(fixture.base, "runtime-path"), "utf8")).not.toBe(oldRuntime);
    expect(existsSync(fixture.downloads)).toBe(false);
  },
  90_000,
);

it.skipIf(!shell)(
  "rejects a bundled package whose checksum does not match",
  async () => {
    const fixture = await install(true);
    await expect(fixture.run(false, true)).rejects.toThrow("checksum mismatch");
    expect(existsSync(join(fixture.base, "runtime-path"))).toBe(false);
    expect(existsSync(fixture.downloads)).toBe(false);
  },
  90_000,
);
