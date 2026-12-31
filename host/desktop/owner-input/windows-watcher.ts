import { EventEmitter } from "node:events";
import { join } from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { LAUNCH_LOCK_SOURCE, launchWorkerData } from "../../execution/launch-queue";

/** Minimal child-process contract shared by native watchers and test doubles. */
export interface OwnerInputChild {
  readonly exitCode: number | null;
  stdin: {
    write(chunk: string): unknown;
    end?(): unknown;
    on(event: "error", listener: (error: Error) => void): unknown;
  } | null;
  stdout: {
    on(event: "data", listener: (chunk: Uint8Array) => void): unknown;
  } | null;
  on(event: "exit", listener: (code: number | null) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  kill(): boolean;
}

export type OwnerInputWatcherSpawn = (
  platform: "win32" | "darwin",
  parentPid: number,
) => OwnerInputChild;

// Static C# low-level keyboard and mouse hooks compiled once on startup via Add-Type.
// Never interpolated with runtime values. Never swallows, delays, or logs keys:
// only VK_ESCAPE timing, physical pointer deltas and an anonymous activity bit
// leave the hook thread via a coalesced writer thread.
export const WINDOWS_OWNER_INPUT_CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class BycodaOwnerInput {
  private const int WH_KEYBOARD_LL = 13;
  private const int WH_MOUSE_LL = 14;
  private const int HC_ACTION = 0;

  private const uint WM_QUIT = 0x0012;
  private const int WM_KEYDOWN = 0x0100;
  private const int WM_KEYUP = 0x0101;
  private const int WM_SYSKEYDOWN = 0x0104;
  private const int WM_SYSKEYUP = 0x0105;
  private const int WM_MOUSEMOVE = 0x0200;
  private const uint PM_NOREMOVE = 0x0000;

  private const uint VK_ESCAPE = 0x1B;
  // LLKHF_INJECTED (0x10) | LLKHF_LOWER_IL_INJECTED (0x02)
  private const uint KBD_INJECTED_MASK = 0x00000012u;
  // LLMHF_INJECTED (0x01) | LLMHF_LOWER_IL_INJECTED (0x02)
  private const uint MOUSE_INJECTED_MASK = 0x00000003u;

  private const uint SYNCHRONIZE = 0x00100000u;
  private const uint INFINITE = 0xFFFFFFFFu;
  private const int MOUSE_COALESCE_MS = 20;

  private delegate IntPtr LowLevelProc(int nCode, IntPtr wParam, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)]
  private struct POINT {
    public int x;
    public int y;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct KBDLLHOOKSTRUCT {
    public uint vkCode;
    public uint scanCode;
    public uint flags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSLLHOOKSTRUCT {
    public POINT pt;
    public uint mouseData;
    public uint flags;
    public uint time;
    public UIntPtr dwExtraInfo;
  }

  [StructLayout(LayoutKind.Sequential)]
  private struct MSG {
    public IntPtr hwnd;
    public uint message;
    public UIntPtr wParam;
    public IntPtr lParam;
    public uint time;
    public POINT pt;
  }

  [DllImport("user32.dll", SetLastError = true)]
  private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelProc lpfn, IntPtr hMod, uint dwThreadId);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool UnhookWindowsHookEx(IntPtr hhk);

  [DllImport("user32.dll")]
  private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

  [DllImport("user32.dll")]
  private static extern bool PeekMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax, uint wRemoveMsg);

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool PostThreadMessage(uint idThread, uint msg, UIntPtr wParam, IntPtr lParam);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern IntPtr GetModuleHandle(string lpModuleName);

  [DllImport("kernel32.dll")]
  private static extern uint GetCurrentThreadId();

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern IntPtr CreateEvent(IntPtr lpEventAttributes, bool bManualReset, bool bInitialState, string lpName);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool SetEvent(IntPtr hEvent);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern uint WaitForMultipleObjects(uint nCount, IntPtr[] lpHandles, bool bWaitAll, uint dwMilliseconds);

  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CloseHandle(IntPtr hObject);

