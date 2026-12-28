import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { LAUNCH_LOCK_SOURCE, launchWorkerData } from "../execution/launch-queue";
import { WINDOWS_INVENTORY, parseWindows } from "./windows-inventory";
import { readLinuxDesktopPresence } from "./linux-desktop-presence";
import { hostWarnDeduped, type DedupedWarn } from "../diagnostics/log-dedupe";

export type DesktopPresence = { locked: boolean; supported: boolean; idleMs?: number };
// Fixed read-only source, never composed with app names, tool text or secrets.
// WTSInfoEx supplies the current process session's initial lock state without
// relying on the desktop UI to relay a lock event to the background Host.
export const WINDOWS_DESKTOP_PRESENCE_SCRIPT = String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BycodaDesktopPresence {
  [StructLayout(LayoutKind.Sequential)] public struct LastInput { public uint Size; public uint Time; }
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct Info1 {
    public uint SessionId; public int State; public int Flags;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=33)] public string Station;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=21)] public string User;
    [MarshalAs(UnmanagedType.ByValTStr,SizeConst=18)] public string Domain;
    public long LogonTime; public long ConnectTime; public long DisconnectTime; public long LastInputTime; public long CurrentTime;
    public uint IncomingBytes; public uint OutgoingBytes; public uint IncomingFrames; public uint OutgoingFrames; public uint IncomingCompressedBytes; public uint OutgoingCompressedBytes;
  }
  [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)] public struct Info { public uint Level; public Info1 Data; }
  [DllImport("wtsapi32.dll",SetLastError=true)] private static extern bool WTSQuerySessionInformationW(IntPtr server,uint session,int info,out IntPtr buffer,out uint bytes);
  [DllImport("wtsapi32.dll")] private static extern void WTSFreeMemory(IntPtr buffer);
  [DllImport("user32.dll",SetLastError=true)] private static extern bool GetLastInputInfo(ref LastInput input);
  [DllImport("kernel32.dll")] private static extern uint GetTickCount();
