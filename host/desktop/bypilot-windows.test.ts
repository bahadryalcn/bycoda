import { encodePng } from "../devices/device-frame-fit";
import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { DesktopControlResponseSchema } from "../../src/shared/model/host-contracts/desktop-control";
import {
  ByPilotWindowsWorker,
  WINDOWS_BYPILOT_CSHARP,
  computeSnapBounds,
  createByPilotWindows,
  filterOcrMatches,
  parseByPilotKeys,
  validateOpenTarget,
  type ByPilotChild,
  type ByPilotOcrBox,
  type ByPilotWorkerRequest,
} from "./bypilot-windows";

function fakeWorkerSpawner(reply: (req: ByPilotWorkerRequest, count: number) => unknown) {
  const spawned: { args: string[]; child: ByPilotChild; requests: ByPilotWorkerRequest[] }[] = [];
  const spawn = (_binary: string, args: string[]): ByPilotChild => {
    const child = new EventEmitter() as EventEmitter & ByPilotChild;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const entry = { args, child, requests: [] as ByPilotWorkerRequest[] };
    Object.assign(child, {
      stdin,
      stdout,
      exitCode: null,
      kill: () => {
        Object.assign(child, { exitCode: 1 });
        child.emit("exit", 1);
        return true;
      },
    });
    let buffer = "";
    let bootstrapped = false;
    stdin.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      for (let idx = buffer.indexOf("\n"); idx >= 0; idx = buffer.indexOf("\n")) {
        const raw = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!raw) continue;
        if (!bootstrapped) {
          bootstrapped = true;
          continue;
        }
        const req = JSON.parse(raw) as ByPilotWorkerRequest;
        entry.requests.push(req);
        const answer = reply(req, entry.requests.length);
        if (answer !== undefined) {
          stdout.write(`${JSON.stringify(answer)}\r\n`);
        }
      }
    });
    spawned.push(entry);
    return child;
  };
  return { spawned, spawn };
}

describe("parseByPilotKeys", () => {
  it("distinguishes plus from equal and accepts punctuation inside shortcuts", () => {
    for (const name of ["plus", "add", "+"]) {
      expect(parseByPilotKeys(name)).toEqual(["plus"]);
      expect(parseByPilotKeys("ctrl+" + name)).toEqual(["ctrl", "plus"]);
    }
    expect(parseByPilotKeys("=")).toEqual(["equal"]);
    expect(parseByPilotKeys("*")).toEqual(parseByPilotKeys("multiply"));
    expect(parseByPilotKeys("divide")).toEqual(parseByPilotKeys("/"));
    expect(parseByPilotKeys("?")).toEqual(["question"]);
  });

  it("normalizes modifiers, navigation, function, letter, and media/volume keys", () => {
    expect(parseByPilotKeys("Ctrl+Shift+S")).toEqual(["ctrl", "shift", "s"]);
    expect(parseByPilotKeys("Control + Option + Return")).toEqual(["ctrl", "alt", "enter"]);
    expect(parseByPilotKeys("Windows+ArrowLeft")).toEqual(["win", "left"]);
    expect(parseByPilotKeys("Ctrl+Win+Right")).toEqual(["ctrl", "win", "right"]);
    expect(parseByPilotKeys("esc")).toEqual(["escape"]);
    expect(parseByPilotKeys("pgup")).toEqual(["pageup"]);
    expect(parseByPilotKeys("pgdn")).toEqual(["pagedown"]);
    expect(parseByPilotKeys("prtsc")).toEqual(["printscreen"]);
    expect(parseByPilotKeys("f12")).toEqual(["f12"]);
    expect(parseByPilotKeys("f24")).toEqual(["f24"]);
    expect(parseByPilotKeys("volup")).toEqual(["volume_up"]);
    expect(parseByPilotKeys("voldown")).toEqual(["volume_down"]);
    expect(parseByPilotKeys("mute")).toEqual(["volume_mute"]);
    expect(parseByPilotKeys("playpause")).toEqual(["media_play_pause"]);
    expect(parseByPilotKeys("nexttrack")).toEqual(["media_next"]);
    expect(parseByPilotKeys("prevtrack")).toEqual(["media_prev"]);
    expect(parseByPilotKeys("media_stop")).toEqual(["media_stop"]);
    expect(parseByPilotKeys("win")).toEqual(["win"]);
  });

  it.each([
    "Win+L",
    "Windows+l",
    "Meta+L",
    "Super+L",
    "L+Win",
    "Command+L",
    "Alt+F4",
    "F4+Alt",
    "Option+F4",
    "alt f4",
  ])("blocks forbidden system shortcut: %s", (combo) => {
    expect(() => parseByPilotKeys(combo)).toThrow(/forbidden/i);
  });

  it.each(["cmd+l", "Command+L", "cmd+shift+l", "option+f4"])(
    "allows the ordinary macOS shortcut %s",
    (combo) => {
      expect(() => parseByPilotKeys(combo, "darwin")).not.toThrow();
    },
  );

  it.each(["ctrl+cmd+q", "Control+Command+Q", "cmd+shift+q", "shift+option+cmd+q"])(
    "blocks locking or logging out of macOS: %s",
    (combo) => {
      expect(() => parseByPilotKeys(combo, "darwin")).toThrow(/forbidden/i);
      expect(() => parseByPilotKeys("cmd+q", "darwin")).not.toThrow();
    },
  );

  it.each(["", "   ", "ctrl+", "+a", "a+b", "f0", "f25", "ctrl+unknownkey", "ctrl+\n"])(
    "rejects invalid key combination: %j",
    (combo) => {
      expect(() => parseByPilotKeys(combo)).toThrow();
    },
  );
});

