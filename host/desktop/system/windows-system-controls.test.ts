import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { WINDOWS_DOCUMENT_WRITE } from "../rich-text/windows";
import { WINDOWS_POWER_CSHARP, WINDOWS_RADIO_SCRIPT } from "./windows-system-controls";

const powershell = async (script: string) =>
  (
    await promisify(execFile)(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", timeout: 20_000, windowsHide: true },
    )
  ).stdout
    .trim()
    .split(/\r?\n/);

it.runIf(process.platform === "win32")(
  "sends no power request after a Stop",
  async () => {
    // The three calls with an effect become counters before anything is compiled.
    const safe = WINDOWS_POWER_CSHARP.replace(
      /\[DllImport[^\n]*\)\]\s*(?:\[return:[^\]]*\]\s*)?private static extern bool (LockWorkStation|ExitWindowsEx|SetSuspendState)\(([^\n]*)\);/g,
      "private static bool $1($2) { Calls++; return true; }",
    ).replace("class BycodaPower {", "class BycodaPower { public static int Calls;");
    expect(safe.match(/Calls\+\+/g)).toHaveLength(3);
    expect(safe).not.toMatch(/extern bool (LockWorkStation|ExitWindowsEx|SetSuspendState)/);
    // The same source with a Stop that arrives after the first check of a sleep request.
    const late = safe
      .replaceAll("BycodaPower", "LateStop")
      .replace(
        /private static bool Stopped\(string permit\) \{[\s\S]*?\n {2}\}/,
        "static int checks; private static bool Stopped(string permit) { return ++checks > 1; }",
      );
    expect(late).toContain("++checks");
    const [stopped, calls, allowed, lateStop] = await powershell(`$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System; using System.Globalization; using System.IO; using System.Runtime.InteropServices; using System.Threading;
${safe}
${late}
'@
$actions = 'lock','sleep','sign-out','restart','shut-down'
($actions | ForEach-Object { $r = [BycodaPower]::Run($_, 'C:\\bycoda-missing-permit'); $r.code + ':' + $r.delivery }) -join ','
[BycodaPower]::Calls
$null = [BycodaPower]::Run('lock', [IO.Path]::GetTempPath())
[BycodaPower]::Calls
$r = [LateStop]::Run('sleep', 'x'); "$($r.code):$($r.delivery):$([LateStop]::Calls)"`);
    expect(stopped.split(",")).toEqual(Array(5).fill("owner_takeover:not_delivered"));
    expect(calls).toBe("0");
    expect(allowed).toBe("1");
    expect(lateStop).toBe("owner_takeover:not_delivered:0");
  },
  30_000,
);

it.runIf(process.platform === "win32")(
  "confirms a document write only when the text is where the mode puts it",
  async () => {
    const source = /private static bool WriteConfirmed[\s\S]*?\n {2}\}/.exec(
      WINDOWS_DOCUMENT_WRITE,
    );
    expect(source).not.toBeNull();
    const cases = [
      ["append", "ab", "abX", "X", true],
      ["append", "ab", "aXb", "X", false],
      ["append", "X ab", "X abX", "X", true],
      ["replace-all", "ab", "X", "X", true],
      ["replace-all", "ab", "abX", "X", false],
      ["insert-at-caret", "ab", "aXb", "X", true],
      ["insert-at-caret", "aa", "aaa", "a", true],
      // The write replaced a selection or changed something else.
      ["insert-at-caret", "abc", "aXc", "X", false],
      // Word keeps one paragraph mark after everything.
      ["append", "ab\n", "abX\n", "X", true, "\n"],
      ["append", "ab\n", "ab\nX", "X", false, "\n"],
      ["append", "ab\n", "abX", "X", false, "\n"],
      ["append", "ab", "abX", "X", false, "\n"],
      ["replace-all", "ab\n", "X\n", "X", true, "\n"],
      ["replace-all", "ab\n", "X\n", "X", false],
      ["replace-all", "ab\n", "X\n\n", "X", false, "\n"],
      ["replace-all", "ab", "X\n", "X", false, "\n"],
    ] as const;
    const mark = /private static string ParagraphMark[\s\S]*?\n {2}\}/.exec(WINDOWS_DOCUMENT_WRITE);
    expect(mark).not.toBeNull();
    const marks = [
      ["WINWORD", "\r", true],
      ["winword.exe", "\r\n", true],
      ["WINWORD", "", false],
      ["WINWORD", "\r\r", false],
      ["WINWORD", " \r", false],
      ["WINWORD", "\x07", false],
      ["notepad", "\r\n", false],
    ] as const;
    const encoded = (text: string) =>
      `([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text).toString("base64")}')))`;
    const lines = await powershell(`Add-Type -TypeDefinition @'
using System; public static class T { ${source![0].replace("private", "public")} ${mark![0].replace("private", "public")} }
'@
${cases
  .map(
    ([mode, before, after, text, , end]) =>
      `[T]::WriteConfirmed(${[mode, before, after, text, end ?? ""].map(encoded).join(",")})`,
  )
  .join("\n")}
${marks.map(([app, rest]) => `[T]::ParagraphMark(${encoded(app)}, ${encoded(rest)}) -eq "\`n"`).join("\n")}`);
    expect(lines).toEqual(
      [...cases.map((each) => each[4]), ...marks.map((each) => each[2])].map((ok) =>
        ok ? "True" : "False",
      ),
    );
  },
  30_000,
);