  // Kept in static fields so the GC cannot collect callbacks while hooks are active.
  private static LowLevelProc _kbdDelegate;
  private static LowLevelProc _mouseDelegate;
  private static uint _hookThreadId;
  private static volatile bool _stopping;
  private static IntPtr _stopEventHandle = IntPtr.Zero;

  private static readonly Stopwatch _clock = Stopwatch.StartNew();
  private static readonly object _sync = new object();
  private static readonly object _stdoutSync = new object();
  private static readonly AutoResetEvent _wakeWriter = new AutoResetEvent(false);
  private static readonly Queue<long> _pendingEsc = new Queue<long>();
  private static int _pendingDx;
  private static int _pendingDy;
  private static long _pendingMouseAt;
  private static bool _hasPendingMouse;

  // Hook-thread-only state (never touched by other threads).
  private static bool _escDown;
  private static bool _activity;
  private static void Activity() {
    lock (_sync) { _activity = true; }
    _wakeWriter.Set();
  }
  private static bool _hasLastMouse;
  [DllImport("user32.dll")]
  private static extern bool GetCursorPos(out POINT point);
  private static int _lastMouseX;
  private static int _lastMouseY;

  private static void InitDpi() {
    try {
      if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
    } catch { }
    try { SetProcessDPIAware(); } catch { }
  }

  private static void WriteLine(string json) {
    lock (_stdoutSync) {
      try {
        Console.Out.WriteLine(json);
        Console.Out.Flush();
      } catch {
        RequestQuit();
      }
    }
  }

  private static void RequestQuit() {
    if (_stopping) return;
    _stopping = true;
    IntPtr ev = _stopEventHandle;
    if (ev != IntPtr.Zero) {
      try { SetEvent(ev); } catch { }
    }
    try { _wakeWriter.Set(); } catch { }
    uint tid = _hookThreadId;
    if (tid != 0) {
      try { PostThreadMessage(tid, WM_QUIT, UIntPtr.Zero, IntPtr.Zero); } catch { }
    }
  }

