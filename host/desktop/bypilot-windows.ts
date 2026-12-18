import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { stat } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { z } from "zod";
import {
  DESKTOP_POINTER_ACTIONS,
  DESKTOP_SNAP_POSITIONS,
  DESKTOP_WINDOW_ACTIONS,
  isForbiddenDesktopShortcut,
  type DesktopPointerAction,
  type DesktopSnapPosition,
  type DesktopWindowAction,
} from "../../src/shared/model/host-contracts/desktop-control";

export type ByPilotBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ByPilotWindow = {
  id: string;
  title: string;
  app: string;
  pid: number;
  minimized: boolean;
  maximized: boolean;
  foreground: boolean;
  bounds: ByPilotBounds;
};

export type ByPilotWindowAction = DesktopWindowAction;
export type ByPilotSnapPosition = DesktopSnapPosition;
export type ByPilotPointerAction = DesktopPointerAction;
export type ByPilotScrollDirection = "up" | "down" | "left" | "right";

export type ByPilotWindowActionInput = {
  windowId: string;
  pid?: number;
  app?: string;
  action: ByPilotWindowAction;
  position?: ByPilotSnapPosition;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

export type ByPilotCaptureInput = {
  monitor?: number;
  windowId?: string;
  pid?: number;
  app?: string;
  maxDimension?: number;
};

export type ByPilotCaptureResult = {
  data: string;
  width: number;
  height: number;
  bounds: ByPilotBounds;
  monitor: number;
};

export type ByPilotPointerInput = {
  target: "window" | "screen";
  app?: string;
  windowId?: string;
  pid?: number;
  monitor?: number;
  action: ByPilotPointerAction;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  direction?: ByPilotScrollDirection;
  amount?: number;
  text?: string;
  keys?: string;
};

export type ByPilotOpenInput = {
  target: string;
};

export type ByPilotActionResult = {
  ok: boolean;
  verified: boolean;
  delivery?: "delivered_verified" | "delivered_unverified" | "not_delivered";
  code?: string;
  message?: string;
};

export type ByPilotWorkerRequest =
  | { op: "listWindows"; app?: string }
  | { op: "windowAction"; input: ByPilotWindowActionInput }
  | { op: "captureScreen"; input: ByPilotCaptureInput & { maxDimension: number } }
  | { op: "pointerAction"; input: ByPilotPointerInput & { parsedKeys?: string[] } }
  | { op: "openTarget"; target: string };

export type ByPilotExecutor = (
  request: ByPilotWorkerRequest,
  timeoutMs: number,
) => Promise<unknown>;

export type ByPilotChild = Pick<ChildProcess, "exitCode" | "kill" | "on"> & {
  stdin: {
    write(chunk: string): unknown;
    on(event: "error", listener: () => void): unknown;
  } | null;
  stdout: { on(event: "data", listener: (chunk: Uint8Array) => void): unknown } | null;
};

export type ByPilotSpawn = (binary: string, args: string[]) => ByPilotChild;

export type ByPilotStatFn = (path: string) => Promise<{
  isFile(): boolean;
  isDirectory(): boolean;
}>;

export type ByPilotWindowsOptions = {
  executor?: ByPilotExecutor;
  spawnChild?: ByPilotSpawn;
  idleMs?: number;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  statPath?: ByPilotStatFn;
};

const MODIFIER_KEYS = new Set(["ctrl", "shift", "alt", "win"]);
const SCROLL_DIRECTIONS = new Set<ByPilotScrollDirection>(["up", "down", "left", "right"]);
const WINDOW_ACTION_SET = new Set<string>(DESKTOP_WINDOW_ACTIONS);
const SNAP_POSITION_SET = new Set<string>(DESKTOP_SNAP_POSITIONS);
const POINTER_ACTION_SET = new Set<string>(DESKTOP_POINTER_ACTIONS);

const KEY_ALIASES: Record<string, string> = {
  ctrl: "ctrl",
  control: "ctrl",
  lctrl: "ctrl",
  rctrl: "ctrl",
  shift: "shift",
  lshift: "shift",
  rshift: "shift",
  alt: "alt",
  option: "alt",
  menu: "alt",
  lalt: "alt",
  ralt: "alt",
  win: "win",
  windows: "win",
  meta: "win",
  super: "win",
  cmd: "win",
  command: "win",
  lwin: "win",
  rwin: "win",
  enter: "enter",
  return: "enter",
  ret: "enter",
  cr: "enter",
  escape: "escape",
  esc: "escape",
  tab: "tab",
  backspace: "backspace",
  back: "backspace",
  bs: "backspace",
  delete: "delete",
  del: "delete",
  space: "space",
  spacebar: "space",
  up: "up",
  arrowup: "up",
  uparrow: "up",
  down: "down",
  arrowdown: "down",
  downarrow: "down",
  left: "left",
  arrowleft: "left",
  leftarrow: "left",
  right: "right",
  arrowright: "right",
  rightarrow: "right",
  home: "home",
  end: "end",
  pageup: "pageup",
  page_up: "pageup",
  pgup: "pageup",
  prior: "pageup",
  pagedown: "pagedown",
  page_down: "pagedown",
  pgdn: "pagedown",
  pgdown: "pagedown",
  next: "pagedown",
  insert: "insert",
  ins: "insert",
  printscreen: "printscreen",
  print_screen: "printscreen",
  prtsc: "printscreen",
  prtscn: "printscreen",
  prtscr: "printscreen",
  snapshot: "printscreen",
  capslock: "capslock",
  caps_lock: "capslock",
  caps: "capslock",
  numlock: "numlock",
  num_lock: "numlock",
  scrolllock: "scrolllock",
  scroll_lock: "scrolllock",
  pause: "pause",
  break: "pause",
  apps: "apps",
  contextmenu: "apps",
  context_menu: "apps",
  volume_up: "volume_up",
  volumeup: "volume_up",
  volup: "volume_up",
  vol_up: "volume_up",
  audio_vol_up: "volume_up",
  volume_down: "volume_down",
  volumedown: "volume_down",
  voldown: "volume_down",
  vol_down: "volume_down",
  audio_vol_down: "volume_down",
  volume_mute: "volume_mute",
  volumemute: "volume_mute",
  mute: "volume_mute",
  volmute: "volume_mute",
  vol_mute: "volume_mute",
  audio_mute: "volume_mute",
  media_play_pause: "media_play_pause",
  mediaplaypause: "media_play_pause",
  playpause: "media_play_pause",
  play_pause: "media_play_pause",
  play: "media_play_pause",
  media_next: "media_next",
  medianext: "media_next",
  media_next_track: "media_next",
  nexttrack: "media_next",
  next_track: "media_next",
  media_prev: "media_prev",
  mediaprev: "media_prev",
  media_prev_track: "media_prev",
  media_previous: "media_prev",
  prevtrack: "media_prev",
  prev_track: "media_prev",
  previous_track: "media_prev",
  media_stop: "media_stop",
  mediastop: "media_stop",
  stoptrack: "media_stop",
  stop_track: "media_stop",
  minus: "minus",
  "-": "minus",
  subtract: "minus",
  equal: "equal",
  equals: "equal",
  "=": "equal",
  plus: "equal",
  add: "equal",
  comma: "comma",
  ",": "comma",
  period: "period",
  ".": "period",
  slash: "slash",
  "/": "slash",
  semicolon: "semicolon",
  ";": "semicolon",
  quote: "quote",
  "'": "quote",
  bracketleft: "bracketleft",
  "[": "bracketleft",
  bracketright: "bracketright",
  "]": "bracketright",
  backslash: "backslash",
  "\\": "backslash",
  backquote: "backquote",
  "`": "backquote",
};

const FORBIDDEN_OPEN_EXTENSIONS = new Set([
  ".exe",
  ".bat",
  ".cmd",
  ".ps1",
  ".psm1",
  ".psd1",
  ".vbs",
  ".vbe",
  ".js",
  ".jse",
  ".wsf",
  ".wsh",
  ".msi",
  ".msp",
  ".scr",
  ".com",
  ".pif",
  ".hta",
  ".cpl",
  ".msc",
  ".reg",
  ".lnk",
  ".jar",
  ".appref-ms",
]);

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isValidWindowId(value: string): boolean {
  return /^[1-9]\d{0,18}$/.test(value);
}

function assertNormalizedCoord(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${label} must be a normalized coordinate between 0 and 1.`);
  }
  return value;
}

function assertIntRange(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

/**
 * Parses and canonicalizes a ByPilot keyboard shortcut combo.
 * Rejects unknown keys, invalid multi-key chords, and forbidden system chords (Alt+F4, Win+L).
 */
export function parseByPilotKeys(combo: string): string[] {
  if (typeof combo !== "string") throw new Error("Key combination must be a string.");
  const trimmed = combo.normalize("NFKC").trim();
  if (trimmed.length === 0 || trimmed.length > 100 || hasControlChars(trimmed)) {
    throw new Error("Key combination is empty or contains invalid characters.");
  }
  if (isForbiddenDesktopShortcut(trimmed)) {
    throw new Error("That system shortcut is forbidden for desktop automation.");
  }
  const rawParts = trimmed.split("+").map((part) => part.trim().toLowerCase());
  if (rawParts.some((part) => part.length === 0)) {
    throw new Error("Key combination contains an empty key token.");
  }
  const modifiers: string[] = [];
  const mainKeys: string[] = [];
  for (const part of rawParts) {
    let canonical = KEY_ALIASES[part];
    if (!canonical) {
      if (/^[a-z0-9]$/.test(part)) {
        canonical = part;
      } else if (/^f([1-9]|1\d|2[0-4])$/.test(part)) {
        canonical = part;
      }
    }
    if (!canonical) {
      throw new Error(`Unsupported key in combination: ${part}`);
    }
    if (MODIFIER_KEYS.has(canonical)) {
      if (!modifiers.includes(canonical)) modifiers.push(canonical);
    } else {
      mainKeys.push(canonical);
    }
  }
  if (mainKeys.length > 1) {
    throw new Error("Key combination may include at most one non-modifier key.");
  }
  const result = [...modifiers, ...mainKeys];
  if (result.length === 0) {
    throw new Error("Key combination is empty.");
  }
  if (isForbiddenDesktopShortcut(result.join("+"))) {
    throw new Error("That system shortcut is forbidden for desktop automation.");
  }
  return result;
}

/**
 * Computes exact snapped window bounds within a monitor work area.
 */
export function computeSnapBounds(
  workArea: ByPilotBounds,
  position: ByPilotSnapPosition,
): ByPilotBounds {
  const { x: wx, y: wy, width: ww, height: wh } = workArea;
  const halfW = Math.floor(ww / 2);
  const halfH = Math.floor(wh / 2);
  switch (position) {
    case "left":
      return { x: wx, y: wy, width: halfW, height: wh };
    case "right":
      return { x: wx + halfW, y: wy, width: ww - halfW, height: wh };
    case "top":
      return { x: wx, y: wy, width: ww, height: halfH };
    case "bottom":
      return { x: wx, y: wy + halfH, width: ww, height: wh - halfH };
    case "top-left":
      return { x: wx, y: wy, width: halfW, height: halfH };
    case "top-right":
      return { x: wx + halfW, y: wy, width: ww - halfW, height: halfH };
    case "bottom-left":
      return { x: wx, y: wy + halfH, width: halfW, height: wh - halfH };
    case "bottom-right":
      return { x: wx + halfW, y: wy + halfH, width: ww - halfW, height: wh - halfH };
    case "center": {
      const width = Math.max(64, Math.min(ww, Math.round(ww * 0.75)));
      const height = Math.max(64, Math.min(wh, Math.round(wh * 0.75)));
      return {
        x: wx + Math.floor((ww - width) / 2),
        y: wy + Math.floor((wh - height) / 2),
        width,
        height,
      };
    }
  }
}

/**
 * Validates a target for desktop.open: allows http/https URLs or existing absolute
 * local paths that are not executable scripts or binaries.
 */
export async function validateOpenTarget(
  target: string,
  statPath: ByPilotStatFn = stat,
): Promise<{ kind: "url" | "path"; target: string }> {
  if (typeof target !== "string") throw new Error("Target must be a string.");
  const trimmed = target.trim();
  if (trimmed.length === 0) throw new Error("Target must not be empty.");
  if (trimmed.length > 2048) throw new Error("Target exceeds maximum length of 2048 characters.");
  if (trimmed.includes("\0") || hasControlChars(trimmed)) {
    throw new Error("Target contains forbidden control characters.");
  }

  const isWindowsDrive = /^[a-zA-Z]:[\\/]/.test(trimmed);
  const isUncPath = trimmed.startsWith("\\\\");
  const hasScheme = !isWindowsDrive && !isUncPath && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);

  if (hasScheme) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error("Target is not a valid URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new Error(`Unsupported URL scheme: ${parsed.protocol}`);
    }
    return { kind: "url", target: parsed.toString() };
  }

  if (!isWindowsDrive && !isUncPath && !isAbsolute(trimmed)) {
    throw new Error("Local open target must be an absolute path.");
  }

  const extension = extname(trimmed).toLowerCase();
  if (extension && FORBIDDEN_OPEN_EXTENSIONS.has(extension)) {
    throw new Error(`Opening executable or script files (${extension}) is not allowed.`);
  }

  let info: { isFile(): boolean; isDirectory(): boolean };
  try {
    info = await statPath(trimmed);
  } catch {
    throw new Error("Target path does not exist or cannot be accessed.");
  }
  if (!info.isFile() && !info.isDirectory()) {
    throw new Error("Target path must be a regular file or directory.");
  }

  return { kind: "path", target: trimmed };
}

function validateWindowActionInput(input: ByPilotWindowActionInput): ByPilotWindowActionInput {
  if (!isValidWindowId(input.windowId)) {
    throw new Error("windowId must be a valid positive window handle.");
  }
  if (input.pid !== undefined) assertIntRange(input.pid, "pid", 1, 0x7fffffff);
  if (input.app !== undefined && (typeof input.app !== "string" || input.app.length > 200)) {
    throw new Error("app must be a string up to 200 characters.");
  }
  if (!WINDOW_ACTION_SET.has(input.action)) {
    throw new Error(`Unsupported window action: ${String(input.action)}`);
  }
  if (input.action === "snap") {
    if (!input.position || !SNAP_POSITION_SET.has(input.position)) {
      throw new Error("snap action requires a valid snap position.");
    }
  }
  if (input.action === "move") {
    assertIntRange(input.x, "x", -32768, 32768);
    assertIntRange(input.y, "y", -32768, 32768);
  }
  if (input.action === "resize") {
    assertIntRange(input.width, "width", 64, 16384);
    assertIntRange(input.height, "height", 64, 16384);
  }
  return input;
}

function validateCaptureInput(
  input: ByPilotCaptureInput,
): ByPilotCaptureInput & { maxDimension: number } {
  if (input.windowId !== undefined && !isValidWindowId(input.windowId)) {
    throw new Error("windowId must be a valid positive window handle.");
  }
  if (input.pid !== undefined) assertIntRange(input.pid, "pid", 1, 0x7fffffff);
  if (input.monitor !== undefined) assertIntRange(input.monitor, "monitor", 0, 16);
  if (input.app !== undefined && (typeof input.app !== "string" || input.app.length > 200)) {
    throw new Error("app must be a string up to 200 characters.");
  }
  const maxDimension =
    input.maxDimension === undefined
      ? 1280
      : assertIntRange(input.maxDimension, "maxDimension", 64, 4096);
  return { ...input, maxDimension };
}

function validatePointerInput(
  input: ByPilotPointerInput,
): ByPilotPointerInput & { parsedKeys?: string[] } {
  if (input.target !== "window" && input.target !== "screen") {
    throw new Error("target must be 'window' or 'screen'.");
  }
  if (input.target === "window") {
    if (!input.windowId || !isValidWindowId(input.windowId)) {
      throw new Error("window target requires a valid windowId.");
    }
  }
  if (input.pid !== undefined) assertIntRange(input.pid, "pid", 1, 0x7fffffff);
  if (input.monitor !== undefined) assertIntRange(input.monitor, "monitor", 0, 16);
  if (input.app !== undefined && (typeof input.app !== "string" || input.app.length > 200)) {
    throw new Error("app must be a string up to 200 characters.");
  }
  if (!POINTER_ACTION_SET.has(input.action)) {
    throw new Error(`Unsupported pointer action: ${String(input.action)}`);
  }

  switch (input.action) {
    case "click":
    case "double-click":
    case "right-click":
    case "middle-click":
    case "move":
      assertNormalizedCoord(input.x, "x");
      assertNormalizedCoord(input.y, "y");
      return input;
    case "drag":
      assertNormalizedCoord(input.x, "x");
      assertNormalizedCoord(input.y, "y");
      assertNormalizedCoord(input.toX, "toX");
      assertNormalizedCoord(input.toY, "toY");
      return input;
    case "scroll": {
      if (input.x !== undefined || input.y !== undefined) {
        assertNormalizedCoord(input.x, "x");
        assertNormalizedCoord(input.y, "y");
      }
      const direction = input.direction ?? "down";
      if (!SCROLL_DIRECTIONS.has(direction)) {
        throw new Error(`Unsupported scroll direction: ${String(direction)}`);
      }
      const amount = input.amount === undefined ? 3 : assertIntRange(input.amount, "amount", 1, 50);
      return { ...input, direction, amount };
    }
    case "type":
      if (typeof input.text !== "string" || input.text.length === 0) {
        throw new Error("type action requires non-empty text.");
      }
      if (input.text.length > 10_000) {
        throw new Error("type text exceeds maximum length of 10000 characters.");
      }
      if (input.text.includes("\0")) {
        throw new Error("type text must not contain NUL bytes.");
      }
      return input;
    case "press": {
      if (typeof input.keys !== "string" || input.keys.trim().length === 0) {
        throw new Error("press action requires a key combination.");
      }
      const parsedKeys = parseByPilotKeys(input.keys);
      return { ...input, parsedKeys };
    }
  }
}

/** Escapes non-ASCII characters as \uXXXX so stdin JSON is 100% ASCII-safe on any codepage. */
function serializeAsciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (ch) => {
    return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
  });
}

// Fixed C# source for BycodaByPilot, streamed once over stdin on worker start to stay well
// below Windows CreateProcessW's 32,767-character command line limit. Never interpolated with user input.
export const WINDOWS_BYPILOT_CSHARP = String.raw`
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class BycodaByPilot {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct MONITORINFO {
    public int cbSize;
    public RECT rcMonitor;
    public RECT rcWork;
    public uint dwFlags;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct WtsInfo1 {
    public uint SessionId; public int State; public int Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=33)] public string Station;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=21)] public string User;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=18)] public string Domain;
    public long LogonTime; public long ConnectTime; public long DisconnectTime; public long LastInputTime; public long CurrentTime;
    public uint IncomingBytes; public uint OutgoingBytes; public uint IncomingFrames; public uint OutgoingFrames; public uint IncomingCompressedBytes; public uint OutgoingCompressedBytes;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct WtsInfo { public uint Level; public WtsInfo1 Data; }

  [StructLayout(LayoutKind.Sequential)]
  private struct INPUT { public uint type; public InputUnion u; }
  [StructLayout(LayoutKind.Explicit)]
  private struct InputUnion {
    [FieldOffset(0)] public MOUSEINPUT mi;
    [FieldOffset(0)] public KEYBDINPUT ki;
    [FieldOffset(0)] public HARDWAREINPUT hi;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct MOUSEINPUT {
    public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct KEYBDINPUT {
    public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct HARDWAREINPUT {
    public uint uMsg; public ushort wParamL; public ushort wParamH;
  }

  private delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);
  private delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdcMonitor, ref RECT lprcMonitor, IntPtr dwData);

  [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr hwnd, int nCmdShow);
  [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hwnd, int nCmdShow);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern bool PostMessageW(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr hwnd, IntPtr insertAfter, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowTextW(IntPtr hwnd, StringBuilder text, int maxCount);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowLongW(IntPtr hwnd, int index);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr lprcClip, MonitorEnumProc lpfnEnum, IntPtr dwData);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFO lpmi);
  [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll", SetLastError=true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
  [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr hdcDest, int xDest, int yDest, int width, int height, IntPtr hdcSrc, int xSrc, int ySrc, uint rop);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attribute, out int value, int cbAttribute);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attribute, out RECT value, int cbAttribute);
  [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] private static extern bool QueryFullProcessImageNameW(IntPtr handle, int flags, StringBuilder path, ref int size);
  [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
  [DllImport("wtsapi32.dll", SetLastError=true)] private static extern bool WTSQuerySessionInformationW(IntPtr server, uint session, int info, out IntPtr buffer, out uint bytes);
  [DllImport("wtsapi32.dll")] private static extern void WTSFreeMemory(IntPtr buffer);
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr ShellExecuteW(IntPtr hwnd, string lpOperation, string lpFile, string lpParameters, string lpDirectory, int nShowCmd);

  private static readonly uint CurrentSessionId = (uint)System.Diagnostics.Process.GetCurrentProcess().SessionId;

  public static void InitDpi() {
    try {
      if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
    } catch { }
    try { SetProcessDPIAware(); } catch { }
  }

  public static bool IsSessionLocked() {
    IntPtr buffer; uint bytes;
    if (!WTSQuerySessionInformationW(IntPtr.Zero, CurrentSessionId, 25, out buffer, out bytes)) return true;
    try {
      if (buffer == IntPtr.Zero || bytes < Marshal.SizeOf(typeof(WtsInfo))) return true;
      WtsInfo value = (WtsInfo)Marshal.PtrToStructure(buffer, typeof(WtsInfo));
      if (value.Level != 1 || (value.Data.Flags != 0 && value.Data.Flags != 1)) return true;
      return value.Data.Flags == 0 || value.Data.State != 0;
    } finally { WTSFreeMemory(buffer); }
  }

  private static bool MatchesApp(string imageName, string filter) {
    if (string.IsNullOrEmpty(filter)) return true;
    string f = filter.Trim();
    if (f.Length == 0) return true;
    string withExe = f.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? f : (f + ".exe");
    return string.Equals(imageName, withExe, StringComparison.OrdinalIgnoreCase)
        || string.Equals(imageName, f, StringComparison.OrdinalIgnoreCase);
  }

  private static string ReadProcessImageName(uint pid, Dictionary<uint, string> cache) {
    string cached;
    if (cache != null && cache.TryGetValue(pid, out cached)) return cached;
    IntPtr handle = OpenProcess(0x1000, false, pid);
    if (handle == IntPtr.Zero) return null;
    try {
      var sb = new StringBuilder(1024);
      int size = sb.Capacity;
      if (!QueryFullProcessImageNameW(handle, 0, sb, ref size)) return null;
      string name = Path.GetFileName(sb.ToString());
      if (cache != null) cache[pid] = name;
      return name;
    } finally { CloseHandle(handle); }
  }

  private static RECT GetFrameRect(IntPtr hwnd) {
    RECT rect;
    if (DwmGetWindowAttribute(hwnd, 9, out rect, Marshal.SizeOf(typeof(RECT))) == 0
        && rect.Right > rect.Left && rect.Bottom > rect.Top) {
      return rect;
    }
    GetWindowRect(hwnd, out rect);
    return rect;
  }

  private static object BoundsObj(RECT r) {
    return new {
      x = r.Left,
      y = r.Top,
      width = Math.Max(0, r.Right - r.Left),
      height = Math.Max(0, r.Bottom - r.Top)
    };
  }

  public static object[] ListWindows(string appFilter) {
    var rows = new List<object>();
    var cache = new Dictionary<uint, string>();
    var titleBuf = new StringBuilder(4001);
    IntPtr fg = GetForegroundWindow();
    EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
      if (!IsWindowVisible(hwnd)) return true;
      int exStyle = GetWindowLongW(hwnd, -20);
      if ((exStyle & 0x00000080) != 0 && (exStyle & 0x00040000) == 0) return true;
      int cloaked = 0;
      if (DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
      int len = GetWindowTextW(hwnd, titleBuf, titleBuf.Capacity);
      if (len <= 0) return true;
      string title = titleBuf.ToString();
      if (string.IsNullOrWhiteSpace(title)) return true;
      uint pid;
      if (GetWindowThreadProcessId(hwnd, out pid) == 0) return true;
      string name = ReadProcessImageName(pid, cache);
      if (string.IsNullOrEmpty(name)) return true;
      if (!MatchesApp(name, appFilter)) return true;
      uint checkedPid;
      if (GetWindowThreadProcessId(hwnd, out checkedPid) == 0 || checkedPid != pid) return true;
      RECT r = GetFrameRect(hwnd);
      rows.Add(new {
        id = hwnd.ToInt64().ToString(CultureInfo.InvariantCulture),
        title = title,
        app = name,
        pid = (int)pid,
        minimized = IsIconic(hwnd),
        maximized = IsZoomed(hwnd),
        foreground = hwnd == fg,
        bounds = BoundsObj(r)
      });
      return rows.Count < 200;
    }, IntPtr.Zero);
    return rows.ToArray();
  }

  private static bool VerifyWindow(string windowIdStr, long expectedPid, string expectedApp, out IntPtr hwnd, out string code, out string message) {
    hwnd = IntPtr.Zero; code = null; message = null;
    long rawId;
    if (string.IsNullOrEmpty(windowIdStr) || !long.TryParse(windowIdStr, NumberStyles.Integer, CultureInfo.InvariantCulture, out rawId) || rawId <= 0) {
      code = "invalid_window_id"; message = "Invalid window handle."; return false;
    }
    hwnd = new IntPtr(rawId);
    if (!IsWindow(hwnd)) {
      code = "window_not_found"; message = "Target window no longer exists."; return false;
    }
    uint pid;
    if (GetWindowThreadProcessId(hwnd, out pid) == 0) {
      code = "window_not_found"; message = "Could not identify target window process."; return false;
    }
    if (expectedPid > 0 && pid != (uint)expectedPid) {
      code = "pid_mismatch"; message = "Target window PID no longer matches."; return false;
    }
    if (!string.IsNullOrEmpty(expectedApp)) {
      string image = ReadProcessImageName(pid, null);
      if (string.IsNullOrEmpty(image) || !MatchesApp(image, expectedApp)) {
        code = "app_mismatch"; message = "Target window application no longer matches."; return false;
      }
    }
    return true;
  }

  private static bool BringToForeground(IntPtr hwnd) {
    if (IsIconic(hwnd)) {
      ShowWindowAsync(hwnd, 9);
      for (int i = 0; i < 8 && IsIconic(hwnd); i++) Thread.Sleep(20);
    }
    SetForegroundWindow(hwnd);
    if (GetForegroundWindow() == hwnd) return true;

    IntPtr fg = GetForegroundWindow();
    uint fgPid;
    uint fgThread = fg != IntPtr.Zero ? GetWindowThreadProcessId(fg, out fgPid) : 0;
    uint targetPid;
    uint targetThread = GetWindowThreadProcessId(hwnd, out targetPid);
    uint myThread = GetCurrentThreadId();
    bool attachedFg = false;
    bool attachedTarget = false;
    try {
      if (fgThread != 0 && fgThread != myThread) attachedFg = AttachThreadInput(myThread, fgThread, true);
      if (targetThread != 0 && targetThread != myThread && targetThread != fgThread) attachedTarget = AttachThreadInput(myThread, targetThread, true);
      BringWindowToTop(hwnd);
      ShowWindow(hwnd, IsIconic(hwnd) ? 9 : 5);
      SetForegroundWindow(hwnd);
    } finally {
      if (attachedTarget) AttachThreadInput(myThread, targetThread, false);
      if (attachedFg) AttachThreadInput(myThread, fgThread, false);
    }
    for (int i = 0; i < 10; i++) {
      if (GetForegroundWindow() == hwnd) return true;
      Thread.Sleep(20);
    }
    return GetForegroundWindow() == hwnd;
  }

  private static void RestoreIfIconicOrZoomed(IntPtr hwnd) {
    if (IsIconic(hwnd) || IsZoomed(hwnd)) {
      ShowWindow(hwnd, 9);
      for (int i = 0; i < 8 && (IsIconic(hwnd) || IsZoomed(hwnd)); i++) Thread.Sleep(20);
    }
  }

  private struct MonEntry { public IntPtr Handle; public MONITORINFO Info; }

  private static List<MonEntry> GetMonitors() {
    var list = new List<MonEntry>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr data) {
      var mi = new MONITORINFO();
      mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
      if (GetMonitorInfoW(hMon, ref mi)) list.Add(new MonEntry { Handle = hMon, Info = mi });
      return true;
    }, IntPtr.Zero);
    list.Sort(delegate(MonEntry a, MonEntry b) {
      bool ap = (a.Info.dwFlags & 1) != 0;
      bool bp = (b.Info.dwFlags & 1) != 0;
      if (ap != bp) return ap ? -1 : 1;
      int cmpX = a.Info.rcMonitor.Left.CompareTo(b.Info.rcMonitor.Left);
      return cmpX != 0 ? cmpX : a.Info.rcMonitor.Top.CompareTo(b.Info.rcMonitor.Top);
    });
    return list;
  }

  private static int FindMonitorIndex(List<MonEntry> monitors, IntPtr hMon) {
    for (int i = 0; i < monitors.Count; i++) {
      if (monitors[i].Handle == hMon) return i;
    }
    return 0;
  }

  public static object WindowAction(string windowId, long pid, string app, string action, string position, int x, int y, int width, int height) {
    IntPtr hwnd; string code; string message;
    if (!VerifyWindow(windowId, pid, app, out hwnd, out code, out message)) {
      return new { ok = false, verified = false, delivery = "not_delivered", code = code, message = message };
    }
    if (action == "focus") {
      bool focused = BringToForeground(hwnd);
      return new {
        ok = focused,
        verified = focused,
        delivery = focused ? "delivered_verified" : "delivered_unverified",
        code = focused ? null : "focus_unverified",
        message = focused ? null : "Window did not become foreground."
      };
    }
    if (action == "minimize") {
      ShowWindowAsync(hwnd, 6);
      bool ok = false;
      for (int i = 0; i < 12; i++) { if (IsIconic(hwnd)) { ok = true; break; } Thread.Sleep(25); }
      return new { ok = ok, verified = ok, delivery = ok ? "delivered_verified" : "delivered_unverified", code = ok ? null : "minimize_unverified", message = ok ? null : "Window did not minimize." };
    }
    if (action == "maximize") {
      ShowWindowAsync(hwnd, 3);
      bool ok = false;
      for (int i = 0; i < 12; i++) { if (IsZoomed(hwnd)) { ok = true; break; } Thread.Sleep(25); }
      return new { ok = ok, verified = ok, delivery = ok ? "delivered_verified" : "delivered_unverified", code = ok ? null : "maximize_unverified", message = ok ? null : "Window did not maximize." };
    }
    if (action == "restore") {
      ShowWindowAsync(hwnd, 9);
      bool ok = false;
      for (int i = 0; i < 12; i++) { if (!IsIconic(hwnd)) { ok = true; break; } Thread.Sleep(25); }
      return new { ok = ok, verified = ok, delivery = ok ? "delivered_verified" : "delivered_unverified", code = ok ? null : "restore_unverified", message = ok ? null : "Window did not restore." };
    }
    if (action == "close") {
      bool posted = PostMessageW(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
      if (!posted) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "close_failed", message = "Could not post WM_CLOSE to target window." };
      }
      bool gone = false;
      for (int i = 0; i < 10; i++) { if (!IsWindow(hwnd)) { gone = true; break; } Thread.Sleep(25); }
      return new {
        ok = true,
        verified = gone,
        delivery = gone ? "delivered_verified" : "delivered_unverified",
        code = gone ? null : "delivered_unverified",
        message = gone ? null : "Close request sent; window is still open."
      };
    }
    if (action == "move" || action == "resize") {
      RestoreIfIconicOrZoomed(hwnd);
      RECT cur;
      GetWindowRect(hwnd, out cur);
      int curW = Math.Max(64, cur.Right - cur.Left);
      int curH = Math.Max(64, cur.Bottom - cur.Top);
      int vx = GetSystemMetrics(76);
      int vy = GetSystemMetrics(77);
      int vw = Math.Max(640, GetSystemMetrics(78));
      int vh = Math.Max(480, GetSystemMetrics(79));
      bool moved;
      if (action == "move") {
        int tx = Math.Max(vx, Math.Min(vx + vw - Math.Min(curW, 64), x));
        int ty = Math.Max(vy, Math.Min(vy + vh - Math.Min(curH, 64), y));
        moved = SetWindowPos(hwnd, IntPtr.Zero, tx, ty, 0, 0, 0x0001 | 0x0004 | 0x0010);
      } else {
        int tw = Math.Max(64, Math.Min(vw, width));
        int th = Math.Max(64, Math.Min(vh, height));
        moved = SetWindowPos(hwnd, IntPtr.Zero, 0, 0, tw, th, 0x0002 | 0x0004 | 0x0010);
      }
      return new {
        ok = moved,
        verified = moved,
        delivery = moved ? "delivered_verified" : "not_delivered",
        code = moved ? null : "set_window_pos_failed",
        message = moved ? null : "SetWindowPos failed."
      };
    }
    if (action == "snap") {
      IntPtr hMon = MonitorFromWindow(hwnd, 2);
      var mi = new MONITORINFO();
      mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
      if (!GetMonitorInfoW(hMon, ref mi)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "monitor_info_failed", message = "Could not query monitor work area." };
      }
      RestoreIfIconicOrZoomed(hwnd);
      RECT work = mi.rcWork;
      int wx = work.Left; int wy = work.Top;
      int ww = Math.Max(64, work.Right - work.Left);
      int wh = Math.Max(64, work.Bottom - work.Top);
      int halfW = ww / 2;
      int halfH = wh / 2;
      int tx = wx, ty = wy, tw = ww, th = wh;
      switch (position) {
        case "left": tw = halfW; break;
        case "right": tx = wx + halfW; tw = ww - halfW; break;
        case "top": th = halfH; break;
        case "bottom": ty = wy + halfH; th = wh - halfH; break;
        case "top-left": tw = halfW; th = halfH; break;
        case "top-right": tx = wx + halfW; tw = ww - halfW; th = halfH; break;
        case "bottom-left": ty = wy + halfH; tw = halfW; th = wh - halfH; break;
        case "bottom-right": tx = wx + halfW; ty = wy + halfH; tw = ww - halfW; th = wh - halfH; break;
        case "center":
          tw = Math.Max(64, Math.Min(ww, (int)Math.Round(ww * 0.75)));
          th = Math.Max(64, Math.Min(wh, (int)Math.Round(wh * 0.75)));
          tx = wx + (ww - tw) / 2;
          ty = wy + (wh - th) / 2;
          break;
        default:
          return new { ok = false, verified = false, delivery = "not_delivered", code = "invalid_position", message = "Unsupported snap position." };
      }
      RECT winRect; GetWindowRect(hwnd, out winRect);
      RECT frameRect = GetFrameRect(hwnd);
      int padLeft = Math.Max(0, frameRect.Left - winRect.Left);
      int padTop = Math.Max(0, frameRect.Top - winRect.Top);
      int padRight = Math.Max(0, winRect.Right - frameRect.Right);
      int padBottom = Math.Max(0, winRect.Bottom - frameRect.Bottom);
      bool snapped = SetWindowPos(hwnd, IntPtr.Zero, tx - padLeft, ty - padTop, tw + padLeft + padRight, th + padTop + padBottom, 0x0004 | 0x0010);
      return new {
        ok = snapped,
        verified = snapped,
        delivery = snapped ? "delivered_verified" : "not_delivered",
        code = snapped ? null : "snap_failed",
        message = snapped ? null : "SetWindowPos snap failed."
      };
    }
    return new { ok = false, verified = false, delivery = "not_delivered", code = "unknown_action", message = "Unsupported window action." };
  }

  private static Bitmap CaptureScreenRect(int x, int y, int width, int height) {
    var bmp = new Bitmap(width, height, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(bmp)) {
      IntPtr dst = g.GetHdc();
      IntPtr src = GetDC(IntPtr.Zero);
      try {
        if (src == IntPtr.Zero) throw new InvalidOperationException("Screen DC unavailable.");
        if (!BitBlt(dst, 0, 0, width, height, src, x, y, 0x00CC0020)) {
          throw new InvalidOperationException("BitBlt failed.");
        }
      } finally {
        if (src != IntPtr.Zero) ReleaseDC(IntPtr.Zero, src);
        g.ReleaseHdc(dst);
      }
    }
    return bmp;
  }

  private static bool IsAllBlack(Bitmap bmp) {
    int w = bmp.Width; int h = bmp.Height;
    for (int gy = 1; gy <= 5; gy++) {
      int py = Math.Min(h - 1, (h * gy) / 6);
      for (int gx = 1; gx <= 5; gx++) {
        int px = Math.Min(w - 1, (w * gx) / 6);
        Color c = bmp.GetPixel(px, py);
        if (c.R != 0 || c.G != 0 || c.B != 0) return false;
      }
    }
    return true;
  }

  private static Bitmap CaptureWindowBitmap(IntPtr hwnd, RECT frame) {
    int fw = Math.Max(1, frame.Right - frame.Left);
    int fh = Math.Max(1, frame.Bottom - frame.Top);
    if (GetForegroundWindow() == hwnd) {
      return CaptureScreenRect(frame.Left, frame.Top, fw, fh);
    }
    RECT winRect;
    if (GetWindowRect(hwnd, out winRect) && winRect.Right > winRect.Left && winRect.Bottom > winRect.Top) {
      int ww = winRect.Right - winRect.Left;
      int wh = winRect.Bottom - winRect.Top;
      using (var full = new Bitmap(ww, wh, PixelFormat.Format32bppArgb)) {
        bool ok;
        using (var g = Graphics.FromImage(full)) {
          IntPtr hdc = g.GetHdc();
          try { ok = PrintWindow(hwnd, hdc, 2); }
          finally { g.ReleaseHdc(hdc); }
        }
        if (ok) {
          int cx = Math.Max(0, frame.Left - winRect.Left);
          int cy = Math.Max(0, frame.Top - winRect.Top);
          int cw = Math.Min(fw, ww - cx);
          int ch = Math.Min(fh, wh - cy);
          if (cw > 0 && ch > 0) {
            var cropped = new Bitmap(cw, ch, PixelFormat.Format24bppRgb);
            using (var cg = Graphics.FromImage(cropped)) {
              cg.DrawImage(full, new Rectangle(0, 0, cw, ch), new Rectangle(cx, cy, cw, ch), GraphicsUnit.Pixel);
            }
            if (!IsAllBlack(cropped)) return cropped;
            cropped.Dispose();
          }
        }
      }
    }
    return CaptureScreenRect(frame.Left, frame.Top, fw, fh);
  }

  private static Bitmap ScaleBitmap(Bitmap src, int maxDim) {
    if (src.Width <= maxDim && src.Height <= maxDim) return src;
    double scale = Math.Min((double)maxDim / src.Width, (double)maxDim / src.Height);
    int nw = Math.Max(1, (int)Math.Round(src.Width * scale));
    int nh = Math.Max(1, (int)Math.Round(src.Height * scale));
    var dst = new Bitmap(nw, nh, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(dst)) {
      g.InterpolationMode = InterpolationMode.HighQualityBicubic;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      g.CompositingQuality = CompositingQuality.HighQuality;
      g.DrawImage(src, 0, 0, nw, nh);
    }
    return dst;
  }

  public static object CaptureScreen(int monitorIndex, string windowId, long pid, string app, int maxDimension) {
    var monitors = GetMonitors();
    if (monitors.Count == 0) {
      return new { ok = false, code = "no_monitors", message = "No display monitors detected." };
    }
    RECT bounds;
    int selectedMonitor = 0;
    Bitmap raw = null;
    try {
      if (!string.IsNullOrEmpty(windowId)) {
        IntPtr hwnd; string code; string message;
        if (!VerifyWindow(windowId, pid, app, out hwnd, out code, out message)) {
          return new { ok = false, code = code, message = message };
        }
        if (IsIconic(hwnd)) {
          return new { ok = false, code = "window_minimized", message = "Cannot capture a minimized window." };
        }
        bounds = GetFrameRect(hwnd);
        if (bounds.Right <= bounds.Left || bounds.Bottom <= bounds.Top) {
          return new { ok = false, code = "empty_bounds", message = "Window has empty bounds." };
        }
        selectedMonitor = FindMonitorIndex(monitors, MonitorFromWindow(hwnd, 2));
        raw = CaptureWindowBitmap(hwnd, bounds);
      } else {
        if (monitorIndex >= 0) {
          if (monitorIndex >= monitors.Count) {
            return new { ok = false, code = "monitor_not_found", message = "Requested monitor index does not exist." };
          }
          selectedMonitor = monitorIndex;
        } else {
          IntPtr fg = GetForegroundWindow();
          selectedMonitor = fg != IntPtr.Zero ? FindMonitorIndex(monitors, MonitorFromWindow(fg, 2)) : 0;
        }
        bounds = monitors[selectedMonitor].Info.rcMonitor;
        int mw = Math.Max(1, bounds.Right - bounds.Left);
        int mh = Math.Max(1, bounds.Bottom - bounds.Top);
        raw = CaptureScreenRect(bounds.Left, bounds.Top, mw, mh);
      }

      int cap = Math.Max(64, maxDimension);
      Bitmap current = ScaleBitmap(raw, cap);
      try {
        byte[] pngBytes;
        while (true) {
          using (var ms = new MemoryStream()) {
            current.Save(ms, ImageFormat.Png);
            pngBytes = ms.ToArray();
          }
          if (pngBytes.Length <= 512 * 1024 || Math.Max(current.Width, current.Height) <= 320) break;
          int nextMax = Math.Max(320, (int)Math.Round(Math.Max(current.Width, current.Height) * 0.8));
          Bitmap smaller = ScaleBitmap(current, nextMax);
          if (!object.ReferenceEquals(current, raw)) current.Dispose();
          current = smaller;
        }
        return new {
          ok = true,
          data = Convert.ToBase64String(pngBytes),
          width = current.Width,
          height = current.Height,
          bounds = BoundsObj(bounds),
          monitor = selectedMonitor
        };
      } finally {
        if (!object.ReferenceEquals(current, raw)) current.Dispose();
      }
    } finally {
      if (raw != null) raw.Dispose();
    }
  }

  private static void PhysicalToAbsolute(int px, int py, out int absX, out int absY) {
    int vx = GetSystemMetrics(76);
    int vy = GetSystemMetrics(77);
    int vw = Math.Max(1, GetSystemMetrics(78));
    int vh = Math.Max(1, GetSystemMetrics(79));
    absX = Math.Max(0, Math.Min(65535, (int)Math.Round(((double)(px - vx) * 65535.0) / Math.Max(1, vw - 1))));
    absY = Math.Max(0, Math.Min(65535, (int)Math.Round(((double)(py - vy) * 65535.0) / Math.Max(1, vh - 1))));
  }

  private static bool SendMouse(uint flags, int absX, int absY, uint mouseData) {
    var inputs = new INPUT[1];
    inputs[0].type = 0; // INPUT_MOUSE
    inputs[0].u.mi.dx = absX;
    inputs[0].u.mi.dy = absY;
    inputs[0].u.mi.mouseData = mouseData;
    inputs[0].u.mi.dwFlags = flags;
    return SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) == 1;
  }

  private static bool MoveMouseTo(int px, int py) {
    int ax, ay;
    PhysicalToAbsolute(px, py, out ax, out ay);
    return SendMouse(0x0001 | 0x8000 | 0x4000, ax, ay, 0);
  }

  private static bool IsEscapeDown() {
    return (GetAsyncKeyState(0x1B) & 0x8000) != 0;
  }

  private static bool ResolveKey(string key, out ushort vk, out bool extended) {
    vk = 0; extended = false;
    if (string.IsNullOrEmpty(key)) return false;
    if (key.Length == 1) {
      char c = key[0];
      if (c >= 'a' && c <= 'z') { vk = (ushort)(0x41 + (c - 'a')); return true; }
      if (c >= '0' && c <= '9') { vk = (ushort)(0x30 + (c - '0')); return true; }
    }
    if (key.StartsWith("f") && key.Length >= 2) {
      int fn;
      if (int.TryParse(key.Substring(1), NumberStyles.Integer, CultureInfo.InvariantCulture, out fn) && fn >= 1 && fn <= 24) {
        vk = (ushort)(0x6F + fn); return true;
      }
    }
    switch (key) {
      case "ctrl": vk = 0x11; return true;
      case "shift": vk = 0x10; return true;
      case "alt": vk = 0x12; return true;
      case "win": vk = 0x5B; extended = true; return true;
      case "enter": vk = 0x0D; return true;
      case "escape": vk = 0x1B; return true;
      case "tab": vk = 0x09; return true;
      case "backspace": vk = 0x08; return true;
      case "delete": vk = 0x2E; extended = true; return true;
      case "space": vk = 0x20; return true;
      case "up": vk = 0x26; extended = true; return true;
      case "down": vk = 0x28; extended = true; return true;
      case "left": vk = 0x25; extended = true; return true;
      case "right": vk = 0x27; extended = true; return true;
      case "home": vk = 0x24; extended = true; return true;
      case "end": vk = 0x23; extended = true; return true;
      case "pageup": vk = 0x21; extended = true; return true;
      case "pagedown": vk = 0x22; extended = true; return true;
      case "insert": vk = 0x2D; extended = true; return true;
      case "printscreen": vk = 0x2C; extended = true; return true;
      case "capslock": vk = 0x14; return true;
      case "numlock": vk = 0x90; extended = true; return true;
      case "scrolllock": vk = 0x91; return true;
      case "pause": vk = 0x13; return true;
      case "apps": vk = 0x5D; extended = true; return true;
      case "volume_mute": vk = 0xAD; extended = true; return true;
      case "volume_down": vk = 0xAE; extended = true; return true;
      case "volume_up": vk = 0xAF; extended = true; return true;
      case "media_next": vk = 0xB0; extended = true; return true;
      case "media_prev": vk = 0xB1; extended = true; return true;
      case "media_stop": vk = 0xB2; extended = true; return true;
      case "media_play_pause": vk = 0xB3; extended = true; return true;
      case "minus": vk = 0xBD; return true;
      case "equal": vk = 0xBB; return true;
      case "comma": vk = 0xBC; return true;
      case "period": vk = 0xBE; return true;
      case "slash": vk = 0xBF; return true;
      case "semicolon": vk = 0xBA; return true;
      case "quote": vk = 0xDE; return true;
      case "bracketleft": vk = 0xDB; return true;
      case "bracketright": vk = 0xDD; return true;
      case "backslash": vk = 0xDC; return true;
      case "backquote": vk = 0xC0; return true;
      default: return false;
    }
  }

  private static INPUT MakeKeyVk(ushort vk, bool extended, bool keyUp) {
    var input = new INPUT();
    input.type = 1; // INPUT_KEYBOARD
    input.u.ki.wVk = vk;
    input.u.ki.dwFlags = (extended ? 0x0001u : 0u) | (keyUp ? 0x0002u : 0u);
    return input;
  }

  private static INPUT MakeKeyUnicode(ushort codeUnit, bool keyUp) {
    var input = new INPUT();
    input.type = 1; // INPUT_KEYBOARD
    input.u.ki.wScan = codeUnit;
    input.u.ki.dwFlags = 0x0004u | (keyUp ? 0x0002u : 0u);
    return input;
  }

  public static object PointerAction(
    string target, string windowId, long pid, string app, int monitorIndex,
    string action, bool hasCoords, double nx, double ny, bool hasTo, double toX, double toY,
    string direction, int amount, string text, string[] keys
  ) {
    if (IsSessionLocked()) {
      return new { ok = false, verified = false, delivery = "not_delivered", code = "session_locked", message = "Desktop session is locked." };
    }
    if (IsEscapeDown()) {
      return new { ok = false, verified = false, delivery = "not_delivered", code = "owner_takeover", message = "Stopped because you moved the mouse or pressed Escape." };
    }

    RECT rect;
    if (target == "window") {
      IntPtr hwnd; string code; string message;
      if (!VerifyWindow(windowId, pid, app, out hwnd, out code, out message)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = code, message = message };
      }
      bool needsFocus = action == "click" || action == "double-click" || action == "right-click"
                     || action == "middle-click" || action == "drag" || action == "type" || action == "press";
      if (needsFocus && GetForegroundWindow() != hwnd) {
        if (!BringToForeground(hwnd)) {
          return new { ok = false, verified = false, delivery = "not_delivered", code = "focus_failed", message = "Could not bring target window to foreground." };
        }
      }
      rect = GetFrameRect(hwnd);
      if (rect.Right <= rect.Left || rect.Bottom <= rect.Top) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "empty_bounds", message = "Target window has empty bounds." };
      }
    } else {
      var monitors = GetMonitors();
      if (monitors.Count == 0) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "no_monitors", message = "No display monitors detected." };
      }
      int idx = monitorIndex;
      if (idx < 0) {
        IntPtr fg = GetForegroundWindow();
        idx = fg != IntPtr.Zero ? FindMonitorIndex(monitors, MonitorFromWindow(fg, 2)) : 0;
      }
      if (idx >= monitors.Count) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "monitor_not_found", message = "Requested monitor index does not exist." };
      }
      rect = monitors[idx].Info.rcMonitor;
    }

    int rw = Math.Max(1, rect.Right - rect.Left);
    int rh = Math.Max(1, rect.Bottom - rect.Top);
    int px = rect.Left + (int)Math.Round(nx * Math.Max(1, rw - 1));
    int py = rect.Top + (int)Math.Round(ny * Math.Max(1, rh - 1));

    if (action == "move") {
      bool ok = MoveMouseTo(px, py);
      return new { ok = ok, verified = ok, delivery = ok ? "delivered_verified" : "not_delivered", code = ok ? null : "input_blocked", message = ok ? null : "Mouse move was blocked." };
    }
    if (action == "click" || action == "double-click" || action == "right-click" || action == "middle-click") {
      uint downFlag = action == "right-click" ? 0x0008u : (action == "middle-click" ? 0x0020u : 0x0002u);
      uint upFlag = action == "right-click" ? 0x0010u : (action == "middle-click" ? 0x0040u : 0x0004u);
      int ax, ay;
      PhysicalToAbsolute(px, py, out ax, out ay);
      bool ok = MoveMouseTo(px, py)
             && SendMouse(downFlag | 0x8000u | 0x4000u, ax, ay, 0)
             && SendMouse(upFlag | 0x8000u | 0x4000u, ax, ay, 0);
      if (ok && action == "double-click") {
        Thread.Sleep(40);
        ok = SendMouse(downFlag | 0x8000u | 0x4000u, ax, ay, 0)
          && SendMouse(upFlag | 0x8000u | 0x4000u, ax, ay, 0);
      }
      return new { ok = ok, verified = ok, delivery = ok ? "delivered_verified" : "not_delivered", code = ok ? null : "input_blocked", message = ok ? null : "Mouse input was blocked by Windows." };
    }
    if (action == "drag") {
      int ex = rect.Left + (int)Math.Round(toX * Math.Max(1, rw - 1));
      int ey = rect.Top + (int)Math.Round(toY * Math.Max(1, rh - 1));
      int startAx, startAy;
      PhysicalToAbsolute(px, py, out startAx, out startAy);
      if (!MoveMouseTo(px, py)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "input_blocked", message = "Drag start move was blocked." };
      }
      if (!SendMouse(0x0002u | 0x8000u | 0x4000u, startAx, startAy, 0)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "input_blocked", message = "Mouse button down was blocked." };
      }
      bool released = false;
      try {
        POINT lastPos;
        if (!GetCursorPos(out lastPos)) { lastPos.X = px; lastPos.Y = py; }
        const int steps = 12;
        for (int step = 1; step <= steps; step++) {
          Thread.Sleep(15);
          POINT cur;
          if (IsEscapeDown() || (GetCursorPos(out cur) && (Math.Abs(cur.X - lastPos.X) > 16 || Math.Abs(cur.Y - lastPos.Y) > 16))) {
            SendMouse(0x0004u, 0, 0, 0);
            released = true;
            return new { ok = false, verified = false, delivery = "delivered_unverified", code = "owner_takeover", message = "Stopped because you moved the mouse or pressed Escape." };
          }
          int sx = px + (int)Math.Round((ex - px) * (step / (double)steps));
          int sy = py + (int)Math.Round((ey - py) * (step / (double)steps));
          MoveMouseTo(sx, sy);
          if (!GetCursorPos(out lastPos)) { lastPos.X = sx; lastPos.Y = sy; }
        }
        int endAx, endAy;
        PhysicalToAbsolute(ex, ey, out endAx, out endAy);
        SendMouse(0x0004u | 0x8000u | 0x4000u, endAx, endAy, 0);
        released = true;
        return new { ok = true, verified = true, delivery = "delivered_verified", code = (string)null, message = (string)null };
      } finally {
        if (!released) SendMouse(0x0004u, 0, 0, 0);
      }
    }
    if (action == "scroll") {
      if (hasCoords) MoveMouseTo(px, py);
      int delta = Math.Max(1, amount) * 120;
      uint flags = (direction == "left" || direction == "right") ? 0x1000u : 0x0800u;
      int signedDelta = (direction == "down" || direction == "left") ? -delta : delta;
      bool ok = SendMouse(flags, 0, 0, unchecked((uint)signedDelta));
      return new { ok = ok, verified = ok, delivery = ok ? "delivered_verified" : "not_delivered", code = ok ? null : "input_blocked", message = ok ? null : "Scroll input was blocked." };
    }
    if (action == "type") {
      string normalized = (text ?? "").Replace("\r\n", "\n").Replace("\r", "\n");
      var batch = new List<INPUT>(64);
      int size = Marshal.SizeOf(typeof(INPUT));
      for (int i = 0; i < normalized.Length; i++) {
        if ((i & 31) == 0 && IsEscapeDown()) {
          return new { ok = false, verified = false, delivery = "delivered_unverified", code = "owner_takeover", message = "Stopped because you moved the mouse or pressed Escape." };
        }
        char ch = normalized[i];
        if (ch == '\n') {
          batch.Add(MakeKeyVk(0x0D, false, false));
          batch.Add(MakeKeyVk(0x0D, false, true));
        } else if (ch == '\t') {
          batch.Add(MakeKeyVk(0x09, false, false));
          batch.Add(MakeKeyVk(0x09, false, true));
        } else {
          batch.Add(MakeKeyUnicode((ushort)ch, false));
          batch.Add(MakeKeyUnicode((ushort)ch, true));
        }
        if (batch.Count >= 64 || i == normalized.Length - 1) {
          var arr = batch.ToArray();
          uint sent = SendInput((uint)arr.Length, arr, size);
          batch.Clear();
          if (sent != (uint)arr.Length) {
            return new { ok = false, verified = false, delivery = "delivered_unverified", code = "input_blocked", message = "Keyboard input was blocked by Windows." };
          }
        }
      }
      return new { ok = true, verified = true, delivery = "delivered_verified", code = (string)null, message = (string)null };
    }
    if (action == "press") {
      if (keys == null || keys.Length == 0) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "invalid_keys", message = "No keys provided." };
      }
      var vks = new List<ushort>();
      var exts = new List<bool>();
      for (int i = 0; i < keys.Length; i++) {
        ushort vk; bool ext;
        if (!ResolveKey(keys[i], out vk, out ext)) {
          return new { ok = false, verified = false, delivery = "not_delivered", code = "invalid_keys", message = "Unsupported key: " + keys[i] };
        }
        vks.Add(vk); exts.Add(ext);
      }
      var seq = new List<INPUT>(vks.Count * 2);
      for (int i = 0; i < vks.Count; i++) seq.Add(MakeKeyVk(vks[i], exts[i], false));
      for (int i = vks.Count - 1; i >= 0; i--) seq.Add(MakeKeyVk(vks[i], exts[i], true));
      var arr = seq.ToArray();
      uint sent = SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
      bool ok = sent == (uint)arr.Length;
      return new { ok = ok, verified = ok, delivery = ok ? "delivered_verified" : "not_delivered", code = ok ? null : "input_blocked", message = ok ? null : "Key press was blocked by Windows." };
    }
    return new { ok = false, verified = false, delivery = "not_delivered", code = "unknown_action", message = "Unsupported pointer action." };
  }

  public static object OpenTarget(string target) {
    IntPtr res = ShellExecuteW(IntPtr.Zero, "open", target, null, null, 1);
    long code = res.ToInt64();
    bool ok = code > 32;
    return new {
      ok = ok,
      verified = ok,
      delivery = ok ? "delivered_verified" : "not_delivered",
      code = ok ? null : "open_failed",
      message = ok ? null : ("ShellExecuteW failed with code " + code.ToString(CultureInfo.InvariantCulture) + ".")
    };
  }
}
`;

// Fixed PowerShell bootstrap passed to -Command; compiles WINDOWS_BYPILOT_CSHARP once from line 1 of stdin.
export const WINDOWS_BYPILOT_SCRIPT = String.raw`
$ErrorActionPreference='Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$srcB64 = [Console]::In.ReadLine()
if ([string]::IsNullOrWhiteSpace($srcB64)) { exit 1 }
$src = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($srcB64))
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $src
[BycodaByPilot]::InitDpi()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $op = [string]$req.op
    if ($op -eq 'listWindows') {
      $appFilter = if ($null -ne $req.app) { [string]$req.app } else { '' }
      $wins = [BycodaByPilot]::ListWindows($appFilter)
      $res = @{ ok = $true; windows = @($wins) }
    } elseif ($op -eq 'windowAction') {
      $inp = $req.input
      $pidVal = if ($null -ne $inp.pid) { [long]$inp.pid } else { [long]0 }
      $appVal = if ($null -ne $inp.app) { [string]$inp.app } else { '' }
      $posVal = if ($null -ne $inp.position) { [string]$inp.position } else { '' }
      $xVal = if ($null -ne $inp.x) { [int]$inp.x } else { 0 }
      $yVal = if ($null -ne $inp.y) { [int]$inp.y } else { 0 }
      $wVal = if ($null -ne $inp.width) { [int]$inp.width } else { 0 }
      $hVal = if ($null -ne $inp.height) { [int]$inp.height } else { 0 }
      $res = [BycodaByPilot]::WindowAction([string]$inp.windowId, $pidVal, $appVal, [string]$inp.action, $posVal, $xVal, $yVal, $wVal, $hVal)
    } elseif ($op -eq 'captureScreen') {
      $inp = $req.input
      $monVal = if ($null -ne $inp.monitor) { [int]$inp.monitor } else { -1 }
      $widVal = if ($null -ne $inp.windowId) { [string]$inp.windowId } else { '' }
      $pidVal = if ($null -ne $inp.pid) { [long]$inp.pid } else { [long]0 }
      $appVal = if ($null -ne $inp.app) { [string]$inp.app } else { '' }
      $maxDim = if ($null -ne $inp.maxDimension) { [int]$inp.maxDimension } else { 1280 }
      $res = [BycodaByPilot]::CaptureScreen($monVal, $widVal, $pidVal, $appVal, $maxDim)
    } elseif ($op -eq 'pointerAction') {
      $inp = $req.input
      $widVal = if ($null -ne $inp.windowId) { [string]$inp.windowId } else { '' }
      $pidVal = if ($null -ne $inp.pid) { [long]$inp.pid } else { [long]0 }
      $appVal = if ($null -ne $inp.app) { [string]$inp.app } else { '' }
      $monVal = if ($null -ne $inp.monitor) { [int]$inp.monitor } else { -1 }
      $hasCoords = ($null -ne $inp.x) -and ($null -ne $inp.y)
      $nx = if ($null -ne $inp.x) { [double]$inp.x } else { 0.0 }
      $ny = if ($null -ne $inp.y) { [double]$inp.y } else { 0.0 }
      $hasTo = ($null -ne $inp.toX) -and ($null -ne $inp.toY)
      $tx = if ($null -ne $inp.toX) { [double]$inp.toX } else { 0.0 }
      $ty = if ($null -ne $inp.toY) { [double]$inp.toY } else { 0.0 }
      $dirVal = if ($null -ne $inp.direction) { [string]$inp.direction } else { 'down' }
      $amtVal = if ($null -ne $inp.amount) { [int]$inp.amount } else { 3 }
      $txtVal = if ($null -ne $inp.text) { [string]$inp.text } else { '' }
      $keysVal = if ($null -ne $inp.parsedKeys) { [string[]]@($inp.parsedKeys) } else { [string[]]@() }
      $res = [BycodaByPilot]::PointerAction([string]$inp.target, $widVal, $pidVal, $appVal, $monVal, [string]$inp.action, $hasCoords, $nx, $ny, $hasTo, $tx, $ty, $dirVal, $amtVal, $txtVal, $keysVal)
    } elseif ($op -eq 'openTarget') {
      $res = [BycodaByPilot]::OpenTarget([string]$req.target)
    } else {
      $res = @{ ok = $false; verified = $false; code = 'unknown_op'; message = "Unknown operation: $op" }
    }
    $json = $res | ConvertTo-Json -Depth 6 -Compress
  } catch {
    $msg = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { [string]$_ }
    $json = (@{ ok = $false; verified = $false; code = 'worker_error'; message = $msg } | ConvertTo-Json -Depth 3 -Compress)
  }
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}
`;

// Inline CommonJS runs in both the bundled Host and source tests, keeping Windows CreateProcessW off the main loop.
const BYPILOT_WORKER_THREAD_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { spawn, execFileSync } = require("node:child_process");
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
  child = spawn(workerData.binary, workerData.args, {
    windowsHide: true,
    shell: false,
    stdio: ["pipe", "pipe", "ignore"],
  });
} catch (error) {
  finish("error", { message: error instanceof Error ? error.message : String(error) });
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

const defaultSpawn: ByPilotSpawn = (binary, args) => {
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
    if (event === "error") handle.emit("error", new Error(message ?? "ByPilot worker unavailable"));
    else handle.emit("exit", code);
  };
  const stdin = Object.assign(new EventEmitter(), {
    write(chunk: string) {
      if (settled) {
        stdin.emit("error", new Error("ByPilot worker exited"));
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
  worker = new Worker(BYPILOT_WORKER_THREAD_SOURCE, {
    eval: true,
    execArgv: [],
    env: SHARE_ENV,
    workerData: { binary, args },
  });
  worker.unref();
  worker.on(
    "message",
    (message: { type: string; bytes?: Uint8Array; code?: number; message?: string }) => {
      if (message.type === "stdout" && message.bytes) stdout.emit("data", message.bytes);
      else if (message.type === "stdin-error") {
        settled = true;
        handle.exitCode = 1;
        stdin.emit("error", new Error(message.message ?? "ByPilot worker stdin error"));
      } else if (message.type === "error") finish(1, "error", message.message);
      else if (message.type === "exit") finish(message.code ?? 1, "exit");
    },
  );
  worker.once("error", (error) =>
    finish(1, "error", error instanceof Error ? error.message : String(error)),
  );
  worker.once("exit", (code) => finish(code || 1, "exit"));
  return handle as unknown as ByPilotChild;
};

const BoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
});

const WindowSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  app: z.string().min(1),
  pid: z.number().int().positive(),
  minimized: z.boolean(),
  maximized: z.boolean(),
  foreground: z.boolean(),
  bounds: BoundsSchema,
});

const ListWindowsResponseSchema = z.object({
  ok: z.boolean(),
  windows: z.array(WindowSchema).max(200).optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const ActionResultSchema = z.object({
  ok: z.boolean(),
  verified: z.boolean().optional(),
  delivery: z.enum(["delivered_verified", "delivered_unverified", "not_delivered"]).optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const CaptureResponseSchema = z.object({
  ok: z.boolean(),
  data: z.string().min(1).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  bounds: BoundsSchema.optional(),
  monitor: z.number().int().nonnegative().optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const MAX_LINE_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const BOOTSTRAP_CSHARP_B64 = Buffer.from(WINDOWS_BYPILOT_CSHARP, "utf8").toString("base64");

function normalizeActionResult(raw: unknown): ByPilotActionResult {
  const parsed = ActionResultSchema.parse(raw);
  const result: ByPilotActionResult = {
    ok: parsed.ok,
    verified: parsed.verified ?? parsed.ok,
  };
  if (parsed.delivery) result.delivery = parsed.delivery;
  if (parsed.code) result.code = parsed.code;
  if (parsed.message) result.message = parsed.message;
  return result;
}

/**
 * Persistent hidden Windows PowerShell worker compiling `BycodaByPilot` once on start
 * and serving serialized JSON-line desktop automation requests over stdin/stdout.
 */
export class ByPilotWindowsWorker {
  private child?: ByPilotChild;
  private partial = "";
  private waiter?: { resolve(line: string): void; reject(error: Error): void };
  private inflight?: Promise<unknown>;
  private idle?: ReturnType<typeof setTimeout>;
  private readonly executor?: ByPilotExecutor;
  private readonly spawnChild: ByPilotSpawn;
  private readonly idleMs: number;
  private readonly timeoutMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly statPath: ByPilotStatFn;

  constructor(options: ByPilotWindowsOptions = {}) {
    this.executor = options.executor;
    this.spawnChild = options.spawnChild ?? defaultSpawn;
    this.idleMs = options.idleMs ?? 120_000;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.platform = options.platform ?? process.platform;
    this.statPath = options.statPath ?? stat;
  }

  async listWindows(app?: string): Promise<ByPilotWindow[]> {
    if (app !== undefined && (typeof app !== "string" || app.length > 200)) {
      throw new Error("app filter must be a string up to 200 characters.");
    }
    const raw = await this.dispatch({ op: "listWindows", app });
    const parsed = ListWindowsResponseSchema.parse(raw);
    if (!parsed.ok) {
      throw new Error(parsed.message ?? parsed.code ?? "Could not enumerate desktop windows.");
    }
    return parsed.windows ?? [];
  }

  async windowAction(input: ByPilotWindowActionInput): Promise<ByPilotActionResult> {
    const validated = validateWindowActionInput(input);
    const raw = await this.dispatch({ op: "windowAction", input: validated });
    return normalizeActionResult(raw);
  }

  async captureScreen(input: ByPilotCaptureInput = {}): Promise<ByPilotCaptureResult> {
    const validated = validateCaptureInput(input);
    const raw = await this.dispatch({ op: "captureScreen", input: validated });
    const parsed = CaptureResponseSchema.parse(raw);
    if (
      !parsed.ok ||
      !parsed.data ||
      parsed.width === undefined ||
      parsed.height === undefined ||
      !parsed.bounds ||
      parsed.monitor === undefined
    ) {
      throw new Error(parsed.message ?? parsed.code ?? "Screen capture failed.");
    }
    return {
      data: parsed.data,
      width: parsed.width,
      height: parsed.height,
      bounds: parsed.bounds,
      monitor: parsed.monitor,
    };
  }

  async pointerAction(input: ByPilotPointerInput): Promise<ByPilotActionResult> {
    const validated = validatePointerInput(input);
    const raw = await this.dispatch({ op: "pointerAction", input: validated });
    return normalizeActionResult(raw);
  }

  async openTarget(input: ByPilotOpenInput): Promise<ByPilotActionResult> {
    const validated = await validateOpenTarget(input.target, this.statPath);
    const raw = await this.dispatch({ op: "openTarget", target: validated.target });
    return normalizeActionResult(raw);
  }

  close(): void {
    const waiter = this.waiter;
    this.waiter = undefined;
    this.stopChild();
    waiter?.reject(new Error("ByPilot worker closed."));
  }

  private stopChild(): void {
    const child = this.child;
    this.child = undefined;
    this.partial = "";
    clearTimeout(this.idle);
    if (child && child.exitCode === null) child.kill();
  }

  private dispatch(request: ByPilotWorkerRequest): Promise<unknown> {
    if (this.executor) {
      return this.executor(request, this.timeoutMs);
    }
    if (this.platform !== "win32") {
      return Promise.reject(new Error("ByPilot Windows engine is only supported on Windows."));
    }
    const line = serializeAsciiJson(request);
    const start = () => this.queryJson(line);
    const next = (this.inflight ? this.inflight.then(start, start) : start()).finally(() => {
      if (this.inflight === next) this.inflight = undefined;
    });
    this.inflight = next;
    return next;
  }

  private async queryJson(line: string): Promise<unknown> {
    const responseLine = await this.queryRaw(this.timeoutMs, line);
    return JSON.parse(responseLine) as unknown;
  }

  private queryRaw(timeoutMs: number, line: string): Promise<string> {
    clearTimeout(this.idle);
    return new Promise<string>((resolve, reject) => {
      const settle = (error?: Error, response?: string) => {
        clearTimeout(timer);
        this.waiter = undefined;
        if (error) return reject(error);
        this.idle = setTimeout(() => this.stopChild(), this.idleMs);
        this.idle.unref?.();
        resolve(response!);
      };
      const timer = setTimeout(() => {
        this.stopChild();
        settle(new Error("ByPilot worker timed out."));
      }, timeoutMs);
      this.waiter = {
        resolve: (response) => settle(undefined, response),
        reject: (error) => settle(error),
      };
      try {
        this.startChild().stdin!.write(line + "\n");
      } catch (error) {
        this.stopChild();
        settle(error instanceof Error ? error : new Error("ByPilot worker unavailable."));
      }
    });
  }

  private startChild(): ByPilotChild {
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
      WINDOWS_BYPILOT_SCRIPT,
    ]);
    this.child = child;
    // Lossy per-line decoding: one invalid byte never terminates the reader.
    const decoder = new TextDecoder("utf-8", { fatal: false });
    child.stdout!.on("data", (chunk: Uint8Array) => {
      if (this.child !== child) return;
      this.partial += decoder.decode(chunk, { stream: true });
      for (let index = this.partial.indexOf("\n"); index >= 0; index = this.partial.indexOf("\n")) {
        const response = this.partial.slice(0, index).trim();
        this.partial = this.partial.slice(index + 1);
        if (response) this.waiter?.resolve(response);
      }
      if (this.partial.length > MAX_LINE_BYTES) {
        this.stopChild();
        this.waiter?.reject(new Error("ByPilot worker produced oversized output."));
      }
    });
    const gone = () => {
      if (this.child !== child) return;
      this.stopChild();
      this.waiter?.reject(new Error("ByPilot worker exited unexpectedly."));
    };
    child.on("exit", gone);
    child.on("error", gone);
    child.stdin!.on("error", gone);
    child.stdin!.write(BOOTSTRAP_CSHARP_B64 + "\n");
    return child;
  }
}

export function createByPilotWindows(options?: ByPilotWindowsOptions): ByPilotWindowsWorker {
  return new ByPilotWindowsWorker(options);
}

let defaultWorker: ByPilotWindowsWorker | undefined;

export function getDefaultByPilotWindows(): ByPilotWindowsWorker {
  if (!defaultWorker) defaultWorker = createByPilotWindows();
  return defaultWorker;
}

export const listWindows = (app?: string) => getDefaultByPilotWindows().listWindows(app);
export const windowAction = (input: ByPilotWindowActionInput) =>
  getDefaultByPilotWindows().windowAction(input);
export const captureScreen = (input?: ByPilotCaptureInput) =>
  getDefaultByPilotWindows().captureScreen(input);
export const pointerAction = (input: ByPilotPointerInput) =>
  getDefaultByPilotWindows().pointerAction(input);
export const openTarget = (input: ByPilotOpenInput) => getDefaultByPilotWindows().openTarget(input);
export const closeByPilotWindows = (): void => {
  defaultWorker?.close();
  defaultWorker = undefined;
};