describe("validateOpenTarget", () => {
  const existingFileStat = vi.fn(async () => ({ isFile: () => true, isDirectory: () => false }));

  it("accepts valid http and https URLs", async () => {
    await expect(validateOpenTarget("https://example.com/docs?q=1")).resolves.toEqual({
      kind: "url",
      target: "https://example.com/docs?q=1",
    });
    await expect(validateOpenTarget("http://localhost:3000/status")).resolves.toEqual({
      kind: "url",
      target: "http://localhost:3000/status",
    });
  });

  it.each([
    "javascript:alert(1)",
    "file:///C:/Windows/System32/cmd.exe",
    "data:text/html,<h1>hi</h1>",
    "ms-msdt:/id",
    "",
    "   ",
    "relative/path/doc.txt",
    "https://example.com/\u0000bad",
    "https://example.com/\nbad",
    "https://example.com/" + "a".repeat(2050),
  ])("rejects unsafe or malformed target: %s", async (target) => {
    await expect(validateOpenTarget(target, existingFileStat)).rejects.toThrow();
  });

  it.each([
    "C:\\Windows\\System32\\notepad.exe",
    "C:\\scripts\\deploy.bat",
    "C:\\scripts\\run.cmd",
    "C:\\scripts\\setup.ps1",
    "C:\\scripts\\macro.vbs",
    "C:\\scripts\\task.js",
    "C:\\installers\\pkg.msi",
    "C:\\temp\\saver.scr",
    "C:\\temp\\legacy.com",
    "C:\\temp\\shortcut.pif",
  ])("rejects executable or script path: %s", async (target) => {
    await expect(validateOpenTarget(target, existingFileStat)).rejects.toThrow(/desktop\.launch/);
  });

  it("accepts an existing folder on disk and an existing document path", async () => {
    const dir = await mkdtemp(join(tmpdir(), "bypilot-open-"));
    try {
      await expect(validateOpenTarget(dir)).resolves.toEqual({ kind: "path", target: dir });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    await expect(
      validateOpenTarget("C:\\Users\\owner\\Documents\\notes.pdf", existingFileStat),
    ).resolves.toEqual({
      kind: "path",
      target: "C:\\Users\\owner\\Documents\\notes.pdf",
    });
    await expect(
      validateOpenTarget("C:\\Users\\owner\\Documents\\missing.pdf", async () => {
        throw new Error("ENOENT");
      }),
    ).rejects.toThrow(/does not exist/i);
  });
});

describe("computeSnapBounds", () => {
  const workArea = { x: -1920, y: 0, width: 1920, height: 1040 };

  it("computes exact halves, quadrants, and center including negative monitor offsets", () => {
    expect(computeSnapBounds(workArea, "left")).toEqual({
      x: -1920,
      y: 0,
      width: 960,
      height: 1040,
    });
    expect(computeSnapBounds(workArea, "right")).toEqual({
      x: -960,
      y: 0,
      width: 960,
      height: 1040,
    });
    expect(computeSnapBounds(workArea, "top")).toEqual({
      x: -1920,
      y: 0,
      width: 1920,
      height: 520,
    });
    expect(computeSnapBounds(workArea, "bottom")).toEqual({
      x: -1920,
      y: 520,
      width: 1920,
      height: 520,
    });
    expect(computeSnapBounds(workArea, "top-left")).toEqual({
      x: -1920,
      y: 0,
      width: 960,
      height: 520,
    });
    expect(computeSnapBounds(workArea, "top-right")).toEqual({
      x: -960,
      y: 0,
      width: 960,
      height: 520,
    });
    expect(computeSnapBounds(workArea, "bottom-left")).toEqual({
      x: -1920,
      y: 520,
      width: 960,
      height: 520,
    });
    expect(computeSnapBounds(workArea, "bottom-right")).toEqual({
      x: -960,
      y: 520,
      width: 960,
      height: 520,
    });
    expect(computeSnapBounds(workArea, "center")).toEqual({
      x: -1680,
      y: 130,
      width: 1440,
      height: 780,
    });
  });
});

describe("filterOcrMatches", () => {
  const box = (text: string, x = 0.5): ByPilotOcrBox => ({
    text,
    x,
    y: 0.5,
    width: 0.1,
    height: 0.05,
  });

  it("prioritizes exact matches, then word-boundary matches, then substring matches", () => {
    const boxes = [
      box("Autosave enabled", 0.1),
      box("Click Save now", 0.2),
      box("Cancel", 0.3),
      box("save", 0.4),
      box("Save!", 0.5),
      box("SAVE", 0.6),
      box("Unsaved draft", 0.7),
    ];
    const filtered = filterOcrMatches(boxes, "Save");
    expect(filtered.map((b) => b.text)).toEqual([
      "save",
      "SAVE",
      "Click Save now",
      "Save!",
      "Autosave enabled",
      "Unsaved draft",
    ]);
  });

  it("returns all boxes capped at 500 when query is omitted or blank", () => {
    const boxes = Array.from({ length: 620 }, (_, i) => box(`item-${i}`));
    expect(filterOcrMatches(boxes)).toHaveLength(500);
    expect(filterOcrMatches(boxes, "   ")).toHaveLength(500);
    expect(filterOcrMatches(boxes, "item")).toHaveLength(500);
  });

  it("handles regex special characters and Unicode word boundaries safely", () => {
    const boxes = [box("C++ guide"), box("C++"), box("myC++lib"), box("Şifre"), box("Şifre gir")];
    expect(filterOcrMatches(boxes, "C++").map((b) => b.text)).toEqual([
      "C++",
      "C++ guide",
      "myC++lib",
    ]);
    expect(filterOcrMatches(boxes, "şifre").map((b) => b.text)).toEqual(["Şifre", "Şifre gir"]);
  });

  it("matches Turkish diacritics insensitively across dotted/dotless I and accented letters", () => {
    const boxes: ByPilotOcrBox[] = [
      { text: "Müşteri:", x: 0.1, y: 0.2, width: 0.1, height: 0.03 },
      { text: "NOT KAYDEDİLDİ", x: 0.2, y: 0.2, width: 0.2, height: 0.03 },
      { text: "Fatura Kontrolü", x: 0.3, y: 0.2, width: 0.2, height: 0.03 },
      { text: "TAŞINDI: Tamamlandı", x: 0.4, y: 0.2, width: 0.2, height: 0.03 },
      { text: "Şifre", x: 0.5, y: 0.2, width: 0.1, height: 0.03 },
      { text: "sifre", x: 0.6, y: 0.2, width: 0.1, height: 0.03 },
    ];
    expect(filterOcrMatches(boxes, "musteri").map((b) => b.text)).toEqual(["Müşteri:"]);
    expect(filterOcrMatches(boxes, "NOT KAYDEDILDI").map((b) => b.text)).toEqual([
      "NOT KAYDEDİLDİ",
    ]);
    expect(filterOcrMatches(boxes, "Fatura Kontrolu").map((b) => b.text)).toEqual([
      "Fatura Kontrolü",
    ]);
    expect(filterOcrMatches(boxes, "TASINDI").map((b) => b.text)).toEqual(["TAŞINDI: Tamamlandı"]);
    // Exact raw match ranks ahead of folded match when both exist
    expect(filterOcrMatches(boxes, "Şifre").map((b) => b.text)).toEqual(["Şifre", "sifre"]);
    expect(filterOcrMatches(boxes, "sifre").map((b) => b.text)).toEqual(["sifre", "Şifre"]);
  });
});

describe("ByPilotWindowsWorker RPC and validation", () => {
  it("validates windowAction and pointerAction arguments before dispatching", async () => {
    const executor = vi.fn(async () => ({ ok: true, verified: true }));
    const pilot = createByPilotWindows({ executor });

    await expect(pilot.windowAction({ windowId: "abc", action: "focus" })).rejects.toThrow(
      /windowId/i,
    );
    await expect(pilot.windowAction({ windowId: "123", action: "snap" })).rejects.toThrow(
      /position/i,
    );
    await expect(pilot.windowAction({ windowId: "123", action: "move", x: 10 })).rejects.toThrow(
      /y must be/i,
    );
    await expect(
      pilot.windowAction({ windowId: "123", action: "resize", width: 20, height: 200 }),
    ).rejects.toThrow(/width/i);

    await expect(
      pilot.pointerAction({ target: "window", action: "click", x: 0.5, y: 0.5 }),
    ).rejects.toThrow(/windowId/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "click", x: 1.2, y: 0.5 }),
    ).rejects.toThrow(/between 0 and 1/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "drag", x: 0.1, y: 0.2 }),
    ).rejects.toThrow(/toX/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "type", text: "hi\0there" }),
    ).rejects.toThrow(/NUL/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "type", text: "a".repeat(10_001) }),
    ).rejects.toThrow(/10000/);
    await expect(
      pilot.pointerAction({ target: "screen", action: "press", keys: "Alt+F4" }),
    ).rejects.toThrow(/forbidden/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "scroll", amount: 99 }),
    ).rejects.toThrow(/amount/i);

    await expect(
      pilot.windowAction({ windowId: "123", action: "move-to-monitor" }),
    ).rejects.toThrow(/monitor/i);
    await expect(
      pilot.windowAction({ windowId: "123", action: "move-to-monitor", monitor: 17 }),
    ).rejects.toThrow(/monitor/i);
    await expect(
      pilot.windowAction({ windowId: "123", action: "move-to-monitor", monitor: 0.5 }),
    ).rejects.toThrow(/monitor/i);
    await expect(
      pilot.windowAction({
        windowId: "123",
        action: "move-to-monitor",
        monitor: 0,
        position: "diagonal" as never,
      }),
    ).rejects.toThrow(/position/i);
    await expect(
      pilot.windowAction({ windowId: "123", action: "focus", monitor: 0 }),
    ).rejects.toThrow(/move-to-monitor/i);

    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "" }),
    ).rejects.toThrow(/non-empty/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "a".repeat(10_001) }),
    ).rejects.toThrow(/10000/);
    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "bad\0paste" }),
    ).rejects.toThrow(/NUL/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "ok", x: 0.5 }),
    ).rejects.toThrow(/y must be/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "ok", x: 1.5, y: 0.5 }),
    ).rejects.toThrow(/between 0 and 1/i);

    await expect(pilot.systemAction({ action: "status", level: 50 })).rejects.toThrow(/status/i);
    await expect(pilot.systemAction({ action: "set-volume" })).rejects.toThrow(/level/i);
    await expect(pilot.systemAction({ action: "set-volume", level: 101 })).rejects.toThrow(
      /level/i,
    );
    await expect(
      pilot.systemAction({ action: "set-volume", level: 50, muted: true }),
    ).rejects.toThrow(/muted/i);
    await expect(pilot.systemAction({ action: "set-mute" })).rejects.toThrow(/boolean/i);
    await expect(
      pilot.systemAction({ action: "set-mute", muted: true, level: 10 }),
    ).rejects.toThrow(/level/i);
    await expect(pilot.systemAction({ action: "set-brightness", level: -1 })).rejects.toThrow(
      /level/i,
    );
    await expect(pilot.systemAction({ action: "reboot" as never })).rejects.toThrow(/unsupported/i);

    await expect(pilot.findFiles({ query: "   " })).rejects.toThrow(/query/i);
    await expect(pilot.findFiles({ query: "bad\nquery" })).rejects.toThrow(/query/i);
    await expect(pilot.findFiles({ query: "doc", folder: "relative/dir" })).rejects.toThrow(
      /absolute/i,
    );
    await expect(pilot.findFiles({ query: "doc", limit: 101 })).rejects.toThrow(/limit/i);
    await expect(pilot.listApps({ limit: 201 })).rejects.toThrow(/limit/i);
    await expect(pilot.ocrScreen({ scope: "bogus" as never })).rejects.toThrow(/scope/i);
    await expect(pilot.ocrScreen({ windowId: "bad" })).rejects.toThrow(/windowId/i);

    expect(executor).not.toHaveBeenCalled();
  });

  it("rejects findFiles when folder does not exist or is a file instead of a directory", async () => {
    const executor = vi.fn(async () => ({ ok: true, files: [] }));
    const pilotFile = createByPilotWindows({
      executor,
      statPath: async () => ({ isFile: () => true, isDirectory: () => false }),
    });
    await expect(
      pilotFile.findFiles({ query: "report", folder: "C:\\Users\\owner\\notes.txt" }),
    ).rejects.toThrow(/directory/i);

    const pilotMissing = createByPilotWindows({
      executor,
      statPath: async () => {
        throw new Error("ENOENT");
      },
    });
    await expect(
      pilotMissing.findFiles({ query: "report", folder: "C:\\Users\\owner\\missing" }),
    ).rejects.toThrow(/does not exist/i);
    expect(executor).not.toHaveBeenCalled();
  });

  it("round-trips listWindows, windowAction, captureScreen, pointerAction, and openTarget", async () => {
    const seen: ByPilotWorkerRequest[] = [];
    const png = (await encodePng(1280, 720, new Uint8Array(1280 * 720 * 3))).toString("base64");
    const pilot = createByPilotWindows({
      executor: async (req) => {
        seen.push(req);
        switch (req.op) {
          case "listWindows":
            return {
              ok: true,
              windows: [
                {
                  id: "65536",
                  title: "Untitled - Notepad",
                  app: "notepad.exe",
                  pid: 4242,
                  minimized: false,
                  maximized: false,
                  foreground: true,
                  bounds: { x: 100, y: 200, width: 800, height: 600 },
                },
              ],
            };
          case "windowAction":
            return req.input.action === "close"
              ? {
                  ok: true,
                  verified: false,
                  delivery: "delivered_unverified",
                  code: "delivered_unverified",
                  message: "Close request sent; window is still open.",
                }
              : { ok: true, verified: true, delivery: "delivered_verified" };
          case "captureScreen":
            return {
              ok: true,
              data: png,
              windows: [],
              matches: [],
              width: 1280,
              height: 720,
              bounds: { x: 0, y: 0, width: 2560, height: 1440 },
              monitor: 0,
            };
          case "pointerAction":
            return req.input.action === "drag"
              ? {
                  ok: false,
                  verified: false,
                  delivery: "delivered_unverified",
                  code: "owner_takeover",
                  message: "Stopped because you moved the mouse or pressed Escape.",
                }
              : { ok: true, verified: true, delivery: "delivered_verified" };
          case "openTarget":
            return { ok: true, verified: true, delivery: "delivered_verified" };
        }
      },
    });

    const wins = await pilot.listWindows("notepad");
    expect(wins).toHaveLength(1);
    expect(wins[0].app).toBe("notepad.exe");

    const snap = await pilot.windowAction({
      windowId: "65536",
      pid: 4242,
      app: "notepad",
      action: "snap",
      position: "right",
    });
    expect(snap).toEqual({ ok: true, verified: true, delivery: "delivered_verified" });

    const closeRes = await pilot.windowAction({ windowId: "65536", action: "close" });
    expect(closeRes.ok).toBe(true);
    expect(closeRes.verified).toBe(false);
    expect(closeRes.delivery).toBe("delivered_unverified");

    const shot = await pilot.captureScreen({ windowId: "65536", pid: 4242 });
    expect(shot).toEqual({
      data: png,
      masked: true,
      width: 1280,
      height: 720,
      bounds: { x: 0, y: 0, width: 2560, height: 1440 },
      monitor: 0,
    });

    const press = await pilot.pointerAction({
      target: "window",
      windowId: "65536",
      action: "press",
      keys: "Ctrl+Shift+S",
    });
    expect(press.ok).toBe(true);
    const pressReq = seen.find(
      (r): r is Extract<ByPilotWorkerRequest, { op: "pointerAction" }> =>
        r.op === "pointerAction" && r.input.action === "press",
    );
    expect(pressReq?.input.parsedKeys).toEqual(["ctrl", "shift", "s"]);
    for (const [keys, character] of [
      ["plus", "+"],
      ["equal", "="],
      ["?", "?"],
      ["quote", "'"],
    ]) {
      await pilot.pointerAction({ target: "screen", action: "press", keys });
      expect(seen.at(-1)).toMatchObject({ input: { parsedKeys: [character] } });
    }

    const typed = await pilot.pointerAction({
      target: "window",
      windowId: "65536",
      action: "type",
      text: "Merhaba ğüşıöçİı",
    });
    expect(typed.ok).toBe(true);

    const drag = await pilot.pointerAction({
      target: "screen",
      monitor: 0,
      action: "drag",
      x: 0.2,
      y: 0.2,
      toX: 0.8,
      toY: 0.8,
    });
    expect(drag).toMatchObject({ ok: false, code: "owner_takeover" });

    const opened = await pilot.openTarget({ target: "https://example.com" });
    expect(opened.ok).toBe(true);
  });

  it("round-trips ocrScreen, listApps, findFiles, listMonitors, systemAction, move-to-monitor, and paste", async () => {
    const seen: ByPilotWorkerRequest[] = [];
    const pilot = createByPilotWindows({
      statPath: async () => ({ isFile: () => false, isDirectory: () => true }),
      executor: async (req) => {
        seen.push(req);
        switch (req.op) {
          case "ocrScreen":
            return {
              ok: true,
              engine: "native",
              scope: req.input.scope,
              width: 1920,
              height: 1080,
              monitor: 0,
              bounds: { x: 0, y: 0, width: 1920, height: 1080 },
              windows: [],
              matches: [
                { text: "Autosave", x: 0.1, y: 0.1, width: 0.1, height: 0.04 },
                { text: "Save Changes", x: 0.5, y: 0.2, width: 0.2, height: 0.04 },
                { text: "Save", x: 1.2, y: -0.1, width: 0.08, height: 0.04 },
              ],
            };
          case "listApps":
            return {
              ok: true,
              apps: [
                {
                  name: "Notepad",
                  executable: "notepad.exe",
                  path: "C:\\Windows\\System32\\notepad.exe",
                },
                { name: "Calculator", executable: null, path: null },
              ],
            };
          case "findFiles":
            return {
              ok: true,
              files: [
                {
                  name: "quarterly-report.pdf",
                  path: "C:\\Users\\owner\\Documents\\quarterly-report.pdf",
                  kind: "file",
                  sizeBytes: 4096,
                  modifiedAt: "2026-04-01T12:00:00.000Z",
                },
                {
                  name: "reports",
                  path: "C:\\Users\\owner\\Documents\\reports",
                  kind: "directory",
                  sizeBytes: null,
                  modifiedAt: "2026-03-31T10:00:00.000Z",
                },
              ],
            };
          case "listMonitors":
            return {
              ok: true,
              monitors: [
                {
                  index: 0,
                  name: "\\\\.\\DISPLAY1",
                  primary: true,
                  scaleFactor: 1.5,
                  bounds: { x: 0, y: 0, width: 2560, height: 1440 },
                  workArea: { x: 0, y: 0, width: 2560, height: 1392 },
                },
                {
                  index: 1,
                  name: null,
                  primary: false,
                  scaleFactor: 1,
                  bounds: { x: 2560, y: 0, width: 1920, height: 1080 },
                  workArea: { x: 2560, y: 0, width: 1920, height: 1040 },
                },
              ],
            };
          case "systemAction":
            if (req.input.action === "set-brightness") {
              return {
                ok: false,
                verified: false,
                delivery: "not_delivered",
                code: "brightness_unsupported",
                message: "Display brightness control is not supported on this monitor.",
              };
            }
            if (req.input.action === "set-volume") {
              return {
                ok: true,
                verified: true,
                delivery: "delivered_verified",
                system: { volumePercent: req.input.level, muted: false },
              };
            }
            if (req.input.action === "set-mute") {
              return {
                ok: true,
                verified: true,
                delivery: "delivered_verified",
                system: { volumePercent: 40, muted: req.input.muted },
              };
            }
            return {
              ok: true,
              verified: true,
              delivery: "delivered_verified",
              system: {
                volumePercent: 40,
                muted: false,
                brightnessPercent: null,
                batteryPercent: null,
                charging: null,
                cpuLoadPercent: 12.5,
                memoryUsedPercent: 55.2,
                memoryTotalBytes: 34_359_738_368,
                memoryAvailableBytes: 15_393_162_788,
                monitorsCount: 2,
              },
            };
          case "windowAction":
            return { ok: true, verified: true, delivery: "delivered_verified" };
          case "pointerAction":
            return { ok: true, verified: true, delivery: "delivered_verified" };
          default:
            return { ok: true };
        }
      },
    });

    const ocr = await pilot.ocrScreen({ scope: "screen", monitor: 0, query: "save" });
    expect(ocr.engine).toBe("native");
    expect(ocr.scope).toBe("screen");
    expect(ocr.width).toBe(1920);
    expect(ocr.height).toBe(1080);
    expect(ocr.matches).toEqual([
      { text: "Save", x: 1, y: 0, width: 0.08, height: 0.04 },
      { text: "Save Changes", x: 0.5, y: 0.2, width: 0.2, height: 0.04 },
      { text: "Autosave", x: 0.1, y: 0.1, width: 0.1, height: 0.04 },
    ]);

    const apps = await pilot.listApps({ query: "note", limit: 10 });
    expect(apps).toEqual([
      {
        name: "Notepad",
        executable: "notepad.exe",
        path: "C:\\Windows\\System32\\notepad.exe",
      },
    ]);
    // Second call with a different query reuses the 60s in-memory cache without re-dispatching
    const calcApps = await pilot.listApps({ query: "calc", limit: 10 });
    expect(calcApps).toEqual([{ name: "Calculator" }]);
    expect(seen.filter((r) => r.op === "listApps")).toHaveLength(1);
    // Closing invalidates the cache
    pilot.close();
    const afterClose = await pilot.listApps({ limit: 10 });
    expect(afterClose.map((a) => a.name)).toEqual(["Calculator", "Notepad"]);
    expect(seen.filter((r) => r.op === "listApps")).toHaveLength(2);

    const files = await pilot.findFiles({
      query: "report",
      limit: 10,
    });
    expect(files).toEqual([
      {
        name: "quarterly-report.pdf",
        path: "C:\\Users\\owner\\Documents\\quarterly-report.pdf",
        kind: "file",
        sizeBytes: 4096,
        modifiedAt: "2026-04-01T12:00:00.000Z",
      },
      {
        name: "reports",
        path: "C:\\Users\\owner\\Documents\\reports",
        kind: "directory",
        modifiedAt: "2026-03-31T10:00:00.000Z",
      },
    ]);

    const monitors = await pilot.listMonitors();
    expect(monitors).toHaveLength(2);
    expect(monitors[0]).toMatchObject({
      index: 0,
      name: "\\\\.\\DISPLAY1",
      primary: true,
      scaleFactor: 1.5,
    });
    expect(monitors[1]).toEqual({
      index: 1,
      primary: false,
      scaleFactor: 1,
      bounds: { x: 2560, y: 0, width: 1920, height: 1080 },
      workArea: { x: 2560, y: 0, width: 1920, height: 1040 },
    });

    const status = await pilot.systemAction({ action: "status" });
    expect(status.ok).toBe(true);
    expect(status.system).toEqual({
      volumePercent: 40,
      muted: false,
      cpuLoadPercent: 12.5,
      memoryUsedPercent: 55.2,
      memoryTotalBytes: 34_359_738_368,
      memoryAvailableBytes: 15_393_162_788,
      monitorsCount: 2,
    });

    const vol = await pilot.systemAction({ action: "set-volume", level: 65 });
    expect(vol).toMatchObject({
      ok: true,
      verified: true,
      system: { volumePercent: 65, muted: false },
    });

    const mute = await pilot.systemAction({ action: "set-mute", muted: true });
    expect(mute).toMatchObject({ ok: true, verified: true, system: { muted: true } });

    const bright = await pilot.systemAction({ action: "set-brightness", level: 70 });
    expect(bright).toEqual({
      ok: false,
      verified: false,
      delivery: "not_delivered",
      code: "brightness_unsupported",
      message: "Display brightness control is not supported on this monitor.",
    });

    const moved = await pilot.windowAction({
      windowId: "65536",
      action: "move-to-monitor",
      monitor: 1,
      position: "left",
    });
    expect(moved.ok).toBe(true);

    const pasted = await pilot.pointerAction({
      target: "window",
      windowId: "65536",
      action: "paste",
      x: 0.5,
      y: 0.4,
      text: "Hello pasted unicode: ğüşıöç",
    });
    expect(pasted.ok).toBe(true);

    expect(seen.map((r) => r.op)).toEqual([
      "ocrScreen",
      "listApps",
      "listApps",
      "findFiles",
      "listMonitors",
      "systemAction",
      "systemAction",
      "systemAction",
      "systemAction",
      "windowAction",
      "pointerAction",
    ]);
  });

  it("throws a clear error when Windows OCR is unavailable", async () => {
    const pilot = createByPilotWindows({
      executor: async () => ({
        ok: false,
        code: "ocr_unavailable",
        message: "Windows OCR is unavailable on this machine.",
      }),
    });
    await expect(pilot.ocrScreen({ scope: "screen" })).rejects.toThrow(
      "Windows OCR is unavailable on this machine.",
    );
  });

  it("reports the foreground virtual desktop only when the worker returned a real GUID", async () => {
    const id = "319E20BB-B96A-4188-9C08-CAA2BE2A2555";
    const inventory = (virtualDesktopId: unknown) =>
      createByPilotWindows({
        executor: async () => ({ ok: true, monitors: [], virtualDesktopId }),
      }).monitorInventory();
    const result = await inventory(id);
    expect(result).toEqual({ monitors: [], virtualDesktopId: id.toLowerCase() });
    expect(DesktopControlResponseSchema.parse(result)).toEqual(result);
    for (const unavailable of [
      null,
      undefined,
      "",
      "unknown",
      "00000000-0000-0000-0000-000000000000",
      "ffffffff-ffff-ffff-ffff-ffffffffffff",
    ])
      expect(await inventory(unavailable)).toEqual({ monitors: [] });
  });

  it("reuses one hidden PowerShell worker, restarts after timeout, and closes cleanly", async () => {
    let hangFirst = true;
    const spawner = fakeWorkerSpawner((req) => {
      if (hangFirst) return undefined;
      if (req.op === "listWindows") return { ok: true, windows: [] };
      return { ok: true, verified: true };
    });
    const worker = new ByPilotWindowsWorker({
      spawnChild: spawner.spawn,
      platform: "win32",
      timeoutMs: 30,
      idleMs: 60_000,
    });

    await expect(worker.listWindows()).rejects.toThrow(/timed out/i);
    expect(spawner.spawned).toHaveLength(1);
    expect(spawner.spawned[0].args).toEqual(
      expect.arrayContaining(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden"]),
    );
    expect(spawner.spawned[0].child.exitCode).toBe(1);

    hangFirst = false;
    await expect(worker.listWindows()).resolves.toEqual([]);
    await expect(worker.windowAction({ windowId: "42", action: "focus" })).resolves.toMatchObject({
      ok: true,
    });
    expect(spawner.spawned).toHaveLength(2);
    expect(spawner.spawned[1].requests).toHaveLength(2);

    worker.close();
    expect(spawner.spawned[1].child.exitCode).toBe(1);
  });

  it("rejects execution on non-Windows platforms when no mock executor is provided", async () => {
    const worker = createByPilotWindows({ platform: "linux" });
    await expect(worker.listWindows()).rejects.toThrow(/only supported on Windows/i);
  });
});

