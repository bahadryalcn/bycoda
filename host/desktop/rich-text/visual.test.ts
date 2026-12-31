import { execFile } from "node:child_process";
import { expect, it, vi } from "vitest";
import { encodePng } from "../../devices/device-frame-fit";
import {
  WINDOWS_BYPILOT_CSHARP,
  type ByPilotPointerInput,
  type ByPilotWindow,
} from "../bypilot-windows";
import { WINDOWS_OWNER_INPUT_CSHARP } from "../owner-input/windows-watcher";
import { guardedPointer, visualBody } from "./visual";

it.runIf(process.platform === "win32")(
  "compiles the UIA writer and owner observer without installing hooks or sending input",
  async () => {
    const source = "#define DOCUMENT_WRITE\n" + WINDOWS_BYPILOT_CSHARP;
    const script = `$ErrorActionPreference='Stop'
  $wpf = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'WPF'
  Add-Type -ReferencedAssemblies System.Drawing, "$wpf\\WindowsBase.dll", "$wpf\\UIAutomationClient.dll", "$wpf\\UIAutomationTypes.dll" -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())))
  Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())))
  $replace = [BycodaByPilot].GetMethod('SelectedReplacement', [Reflection.BindingFlags]'NonPublic,Static')
  if (!$replace) { throw 'missing selection verification' }
  if ($replace.Invoke($null, @('abc', 'a', 'b', 'X')) -cne 'aXc') { throw 'wrong replacement' }
  if ($null -ne $replace.Invoke($null, @('abc', 'a', 'c', 'X'))) { throw 'wrong selection' }`;
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true, timeout: 25000 },
        (err) => (err ? reject(err) : resolve()),
      );
      child.stdin?.end(
        [source, WINDOWS_OWNER_INPUT_CSHARP]
          .map((s) => Buffer.from(s).toString("base64"))
          .join("\n") + "\n",
      );
    });
  },
  30000,
);

it("keeps post-click refusals uncertain in the native document writer", () => {
  const writer = WINDOWS_BYPILOT_CSHARP.split("public static object WriteDocument")[1];
  const afterClick = writer.split("SendClick(x,y")[1].split("\n  }")[0];
  expect(afterClick).not.toContain('WriteResult("not_delivered"');
  expect(afterClick).not.toContain('sent == 0 ? "not_delivered"');
});

it("never falls back to finding and clicking a body for a focused operator write", async () => {
  const pointerAction = vi.fn(async () => ({
    ok: false,
    verified: false,
    delivery: "not_delivered" as const,
    code: "no_editor",
  }));
  const listWindows = vi.fn(async () => []);
  await guardedPointer(
    { pointerAction, listWindows, captureScreen: vi.fn() },
    {
      action: "write",
      target: "window",
      writeMode: "insert-at-caret",
      text: "hi",
      focusedOnly: true,
    },
    { authorize: async () => true, signal: new AbortController().signal },
  );
  expect(listWindows).not.toHaveBeenCalled();
});

it("uses a visual body only after a certain no-editor refusal and verifies newly visible Unicode", async () => {
  const frame = await encodePng(480, 360, new Uint8Array(480 * 360 * 3).fill(250));
  const data = frame.toString("base64");
  expect(await visualBody(data)).toMatchObject({ x: 0.5 });
  const input: ByPilotPointerInput = {
    target: "window",
    windowId: "5",
    app: "Studio",
    pid: 2,
    expectedTitle: "Örnek",
    action: "write",
    writeMode: "insert-at-caret",
    text: "Türkçe",
  };
  const window: ByPilotWindow = {
    id: "5",
    app: "Studio",
    pid: 2,
    title: "Örnek",
    foreground: true,
    minimized: false,
    maximized: false,
    bounds: { x: 0, y: 0, width: 480, height: 360 },
  };
  const authority = { authorize: async () => true, signal: new AbortController().signal };
  const backend = {
    listWindows: async () => [
      { ...window, title: backend.pointerAction.mock.calls.length === 2 ? "*Örnek" : window.title },
    ],
    captureScreen: async () => ({
      data,
      masked: true as const,
      width: 480,
      height: 360,
      bounds: window.bounds,
      monitor: 0,
    }),
    pointerAction: vi.fn(async (step: ByPilotPointerInput) =>
      step.visualBody
        ? { ok: true, verified: false, delivery: "delivered_unverified" as const }
        : { ok: false, verified: false, delivery: "not_delivered" as const, code: "no_editor" },
    ),
    ocrScreen: async () => ({
      scope: "window" as const,
      engine: "native" as const,
      width: 480,
      height: 360,
      fullText: "",
      matches:
        backend.pointerAction.mock.calls.length === 2
          ? [{ text: "Türkçe", x: 0.5, y: 0.5, width: 0.2, height: 0.04 }]
          : [],
    }),
  };
  expect(await guardedPointer(backend, input, authority)).toMatchObject({
    delivery: "delivered_verified",
  });
  expect(backend.pointerAction.mock.calls[1][0].visualBody?.x).toBe(0.5);
  backend.pointerAction
    .mockReset()
    .mockResolvedValue({ ok: true, verified: false, delivery: "delivered_unverified" });
  expect(await guardedPointer(backend, input, authority)).toMatchObject({
    delivery: "delivered_unverified",
  });
  expect(backend.pointerAction).toHaveBeenCalledTimes(1);
});