  private static IntPtr KeyboardProc(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode == HC_ACTION && !_stopping) {
      KBDLLHOOKSTRUCT info = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
      if ((info.flags & KBD_INJECTED_MASK) == 0 && info.vkCode != VK_ESCAPE) {
        int msg = unchecked((int)wParam.ToInt64());
        if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) Activity();
      } else if ((info.flags & KBD_INJECTED_MASK) == 0 && info.vkCode == VK_ESCAPE) {
        int msg = unchecked((int)wParam.ToInt64());
        if (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN) {
          if (!_escDown) {
            _escDown = true;
            long at = _clock.ElapsedMilliseconds;
            lock (_sync) {
              if (_pendingEsc.Count < 32) _pendingEsc.Enqueue(at);
            }
            _wakeWriter.Set();
          }
        } else if (msg == WM_KEYUP || msg == WM_SYSKEYUP) {
          _escDown = false;
        }
      }
    }
    return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
  }

  private static IntPtr MouseProc(int nCode, IntPtr wParam, IntPtr lParam) {
    if (nCode == HC_ACTION && !_stopping) {
      MSLLHOOKSTRUCT info = (MSLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(MSLLHOOKSTRUCT));
      if ((info.flags & MOUSE_INJECTED_MASK) != 0) {
        // Keep cursor baseline aligned with injected moves so a tiny real jitter
        // right afterwards does not report the injected jump as owner motion.
        _lastMouseX = info.pt.x;
        _lastMouseY = info.pt.y;
        _hasLastMouse = true;
      } else if (unchecked((int)wParam.ToInt64()) == WM_MOUSEMOVE) {
        if (!_hasLastMouse) {
          _lastMouseX = info.pt.x;
          _lastMouseY = info.pt.y;
          _hasLastMouse = true;
        } else {
          int dx = info.pt.x - _lastMouseX;
          int dy = info.pt.y - _lastMouseY;
          _lastMouseX = info.pt.x;
          _lastMouseY = info.pt.y;
          if (dx != 0 || dy != 0) {
            long at = _clock.ElapsedMilliseconds;
            lock (_sync) {
              _pendingDx += dx;
              _pendingDy += dy;
              _pendingMouseAt = at;
              _hasPendingMouse = true;
            }
            _wakeWriter.Set();
          }
        }
      } else {
        // Button or wheel. Do not transmit which one.
        Activity();
      }
    }
    return CallNextHookEx(IntPtr.Zero, nCode, wParam, lParam);
  }

  private static void WriterLoop() {
    long lastMouseSentAt = -MOUSE_COALESCE_MS;
    while (!_stopping) {
      _wakeWriter.WaitOne(200);
      while (!_stopping) {
        long escAt = -1;
        bool hasEsc = false;
        bool activity = false;
        int dx = 0;
        int dy = 0;
        long mouseAt = 0;
        bool hasMouse = false;
        int waitMs = 0;

        lock (_sync) {
          if (_activity) {
            activity = true;
            _activity = false;
          } else if (_pendingEsc.Count > 0) {
            escAt = _pendingEsc.Dequeue();
            hasEsc = true;
          } else if (_hasPendingMouse) {
            long elapsed = _clock.ElapsedMilliseconds - lastMouseSentAt;
            if (elapsed >= MOUSE_COALESCE_MS) {
              dx = _pendingDx;
              dy = _pendingDy;
              mouseAt = _pendingMouseAt;
              _pendingDx = 0;
              _pendingDy = 0;
              _hasPendingMouse = false;
              hasMouse = (dx != 0 || dy != 0);
            } else {
              waitMs = (int)(MOUSE_COALESCE_MS - elapsed);
            }
          }
        }

        if (activity) {
          WriteLine("{\"type\":\"activity\"}");
          continue;
        }
        if (hasEsc) {
          WriteLine(string.Format(CultureInfo.InvariantCulture, "{{\"type\":\"esc\",\"at\":{0}}}", escAt));
          continue;
        }
        if (hasMouse) {
          lastMouseSentAt = _clock.ElapsedMilliseconds;
          WriteLine(string.Format(
            CultureInfo.InvariantCulture,
            "{{\"type\":\"mouse\",\"dx\":{0},\"dy\":{1},\"at\":{2}}}",
            dx,
            dy,
            mouseAt
          ));
          continue;
        }
        if (waitMs > 0) {
          _wakeWriter.WaitOne(waitMs);
          continue;
        }
        break;
      }
    }
  }

  private static void StdinLoop() {
    try {
      string line;
      while (!_stopping && (line = Console.In.ReadLine()) != null) {
        if (line.IndexOf("\"stop\"", StringComparison.Ordinal) >= 0) {
          break;
        }
      }
    } catch { }
    RequestQuit();
  }

  private static void ParentWatchLoop(object state) {
    IntPtr parentHandle = (IntPtr)state;
    try {
      IntPtr[] handles = new IntPtr[] { parentHandle, _stopEventHandle };
      WaitForMultipleObjects(2u, handles, false, INFINITE);
    } catch { } finally {
      if (parentHandle != IntPtr.Zero) CloseHandle(parentHandle);
    }
    RequestQuit();
  }

  public static int Run(int parentPid) {
    InitDpi();
    _stopping = false;
    _escDown = false;
    POINT initial;
    _hasLastMouse = GetCursorPos(out initial);
    _lastMouseX = initial.x;
    _lastMouseY = initial.y;
    _hookThreadId = GetCurrentThreadId();

    // Ensure the Win32 message queue exists before background threads can post WM_QUIT.
    MSG msg;
    PeekMessage(out msg, IntPtr.Zero, 0, 0, PM_NOREMOVE);

    _stopEventHandle = CreateEvent(IntPtr.Zero, true, false, null);

    IntPtr parentHandle = IntPtr.Zero;
    if (parentPid > 0) {
      parentHandle = OpenProcess(SYNCHRONIZE, false, (uint)parentPid);
      if (parentHandle == IntPtr.Zero) {
        // Parent process already exited.
        if (_stopEventHandle != IntPtr.Zero) {
          CloseHandle(_stopEventHandle);
          _stopEventHandle = IntPtr.Zero;
        }
        return 0;
      }
    }

    _kbdDelegate = new LowLevelProc(KeyboardProc);
    _mouseDelegate = new LowLevelProc(MouseProc);
    IntPtr moduleHandle = GetModuleHandle(null);
    IntPtr kbdHook = SetWindowsHookEx(WH_KEYBOARD_LL, _kbdDelegate, moduleHandle, 0);
    IntPtr mouseHook = kbdHook != IntPtr.Zero
      ? SetWindowsHookEx(WH_MOUSE_LL, _mouseDelegate, moduleHandle, 0)
      : IntPtr.Zero;

    if (kbdHook == IntPtr.Zero || mouseHook == IntPtr.Zero) {
      if (mouseHook != IntPtr.Zero) UnhookWindowsHookEx(mouseHook);
      if (kbdHook != IntPtr.Zero) UnhookWindowsHookEx(kbdHook);
      if (parentHandle != IntPtr.Zero) CloseHandle(parentHandle);
      if (_stopEventHandle != IntPtr.Zero) {
        CloseHandle(_stopEventHandle);
        _stopEventHandle = IntPtr.Zero;
      }
      WriteLine("{\"type\":\"unavailable\",\"reason\":\"hook_install_failed\"}");
      return 0;
    }

    Thread writer = new Thread(new ThreadStart(WriterLoop));
    writer.IsBackground = true;
    writer.Start();

    Thread stdinThread = new Thread(new ThreadStart(StdinLoop));
    stdinThread.IsBackground = true;
    stdinThread.Start();

    if (parentHandle != IntPtr.Zero) {
      Thread parentThread = new Thread(new ParameterizedThreadStart(ParentWatchLoop));
      parentThread.IsBackground = true;
      parentThread.Start(parentHandle);
    }

    WriteLine("{\"type\":\"ready\"}");

    try {
      while (!_stopping && GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {
        // Low-level hooks are dispatched by GetMessage; no window exists.
      }
    } finally {
      RequestQuit();
      UnhookWindowsHookEx(mouseHook);
      UnhookWindowsHookEx(kbdHook);
      writer.Join(250);
      if (_stopEventHandle != IntPtr.Zero) {
        CloseHandle(_stopEventHandle);
        _stopEventHandle = IntPtr.Zero;
      }
    }
    return 0;
  }
}
`;

// Static PowerShell bootstrap passed to -Command; compiles WINDOWS_OWNER_INPUT_CSHARP
// from stdin line 1 and reads the Host parent PID from stdin line 2.
export const WINDOWS_OWNER_INPUT_SCRIPT = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$srcB64 = [Console]::In.ReadLine()
if ([string]::IsNullOrWhiteSpace($srcB64)) { exit 1 }
$initLine = [Console]::In.ReadLine()
if ([string]::IsNullOrWhiteSpace($initLine)) { exit 1 }
$parentPid = 0
try {
  $init = $initLine | ConvertFrom-Json
  if ($null -ne $init.parentPid) { $parentPid = [int]$init.parentPid }
} catch {
  $parentPid = 0
}
try {
  $src = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($srcB64))
  Add-Type -TypeDefinition $src
} catch {
  [Console]::Out.WriteLine('{"type":"unavailable","reason":"compile_failed"}')
  [Console]::Out.Flush()
  exit 0
}
$code = [BycodaOwnerInput]::Run($parentPid)
exit $code
`;