it("never forces apps to close", () => {
  // ExitWindowsEx: 0 signs out, 2 restarts, 8 powers off; 4 and 16 would force.
  const flags = [...WINDOWS_POWER_CSHARP.matchAll(/return Exit\((\d+),/g)].map(([, flag]) => flag);
  expect(flags).toEqual(["0", "2", "8"]);
  expect(WINDOWS_POWER_CSHARP).toContain("SetSuspendState(false, false, false)");
});

it.runIf(process.platform === "win32")(
  "reports the read-back radio state and why a radio did not change",
  async () => {
    // The script's own functions with stand-in radios: no real radio is queried or changed.
    const script = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Devices.Radios.Radio, Windows.System.Devices, ContentType=WindowsRuntime]
${WINDOWS_RADIO_SCRIPT}
function Start-Sleep {}
function Wait-RadioTask($op, $type, [int]$ms) { return $op }
function Get-Radios([string]$kind) { return @($script:radios) }
function New-Radio([string]$state, [string]$access, [bool]$works) {
  $radio = [pscustomobject]@{ State = $state; Access = $access; Works = $works }
  $radio | Add-Member ScriptMethod SetStateAsync { param($want) if ($this.Works) { $this.State = [string]$want }; return $this.Access }
  return $radio
}
$cases = @(@(), @(New-Radio 'On' 'Allowed' $true), @(New-Radio 'On' 'Allowed' $false), @(New-Radio 'On' 'DeniedByUser' $false), @(New-Radio 'Disabled' 'Allowed' $true))
foreach ($case in $cases) { $script:radios = $case; Set-Radio 'WiFi' 'wifi' $false | ConvertTo-Json -Compress -Depth 4 }
$req = @{ inputPermit = 'C:\\bycoda-missing-permit' }
$script:radios = @(New-Radio 'On' 'Allowed' $true)
Set-Radio 'WiFi' 'wifi' $false | ConvertTo-Json -Compress -Depth 4
$script:radios | Select-Object State | ConvertTo-Json -Compress`;
    const [missing, changed, stuck, denied, disabled, stopped, untouched] = (
      await powershell(script)
    ).map((line) => JSON.parse(line));
    expect(stopped).toMatchObject({ code: "owner_takeover", delivery: "not_delivered" });
    expect(untouched).toEqual({ State: "On" });
    expect(missing).toMatchObject({ code: "wifi_unavailable", delivery: "not_delivered" });
    expect(changed).toMatchObject({ ok: true, verified: true, system: { wifiEnabled: false } });
    expect(stuck).toMatchObject({
      ok: false,
      code: "wifi_unconfirmed",
      delivery: "delivered_unverified",
      system: { wifiEnabled: true },
    });
    expect(denied).toMatchObject({ code: "wifi_denied", delivery: "not_delivered" });
    expect(disabled).toMatchObject({ code: "wifi_disabled", delivery: "not_delivered" });
  },
  30_000,
);