${WINDOWS_INVENTORY}
  // Session membership is fixed for this process. Query live lock state on every read.
  private static readonly uint SessionId = (uint)System.Diagnostics.Process.GetCurrentProcess().SessionId;
  public static bool Locked() {
    IntPtr buffer; uint bytes;
    if(!WTSQuerySessionInformationW(IntPtr.Zero,SessionId,25,out buffer,out bytes))throw new InvalidOperationException("Session presence could not be read.");
    try {
      if(buffer==IntPtr.Zero || bytes<Marshal.SizeOf(typeof(Info)))throw new InvalidOperationException("Session presence is incomplete.");
      Info value=(Info)Marshal.PtrToStructure(buffer,typeof(Info));
      if(value.Level!=1 || (value.Data.Flags!=0 && value.Data.Flags!=1))throw new InvalidOperationException("Session lock state is unknown.");
      return value.Data.Flags==0 || value.Data.State!=0;
    } finally { WTSFreeMemory(buffer); }
  }
  public static uint Idle() { LastInput input=new LastInput();input.Size=(uint)Marshal.SizeOf(typeof(LastInput));if(!GetLastInputInfo(ref input))throw new InvalidOperationException("Idle time is unknown.");return unchecked(GetTickCount()-input.Time); }
}
'@
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try {
    $locked=[BycodaDesktopPresence]::Locked()
    if ($line -and !$locked) {
      $app=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring(1)))
      $json=@{windows=[BycodaDesktopPresence]::Windows($app, $line.StartsWith('1'))} | ConvertTo-Json -Depth 3 -Compress
    } else {
      $json=@{locked=$locked;supported=$true;idleMs=[BycodaDesktopPresence]::Idle()} | ConvertTo-Json -Compress
    }
  }
  catch { $json='{"supported":false}' }
  [Console]::Out.WriteLine($json); [Console]::Out.Flush()
}
`;
// Inline CommonJS runs in both the bundled Host and source tests, keeping Windows CreateProcessW off the main loop.
const PRESENCE_WORKER_SOURCE = `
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
    } else if (message.type === "kill") {
      kill(false);
      finish("exit", { code: 1 });
    }
  });
  parentPort.on("close", () => kill(false));
  process.on("exit", () => kill(true));
}
`;
type PresenceChild = Pick<ChildProcess, "exitCode" | "kill" | "on"> & {
  stdin: {
    write(chunk: string): unknown;
    on(event: "error", listener: () => void): unknown;
  } | null;
  stdout: { on(event: "data", listener: (chunk: Uint8Array) => void): unknown } | null;
};
type PresenceSpawn = (binary: string, args: string[]) => PresenceChild;
const defaultSpawn: PresenceSpawn = (binary, args) => {
  const handle = new EventEmitter() as EventEmitter & {
    exitCode: number | null;
    stdin: EventEmitter & { write(chunk: string): boolean };
    stdout: EventEmitter;
    kill(): boolean;
  };
  let worker: Worker;
  let settled = false;
  const finish = (code: number, event: "exit" | "error" = "exit", message?: string) => {
    if (settled) return;
    settled = true;
    handle.exitCode = code;
    if (event === "error")
      handle.emit("error", new Error(message ?? "presence helper unavailable"));
    else handle.emit("exit", code);
  };
  const stdin = Object.assign(new EventEmitter(), {
    write(chunk: string) {
      if (settled) {
        stdin.emit("error", new Error("presence helper exited"));
        return false;
      }
      worker.postMessage({ type: "write", data: chunk });
      return true;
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
  worker = new Worker(PRESENCE_WORKER_SOURCE, {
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
        stdin.emit("error", new Error(message.message ?? "presence helper stdin error"));
      } else if (message.type === "error") finish(1, "error", message.message);
      else if (message.type === "exit") finish(message.code ?? 1, "exit");
    },
  );
  worker.once("error", (error) =>
    finish(1, "error", error instanceof Error ? error.message : String(error)),
  );
  worker.once("exit", (code) => finish(code || 1, "exit"));
  return handle as unknown as PresenceChild;
};
const MAX_LINE = 16384;

/**
 * One resident PowerShell compiles the native type once and answers one JSON line per request.
 * Spawning PowerShell and compiling C# for every read took seconds under load and timed out,
 * which made the computer count as away and refused computer use. Concurrent callers share one
 * reading; a timeout kills the process so the next read starts fresh; the process exits when
 * idle or when the Host closes its stdin.
 */
export class DesktopPresenceWorker {
  private child?: PresenceChild;
  private partial = "";
  private waiter?: { resolve(line: string): void; reject(error: Error): void };
  private inflight?: Promise<string>;
  private readingPresence = false;
  private maxLine = MAX_LINE;
  private idle?: ReturnType<typeof setTimeout>;
  constructor(
    private readonly spawnChild: PresenceSpawn = defaultSpawn,
    private readonly idleMs = 120_000,
  ) {}

  read(timeoutMs: number): Promise<string> {
    if (this.readingPresence && this.inflight) return this.inflight;
    return this.enqueue(timeoutMs, "");
  }

  async windows(app: string, includeChat = false) {
    const executable = /\.exe$/i.test(app) ? app : app + ".exe";
    const line = (includeChat ? "1" : "0") + Buffer.from(executable).toString("base64");
    return parseWindows(await this.enqueue(2500, line));
  }

  private enqueue(timeoutMs: number, line: string) {
    this.readingPresence = line === "";
    const start = () => this.query(timeoutMs, line);
    const next = (this.inflight ? this.inflight.then(start, start) : start()).finally(() => {
      if (this.inflight === next) this.inflight = undefined;
    });
    this.inflight = next;
    return next;
  }

  stop() {
    const child = this.child;
    this.child = undefined;
    this.partial = "";
    clearTimeout(this.idle);
    if (child && child.exitCode === null) child.kill();
  }

  private query(timeoutMs: number, line: string) {
    this.maxLine = line === "" ? MAX_LINE : 1024 * 1024;
    clearTimeout(this.idle);
    return new Promise<string>((resolve, reject) => {
      const settle = (error?: Error, line?: string) => {
        clearTimeout(timer);
        this.waiter = undefined;
        if (error) return reject(error);
        this.idle = setTimeout(() => this.stop(), this.idleMs);
        this.idle.unref?.();
        resolve(line!);
      };
      const timer = setTimeout(() => {
        this.stop();
        settle(new Error("timed out"));
      }, timeoutMs);
      this.waiter = {
        resolve: (line) => settle(undefined, line),
        reject: (error) => settle(error),
      };
      try {
        this.start().stdin!.write(line + "\n");
      } catch (error) {
        this.stop();
        settle(error instanceof Error ? error : new Error("presence helper unavailable"));
      }
    });
  }

  private start() {
    if (this.child) return this.child;
    const binary = join(
      process.env.SystemRoot ?? "C:/Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    );
    const child = this.spawnChild(binary, [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-WindowStyle",
      "Hidden",
      "-Command",
      WINDOWS_DESKTOP_PRESENCE_SCRIPT,
    ]);
    this.child = child;
    // Lossy per-line decoding: one invalid byte never ends the reader.
    const decoder = new TextDecoder("utf-8", { fatal: false });
    child.stdout!.on("data", (chunk: Uint8Array) => {
      if (this.child !== child) return;
      this.partial += decoder.decode(chunk, { stream: true });
      for (let index = this.partial.indexOf("\n"); index >= 0; index = this.partial.indexOf("\n")) {
        const line = this.partial.slice(0, index).trim();
        this.partial = this.partial.slice(index + 1);
        if (line) this.waiter?.resolve(line);
      }
      if (this.partial.length > this.maxLine) {
        this.stop();
        this.waiter?.reject(new Error("oversized output"));
      }
    });
    const gone = () => {
      if (this.child !== child) return;
      this.stop();
      this.waiter?.reject(new Error("presence helper exited"));
    };
    child.on("exit", gone);
    child.on("error", gone);
    child.stdin!.on("error", gone);
    return child;
  }
}
const sharedWorker = new DesktopPresenceWorker();
export const readWindowsInventory = (app: string, includeChat: boolean) =>
  sharedWorker.windows(app, includeChat);

export type IoregRun = (args: string[], timeoutMs: number) => Promise<string>;
export type PresenceCommand = (file: string, args: string[], timeoutMs: number) => Promise<string>;
const runCommand: PresenceCommand = async (file, args, timeoutMs) => {
  const { stdout } = await execFileAsync(file, args, {
    timeout: timeoutMs,
    maxBuffer: 1024 * 1024,
    encoding: "buffer",
    lane: "background",
  });
  // Lossy decoding: one invalid byte never fails the reading.
  return new TextDecoder("utf-8", { fatal: false }).decode(stdout);
};

const runIoreg: IoregRun = (args, timeoutMs) => runCommand("/usr/sbin/ioreg", args, timeoutMs);

/** Physical input additionally requires an unambiguous console session owned by this Host user. */
export async function readMacDesktopPresence(
  run: IoregRun = runIoreg,
  warn: DedupedWarn = hostWarnDeduped,
  uid?: number,
): Promise<DesktopPresence> {
  try {
    const [hid, root] = await Promise.all([
      run(["-r", "-c", "IOHIDSystem", "-d", "1", "-k", "HIDIdleTime"], 5000),
      run(["-n", "Root", "-d", "1", "-k", "IOConsoleUsers"], 5000),
    ]);
    const idle = /"HIDIdleTime"\s*=\s*(\d+)/.exec(hid)?.[1];
    const users = /"IOConsoleUsers"\s*=\s*(.*)/.exec(root)?.[1];
    if (idle === undefined || users === undefined) throw new Error("Invalid presence");
    const idleMs = Math.floor(Number(idle) / 1e6);
    if (!Number.isSafeInteger(idleMs) || idleMs < 0) throw new Error("Invalid presence");
    if (uid !== undefined) {
      const active = users
        .split(/}\s*,\s*{/)
        .filter((entry) => /"kCGSSessionOnConsoleKey"\s*=\s*Yes\b/.test(entry));
      const consoleUid = /"kCGSSessionUserIDKey"\s*=\s*(\d+)\b/.exec(active[0] ?? "")?.[1];
      if (active.length !== 1 || consoleUid !== String(uid))
        return { supported: false, locked: true };
      if (
        !/"IOConsoleLocked"\s*=\s*(Yes|No)\b/.test(root) &&
        !/"CGSSessionScreenIsLocked"\s*=\s*(Yes|No)\b/.test(active[0]!)
      )
        return { supported: false, locked: true };
    }
    const locked =
      /"IOConsoleLocked"\s*=\s*Yes/.test(root) ||
      /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(users) ||
      !/"kCGSSessionOnConsoleKey"\s*=\s*Yes/.test(users);
    return { locked, supported: true, idleMs };
  } catch (error) {
    warn(
      "Desktop presence could not be read; availability counts this computer as away.",
      error instanceof Error ? `(${error.message})` : undefined,
    );
    return { supported: false, locked: true };
  }
}

/** Unsupported and failed reads never certify an active, unlocked desktop. */
export async function readDesktopPresence(
  options: {
    platform?: NodeJS.Platform;
    read?: (timeoutMs: number) => Promise<string>;
    run?: PresenceCommand;
    uid?: number;
    env?: NodeJS.ProcessEnv;
    warn?: DedupedWarn;
  } = {},
): Promise<DesktopPresence> {
  const platform = options.platform ?? process.platform;
  try {
    if (platform === "darwin" || platform === "linux") {
      const uid = options.uid ?? process.getuid?.();
      if (uid === undefined || uid <= 0) return { supported: false, locked: true };
      const run = options.run ?? runCommand;
      return platform === "darwin"
        ? await readMacDesktopPresence(
            (args, timeout) => run("/usr/sbin/ioreg", args, timeout),
            options.warn,
            uid,
          )
        : await readLinuxDesktopPresence(run, uid, options.env ?? process.env);
    }
    if (platform !== "win32") return { supported: false, locked: true };
    const stdout = await (options.read ?? ((timeoutMs) => sharedWorker.read(timeoutMs)))(10000);
    const parsed: unknown = JSON.parse(stdout.trim());
    if (!parsed || typeof parsed !== "object") throw new Error("Invalid presence");
    const value = parsed as DesktopPresence;
    if (
      typeof value.locked !== "boolean" ||
      value.supported !== true ||
      !Number.isSafeInteger(value.idleMs) ||
      value.idleMs! < 0
    )
      throw new Error("Invalid presence");
    return { locked: value.locked, supported: true, idleMs: value.idleMs };
  } catch (error) {
    // A failed read counts as away; log it so an Away the owner did not choose is explainable.
    (options.warn ?? hostWarnDeduped)(
      "Desktop presence could not be read; availability counts this computer as away.",
      error instanceof Error ? `(${error.message})` : undefined,
    );
    return { supported: false, locked: true };
  }
}
