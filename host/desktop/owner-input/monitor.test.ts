import { EventEmitter } from "node:events";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOwnerInputMonitor,
  DEFAULT_OWNER_INPUT_LINGER_MS,
  MACOS_OWNER_INPUT_JXA,
  WINDOWS_OWNER_INPUT_CSHARP,
  WINDOWS_OWNER_INPUT_SCRIPT,
  type OwnerInputChild,
  type OwnerInputEvent,
  type OwnerInputMonitorState,
  type OwnerInputUnavailableReason,
} from "./index";

interface FakeWatcherHandle {
  platform: "win32" | "darwin";
  parentPid: number;
  child: OwnerInputChild;
  written: string[];
  stdinEnded: boolean;
  killed: boolean;
  emitStdout(text: string): void;
  emitBytes(bytes: Uint8Array): void;
  emitExit(code?: number | null): void;
  emitError(message?: string): void;
}

function createFakeSpawner(options: { autoExitOnStop?: boolean } = {}) {
  const handles: FakeWatcherHandle[] = [];
  const spawn = (platform: "win32" | "darwin", parentPid: number): OwnerInputChild => {
    const emitter = new EventEmitter();
    const stdinEmitter = new EventEmitter();
    const stdoutEmitter = new EventEmitter();
    let exitCode: number | null = null;
    const handle: FakeWatcherHandle = {
      platform,
      parentPid,
      written: [],
      stdinEnded: false,
      killed: false,
      child: null as unknown as OwnerInputChild,
      emitStdout(text: string) {
        stdoutEmitter.emit("data", new TextEncoder().encode(text));
      },
      emitBytes(bytes: Uint8Array) {
        stdoutEmitter.emit("data", bytes);
      },
      emitExit(code: number | null = 0) {
        if (exitCode !== null) return;
        exitCode = code;
        emitter.emit("exit", code);
      },
      emitError(message = "watcher error") {
        if (exitCode !== null) return;
        exitCode = 1;
        emitter.emit("error", new Error(message));
      },
    };

    const child: OwnerInputChild = {
      get exitCode() {
        return exitCode;
      },
      stdin: Object.assign(stdinEmitter, {
        write(chunk: string) {
          handle.written.push(chunk);
          if (options.autoExitOnStop && chunk.includes('"stop"')) {
            handle.emitExit(0);
          }
          return true;
        },
        end() {
          handle.stdinEnded = true;
        },
      }),
      stdout: stdoutEmitter,
      on(
        event: "exit" | "error",
        listener: ((code: number | null) => void) | ((error: Error) => void),
      ) {
        emitter.on(event, listener as (value: unknown) => void);
        return child;
      },
      kill() {
        handle.killed = true;
        handle.emitExit(1);
        return true;
      },
    };
    handle.child = child;
    handles.push(handle);
    return handle.child;
  };
  return { handles, spawn };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("createOwnerInputMonitor", () => {
  it("does not turn the first mouse sample into a hardware button press", () => {
    expect(WINDOWS_OWNER_INPUT_CSHARP).not.toMatch(/if \(!_hasLastMouse\) \{\s*Activity\(\)/);
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("GetCursorPos(out");
  });
  it("ignores sensor jitter but flags a real movement and hardware clicks", () => {
    const { handles, spawn } = createFakeSpawner();
    const activity = vi.fn();
    const event = vi.fn();
    const monitor = createOwnerInputMonitor({
      platform: "win32",
      onActivity: activity,
      onEvent: event,
      spawnWatcher: spawn,
    });
    monitor.start();
    handles[0].emitStdout('{"type":"ready"}\n{"type":"mouse","dx":1,"dy":0}\n');
    expect(activity).not.toHaveBeenCalled();
    handles[0].emitStdout('{"type":"mouse","dx":16,"dy":0}\n{"type":"activity"}\n');
    expect(event).toHaveBeenCalledWith(expect.objectContaining({ type: "takeover" }));
    expect(activity).toHaveBeenCalledOnce();
    monitor.close();
  });
  it("reports unavailable immediately on Linux without spawning a watcher", () => {
    const { handles, spawn } = createFakeSpawner();
    const events: OwnerInputEvent[] = [];
    const monitor = createOwnerInputMonitor({
      platform: "linux",
      onEvent: (event) => events.push(event),
      spawnWatcher: spawn,
    });

    expect(monitor.state).toBe("unavailable");
    expect(monitor.unavailableReason).toBe("unsupported_platform");
    monitor.start();
    monitor.stop();
    expect(monitor.state).toBe("unavailable");
    expect(handles).toHaveLength(0);

    monitor.close();
    expect(monitor.state).toBe("closed");
    expect(events).toEqual([]);
  });

  it("is idempotent on repeated start(), lingers 15 s after stop(), and reuses a warm watcher", async () => {
    vi.useFakeTimers();
    let clock = 1000;
    const { handles, spawn } = createFakeSpawner({ autoExitOnStop: true });
    const events: OwnerInputEvent[] = [];
    const monitor = createOwnerInputMonitor({
      platform: "win32",
      onEvent: (event) => events.push(event),
      spawnWatcher: spawn,
      now: () => clock,
      parentPid: 4242,
    });

    expect(monitor.state).toBe("idle");
    monitor.start();
    monitor.start();
    monitor.start();
    expect(monitor.state).toBe("starting");
    expect(handles).toHaveLength(1);
    expect(handles[0].parentPid).toBe(4242);

    const settled = monitor.whenSettled();
    handles[0].emitStdout('{"type":"ready"}\n');
    await expect(settled).resolves.toBe("active");
    expect(monitor.state).toBe("active");

    // Stop pauses events but keeps the watcher warm for 15 s.
    monitor.stop();
    expect(monitor.state).toBe("idle");
    handles[0].emitStdout('{"type":"esc"}\n{"type":"esc"}\n{"type":"mouse","dx":40,"dy":0}\n');
    expect(events).toEqual([]);

    // Resume within 15 s: instant active state, no new child spawned.
    vi.advanceTimersByTime(DEFAULT_OWNER_INPUT_LINGER_MS - 1000);
    expect(handles[0].written).toEqual([]);
    monitor.start();
    expect(monitor.state).toBe("active");
    expect(handles).toHaveLength(1);

    // Stopping again and letting the full 15 s linger expire cleanly stops the child.
    monitor.stop();
    vi.advanceTimersByTime(5000);
    // Repeated stop() during linger must not extend the deadline.
    monitor.stop();
    vi.advanceTimersByTime(DEFAULT_OWNER_INPUT_LINGER_MS - 5000);
    expect(handles[0].written).toEqual(['{"op":"stop"}\n']);
    expect(handles[0].stdinEnded).toBe(true);
    expect(handles[0].killed).toBe(false);

    // Starting after the watcher retired spawns a fresh watcher.
    monitor.start();
    expect(handles).toHaveLength(2);
    expect(monitor.state).toBe("starting");

    monitor.close();
    expect(monitor.state).toBe("closed");
  });

  it("force-kills a watcher that ignores graceful stop after stopGraceMs", () => {
    vi.useFakeTimers();
    const { handles, spawn } = createFakeSpawner({ autoExitOnStop: false });
    const monitor = createOwnerInputMonitor({
      platform: "win32",
      onEvent: () => undefined,
      spawnWatcher: spawn,
      lingerMs: 1000,
      stopGraceMs: 250,
    });

    monitor.start();
    handles[0].emitStdout('{"type":"ready"}\n');
    monitor.stop();

    vi.advanceTimersByTime(1000);
    expect(handles[0].written).toEqual(['{"op":"stop"}\n']);
    expect(handles[0].killed).toBe(false);

    vi.advanceTimersByTime(250);
    expect(handles[0].killed).toBe(true);
    monitor.close();
  });

  it("emits stop, takeover, and rested with the injected clock and respects re-entrant stop()", () => {
    vi.useFakeTimers();
    let clock = 5000;
    const advance = (ms: number) => {
      clock += ms;
      vi.advanceTimersByTime(ms);
    };
    const { handles, spawn } = createFakeSpawner({ autoExitOnStop: true });
    const events: OwnerInputEvent[] = [];
    const monitor = createOwnerInputMonitor({
      platform: "win32",
      onEvent: (event) => events.push(event),
      spawnWatcher: spawn,
      now: () => clock,
    });

    monitor.start();
    handles[0].emitStdout('{"type":"ready"}\n');

    // Jitter does not trigger takeover; real movement > 12 px does.
    handles[0].emitStdout('{"type":"mouse","dx":1,"dy":0}\n{"type":"mouse","dx":-1,"dy":0}\n');
    expect(events).toEqual([]);

    advance(50);
    handles[0].emitStdout('{"type":"mouse","dx":15,"dy":0}\n');
    expect(events).toEqual([{ type: "takeover", at: 5050 }]);

    // Another move at +1000 ms pushes rest out by another 1500 ms.
    advance(1000);
    handles[0].emitStdout('{"type":"mouse","dx":3,"dy":0}\n');
    advance(1499);
    expect(events).toHaveLength(1);
    advance(1);
    expect(events).toEqual([
      { type: "takeover", at: 5050 },
      { type: "rested", at: 7550 },
    ]);

    // Double-Esc within 500 ms emits stop.
    advance(100);
    handles[0].emitStdout('{"type":"esc"}\n');
    advance(400);
    handles[0].emitStdout('{"type":"esc"}\n');
    expect(events[2]).toEqual({ type: "stop", at: 8050 });

    // The watcher's own times decide when a delayed chunk carries both presses.
    handles[0].emitStdout('{"type":"esc","at":20000}\n{"type":"esc","at":20900}\n');
    expect(events).toHaveLength(3);
    handles[0].emitStdout('{"type":"esc","at":21100}\n');
    expect(events[3]).toEqual({ type: "stop", at: 21100 });

    monitor.close();
  });

  it("drops remaining lines in the same chunk when onEvent calls stop() synchronously", () => {
    let clock = 100;
    const { handles, spawn } = createFakeSpawner({ autoExitOnStop: true });
    const events: OwnerInputEvent[] = [];
    const monitor = createOwnerInputMonitor({
      platform: "win32",
      onEvent: (event) => {
        events.push(event);
        if (event.type === "stop") monitor.stop();
      },
      spawnWatcher: spawn,
      now: () => clock,
    });

    monitor.start();
    handles[0].emitStdout('{"type":"ready"}\n');
    handles[0].emitStdout('{"type":"esc"}\n{"type":"esc"}\n{"type":"mouse","dx":50,"dy":0}\n');
    expect(events).toEqual([{ type: "stop", at: 100 }]);
    expect(monitor.state).toBe("idle");
    monitor.close();
  });

  it("degrades macOS to unavailable without respawning when permission is missing", async () => {
    const { handles, spawn } = createFakeSpawner();
    const states: Array<[OwnerInputMonitorState, OwnerInputUnavailableReason | undefined]> = [];
    const monitor = createOwnerInputMonitor({
      platform: "darwin",
      onEvent: () => undefined,
      onStateChange: (state, reason) => states.push([state, reason]),
      spawnWatcher: spawn,
    });

    monitor.start();
    expect(handles).toHaveLength(1);
    expect(handles[0].platform).toBe("darwin");

    const settled = monitor.whenSettled();
    handles[0].emitStdout('{"type":"unavailable","reason":"permission_denied"}\n');
    await expect(settled).resolves.toBe("unavailable");
    expect(monitor.state).toBe("unavailable");
    expect(monitor.unavailableReason).toBe("permission_denied");

    // Repeated start()/stop() after permission denial must not re-spawn or prompt again.
    monitor.stop();
    monitor.start();
    expect(monitor.state).toBe("unavailable");
    expect(handles).toHaveLength(1);
    expect(states).toEqual([
      ["starting", undefined],
      ["unavailable", "permission_denied"],
    ]);
    monitor.close();
  });

  it("handles chunked lines, lossy UTF-8 bytes, noise lines, and callback errors", () => {
    let clock = 500;
    const { handles, spawn } = createFakeSpawner({ autoExitOnStop: true });
    const events: OwnerInputEvent[] = [];
    const monitor = createOwnerInputMonitor({
      platform: "win32",
      onEvent: (event) => {
        events.push(event);
        throw new Error("caller failure");
      },
      spawnWatcher: spawn,
      now: () => clock,
    });

    monitor.start();
    // Invalid UTF-8 bytes + non-JSON banner + split JSON line.
    handles[0].emitBytes(new Uint8Array([0xff, 0xfe, 0x0a]));
    handles[0].emitStdout("warning line\n\n");
    handles[0].emitStdout('{"type":"rea');
    handles[0].emitStdout('dy"}\n');
    expect(monitor.state).toBe("active");

    handles[0].emitStdout('{"type":"mouse","dx":20,"dy":0}\n');
    expect(events).toEqual([{ type: "takeover", at: 500 }]);
    expect(monitor.state).toBe("active");
    monitor.close();
  });

  it("transitions to unavailable on startup timeout, oversized output, or unexpected active exit", () => {
    vi.useFakeTimers();

    // 1. Startup timeout
    const s1 = createFakeSpawner({ autoExitOnStop: true });
    const m1 = createOwnerInputMonitor({
      platform: "win32",
      onEvent: () => undefined,
      spawnWatcher: s1.spawn,
      startupTimeoutMs: 500,
    });
    m1.start();
    vi.advanceTimersByTime(500);
    expect(m1.state).toBe("unavailable");
    expect(m1.unavailableReason).toBe("startup_timeout");
    m1.close();

    // 2. Oversized partial stdout line
    const s2 = createFakeSpawner({ autoExitOnStop: true });
    const m2 = createOwnerInputMonitor({
      platform: "win32",
      onEvent: () => undefined,
      spawnWatcher: s2.spawn,
    });
    m2.start();
    s2.handles[0].emitStdout('{"type":"ready"}\n');
    s2.handles[0].emitStdout("x".repeat(70_000));
    expect(m2.state).toBe("unavailable");
    expect(m2.unavailableReason).toBe("oversized_output");
    m2.close();

    // 3. Unexpected exit while active
    const s3 = createFakeSpawner();
    const m3 = createOwnerInputMonitor({
      platform: "win32",
      onEvent: () => undefined,
      spawnWatcher: s3.spawn,
    });
    m3.start();
    s3.handles[0].emitStdout('{"type":"ready"}\n');
    s3.handles[0].emitExit(1);
    expect(m3.state).toBe("unavailable");
    expect(m3.unavailableReason).toBe("watcher_exited");
    m3.close();
  });

  it("recovers cleanly if a lingering idle watcher exits before the next start()", () => {
    const { handles, spawn } = createFakeSpawner();
    const monitor = createOwnerInputMonitor({
      platform: "win32",
      onEvent: () => undefined,
      spawnWatcher: spawn,
    });

    monitor.start();
    handles[0].emitStdout('{"type":"ready"}\n');
    monitor.stop();
    expect(monitor.state).toBe("idle");

    handles[0].emitExit(0);
    expect(monitor.state).toBe("idle");

    monitor.start();
    expect(handles).toHaveLength(2);
    expect(monitor.state).toBe("starting");
    monitor.close();
  });

  it("only reports hardware clicks, scrolling, typing and movement to a batch", () => {
    const events: unknown[] = [];
    let listen!: (event: unknown) => void;
    const $ = {
      NSFileHandle: {},
      NSProcessInfo: {
        processInfo: { systemUptime: 1, environment: { objectForKey: () => null } },
      },
      NSRunLoop: { currentRunLoop: {} },
      _exit: () => {},
      NSEvent: {
        addGlobalMonitorForEventsMatchingMaskHandler: (_mask: number, handler: typeof listen) => {
          listen = handler;
          return true;
        },
      },
      CGEventGetIntegerValueField: (fields: number[], index: number) => fields[index] ?? 0,
      CGEventGetDoubleValueField: () => 5,
    };
    runInNewContext(
      MACOS_OWNER_INPUT_JXA +
        "\nhasListenPermission=()=>true;bindPosix=()=>{};createStdinChecker=()=>()=>true;emit=record;run()",
      {
        $,
        ObjC: { import() {}, unwrap: (v: unknown) => v },
        record: (e: unknown) => events.push(e),
      },
    );
    for (const pid of [123, 0]) {
      for (const type of [1, 22, 10, 5]) listen({ type, CGEvent: { 41: pid, 45: 1 } });
      if (pid) expect(events).toEqual([{ type: "ready" }]);
    }
    expect(events).toEqual([
      { type: "ready" },
      { type: "activity" },
      { type: "activity" },
      { type: "activity" },
      { type: "mouse", dx: 5, dy: 5, at: 0 },
    ]);
  });

  it("keeps static native watcher scripts listen-only, injected-safe, and orphan-safe", () => {
    // Windows C# contract: low-level hooks, injected flags, private key codes, parent watchdog.
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("WH_KEYBOARD_LL = 13");
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("WH_MOUSE_LL = 14");
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("KBD_INJECTED_MASK = 0x00000012u");
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("MOUSE_INJECTED_MASK = 0x00000003u");
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("VK_ESCAPE = 0x1B");
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("CallNextHookEx");
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("UnhookWindowsHookEx");
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("OpenProcess");
    expect(WINDOWS_OWNER_INPUT_CSHARP).toContain("WaitForMultipleObjects");
    expect(WINDOWS_OWNER_INPUT_CSHARP).not.toMatch(/return\s+new\s+IntPtr\s*\(\s*1\s*\)/);
    expect(WINDOWS_OWNER_INPUT_SCRIPT).toContain("Add-Type -TypeDefinition $src");

    // macOS JXA contract: silent permission check (no prompt), source PID/state filtering, listen-only.
    expect(MACOS_OWNER_INPUT_JXA).toContain("AXIsProcessTrusted");
    expect(MACOS_OWNER_INPUT_JXA).toContain("CGPreflightListenEventAccess");
    expect(MACOS_OWNER_INPUT_JXA).not.toContain("AXIsProcessTrustedWithOptions");
    expect(MACOS_OWNER_INPUT_JXA).not.toContain("CGRequestListenEventAccess");
    expect(MACOS_OWNER_INPUT_JXA).toContain("CGEventGetIntegerValueField(cgEvent, 41)");
    expect(MACOS_OWNER_INPUT_JXA).toContain("CGEventGetIntegerValueField(cgEvent, 45)");
    expect(MACOS_OWNER_INPUT_JXA).toContain("addGlobalMonitorForEventsMatchingMaskHandler");
    expect(MACOS_OWNER_INPUT_JXA).toContain("CGEventSourceKeyState(1, 53)");
    expect(MACOS_OWNER_INPUT_JXA).toContain("setActivationPolicy(2)");
  });
});
