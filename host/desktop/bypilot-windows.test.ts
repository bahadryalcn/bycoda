import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  ByPilotWindowsWorker,
  computeSnapBounds,
  createByPilotWindows,
  parseByPilotKeys,
  validateOpenTarget,
  type ByPilotChild,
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
    await expect(validateOpenTarget(target, existingFileStat)).rejects.toThrow(
      /executable or script/i,
    );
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

    expect(executor).not.toHaveBeenCalled();
  });

  it("round-trips listWindows, windowAction, captureScreen, pointerAction, and openTarget", async () => {
    const seen: ByPilotWorkerRequest[] = [];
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
              data: "iVBORw0KGgo=",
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
      data: "iVBORw0KGgo=",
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

it.runIf(process.platform === "win32")(
  "lists live top-level windows on Windows and shuts down the persistent worker cleanly",
  async () => {
    const worker = createByPilotWindows({ timeoutMs: 20_000 });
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
    } finally {
      worker.close();
    }
  },
  30_000,
);