const BOOTSTRAP_CSHARP_B64 = Buffer.from(WINDOWS_OWNER_INPUT_CSHARP, "utf8").toString("base64");

// Inline CommonJS worker runs in both bundled Host and source tests, keeping
// Windows CreateProcessW off the main event loop and ensuring child cleanup on exit.
const OWNER_INPUT_WORKER_THREAD_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { spawn, execFileSync } = require("node:child_process");
${LAUNCH_LOCK_SOURCE}
let child;
let closed = false;
const finish = (type, detail) => {
  if (closed) return;
  closed = true;
  try { parentPort.postMessage({ type, ...detail }); } catch {}
  parentPort.close();
};
const kill = (sync) => {
  if (!child || child.exitCode !== null) return;
  if (sync && process.platform === "win32" && child.pid !== undefined) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: 2000,
      });
      return;
    } catch {}
  }
  try { child.kill(); } catch {}
};
try {
  launchLock.take();
  child = spawn(workerData.binary, workerData.args, {
    windowsHide: true,
    shell: false,
    stdio: ["pipe", "pipe", "ignore"],
  });
} catch (error) {
  finish("error", { message: error instanceof Error ? error.message : String(error) });
} finally {
  launchLock.give();
}
if (child) {
  child.stdout.on("data", (chunk) => {
    const bytes = new Uint8Array(chunk.length);
    bytes.set(chunk);
    parentPort.postMessage({ type: "stdout", bytes }, [bytes.buffer]);
  });
  child.stdin.on("error", (error) => finish("stdin-error", { message: error.message }));
  child.once("error", (error) => finish("error", { message: error.message }));
  child.once("exit", (code) => finish("exit", { code: code ?? 1 }));
  parentPort.on("message", (message) => {
    if (message.type === "write") {
      try { child.stdin.write(message.data); } catch (error) {
        finish("stdin-error", { message: error instanceof Error ? error.message : String(error) });
      }
    } else if (message.type === "end") {
      try { child.stdin.end(); } catch {}
    } else if (message.type === "kill") {
      kill(false);
      finish("exit", { code: 1 });
    }
  });
  parentPort.on("close", () => kill(false));
  process.on("exit", () => kill(true));
}
`;

export function spawnWindowsOwnerInputWatcher(parentPid: number): OwnerInputChild {
  const binary = join(
    process.env.SystemRoot ?? "C:/Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const args = [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-WindowStyle",
    "Hidden",
    "-Command",
    WINDOWS_OWNER_INPUT_SCRIPT,
  ];
  const handle = new EventEmitter() as EventEmitter & {
    exitCode: number | null;
    stdin: EventEmitter & { write(chunk: string): boolean; end(): void };
    stdout: EventEmitter;
    kill(): boolean;
  };
  let worker: Worker;
  let settled = false;
  const finish = (code: number, event: "exit" | "error" = "exit", message?: string) => {
    if (settled) return;
    settled = true;
    handle.exitCode = code;
    if (event === "error") {
      handle.emit("error", new Error(message ?? "Windows owner-input watcher unavailable."));
    } else {
      handle.emit("exit", code);
    }
  };
  const stdin = Object.assign(new EventEmitter(), {
    write(chunk: string) {
      if (settled) {
        stdin.emit("error", new Error("Windows owner-input watcher exited."));
        return false;
      }
      worker.postMessage({ type: "write", data: chunk });
      return true;
    },
    end() {
      if (settled) return;
      try {
        worker.postMessage({ type: "end" });
      } catch {
        /* worker already closing */
      }
    },
  });
  const stdout = new EventEmitter();
  handle.exitCode = null;
  handle.stdin = stdin;
  handle.stdout = stdout;
  handle.kill = () => {
    if (settled) return false;
    handle.exitCode = 1;
    try {
      worker.postMessage({ type: "kill" });
    } catch {
      /* worker already closing */
    }
    return true;
  };
  worker = new Worker(OWNER_INPUT_WORKER_THREAD_SOURCE, {
    eval: true,
    execArgv: [],
    env: SHARE_ENV,
    workerData: { binary, args, ...launchWorkerData },
  });
  worker.unref();
  worker.on(
    "message",
    (message: { type: string; bytes?: Uint8Array; code?: number; message?: string }) => {
      if (message.type === "stdout" && message.bytes) stdout.emit("data", message.bytes);
      else if (message.type === "stdin-error") {
        settled = true;
        handle.exitCode = 1;
        stdin.emit("error", new Error(message.message ?? "Windows owner-input stdin error."));
      } else if (message.type === "error") finish(1, "error", message.message);
      else if (message.type === "exit") finish(message.code ?? 1, "exit");
    },
  );
  worker.once("error", (error) =>
    finish(1, "error", error instanceof Error ? error.message : String(error)),
  );
  worker.once("exit", (code) => finish(code || 1, "exit"));

  // Line 1: static C# source; line 2: Host parent PID for orphan protection.
  stdin.write(BOOTSTRAP_CSHARP_B64 + "\n");
  stdin.write(JSON.stringify({ op: "start", parentPid }) + "\n");
  return handle;
}