it("shares concurrent inventory scans across queries and never caches failed or stale results", async () => {
  const old = Promise.withResolvers<unknown>();
  const executor = vi
    .fn(async (): Promise<unknown> => ({
      ok: true,
      apps: [{ name: "Terminal" }, { name: "Notepad" }],
    }))
    .mockRejectedValueOnce(new Error("failed"))
    .mockReturnValueOnce(old.promise);
  const pilot = createByPilotWindows({ executor });
  await expect(pilot.listApps()).rejects.toThrow("failed");
  const pending = pilot.listApps();
  pilot.close();
  const [term, note] = await Promise.all([
    pilot.listApps({ query: "term" }),
    pilot.listApps({ query: "note" }),
  ]);
  expect(term).toEqual([{ name: "Terminal" }]);
  expect(note).toEqual([{ name: "Notepad" }]);
  term[0].name = "Changed";
  old.resolve({ ok: true, apps: [{ name: "Stale" }] });
  await pending;
  expect(await pilot.listApps()).toEqual([{ name: "Notepad" }, { name: "Terminal" }]);
  expect(executor).toHaveBeenCalledTimes(3);
});

it.runIf(process.platform === "win32")(
  "uses the target layout and releases only held keys after a partial Windows shortcut",
  async () => {
    // Replace both native calls before compiling. No real keyboard or window access.
    const source = WINDOWS_BYPILOT_CSHARP.replace(
      /^ +\[DllImport[^\n]*extern uint SendInput\([^;]+;/m,
      `
        static int accepted;
        static List<string> events = new List<string>();
        static uint SendInput(uint count, INPUT[] inputs, int size) {
          int sent = Math.Min(accepted, (int)count);
          accepted = int.MaxValue;
          for (int i = 0; i < sent; i++) {
            if (inputs[i].type == 0) { events.Add("M" + (inputs[i].u.mi.dwFlags & 0x7E)); continue; }
            var k = inputs[i].u.ki;
            events.Add(((k.dwFlags & 2) == 0 ? "+" : "-") +
              (k.wVk != 0 ? k.wVk.ToString() : "U" + k.wScan));
          }
          return (uint)sent;
        }
        public static string Simulate(string chord, int limit) {
          accepted = limit;
          events.Clear();
          var inputs = BuildChord(chord.Split(' '), new IntPtr(42));
          if (inputs == null) return "invalid";
          SendChord(inputs);
          return String.Join(" ", events);
        }
        public static string SimulateHold(string chord, int holdMs, string stopped) {
          accepted = int.MaxValue;
          events.Clear();
          SendChord(BuildChord(chord.Split(' '), new IntPtr(42)), holdMs, stopped);
          return String.Join(" ", events);
        }
        public static string SimulateClick(string modifiers, string action, int holdMs) {
          accepted = int.MaxValue;
          events.Clear();
          WithModifiers(modifiers.Split(' '), () => {
            uint count;
            return (int)SendClick(0, 0, action, holdMs, null, out count);
          });
          return String.Join(" ", events);
        }`,
    ).replace(
      /^ +\[DllImport[^\n]*extern short VkKeyScanExW\([^;]+;/m,
      `
        static short VkKeyScanExW(char ch, IntPtr layout) {
          if (layout.ToInt32() != 42) throw new Exception("Wrong window layout");
          if (ch == '=') return 0x130;
          if (ch == '@') return 0x651;
          return -1;
        }`,
    );
    expect(source).not.toMatch(/extern (uint SendInput|short VkKeyScanExW)/);
    const script = `$ErrorActionPreference='Stop'
      Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())))
      [BycodaByPilot]::Simulate('+', 10)
      [BycodaByPilot]::Simulate('=', 10)
      [BycodaByPilot]::Simulate('ctrl @', 3)
      [BycodaByPilot]::Simulate('ctrl @', 4)
      [BycodaByPilot]::Simulate('shift =', 1)
      [BycodaByPilot]::Simulate('?', 10)
      [BycodaByPilot]::Simulate('ctrl ?', 10)
      [BycodaByPilot]::SimulateHold('shift =', 60, '')
      [BycodaByPilot]::SimulateHold('ctrl =', 8000, 'Z:/no-such-permit')
      [BycodaByPilot]::SimulateHold('down', 600, '')
      [BycodaByPilot]::SimulateClick('shift ctrl', 'click', 0)
      [BycodaByPilot]::SimulateClick('win', 'right-click', 60)`;
    const output = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { windowsHide: true, timeout: 25000 },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
      child.stdin?.end(Buffer.from(source).toString("base64") + "\n");
    });
    const lines = output.trim().split(/\r?\n/);
    // A held key repeats, and its last event is the release.
    expect(lines.splice(9, 1)[0]).toMatch(/^\+40( \+40)+ -40$/);
    expect(lines).toEqual([
      "+107 -107",
      "+16 +48 -48 -16",
      "+17 +18 +81 -81 -18 -17",
      "+17 +18 +81 -81 -18 -17",
      "+16 -16",
      "+U63 -U63",
      "invalid",
      "+16 +48 -48 -16",
      // The owner's stop ends the hold at once and still releases both keys.
      "+17 +16 +48 -48 -16 -17",
      "+16 +17 M0 M2 M4 -17 -16",
      "+91 M0 M8 M16 -91",
    ]);
  },
  30000,
);

it.runIf(process.platform === "win32")(
  "hands every gesture field to the Windows worker, which sends nothing to a missing window",
  async () => {
    const worker = createByPilotWindows({ timeoutMs: 60_000 });
    const target = { target: "window", windowId: "1", app: "none", x: 0.1, y: 0.1 } as const;
    const gestures: Partial<Parameters<typeof worker.pointerAction>[0]>[] = [
      { action: "click" },
      { action: "click", modifiers: ["shift", "win"], holdMs: 100 },
      { action: "drag", toX: 0.5, toY: 0.5 },
      { action: "drag", toX: 0.5, toY: 0.5, via: [{ x: 0.2, y: 0.3 }], button: "middle" },
    ];
    try {
      for (const gesture of gestures)
        expect(
          await worker.pointerAction({ action: "click", ...target, ...gesture }),
        ).toMatchObject({ ok: false, delivery: "not_delivered", code: "window_not_found" });
    } finally {
      worker.close();
    }
  },
  90_000,
);

it.runIf(process.platform === "win32")(
  "lists live top-level windows on Windows and shuts down the persistent worker cleanly",
  async () => {
    // The first call compiles the worker, which took more than 20 s on a busy Windows runner.
    const worker = createByPilotWindows({ timeoutMs: 60_000 });
    try {
      const windows = await worker.listWindows();
      expect(Array.isArray(windows)).toBe(true);
      expect(windows.length).toBeLessThanOrEqual(200);
      for (const win of windows) {
        expect(win.id).toMatch(/^\d+$/);
        expect(win.title.length).toBeGreaterThan(0);
        expect(win.app.length).toBeGreaterThan(0);
        expect(win.pid).toBeGreaterThan(0);
        expect(typeof win.minimized).toBe("boolean");
        expect(typeof win.maximized).toBe("boolean");
        expect(typeof win.foreground).toBe("boolean");
        expect(win.bounds.width).toBeGreaterThanOrEqual(0);
        expect(win.bounds.height).toBeGreaterThanOrEqual(0);
      }

      // Second call reuses the already-compiled worker and verifies empty array serialization.
      const started = performance.now();
      const empty = await worker.listWindows("__bycoda_nonexistent_app_99999__");
      expect(empty).toEqual([]);
      expect(performance.now() - started).toBeLessThan(2000);

      // Verify full-monitor screen capture returns a valid, bounded PNG in memory only.
      const screen = await worker.captureScreen({ monitor: 0, maxDimension: 1280 });
      const pngBytes = Buffer.from(screen.data, "base64");
      expect(pngBytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(pngBytes.length).toBeLessThanOrEqual(512 * 1024);
      expect(screen.width).toBeGreaterThan(0);
      expect(screen.width).toBeLessThanOrEqual(1280);
      expect(screen.height).toBeGreaterThan(0);
      expect(screen.height).toBeLessThanOrEqual(1280);
      expect(screen.bounds.width).toBeGreaterThan(0);
      expect(screen.bounds.height).toBeGreaterThan(0);

      // Verify live monitor enumeration returns at least one primary display with valid bounds & scale.
      const monitors = await worker.listMonitors();
      expect(monitors.length).toBeGreaterThanOrEqual(1);
      expect(monitors.some((m) => m.primary)).toBe(true);
      for (const mon of monitors) {
        expect(mon.index).toBeGreaterThanOrEqual(0);
        expect(mon.bounds.width).toBeGreaterThan(0);
        expect(mon.bounds.height).toBeGreaterThan(0);
        expect(mon.workArea.width).toBeGreaterThan(0);
        expect(mon.workArea.height).toBeGreaterThan(0);
        if (mon.scaleFactor !== undefined) {
          expect(mon.scaleFactor).toBeGreaterThan(0);
        }
      }

      // Verify installed application enumeration honors limit and returns non-empty names.
      const apps = await worker.listApps({ limit: 5 });
      expect(apps.length).toBeGreaterThan(0);
      expect(apps.length).toBeLessThanOrEqual(5);
      for (const app of apps) {
        expect(app.name.length).toBeGreaterThan(0);
      }

      // Verify read-only system status returns live memory, CPU, and monitor metrics.
      const sys = await worker.systemAction({ action: "status" });
      expect(sys.ok).toBe(true);
      expect(sys.verified).toBe(true);
      expect(sys.system).toBeDefined();
      expect(sys.system?.monitorsCount).toBe(monitors.length);
      for (const radio of [sys.system?.wifiEnabled, sys.system?.bluetoothEnabled])
        expect(["boolean", "undefined"]).toContain(typeof radio);
      expect(sys.system?.memoryTotalBytes).toBeGreaterThan(0);
      expect(sys.system?.memoryAvailableBytes).toBeGreaterThanOrEqual(0);
      expect(sys.system?.memoryUsedPercent).toBeGreaterThanOrEqual(0);
      expect(sys.system?.memoryUsedPercent).toBeLessThanOrEqual(100);
      if (sys.system?.cpuLoadPercent !== undefined) {
        expect(sys.system.cpuLoadPercent).toBeGreaterThanOrEqual(0);
        expect(sys.system.cpuLoadPercent).toBeLessThanOrEqual(100);
      }
      if (sys.system?.volumePercent !== undefined) {
        expect(sys.system.volumePercent).toBeGreaterThanOrEqual(0);
        expect(sys.system.volumePercent).toBeLessThanOrEqual(100);
      }

      // Verify bounded file search finds matching files while skipping node_modules/.git noise.
      const tempDir = await mkdtemp(join(tmpdir(), "bypilot-find-"));
      try {
        const deep = join(tempDir, ...Array.from({ length: 12 }, (_, i) => "d" + i));
        await mkdir(deep, { recursive: true });
        await mkdir(join(tempDir, "node_modules", "pkg"), { recursive: true });
        await writeFile(join(deep, "bypilot-smoke-note.txt"), "hello", "utf8");
        await writeFile(
          join(tempDir, "node_modules", "pkg", "bypilot-smoke-ignored.txt"),
          "skip",
          "utf8",
        );
        const found = await worker.findFiles({
          query: "bypilot-smoke",
          folder: tempDir,
          limit: 10,
        });
        expect(found).toHaveLength(1);
        expect(found[0]).toMatchObject({
          name: "bypilot-smoke-note.txt",
          kind: "file",
          sizeBytes: 5,
        });
        const skipped = await worker.searchFiles({ query: "absent", folder: tempDir });
        expect(skipped.fileSearch).toMatchObject({ partial: true, reasons: ["skipped"] });
        const complete = await worker.searchFiles({ query: "absent", folder: deep });
        expect(complete.fileSearch).toEqual({
          partial: false,
          indexed: false,
          visited: 1,
          reasons: [],
        });
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }

      // Verify native Windows WinRT OCR runs on monitor 0 and returns normalized boxes in [0, 1].
      const ocr = await worker.ocrScreen({ scope: "screen", monitor: 0 });
      expect(ocr.engine).toBe("native");
      expect(ocr.scope).toBe("screen");
      expect(ocr.width).toBeGreaterThan(0);
      expect(ocr.height).toBeGreaterThan(0);
      expect(typeof ocr.fullText).toBe("string");
      expect(Array.isArray(ocr.matches)).toBe(true);
      for (const box of ocr.matches) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x).toBeLessThanOrEqual(1);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeLessThanOrEqual(1);
        expect(box.width).toBeGreaterThanOrEqual(0);
        expect(box.width).toBeLessThanOrEqual(1);
        expect(box.height).toBeGreaterThanOrEqual(0);
        expect(box.height).toBeLessThanOrEqual(1);
      }
    } finally {
      worker.close();
    }
  },
  // Compiles and starts a real worker; a loaded Windows runner needs more than 45 seconds.
  120_000,
);
