import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { cpus, freemem, homedir, loadavg, tmpdir, totalmem } from "node:os";
import { extname, join, posix } from "node:path";
import { z } from "zod";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { isoTimestamp } from "../../src/shared/lib/time/timestamps";
import {
  DESKTOP_POINTER_ACTIONS,
  DESKTOP_SNAP_POSITIONS,
  DESKTOP_SYSTEM_ACTIONS,
  DESKTOP_WINDOW_ACTIONS,
  type DesktopSystemAction,
} from "../../src/shared/model/host-contracts/desktop-control";
import { writeFileAtomic } from "../storage/atomic-write";
import {
  computeSnapBounds,
  parseByPilotKeys,
  validateOpenTarget,
  type ByPilotActionResult,
  type ByPilotBounds,
  type ByPilotCaptureInput,
  type ByPilotCaptureResult,
  type ByPilotOpenInput,
  type ByPilotPointerInput,
  type ByPilotScrollDirection,
  type ByPilotStatFn,
  type ByPilotWindow,
  type ByPilotWindowActionInput,
} from "./bypilot-windows";

export type ByPilotMacosWindowActionInput = ByPilotWindowActionInput & {
  monitor?: number;
};

export type ByPilotOcrInput = {
  scope?: "window" | "screen";
  app?: string;
  windowId?: string;
  pid?: number;
  monitor?: number;
  query?: string;
  maxDimension?: number;
};

export type ByPilotOcrBox = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ByPilotOcrResult = {
  engine: "native";
  scope: "window" | "screen";
  width: number;
  height: number;
  fullText: string;
  matches: ByPilotOcrBox[];
};

export type ByPilotAppEntry = {
  name: string;
  executable?: string;
  path?: string;
};

export type ByPilotFileEntry = {
  name: string;
  path: string;
  kind: "file" | "directory";
  sizeBytes?: number;
  modifiedAt?: string;
};

export type ByPilotMonitor = {
  index: number;
  name?: string;
  primary: boolean;
  scaleFactor?: number;
  bounds: ByPilotBounds;
  workArea: ByPilotBounds;
};

export type ByPilotSystemInput = {
  action: DesktopSystemAction;
  level?: number;
  muted?: boolean;
};

export type ByPilotSystemStatus = {
  volumePercent?: number;
  muted?: boolean;
  brightnessPercent?: number;
  batteryPercent?: number;
  charging?: boolean;
  cpuLoadPercent?: number;
  memoryUsedPercent?: number;
  memoryTotalBytes?: number;
  memoryAvailableBytes?: number;
  monitorsCount?: number;
};

export type ByPilotSystemResult = ByPilotActionResult & {
  system?: ByPilotSystemStatus;
};

export type VisionBoundingBox = {
  origin: { x: number; y: number };
  size: { width: number; height: number };
};

export type ByPilotMacosDirEntry = {
  name: string;
  isDirectory(): boolean;
};

export type ByPilotMacosReadDirFn = (path: string) => Promise<ByPilotMacosDirEntry[]>;

export type ByPilotMacosStatResult = {
  isFile(): boolean;
  isDirectory(): boolean;
  size?: number;
  mtime?: Date;
  mtimeMs?: number;
};

export type ByPilotMacosStatFn = (path: string) => Promise<ByPilotMacosStatResult>;

export type ByPilotMacosExec = (
  file: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv; timeoutMs?: number },
) => Promise<{ stdout: string; stderr?: string }>;

export type ByPilotMacosOptions = {
  exec?: ByPilotMacosExec;
  platform?: NodeJS.Platform;
  statPath?: ByPilotMacosStatFn;
  readDir?: ByPilotMacosReadDirFn;
  readFileBytes?: (path: string) => Promise<Buffer>;
  homeDir?: string;
  timeoutMs?: number;
};

const MODIFIER_KEYS = new Set(["ctrl", "shift", "alt", "win"]);
const SCROLL_DIRECTIONS = new Set<ByPilotScrollDirection>(["up", "down", "left", "right"]);
const WINDOW_ACTION_SET = new Set<string>(DESKTOP_WINDOW_ACTIONS);
const SNAP_POSITION_SET = new Set<string>(DESKTOP_SNAP_POSITIONS);
const POINTER_ACTION_SET = new Set<string>(DESKTOP_POINTER_ACTIONS);
const SYSTEM_ACTION_SET = new Set<string>(DESKTOP_SYSTEM_ACTIONS);

const DEFAULT_TIMEOUT_MS = 15_000;
const MDFIND_TIMEOUT_MS = 10_000;
const MAX_EXEC_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_CAPTURE_BYTES = 512 * 1024;
const SHRINK_DIMENSIONS = [960, 768, 640] as const;
const MAX_OCR_MATCHES = 500;
const DEFAULT_APP_LIMIT = 50;
const MAX_APP_LIMIT = 200;
const DEFAULT_FILE_LIMIT = 30;
const MAX_FILE_LIMIT = 100;
const MAX_FILE_STAT_CANDIDATES = 250;
const BRIGHTNESS_UNSUPPORTED_MESSAGE =
  "Programmatic display brightness requires a supported built-in display utility on macOS.";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const MAC_FORBIDDEN_OPEN_EXTENSIONS = new Set([
  ".command",
  ".sh",
  ".bash",
  ".zsh",
  ".scpt",
  ".scptd",
  ".applescript",
  ".pkg",
  ".mpkg",
  ".dmg",
  ".app",
  ".workflow",
  ".tool",
]);

/** macOS Carbon/HIToolbox virtual keycodes (`Events.h`). */
const MAC_VIRTUAL_KEYCODES: Record<string, number> = {
  a: 0,
  s: 1,
  d: 2,
  f: 3,
  h: 4,
  g: 5,
  z: 6,
  x: 7,
  c: 8,
  v: 9,
  b: 11,
  q: 12,
  w: 13,
  e: 14,
  r: 15,
  y: 16,
  t: 17,
  "1": 18,
  "2": 19,
  "3": 20,
  "4": 21,
  "6": 22,
  "5": 23,
  equal: 24,
  "9": 25,
  "7": 26,
  minus: 27,
  "8": 28,
  "0": 29,
  bracketright: 30,
  o: 31,
  u: 32,
  bracketleft: 33,
  i: 34,
  p: 35,
  enter: 36,
  return: 36,
  l: 37,
  j: 38,
  quote: 39,
  k: 40,
  semicolon: 41,
  backslash: 42,
  comma: 43,
  slash: 44,
  n: 45,
  m: 46,
  period: 47,
  tab: 48,
  space: 49,
  backquote: 50,
  backspace: 51,
  escape: 53,
  win: 55,
  cmd: 55,
  command: 55,
  meta: 55,
  shift: 56,
  capslock: 57,
  alt: 58,
  option: 58,
  ctrl: 59,
  control: 59,
  f17: 64,
  f18: 79,
  f19: 80,
  f20: 90,
  f5: 96,
  f6: 97,
  f7: 98,
  f3: 99,
  f8: 100,
  f9: 101,
  f11: 103,
  f13: 105,
  f16: 106,
  f14: 107,
  f10: 109,
  f12: 111,
  f15: 113,
  insert: 114,
  home: 115,
  pageup: 116,
  delete: 117,
  f4: 118,
  end: 119,
  f2: 120,
  pagedown: 121,
  f1: 122,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
};

/** macOS `IOKit/hidsystem/ev_keymap.h` `NX_KEYTYPE_*` values for `NSSystemDefined` events. */
const MAC_MEDIA_KEYTYPES: Record<string, number> = {
  volume_up: 0,
  volume_down: 1,
  volume_mute: 7,
  media_play_pause: 16,
  media_next: 17,
  media_prev: 18,
  media_stop: 16,
};

function toCleanInt(value: number): number {
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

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

/** Escapes non-ASCII characters as \uXXXX so BYPILOT_PAYLOAD is 100% ASCII-safe. */
function serializeAsciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (ch) => {
    return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
  });
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.min(1, Math.max(0, value));
  const rounded = Math.round(clamped * 1_000_000) / 1_000_000;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Converts a Vision framework bottom-left normalized bounding box into top-left
 * normalized center coordinates (`x`, `y`, `width`, `height` in `[0, 1]`).
 */
export function visionBoxToTopLeft(box: VisionBoundingBox): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const width = clampUnit(box.size.width);
  const height = clampUnit(box.size.height);
  const x = clampUnit(box.origin.x + box.size.width / 2);
  const y = clampUnit(1 - (box.origin.y + box.size.height / 2));
  return { x, y, width, height };
}

const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

function hasWordBoundaryMatch(haystack: string, needle: string): boolean {
  let start = 0;
  while (start <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, start);
    if (idx === -1) return false;
    const beforeOk = idx === 0 || !WORD_CHAR_RE.test(haystack[idx - 1]);
    const afterIdx = idx + needle.length;
    const afterOk = afterIdx >= haystack.length || !WORD_CHAR_RE.test(haystack[afterIdx]);
    if (beforeOk && afterOk) return true;
    start = idx + 1;
  }
  return false;
}

function filterOcrBoxes(boxes: ByPilotOcrBox[], query?: string): ByPilotOcrBox[] {
  const needle = query?.trim().toLowerCase();
  if (!needle) return boxes.slice(0, MAX_OCR_MATCHES);
  const ranked: { box: ByPilotOcrBox; rank: number; order: number }[] = [];
  for (let i = 0; i < boxes.length; i++) {
    const box = boxes[i];
    const hay = box.text.trim().toLowerCase();
    if (!hay.includes(needle)) continue;
    let rank = 2;
    if (hay === needle) rank = 0;
    else if (hasWordBoundaryMatch(hay, needle)) rank = 1;
    ranked.push({ box, rank, order: i });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return ranked.slice(0, MAX_OCR_MATCHES).map((entry) => entry.box);
}

/**
 * Converts a Cocoa bottom-left origin rect (`NSScreen.frame` / `visibleFrame`)
 * into a CoreGraphics top-left origin rect (`cgY = primaryHeight - (y + height)`).
 */
export function cocoaToCoreGraphicsBounds(
  frame: ByPilotBounds,
  primaryHeight: number,
): ByPilotBounds {
  return {
    x: toCleanInt(frame.x),
    y: toCleanInt(primaryHeight - (frame.y + frame.height)),
    width: Math.max(0, toCleanInt(frame.width)),
    height: Math.max(0, toCleanInt(frame.height)),
  };
}

/** Maps a normalized ByPilot key name to its macOS virtual keycode (`Events.h`). */
export function macKeyCode(key: string): number | undefined {
  if (typeof key !== "string") return undefined;
  return MAC_VIRTUAL_KEYCODES[key.trim().toLowerCase()];
}

/** Maps a normalized ByPilot media/volume key name to its macOS `NX_KEYTYPE_*` code. */
export function macMediaKeyType(key: string): number | undefined {
  if (typeof key !== "string") return undefined;
  return MAC_MEDIA_KEYTYPES[key.trim().toLowerCase()];
}

/** Reads width and height from a PNG IHDR chunk after validating the 8-byte PNG signature. */
export function parsePngDimensions(bytes: Buffer): { width: number; height: number } {
  if (!Buffer.isBuffer(bytes) || bytes.length < 24) {
    throw new Error("Invalid PNG data: buffer is too short.");
  }
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error("Invalid PNG data: missing PNG signature.");
  }
  if (bytes.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Invalid PNG data: missing IHDR header chunk.");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width === 0 || height === 0) {
    throw new Error("Invalid PNG data: dimensions must be positive.");
  }
  return { width, height };
}

/**
 * Validates a target for `desktop.open` on macOS: allows `http://`/`https://` URLs
 * or existing absolute documents/folders while rejecting scripts, installers, and app bundles.
 */
export async function validateMacOpenTarget(
  target: string,
  statPath: ByPilotStatFn = stat,
): Promise<{ kind: "url" | "path"; target: string }> {
  if (typeof target === "string") {
    const trimmed = target.trim();
    const isUrlScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
    if (!hasControlChars(trimmed) && !isUrlScheme && trimmed.startsWith("/")) {
      const ext = extname(trimmed.replace(/\/+$/, "")).toLowerCase();
      if (ext && MAC_FORBIDDEN_OPEN_EXTENSIONS.has(ext)) {
        throw new Error(`Opening executable or script files (${ext}) is not allowed.`);
      }
    }
  }
  const validated = await validateOpenTarget(target, statPath);
  if (validated.kind === "path") {
    const ext = extname(validated.target.replace(/[\\/]+$/, "")).toLowerCase();
    if (ext && MAC_FORBIDDEN_OPEN_EXTENSIONS.has(ext)) {
      throw new Error(`Opening executable or script files (${ext}) is not allowed.`);
    }
  }
  return validated;
}

type MacPressSpec =
  | { kind: "media"; mediaKeyType: number }
  | { kind: "key"; keyCode: number; modifiers: string[] };

function resolveMacPressSpec(parsedKeys: string[]): MacPressSpec {
  const modifiers: string[] = [];
  let mainKey: string | undefined;
  for (const token of parsedKeys) {
    if (MODIFIER_KEYS.has(token)) modifiers.push(token);
    else mainKey = token;
  }
  if (mainKey !== undefined) {
    const mediaType = macMediaKeyType(mainKey);
    if (mediaType !== undefined) {
      return { kind: "media", mediaKeyType: mediaType };
    }
    const keyCode = macKeyCode(mainKey);
    if (keyCode === undefined) {
      throw new Error(`Unsupported macOS key: ${mainKey}`);
    }
    return { kind: "key", keyCode, modifiers };
  }
  const standalone = modifiers[modifiers.length - 1];
  const keyCode = standalone ? macKeyCode(standalone) : undefined;
  if (keyCode === undefined) {
    throw new Error("Key combination does not contain a pressable macOS key.");
  }
  return { kind: "key", keyCode, modifiers: modifiers.slice(0, -1) };
}

function validateWindowActionInput(
  input: ByPilotMacosWindowActionInput,
): ByPilotMacosWindowActionInput {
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
  if (input.action === "move-to-monitor") {
    assertIntRange(input.monitor, "monitor", 0, 16);
    if (input.position !== undefined && !SNAP_POSITION_SET.has(input.position)) {
      throw new Error("move-to-monitor position must be a valid snap position.");
    }
  } else if (input.monitor !== undefined) {
    throw new Error("monitor is only valid for the move-to-monitor action.");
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
): ByPilotPointerInput & { parsedKeys?: string[]; pressSpec?: MacPressSpec } {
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
    case "paste":
      if (typeof input.text !== "string" || input.text.length === 0) {
        throw new Error("paste action requires non-empty text.");
      }
      if (input.text.length > 10_000) {
        throw new Error("paste text exceeds maximum length of 10000 characters.");
      }
      if (input.text.includes("\0")) {
        throw new Error("paste text must not contain NUL bytes.");
      }
      if (input.x !== undefined || input.y !== undefined) {
        assertNormalizedCoord(input.x, "x");
        assertNormalizedCoord(input.y, "y");
      }
      return input;
    case "press": {
      if (typeof input.keys !== "string" || input.keys.trim().length === 0) {
        throw new Error("press action requires a key combination.");
      }
      const parsedKeys = parseByPilotKeys(input.keys);
      const pressSpec = resolveMacPressSpec(parsedKeys);
      return { ...input, parsedKeys, pressSpec };
    }
  }
}

// Fixed static JXA script: never interpolated with user data. All inputs arrive as JSON in
// BYPILOT_PAYLOAD via NSProcessInfo.processInfo.environment.
export const MACOS_BYPILOT_JXA = String.raw`
ObjC.import("Cocoa");
ObjC.import("CoreGraphics");
ObjC.import("Foundation");

function isScreenLocked() {
  try {
    var dict = ObjC.deepUnwrap($.CGSessionCopyCurrentDictionary());
    if (!dict) return true;
    if (dict.CGSSessionScreenIsLocked === true || dict.CGSSessionScreenIsLocked === 1) return true;
    if (dict.kCGSSessionOnConsoleKey === false || dict.kCGSSessionOnConsoleKey === 0) return true;
    return false;
  } catch (_e) {
    return false;
  }
}

function toInt(n) {
  var r = Math.round(Number(n) || 0);
  return r === 0 ? 0 : r;
}

function cocoaRectToCg(rect, primaryHeight) {
  var x = Number(rect.origin.x);
  var y = Number(rect.origin.y);
  var w = Number(rect.size.width);
  var h = Number(rect.size.height);
  return {
    x: toInt(x),
    y: toInt(primaryHeight - (y + h)),
    width: Math.max(0, toInt(w)),
    height: Math.max(0, toInt(h)),
  };
}

function getScreens() {
  var nsScreens = $.NSScreen.screens;
  var count = nsScreens ? Number(nsScreens.count) : 0;
  if (count === 0) return [];
  var primaryHeight = Number(nsScreens.objectAtIndex(0).frame.size.height);
  var result = [];
  for (var i = 0; i < count; i++) {
    var scr = nsScreens.objectAtIndex(i);
    result.push({
      index: i,
      frame: cocoaRectToCg(scr.frame, primaryHeight),
      visibleFrame: cocoaRectToCg(scr.visibleFrame, primaryHeight),
    });
  }
  return result;
}

function findScreenIndexForBounds(screens, bounds) {
  if (!screens.length) return 0;
  var cx = bounds.x + bounds.width / 2;
  var cy = bounds.y + bounds.height / 2;
  for (var i = 0; i < screens.length; i++) {
    var f = screens[i].frame;
    if (cx >= f.x && cx < f.x + f.width && cy >= f.y && cy < f.y + f.height) {
      return i;
    }
  }
  return 0;
}

function matchesApp(ownerName, filter) {
  if (!filter) return true;
  var f = String(filter).trim().toLowerCase();
  if (!f) return true;
  var stripped = f.endsWith(".app") ? f.slice(0, f.length - 4) : f;
  var o = String(ownerName || "").trim().toLowerCase();
  return o === f || o === stripped;
}

function getWindowList(onScreenOnly) {
  var optOnScreen = typeof $.kCGWindowListOptionOnScreenOnly === "number" ? $.kCGWindowListOptionOnScreenOnly : 1;
  var optExcludeDesktop = typeof $.kCGWindowListExcludeDesktopElements === "number" ? $.kCGWindowListExcludeDesktopElements : 16;
  var flags = onScreenOnly ? (optOnScreen | optExcludeDesktop) : optExcludeDesktop;
  var raw = $.CGWindowListCopyWindowInfo(flags, 0);
  var arr = raw ? ObjC.deepUnwrap(raw) : [];
  return Array.isArray(arr) ? arr : [];
}

function parseCgBounds(b) {
  if (!b) return null;
  var w = toInt(b.Width);
  var h = toInt(b.Height);
  return { x: toInt(b.X), y: toInt(b.Y), width: Math.max(0, w), height: Math.max(0, h) };
}

function getFrontmostPid() {
  var app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  return app ? Number(app.processIdentifier) : -1;
}

function rectsApproxEqual(a, b, tol) {
  return (
    Math.abs(a.x - b.x) <= tol &&
    Math.abs(a.y - b.y) <= tol &&
    Math.abs(a.width - b.width) <= tol &&
    Math.abs(a.height - b.height) <= tol
  );
}

function verifyCgWindow(windowIdStr, expectedPid, expectedApp, onScreenOnly) {
  var targetNum = Number(windowIdStr);
  if (!Number.isFinite(targetNum) || targetNum <= 0) {
    return { ok: false, code: "invalid_window_id", message: "Invalid window handle." };
  }
  var list = getWindowList(onScreenOnly);
  var found = null;
  for (var i = 0; i < list.length; i++) {
    if (Number(list[i].kCGWindowNumber) === targetNum) {
      found = list[i];
      break;
    }
  }
  if (!found && onScreenOnly) {
    var all = getWindowList(false);
    for (var j = 0; j < all.length; j++) {
      if (Number(all[j].kCGWindowNumber) === targetNum) {
        found = all[j];
        break;
      }
    }
  }
  if (!found) {
    return { ok: false, code: "window_not_found", message: "Target window no longer exists." };
  }
  var pid = Number(found.kCGWindowOwnerPID);
  var owner = String(found.kCGWindowOwnerName || "").trim();
  if (expectedPid && pid !== Number(expectedPid)) {
    return { ok: false, code: "pid_mismatch", message: "Target window PID no longer matches." };
  }
  if (expectedApp && !matchesApp(owner, expectedApp)) {
    return { ok: false, code: "app_mismatch", message: "Target window application no longer matches." };
  }
  var bounds = parseCgBounds(found.kCGWindowBounds);
  var title = typeof found.kCGWindowName === "string" ? found.kCGWindowName.trim() : "";
  var onscreen = Boolean(found.kCGWindowIsOnscreen);
  return { ok: true, id: String(targetNum), pid: pid, app: owner, title: title, bounds: bounds, onscreen: onscreen };
}

function findSystemEventsWindow(pid, expectedTitle, expectedBounds) {
  var se = Application("System Events");
  var procs = se.applicationProcesses.whose({ unixId: pid })();
  if (!procs || procs.length === 0) return null;
  var proc = procs[0];
  var wins = proc.windows();
  if (!wins || wins.length === 0) return null;
  if (expectedBounds) {
    for (var i = 0; i < wins.length; i++) {
      try {
        var pos = wins[i].position();
        var sz = wins[i].size();
        if (
          Math.abs(pos[0] - expectedBounds.x) <= 6 &&
          Math.abs(pos[1] - expectedBounds.y) <= 6 &&
          Math.abs(sz[0] - expectedBounds.width) <= 6 &&
          Math.abs(sz[1] - expectedBounds.height) <= 6
        ) {
          return { proc: proc, win: wins[i] };
        }
      } catch (_e) {}
    }
  }
  if (expectedTitle) {
    for (var j = 0; j < wins.length; j++) {
      try {
        if (String(wins[j].name() || "") === expectedTitle) {
          return { proc: proc, win: wins[j] };
        }
      } catch (_e) {}
    }
  }
  return { proc: proc, win: wins[0] };
}

function activatePid(pid) {
  var running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (running) {
    running.activateWithOptions(2);
  }
}

function computeSnap(work, position) {
  var wx = work.x;
  var wy = work.y;
  var ww = Math.max(64, work.width);
  var wh = Math.max(64, work.height);
  var halfW = Math.floor(ww / 2);
  var halfH = Math.floor(wh / 2);
  if (position === "left") return { x: wx, y: wy, width: halfW, height: wh };
  if (position === "right") return { x: wx + halfW, y: wy, width: ww - halfW, height: wh };
  if (position === "top") return { x: wx, y: wy, width: ww, height: halfH };
  if (position === "bottom") return { x: wx, y: wy + halfH, width: ww, height: wh - halfH };
  if (position === "top-left") return { x: wx, y: wy, width: halfW, height: halfH };
  if (position === "top-right") return { x: wx + halfW, y: wy, width: ww - halfW, height: halfH };
  if (position === "bottom-left") return { x: wx, y: wy + halfH, width: halfW, height: wh - halfH };
  if (position === "bottom-right") return { x: wx + halfW, y: wy + halfH, width: ww - halfW, height: wh - halfH };
  var cw = Math.max(64, Math.min(ww, Math.round(ww * 0.75)));
  var ch = Math.max(64, Math.min(wh, Math.round(wh * 0.75)));
  return { x: wx + Math.floor((ww - cw) / 2), y: wy + Math.floor((wh - ch) / 2), width: cw, height: ch };
}

function handleListWindows(payload) {
  if (isScreenLocked()) {
    return { ok: false, code: "screen_locked", message: "Desktop presence is locked." };
  }
  var appFilter = payload.app || "";
  var frontPid = getFrontmostPid();
  var screens = getScreens();
  var list = getWindowList(true);
  var rows = [];
  var frontMarked = false;
  for (var i = 0; i < list.length && rows.length < 200; i++) {
    var entry = list[i];
    if (Number(entry.kCGWindowLayer) !== 0) continue;
    var winId = Number(entry.kCGWindowNumber);
    var pid = Number(entry.kCGWindowOwnerPID);
    var owner = String(entry.kCGWindowOwnerName || "").trim();
    var bounds = parseCgBounds(entry.kCGWindowBounds);
    if (!winId || !pid || !owner || !bounds || bounds.width <= 0 || bounds.height <= 0) continue;
    if (!matchesApp(owner, appFilter)) continue;
    var rawTitle = typeof entry.kCGWindowName === "string" ? entry.kCGWindowName.trim() : "";
    var title = rawTitle || (appFilter ? owner : "");
    if (!title) continue;
    var isFront = !frontMarked && pid === frontPid;
    if (isFront) frontMarked = true;
    var scrIdx = findScreenIndexForBounds(screens, bounds);
    var maximized = screens.length > 0 && rectsApproxEqual(bounds, screens[scrIdx].visibleFrame, 6);
    rows.push({
      id: String(winId),
      title: title,
      app: owner,
      pid: pid,
      minimized: false,
      maximized: maximized,
      foreground: isFront,
      bounds: bounds,
    });
  }
  return { ok: true, windows: rows };
}

function handleWindowAction(payload) {
  if (isScreenLocked()) {
    return { ok: false, verified: false, delivery: "not_delivered", code: "screen_locked", message: "Desktop presence is locked." };
  }
  var input = payload.input;
  var check = verifyCgWindow(input.windowId, input.pid, input.app, false);
  if (!check.ok) {
    return { ok: false, verified: false, delivery: "not_delivered", code: check.code, message: check.message };
  }
  var screens = getScreens();
  var action = input.action;

  if (action === "focus") {
    activatePid(check.pid);
    var target = findSystemEventsWindow(check.pid, check.title, check.bounds);
    if (target) {
      try { target.win.attributes.byName("AXMinimized").value = false; } catch (_e) {}
      try { target.win.actions.byName("AXRaise").perform(); } catch (_e) {}
      try { target.proc.frontmost = true; } catch (_e) {}
    }
    var focused = false;
    for (var i = 0; i < 8; i++) {
      if (getFrontmostPid() === check.pid) { focused = true; break; }
      delay(0.02);
    }
    return {
      ok: focused,
      verified: focused,
      delivery: focused ? "delivered_verified" : "delivered_unverified",
      code: focused ? null : "focus_unverified",
      message: focused ? null : "Window did not become foreground.",
    };
  }

  var seTarget = findSystemEventsWindow(check.pid, check.title, check.bounds);
  if (!seTarget) {
    return {
      ok: false,
      verified: false,
      delivery: "not_delivered",
      code: "accessibility_window_not_found",
      message: "Could not access target window via Accessibility.",
    };
  }
  var win = seTarget.win;

  if (action === "minimize") {
    var minDone = false;
    try {
      win.attributes.byName("AXMinimized").value = true;
      minDone = true;
    } catch (_e) {
      try {
        var minBtns = win.buttons.whose({ subrole: "AXMinimizeButton" })();
        if (minBtns && minBtns.length > 0) { minBtns[0].click(); minDone = true; }
      } catch (_e2) {}
    }
    if (!minDone) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "minimize_failed", message: "Could not minimize window." };
    }
    var isMin = false;
    for (var m = 0; m < 10; m++) {
      try { if (Boolean(win.attributes.byName("AXMinimized").value())) { isMin = true; break; } } catch (_e3) {}
      delay(0.025);
    }
    return {
      ok: isMin,
      verified: isMin,
      delivery: isMin ? "delivered_verified" : "delivered_unverified",
      code: isMin ? null : "minimize_unverified",
      message: isMin ? null : "Window did not minimize.",
    };
  }

  if (action === "maximize") {
    if (!screens.length) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "no_monitors", message: "No display monitors detected." };
    }
    try { win.attributes.byName("AXMinimized").value = false; } catch (_e) {}
    var maxScrIdx = check.bounds ? findScreenIndexForBounds(screens, check.bounds) : 0;
    var vf = screens[maxScrIdx].visibleFrame;
    win.position = [vf.x, vf.y];
    win.size = [vf.width, vf.height];
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }

  if (action === "restore") {
    var wasMin = false;
    try { wasMin = Boolean(win.attributes.byName("AXMinimized").value()); } catch (_e) {}
    if (wasMin) {
      try { win.attributes.byName("AXMinimized").value = false; } catch (_e2) {}
      try { win.actions.byName("AXRaise").perform(); } catch (_e3) {}
      var restored = false;
      for (var r = 0; r < 10; r++) {
        try { if (!Boolean(win.attributes.byName("AXMinimized").value())) { restored = true; break; } } catch (_e4) {}
        delay(0.025);
      }
      return {
        ok: restored,
        verified: restored,
        delivery: restored ? "delivered_verified" : "delivered_unverified",
        code: restored ? null : "restore_unverified",
        message: restored ? null : "Window did not restore.",
      };
    }
    if (screens.length && check.bounds) {
      var resScrIdx = findScreenIndexForBounds(screens, check.bounds);
      var resVf = screens[resScrIdx].visibleFrame;
      if (rectsApproxEqual(check.bounds, resVf, 8)) {
        var centered = computeSnap(resVf, "center");
        win.position = [centered.x, centered.y];
        win.size = [centered.width, centered.height];
      }
    }
    try { win.actions.byName("AXRaise").perform(); } catch (_e5) {}
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }

  if (action === "close") {
    var closeClicked = false;
    try {
      var closeBtns = win.buttons.whose({ subrole: "AXCloseButton" })();
      if (closeBtns && closeBtns.length > 0) {
        closeBtns[0].click();
        closeClicked = true;
      }
    } catch (_e) {}
    if (!closeClicked) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "close_failed", message: "Could not click window close button." };
    }
    var gone = false;
    for (var c = 0; c < 10; c++) {
      if (!verifyCgWindow(input.windowId, undefined, undefined, false).ok) { gone = true; break; }
      delay(0.025);
    }
    return {
      ok: true,
      verified: gone,
      delivery: gone ? "delivered_verified" : "delivered_unverified",
      code: gone ? null : "delivered_unverified",
      message: gone ? null : "Close request sent; window is still open.",
    };
  }

  if (action === "move" || action === "resize") {
    try { win.attributes.byName("AXMinimized").value = false; } catch (_e) {}
    var curScrIdx = check.bounds ? findScreenIndexForBounds(screens, check.bounds) : 0;
    var work = screens.length ? screens[curScrIdx].visibleFrame : { x: 0, y: 0, width: 1920, height: 1080 };
    if (action === "move") {
      var minX = work.x;
      var minY = work.y;
      var maxX = work.x + work.width - 64;
      var maxY = work.y + work.height - 64;
      for (var s = 0; s < screens.length; s++) {
        var sf = screens[s].visibleFrame;
        if (sf.x < minX) minX = sf.x;
        if (sf.y < minY) minY = sf.y;
        if (sf.x + sf.width - 64 > maxX) maxX = sf.x + sf.width - 64;
        if (sf.y + sf.height - 64 > maxY) maxY = sf.y + sf.height - 64;
      }
      var tx = Math.max(minX, Math.min(maxX, input.x));
      var ty = Math.max(minY, Math.min(maxY, input.y));
      win.position = [tx, ty];
    } else {
      var tw = Math.max(64, Math.min(work.width, input.width));
      var th = Math.max(64, Math.min(work.height, input.height));
      win.size = [tw, th];
    }
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }

  if (action === "snap") {
    if (!screens.length) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "no_monitors", message: "No display monitors detected." };
    }
    try { win.attributes.byName("AXMinimized").value = false; } catch (_e) {}
    var snapScrIdx = check.bounds ? findScreenIndexForBounds(screens, check.bounds) : 0;
    var snapRect = computeSnap(screens[snapScrIdx].visibleFrame, input.position);
    win.position = [snapRect.x, snapRect.y];
    win.size = [snapRect.width, snapRect.height];
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }

  if (action === "move-to-monitor") {
    if (!screens.length) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "no_monitors", message: "No display monitors detected." };
    }
    var targetMonIdx = Number(input.monitor);
    if (!Number.isInteger(targetMonIdx) || targetMonIdx < 0 || targetMonIdx >= screens.length) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "monitor_not_found", message: "Requested monitor index does not exist." };
    }
    try { win.attributes.byName("AXMinimized").value = false; } catch (_e) {}
    var targetVf = screens[targetMonIdx].visibleFrame;
    if (input.position) {
      var monSnap = computeSnap(targetVf, input.position);
      win.position = [monSnap.x, monSnap.y];
      win.size = [monSnap.width, monSnap.height];
    } else {
      var curW = check.bounds && check.bounds.width > 0 ? check.bounds.width : Math.round(targetVf.width * 0.75);
      var curH = check.bounds && check.bounds.height > 0 ? check.bounds.height : Math.round(targetVf.height * 0.75);
      var fitW = Math.max(64, Math.min(targetVf.width, curW));
      var fitH = Math.max(64, Math.min(targetVf.height, curH));
      var monCx = targetVf.x + Math.floor((targetVf.width - fitW) / 2);
      var monCy = targetVf.y + Math.floor((targetVf.height - fitH) / 2);
      win.position = [monCx, monCy];
      if (fitW !== curW || fitH !== curH) {
        win.size = [fitW, fitH];
      }
    }
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }

  return { ok: false, verified: false, delivery: "not_delivered", code: "unknown_action", message: "Unsupported window action." };
}

function handleListMonitors() {
  var nsScreens = $.NSScreen.screens;
  var count = nsScreens ? Number(nsScreens.count) : 0;
  if (count === 0) return { ok: true, primaryHeight: 0, monitors: [] };
  var primaryHeight = Number(nsScreens.objectAtIndex(0).frame.size.height);
  var monitors = [];
  for (var i = 0; i < count && monitors.length < 16; i++) {
    var scr = nsScreens.objectAtIndex(i);
    var scale = 1;
    try {
      scale = Number(scr.backingScaleFactor) || 1;
    } catch (_e) {}
    var name = "";
    try {
      if (scr.respondsToSelector("localizedName")) {
        name = String(ObjC.unwrap(scr.localizedName) || "").trim();
      }
    } catch (_e2) {}
    var f = scr.frame;
    var vf = scr.visibleFrame;
    monitors.push({
      index: i,
      name: name || null,
      scaleFactor: scale > 0 ? scale : 1,
      cocoaFrame: {
        x: Number(f.origin.x),
        y: Number(f.origin.y),
        width: Number(f.size.width),
        height: Number(f.size.height),
      },
      cocoaVisibleFrame: {
        x: Number(vf.origin.x),
        y: Number(vf.origin.y),
        width: Number(vf.size.width),
        height: Number(vf.size.height),
      },
    });
  }
  return { ok: true, primaryHeight: primaryHeight, monitors: monitors };
}

function findForegroundScreenIndex(screens) {
  var frontPid = getFrontmostPid();
  var list = getWindowList(true);
  for (var i = 0; i < list.length; i++) {
    if (Number(list[i].kCGWindowLayer) === 0 && Number(list[i].kCGWindowOwnerPID) === frontPid) {
      var fb = parseCgBounds(list[i].kCGWindowBounds);
      if (fb && fb.width > 0 && fb.height > 0) {
        return findScreenIndexForBounds(screens, fb);
      }
    }
  }
  return 0;
}

function handleQueryCaptureTarget(payload) {
  if (isScreenLocked()) {
    return { ok: false, code: "screen_locked", message: "Desktop presence is locked." };
  }
  var screens = getScreens();
  if (!screens.length) {
    return { ok: false, code: "no_monitors", message: "No display monitors detected." };
  }
  var input = payload.input || {};
  if (input.windowId) {
    var check = verifyCgWindow(input.windowId, input.pid, input.app, true);
    if (!check.ok) {
      return { ok: false, code: check.code, message: check.message };
    }
    if (!check.onscreen) {
      return { ok: false, code: "window_minimized", message: "Cannot capture a minimized window." };
    }
    if (!check.bounds || check.bounds.width <= 0 || check.bounds.height <= 0) {
      return { ok: false, code: "empty_bounds", message: "Window has empty bounds." };
    }
    var winMonitor = findScreenIndexForBounds(screens, check.bounds);
    return { ok: true, mode: "window", windowId: check.id, monitor: winMonitor, bounds: check.bounds };
  }
  var selectedMonitor = 0;
  if (typeof input.monitor === "number") {
    if (input.monitor < 0 || input.monitor >= screens.length) {
      return { ok: false, code: "monitor_not_found", message: "Requested monitor index does not exist." };
    }
    selectedMonitor = input.monitor;
  } else {
    selectedMonitor = findForegroundScreenIndex(screens);
  }
  return { ok: true, mode: "screen", monitor: selectedMonitor, bounds: screens[selectedMonitor].frame };
}

function currentCursorLocation() {
  var ev = $.CGEventCreate(null);
  return $.CGEventGetLocation(ev);
}

function isEscapeDown() {
  return Boolean($.CGEventSourceKeyState(1, 53));
}

function postMouseEvent(eventType, pt, button, clickState) {
  var ev = $.CGEventCreateMouseEvent(null, eventType, pt, button);
  if (!ev) return false;
  if (clickState && clickState > 0) {
    $.CGEventSetIntegerValueField(ev, 1, clickState);
  }
  $.CGEventPost(0, ev);
  return true;
}

function mapNormalizedPoint(rect, nx, ny) {
  var px = rect.x + Math.round(nx * Math.max(0, rect.width - 1));
  var py = rect.y + Math.round(ny * Math.max(0, rect.height - 1));
  return $.CGPointMake(px, py);
}

function postKeyCode(keyCode, flags) {
  var down = $.CGEventCreateKeyboardEvent(null, keyCode, true);
  var up = $.CGEventCreateKeyboardEvent(null, keyCode, false);
  if (!down || !up) return false;
  if (flags) {
    $.CGEventSetFlags(down, flags);
    $.CGEventSetFlags(up, flags);
  }
  $.CGEventPost(0, down);
  delay(0.01);
  $.CGEventPost(0, up);
  return true;
}

function postUnicodeText(text) {
  var i = 0;
  while (i < text.length) {
    if (isEscapeDown()) return "owner_takeover";
    var ch = text.charAt(i);
    if (ch === "\r") {
      if (i + 1 < text.length && text.charAt(i + 1) === "\n") i++;
      postKeyCode(36, 0);
      i++;
      continue;
    }
    if (ch === "\n") {
      postKeyCode(36, 0);
      i++;
      continue;
    }
    if (ch === "\t") {
      postKeyCode(48, 0);
      i++;
      continue;
    }
    var end = Math.min(text.length, i + 16);
    for (var scan = i; scan < end; scan++) {
      var sc = text.charAt(scan);
      if (sc === "\r" || sc === "\n" || sc === "\t") {
        end = scan;
        break;
      }
    }
    if (end < text.length && end > i) {
      var lastCode = text.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) end++;
    }
    var chunk = text.substring(i, end);
    var ns = $.NSString.stringWithString(chunk);
    var data = ns.dataUsingEncoding($.NSUTF16LittleEndianStringEncoding);
    var down = $.CGEventCreateKeyboardEvent(null, 0, true);
    var up = $.CGEventCreateKeyboardEvent(null, 0, false);
    if (!down || !up) return "keyboard_event_failed";
    $.CGEventKeyboardSetUnicodeString(down, ns.length, data.bytes);
    $.CGEventKeyboardSetUnicodeString(up, ns.length, data.bytes);
    $.CGEventPost(0, down);
    $.CGEventPost(0, up);
    delay(0.005);
    i = end;
  }
  return "ok";
}

function postMediaKey(mediaKeyType) {
  var pt = $.NSMakePoint(0, 0);
  var downEv = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(
    14,
    pt,
    0x0a00,
    0,
    0,
    null,
    8,
    (mediaKeyType << 16) | (0x0a << 8),
    -1
  );
  $.CGEventPost(0, downEv.CGEvent);
  delay(0.01);
  var upEv = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(
    14,
    pt,
    0x0b00,
    0,
    0,
    null,
    8,
    (mediaKeyType << 16) | (0x0b << 8),
    -1
  );
  $.CGEventPost(0, upEv.CGEvent);
  return true;
}

function modifierFlagsFromList(modifiers) {
  var flags = 0;
  if (!Array.isArray(modifiers)) return flags;
  for (var i = 0; i < modifiers.length; i++) {
    if (modifiers[i] === "shift") flags |= 0x00020000;
    else if (modifiers[i] === "ctrl") flags |= 0x00040000;
    else if (modifiers[i] === "alt") flags |= 0x00080000;
    else if (modifiers[i] === "win") flags |= 0x00100000;
  }
  return flags;
}

function handlePointerAction(payload) {
  if (isScreenLocked()) {
    return { ok: false, verified: false, delivery: "not_delivered", code: "screen_locked", message: "Desktop presence is locked." };
  }
  if (isEscapeDown()) {
    return {
      ok: false,
      verified: false,
      delivery: "not_delivered",
      code: "owner_takeover",
      message: "Stopped because you moved the mouse or pressed Escape.",
    };
  }
  var input = payload.input;
  var rect = null;
  if (input.target === "window") {
    var check = verifyCgWindow(input.windowId, input.pid, input.app, true);
    if (!check.ok) {
      return { ok: false, verified: false, delivery: "not_delivered", code: check.code, message: check.message };
    }
    if (!check.bounds || check.bounds.width <= 0 || check.bounds.height <= 0) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "empty_bounds", message: "Window has empty bounds." };
    }
    if (getFrontmostPid() !== check.pid) {
      activatePid(check.pid);
      delay(0.04);
    }
    rect = check.bounds;
  } else {
    var screens = getScreens();
    if (!screens.length) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "no_monitors", message: "No display monitors detected." };
    }
    var monIdx = 0;
    if (typeof input.monitor === "number") {
      if (input.monitor < 0 || input.monitor >= screens.length) {
        return { ok: false, verified: false, delivery: "not_delivered", code: "monitor_not_found", message: "Requested monitor index does not exist." };
      }
      monIdx = input.monitor;
    } else {
      monIdx = findForegroundScreenIndex(screens);
    }
    rect = screens[monIdx].frame;
  }

  var action = input.action;
  if (action === "move") {
    var movePt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, movePt, 0, 0);
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  if (action === "click") {
    var clickPt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, clickPt, 0, 0);
    postMouseEvent(1, clickPt, 0, 1);
    delay(0.015);
    postMouseEvent(2, clickPt, 0, 1);
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  if (action === "double-click") {
    var dblPt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, dblPt, 0, 0);
    postMouseEvent(1, dblPt, 0, 1);
    postMouseEvent(2, dblPt, 0, 1);
    delay(0.03);
    postMouseEvent(1, dblPt, 0, 2);
    postMouseEvent(2, dblPt, 0, 2);
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  if (action === "right-click") {
    var rightPt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, rightPt, 0, 0);
    postMouseEvent(3, rightPt, 1, 1);
    delay(0.015);
    postMouseEvent(4, rightPt, 1, 1);
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  if (action === "middle-click") {
    var midPt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, midPt, 0, 0);
    postMouseEvent(25, midPt, 2, 1);
    delay(0.015);
    postMouseEvent(26, midPt, 2, 1);
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  if (action === "drag") {
    var startPt = mapNormalizedPoint(rect, input.x, input.y);
    var endPt = mapNormalizedPoint(rect, input.toX, input.toY);
    postMouseEvent(5, startPt, 0, 0);
    delay(0.015);
    postMouseEvent(1, startPt, 0, 1);
    delay(0.02);
    var expectedX = startPt.x;
    var expectedY = startPt.y;
    var steps = 12;
    for (var s = 1; s <= steps; s++) {
      var cur = currentCursorLocation();
      var dx = cur.x - expectedX;
      var dy = cur.y - expectedY;
      if (isEscapeDown() || Math.sqrt(dx * dx + dy * dy) > 16) {
        postMouseEvent(2, cur, 0, 1);
        return {
          ok: false,
          verified: false,
          delivery: "not_delivered",
          code: "owner_takeover",
          message: "Stopped because you moved the mouse or pressed Escape.",
        };
      }
      var nx = startPt.x + ((endPt.x - startPt.x) * s) / steps;
      var ny = startPt.y + ((endPt.y - startPt.y) * s) / steps;
      var stepPt = $.CGPointMake(Math.round(nx), Math.round(ny));
      expectedX = stepPt.x;
      expectedY = stepPt.y;
      postMouseEvent(6, stepPt, 0, 1);
      delay(0.015);
    }
    postMouseEvent(2, endPt, 0, 1);
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  if (action === "scroll") {
    if (typeof input.x === "number" && typeof input.y === "number") {
      var scrollPt = mapNormalizedPoint(rect, input.x, input.y);
      postMouseEvent(5, scrollPt, 0, 0);
      delay(0.01);
    }
    var amount = Number(input.amount) || 3;
    var wheel1 = 0;
    var wheel2 = 0;
    if (input.direction === "up") wheel1 = amount;
    else if (input.direction === "down") wheel1 = -amount;
    else if (input.direction === "left") wheel2 = amount;
    else if (input.direction === "right") wheel2 = -amount;
    var scrollEv = $.CGEventCreateScrollWheelEvent(null, 1, 2, wheel1, wheel2);
    if (!scrollEv) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "scroll_failed", message: "Could not create scroll event." };
    }
    $.CGEventPost(0, scrollEv);
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  if (action === "type") {
    var typed = postUnicodeText(String(input.text));
    if (typed === "owner_takeover") {
      return {
        ok: false,
        verified: false,
        delivery: "not_delivered",
        code: "owner_takeover",
        message: "Stopped because you moved the mouse or pressed Escape.",
      };
    }
    if (typed !== "ok") {
      return { ok: false, verified: false, delivery: "not_delivered", code: typed, message: "Could not send keyboard input." };
    }
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }
  if (action === "paste") {
    var pb = $.NSPasteboard.generalPasteboard;
    var pbType = $.NSPasteboardTypeString || $("public.utf8-plain-text");
    var prevObj = pb.stringForType(pbType);
    var hadPrev = Boolean(prevObj && !prevObj.isNil());
    var prevStr = hadPrev ? String(ObjC.unwrap(prevObj)) : null;
    try {
      if (typeof input.x === "number" && typeof input.y === "number") {
        var pastePt = mapNormalizedPoint(rect, input.x, input.y);
        postMouseEvent(5, pastePt, 0, 0);
        postMouseEvent(1, pastePt, 0, 1);
        delay(0.015);
        postMouseEvent(2, pastePt, 0, 1);
        delay(0.025);
      }
      pb.clearContents();
      pb.setStringForType(String(input.text), pbType);
      var cmdMask = typeof $.kCGEventFlagMaskCommand === "number" ? $.kCGEventFlagMaskCommand : 0x00100000;
      var pasted = postKeyCode(9, cmdMask);
      delay(0.08);
      return {
        ok: pasted,
        verified: pasted,
        delivery: pasted ? "delivered_verified" : "not_delivered",
        code: pasted ? null : "paste_failed",
        message: pasted ? null : "Could not post Cmd+V paste shortcut.",
      };
    } finally {
      try {
        pb.clearContents();
        if (hadPrev && typeof prevStr === "string") {
          pb.setStringForType(prevStr, pbType);
        }
      } catch (_e) {}
    }
  }
  if (action === "press") {
    var spec = input.pressSpec;
    if (!spec) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "invalid_key", message: "Missing key specification." };
    }
    if (spec.kind === "media") {
      postMediaKey(spec.mediaKeyType);
      return { ok: true, verified: true, delivery: "delivered_verified" };
    }
    var flags = modifierFlagsFromList(spec.modifiers);
    var sent = postKeyCode(spec.keyCode, flags);
    return {
      ok: sent,
      verified: sent,
      delivery: sent ? "delivered_verified" : "not_delivered",
      code: sent ? null : "key_press_failed",
      message: sent ? null : "Could not post key press.",
    };
  }
  return { ok: false, verified: false, delivery: "not_delivered", code: "unknown_action", message: "Unsupported pointer action." };
}

function run() {
  try {
    var env = $.NSProcessInfo.processInfo.environment;
    var raw = ObjC.unwrap(env.objectForKey("BYPILOT_PAYLOAD"));
    if (!raw) {
      return JSON.stringify({ ok: false, code: "missing_payload", message: "Missing BYPILOT_PAYLOAD." });
    }
    var payload = JSON.parse(raw);
    var result;
    if (payload.op === "listWindows") result = handleListWindows(payload);
    else if (payload.op === "listMonitors") result = handleListMonitors();
    else if (payload.op === "windowAction") result = handleWindowAction(payload);
    else if (payload.op === "queryCaptureTarget") result = handleQueryCaptureTarget(payload);
    else if (payload.op === "pointerAction") result = handlePointerAction(payload);
    else result = { ok: false, code: "unknown_op", message: "Unsupported ByPilot macOS operation." };
    return JSON.stringify(result);
  } catch (err) {
    return JSON.stringify({
      ok: false,
      verified: false,
      delivery: "not_delivered",
      code: "jxa_error",
      message: String(err && err.message ? err.message : err),
    });
  }
}
`;

// Fixed static JXA Vision OCR script: never interpolated with user data.
export const MACOS_BYPILOT_OCR_JXA = String.raw`
ObjC.import("Vision");
ObjC.import("Foundation");
ObjC.import("AppKit");

function run() {
  try {
    var env = $.NSProcessInfo.processInfo.environment;
    var raw = ObjC.unwrap(env.objectForKey("BYPILOT_PAYLOAD"));
    if (!raw) {
      return JSON.stringify({ ok: false, code: "missing_payload", message: "Missing BYPILOT_PAYLOAD." });
    }
    var payload = JSON.parse(raw);
    var imagePath = String(payload.imagePath || "");
    if (!imagePath) {
      return JSON.stringify({ ok: false, code: "missing_image_path", message: "Missing imagePath." });
    }
    var url = $.NSURL.fileURLWithPath(imagePath);
    var nsImage = $.NSImage.alloc.initWithContentsOfURL(url);
    if (!nsImage) {
      return JSON.stringify({ ok: false, code: "image_load_failed", message: "Could not load PNG image for OCR." });
    }
    var cgImage = nsImage.CGImageForProposedRectContextHints(null, null, null);
    if (!cgImage) {
      return JSON.stringify({ ok: false, code: "cgimage_failed", message: "Could not obtain CGImage for OCR." });
    }
    var request = $.VNRecognizeTextRequest.alloc.init();
    request.recognitionLevel =
      typeof $.VNRequestTextRecognitionLevelAccurate === "number"
        ? $.VNRequestTextRecognitionLevelAccurate
        : 0;
    request.usesLanguageCorrection = true;
    var handler = $.VNImageRequestHandler.alloc.initWithCGImageOptions(
      cgImage,
      $.NSDictionary.dictionary(),
    );
    var errorRef = Ref();
    var performed = handler.performRequestsError(
      $.NSArray.arrayWithObject(request),
      errorRef,
    );
    if (!performed) {
      var errObj = errorRef[0];
      var errMsg = errObj ? ObjC.unwrap(errObj.localizedDescription) : "Vision OCR failed.";
      return JSON.stringify({ ok: false, code: "vision_failed", message: String(errMsg) });
    }
    var results = request.results;
    var count = results ? Number(results.count) : 0;
    var observations = [];
    for (var i = 0; i < count && observations.length < 500; i++) {
      var obs = results.objectAtIndex(i);
      var candidates = obs.topCandidates(1);
      if (!candidates || Number(candidates.count) === 0) continue;
      var text = String(ObjC.unwrap(candidates.objectAtIndex(0).string) || "").trim();
      if (!text) continue;
      var bbox = obs.boundingBox;
      observations.push({
        text: text,
        origin: { x: Number(bbox.origin.x), y: Number(bbox.origin.y) },
        size: { width: Number(bbox.size.width), height: Number(bbox.size.height) },
      });
    }
    return JSON.stringify({ ok: true, observations: observations });
  } catch (err) {
    return JSON.stringify({
      ok: false,
      code: "ocr_jxa_error",
      message: String(err && err.message ? err.message : err),
    });
  }
}
`;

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

const CaptureTargetResponseSchema = z.object({
  ok: z.boolean(),
  mode: z.enum(["window", "screen"]).optional(),
  windowId: z.string().min(1).optional(),
  monitor: z.number().int().nonnegative().optional(),
  bounds: BoundsSchema.optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const VisionObservationSchema = z.object({
  text: z.string().min(1),
  origin: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
  }),
  size: z.object({
    width: z.number().finite(),
    height: z.number().finite(),
  }),
});

const OcrResponseSchema = z.object({
  ok: z.boolean(),
  observations: z.array(VisionObservationSchema).max(MAX_OCR_MATCHES).optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const RawCocoaRectSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite(),
  height: z.number().finite(),
});

const ListMonitorsResponseSchema = z.object({
  ok: z.boolean(),
  primaryHeight: z.number().finite().optional(),
  monitors: z
    .array(
      z.object({
        index: z.number().int().nonnegative(),
        name: z.string().nullable().optional(),
        scaleFactor: z.number().positive().optional(),
        cocoaFrame: RawCocoaRectSchema,
        cocoaVisibleFrame: RawCocoaRectSchema,
      }),
    )
    .max(16)
    .optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

function parseVolumeSettings(output: string): { volumePercent?: number; muted?: boolean } {
  const result: { volumePercent?: number; muted?: boolean } = {};
  const volMatch = output.match(/output volume\s*:\s*(\d+)/i);
  if (volMatch) {
    const parsed = Number.parseInt(volMatch[1], 10);
    if (Number.isFinite(parsed)) {
      result.volumePercent = Math.min(100, Math.max(0, parsed));
    }
  }
  const muteMatch = output.match(/output muted\s*:\s*(true|false)/i);
  if (muteMatch) {
    result.muted = muteMatch[1].toLowerCase() === "true";
  }
  return result;
}

function parseBatteryStatus(output: string): { batteryPercent?: number; charging?: boolean } {
  const match =
    output.match(/InternalBattery[^\n]*?(\d{1,3})%\s*;\s*([^;\n]+)/i) ??
    output.match(/(\d{1,3})%\s*;\s*([^;\n]+)/i);
  if (!match) return {};
  const batteryPercent = Math.min(100, Math.max(0, Number.parseInt(match[1], 10)));
  const state = match[2].trim().toLowerCase();
  let charging: boolean;
  if (state.includes("discharging")) {
    charging = false;
  } else if (
    state.includes("charging") ||
    state.includes("charged") ||
    state.includes("ac attached")
  ) {
    charging = true;
  } else {
    charging = /drawing from\s+'AC Power'/i.test(output);
  }
  return { batteryPercent, charging };
}

function validateOcrInput(
  input: ByPilotOcrInput,
): ByPilotOcrInput & { scope: "window" | "screen" } {
  if (input.scope !== undefined && input.scope !== "window" && input.scope !== "screen") {
    throw new Error("scope must be 'window' or 'screen'.");
  }
  if (input.query !== undefined) {
    if (
      typeof input.query !== "string" ||
      input.query.length > 200 ||
      hasControlChars(input.query)
    ) {
      throw new Error("query must be a printable string up to 200 characters.");
    }
  }
  const scope: "window" | "screen" = input.scope ?? (input.windowId ? "window" : "screen");
  if (scope === "window" && (!input.windowId || !isValidWindowId(input.windowId))) {
    throw new Error("window scope requires a valid windowId.");
  }
  if (input.windowId !== undefined && !isValidWindowId(input.windowId)) {
    throw new Error("windowId must be a valid positive window handle.");
  }
  if (input.pid !== undefined) assertIntRange(input.pid, "pid", 1, 0x7fffffff);
  if (input.monitor !== undefined) assertIntRange(input.monitor, "monitor", 0, 16);
  if (input.app !== undefined && (typeof input.app !== "string" || input.app.length > 200)) {
    throw new Error("app must be a string up to 200 characters.");
  }
  return { ...input, scope };
}

function validateSystemInput(input: ByPilotSystemInput): ByPilotSystemInput {
  if (!SYSTEM_ACTION_SET.has(input.action)) {
    throw new Error(`Unsupported system action: ${String(input.action)}`);
  }
  if (input.action === "set-volume" || input.action === "set-brightness") {
    assertIntRange(input.level, "level", 0, 100);
  }
  if (input.action === "set-mute" && typeof input.muted !== "boolean") {
    throw new Error("set-mute action requires a boolean muted value.");
  }
  return input;
}

const defaultReadDir: ByPilotMacosReadDirFn = async (dirPath) => {
  const entries = await readdir(dirPath, { withFileTypes: true });
  return entries.map((entry) => ({
    name: entry.name,
    isDirectory: () => entry.isDirectory(),
  }));
};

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

const defaultExec: ByPilotMacosExec = async (file, args, options) => {
  const result = await execFileAsync(file, args, {
    encoding: "utf8",
    shell: false,
    timeout: options?.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: MAX_EXEC_BUFFER_BYTES,
    env: options?.env,
  });
  return { stdout: result.stdout, stderr: result.stderr };
};

/**
 * Native macOS ByPilot desktop automation engine built on static JXA (`osascript`),
 * CoreGraphics/AppKit/System Events, `screencapture`, `sips`, and `/usr/bin/open`.
 */
export class ByPilotMacosWorker {
  private readonly customExec?: ByPilotMacosExec;
  private readonly customReadDir?: ByPilotMacosReadDirFn;
  private readonly platform: NodeJS.Platform;
  private readonly statPath: ByPilotMacosStatFn;
  private readonly readDir: ByPilotMacosReadDirFn;
  private readonly readFileBytes: (path: string) => Promise<Buffer>;
  private readonly homeDir: string;
  private readonly timeoutMs: number;

  constructor(options: ByPilotMacosOptions = {}) {
    this.customExec = options.exec;
    this.customReadDir = options.readDir;
    this.platform = options.platform ?? process.platform;
    this.statPath = options.statPath ?? stat;
    this.readDir = options.readDir ?? defaultReadDir;
    this.readFileBytes = options.readFileBytes ?? ((path) => readFile(path));
    this.homeDir = options.homeDir ?? homedir();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async listWindows(app?: string): Promise<ByPilotWindow[]> {
    if (app !== undefined && (typeof app !== "string" || app.length > 200)) {
      throw new Error("app filter must be a string up to 200 characters.");
    }
    const raw = await this.runJxa({ op: "listWindows", app });
    const parsed = ListWindowsResponseSchema.parse(raw);
    if (!parsed.ok) {
      throw new Error(parsed.message ?? parsed.code ?? "Could not enumerate desktop windows.");
    }
    return parsed.windows ?? [];
  }

  async windowAction(input: ByPilotMacosWindowActionInput): Promise<ByPilotActionResult> {
    const validated = validateWindowActionInput(input);
    const raw = await this.runJxa({ op: "windowAction", input: validated });
    return normalizeActionResult(raw);
  }

  async captureScreen(input: ByPilotCaptureInput = {}): Promise<ByPilotCaptureResult> {
    const validated = validateCaptureInput(input);
    const raw = await this.runJxa({ op: "queryCaptureTarget", input: validated });
    const target = CaptureTargetResponseSchema.parse(raw);
    if (!target.ok || !target.mode || target.monitor === undefined || !target.bounds) {
      throw new Error(target.message ?? target.code ?? "Screen capture failed.");
    }

    const tempDir = await mkdtemp(join(tmpdir(), "bypilot-macos-cap-"));
    const capturePath = join(tempDir, "capture.png");
    try {
      const captureArgs =
        target.mode === "window" && target.windowId
          ? ["-x", "-t", "png", "-l", target.windowId, capturePath]
          : ["-x", "-t", "png", "-D", String(target.monitor + 1), capturePath];
      await this.runCommand("/usr/sbin/screencapture", captureArgs);

      let bytes = await this.readFileBytes(capturePath);
      let dims = parsePngDimensions(bytes);

      if (dims.width > validated.maxDimension || dims.height > validated.maxDimension) {
        await this.runCommand("/usr/bin/sips", ["-Z", String(validated.maxDimension), capturePath]);
        bytes = await this.readFileBytes(capturePath);
        dims = parsePngDimensions(bytes);
      }

      for (const shrinkDim of SHRINK_DIMENSIONS) {
        if (bytes.length <= MAX_CAPTURE_BYTES) break;
        if (Math.max(dims.width, dims.height) <= shrinkDim) continue;
        await this.runCommand("/usr/bin/sips", ["-Z", String(shrinkDim), capturePath]);
        bytes = await this.readFileBytes(capturePath);
        dims = parsePngDimensions(bytes);
      }

      return {
        data: bytes.toString("base64"),
        width: dims.width,
        height: dims.height,
        monitor: target.monitor,
        bounds: target.bounds,
      };
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async pointerAction(input: ByPilotPointerInput): Promise<ByPilotActionResult> {
    const validated = validatePointerInput(input);
    const raw = await this.runJxa({ op: "pointerAction", input: validated });
    return normalizeActionResult(raw);
  }

  async openTarget(input: ByPilotOpenInput): Promise<ByPilotActionResult> {
    const validated = await validateMacOpenTarget(input.target, this.statPath);
    this.assertSupportedPlatform();
    try {
      await this.runCommand("/usr/bin/open", ["--", validated.target]);
      return { ok: true, verified: true, delivery: "delivered_verified" };
    } catch (error) {
      return {
        ok: false,
        verified: false,
        delivery: "not_delivered",
        code: "open_failed",
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async ocrScreen(input: ByPilotOcrInput = {}): Promise<ByPilotOcrResult> {
    const validated = validateOcrInput(input);
    const captureInput: ByPilotCaptureInput =
      validated.scope === "window"
        ? {
            windowId: validated.windowId,
            pid: validated.pid,
            app: validated.app,
            maxDimension: validated.maxDimension,
          }
        : {
            monitor: validated.monitor,
            maxDimension: validated.maxDimension,
          };
    const captured = await this.captureScreen(captureInput);
    const pngBytes = Buffer.from(captured.data, "base64");
    const tempDir = await mkdtemp(join(tmpdir(), "bypilot-macos-ocr-"));
    const imagePath = join(tempDir, "ocr.png");
    try {
      await writeFileAtomic(imagePath, pngBytes, { mode: 0o600 });
      const raw = await this.runJxa({ imagePath }, MACOS_BYPILOT_OCR_JXA);
      const parsed = OcrResponseSchema.parse(raw);
      if (!parsed.ok) {
        throw new Error(parsed.message ?? parsed.code ?? "Vision OCR failed.");
      }
      const boxes: ByPilotOcrBox[] = (parsed.observations ?? []).map((obs) => ({
        text: obs.text,
        ...visionBoxToTopLeft({ origin: obs.origin, size: obs.size }),
      }));
      const fullText = boxes.map((box) => box.text).join("\n");
      const matches = filterOcrBoxes(boxes, validated.query);
      return {
        engine: "native",
        scope: validated.scope,
        width: captured.width,
        height: captured.height,
        fullText,
        matches,
      };
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async listApps(input: { query?: string; limit?: number } = {}): Promise<ByPilotAppEntry[]> {
    if (input.query !== undefined) {
      if (
        typeof input.query !== "string" ||
        input.query.length > 200 ||
        hasControlChars(input.query)
      ) {
        throw new Error("query must be a printable string up to 200 characters.");
      }
    }
    const limit =
      input.limit === undefined
        ? DEFAULT_APP_LIMIT
        : assertIntRange(input.limit, "limit", 1, MAX_APP_LIMIT);
    if (!this.customReadDir && !this.customExec && this.platform !== "darwin") {
      throw new Error("ByPilot macOS engine is only supported on macOS.");
    }

    const roots = [
      "/Applications",
      "/System/Applications",
      posix.join(this.homeDir, "Applications"),
    ];
    const seen = new Map<string, ByPilotAppEntry>();

    const recordApp = (entryName: string, fullPath: string) => {
      if (!entryName.toLowerCase().endsWith(".app")) return;
      const appName = entryName.slice(0, -4).trim();
      if (!appName) return;
      const key = appName.toLowerCase();
      if (!seen.has(key)) {
        seen.set(key, { name: appName, path: fullPath });
      }
    };

    for (const root of roots) {
      let entries: ByPilotMacosDirEntry[];
      try {
        entries = await this.readDir(root);
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.name.startsWith(".")) continue;
        const entryPath = posix.join(root, entry.name);
        if (entry.name.toLowerCase().endsWith(".app")) {
          recordApp(entry.name, entryPath);
        } else if (entry.isDirectory()) {
          let nested: ByPilotMacosDirEntry[];
          try {
            nested = await this.readDir(entryPath);
          } catch {
            continue;
          }
          for (const child of nested) {
            if (child.name.startsWith(".")) continue;
            if (child.name.toLowerCase().endsWith(".app")) {
              recordApp(child.name, posix.join(entryPath, child.name));
            }
          }
        }
      }
    }

    const query = input.query?.trim().toLowerCase() ?? "";
    const candidates = [...seen.values()].filter((app) =>
      query ? app.name.toLowerCase().includes(query) : true,
    );

    candidates.sort((a, b) => {
      if (query) {
        const aLower = a.name.toLowerCase();
        const bLower = b.name.toLowerCase();
        const aRank = aLower === query ? 0 : aLower.startsWith(query) ? 1 : 2;
        const bRank = bLower === query ? 0 : bLower.startsWith(query) ? 1 : 2;
        if (aRank !== bRank) return aRank - bRank;
      }
      return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    });

    return candidates.slice(0, limit);
  }

  async findFiles(input: {
    query: string;
    folder?: string;
    limit?: number;
  }): Promise<ByPilotFileEntry[]> {
    if (
      typeof input.query !== "string" ||
      input.query.trim().length === 0 ||
      input.query.length > 200 ||
      hasControlChars(input.query)
    ) {
      throw new Error("query must be a non-empty printable string up to 200 characters.");
    }
    const query = input.query.trim();
    const limit =
      input.limit === undefined
        ? DEFAULT_FILE_LIMIT
        : assertIntRange(input.limit, "limit", 1, MAX_FILE_LIMIT);

    let explicitDir: string | undefined;
    const explicitFolder = input.folder !== undefined;
    if (explicitFolder) {
      const folder = typeof input.folder === "string" ? input.folder.trim() : "";
      if (!folder || folder.length > 2048 || hasControlChars(folder) || !folder.startsWith("/")) {
        throw new Error("folder must be an existing absolute directory.");
      }
      let info: ByPilotMacosStatResult;
      try {
        info = await this.statPath(folder);
      } catch {
        throw new Error("folder must be an existing absolute directory.");
      }
      if (!info.isDirectory()) {
        throw new Error("folder must be an existing absolute directory.");
      }
      explicitDir = folder;
    }

    this.assertSupportedPlatform();

    const uniquePaths = new Set<string>();
    const mdfindArgs = explicitDir ? ["-onlyin", explicitDir, "-name", query] : ["-name", query];
    const { stdout } = await this.runCommand(
      "/usr/bin/mdfind",
      mdfindArgs,
      undefined,
      MDFIND_TIMEOUT_MS,
    );
    for (const rawLine of stdout.split(/\r?\n/)) {
      const filePath = rawLine.trim();
      if (filePath) uniquePaths.add(filePath);
      if (uniquePaths.size >= MAX_FILE_STAT_CANDIDATES) break;
    }

    const entries: { entry: ByPilotFileEntry; mtimeMs: number }[] = [];
    for (const filePath of uniquePaths) {
      let info: ByPilotMacosStatResult;
      try {
        info = await this.statPath(filePath);
      } catch {
        continue;
      }
      const isDir = info.isDirectory();
      const kind: "file" | "directory" = isDir ? "directory" : "file";
      const entry: ByPilotFileEntry = {
        name: posix.basename(filePath),
        path: filePath,
        kind,
      };
      if (
        kind === "file" &&
        typeof info.size === "number" &&
        Number.isFinite(info.size) &&
        info.size >= 0
      ) {
        entry.sizeBytes = Math.trunc(info.size);
      }
      let mtimeMs = -1;
      const modifiedAt = isoTimestamp(info.mtime ?? info.mtimeMs);
      if (modifiedAt) {
        entry.modifiedAt = modifiedAt;
        mtimeMs =
          info.mtime instanceof Date && Number.isFinite(info.mtime.getTime())
            ? info.mtime.getTime()
            : typeof info.mtimeMs === "number" && Number.isFinite(info.mtimeMs)
              ? info.mtimeMs
              : -1;
      }
      entries.push({ entry, mtimeMs });
    }

    entries.sort((a, b) => b.mtimeMs - a.mtimeMs || a.entry.path.localeCompare(b.entry.path));
    return entries.slice(0, limit).map((item) => item.entry);
  }

  async listMonitors(): Promise<ByPilotMonitor[]> {
    const raw = await this.runJxa({ op: "listMonitors" });
    const parsed = ListMonitorsResponseSchema.parse(raw);
    if (!parsed.ok) {
      throw new Error(parsed.message ?? parsed.code ?? "Could not enumerate display monitors.");
    }
    const rawMonitors = parsed.monitors ?? [];
    const primaryHeight =
      parsed.primaryHeight ?? (rawMonitors[0] ? rawMonitors[0].cocoaFrame.height : 0);
    const monitors: ByPilotMonitor[] = [];
    for (const item of rawMonitors) {
      const bounds = cocoaToCoreGraphicsBounds(item.cocoaFrame, primaryHeight);
      const workArea = cocoaToCoreGraphicsBounds(item.cocoaVisibleFrame, primaryHeight);
      if (bounds.width <= 0 || bounds.height <= 0 || workArea.width <= 0 || workArea.height <= 0) {
        continue;
      }
      const monitor: ByPilotMonitor = {
        index: item.index,
        primary: item.index === 0,
        bounds,
        workArea,
      };
      if (item.name && item.name.trim().length > 0) {
        monitor.name = item.name.trim();
      }
      if (
        item.scaleFactor !== undefined &&
        Number.isFinite(item.scaleFactor) &&
        item.scaleFactor > 0
      ) {
        monitor.scaleFactor = item.scaleFactor;
      }
      monitors.push(monitor);
    }
    return monitors;
  }

  async systemAction(input: ByPilotSystemInput): Promise<ByPilotSystemResult> {
    const validated = validateSystemInput(input);
    this.assertSupportedPlatform();

    if (validated.action === "set-brightness") {
      return {
        ok: false,
        verified: false,
        delivery: "not_delivered",
        code: "brightness_unsupported",
        message: BRIGHTNESS_UNSUPPORTED_MESSAGE,
      };
    }

    if (validated.action === "set-volume") {
      const level = validated.level as number;
      try {
        await this.runCommand("/usr/bin/osascript", ["-e", `set volume output volume ${level}`]);
        return {
          ok: true,
          verified: true,
          delivery: "delivered_verified",
          system: { volumePercent: level },
        };
      } catch (error) {
        return {
          ok: false,
          verified: false,
          delivery: "not_delivered",
          code: "set_volume_failed",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }

    if (validated.action === "set-mute") {
      const muted = Boolean(validated.muted);
      const script = muted ? "set volume with output muted" : "set volume without output muted";
      try {
        await this.runCommand("/usr/bin/osascript", ["-e", script]);
        return {
          ok: true,
          verified: true,
          delivery: "delivered_verified",
          system: { muted },
        };
      } catch (error) {
        return {
          ok: false,
          verified: false,
          delivery: "not_delivered",
          code: "set_mute_failed",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }

    // action === "status"
    const status: ByPilotSystemStatus = {};

    try {
      const { stdout } = await this.runCommand("/usr/bin/osascript", ["-e", "get volume settings"]);
      const vol = parseVolumeSettings(stdout);
      if (vol.volumePercent !== undefined) status.volumePercent = vol.volumePercent;
      if (vol.muted !== undefined) status.muted = vol.muted;
    } catch {
      // Best-effort on headless Macs without an audio device.
    }

    try {
      const { stdout } = await this.runCommand("/usr/bin/pmset", ["-g", "batt"]);
      const batt = parseBatteryStatus(stdout);
      if (batt.batteryPercent !== undefined) status.batteryPercent = batt.batteryPercent;
      if (batt.charging !== undefined) status.charging = batt.charging;
    } catch {
      // Desktop Macs or restricted environments may not expose battery info.
    }

    try {
      const monitors = await this.listMonitors();
      status.monitorsCount = monitors.length;
    } catch {
      // Leave monitorsCount unset if display enumeration fails.
    }

    const totalMem = Math.max(0, Math.trunc(totalmem()));
    const freeMem = Math.max(0, Math.min(totalMem, Math.trunc(freemem())));
    status.memoryTotalBytes = totalMem;
    status.memoryAvailableBytes = freeMem;
    if (totalMem > 0) {
      status.memoryUsedPercent = Math.min(
        100,
        Math.max(0, Math.round(((totalMem - freeMem) / totalMem) * 1000) / 10),
      );
    }

    const load1 = loadavg()[0] ?? 0;
    const cpuCount = Math.max(1, cpus().length);
    if (Number.isFinite(load1) && load1 >= 0) {
      status.cpuLoadPercent = Math.min(
        100,
        Math.max(0, Math.round((load1 / cpuCount) * 1000) / 10),
      );
    }

    return {
      ok: true,
      verified: true,
      delivery: "delivered_verified",
      system: status,
    };
  }

  close(): void {
    // Stateless per-command invocation; nothing persistent to tear down.
  }

  private assertSupportedPlatform(): void {
    if (!this.customExec && this.platform !== "darwin") {
      throw new Error("ByPilot macOS engine is only supported on macOS.");
    }
  }

  private async runCommand(
    file: string,
    args: string[],
    env?: NodeJS.ProcessEnv,
    timeoutMs?: number,
  ): Promise<{ stdout: string; stderr?: string }> {
    this.assertSupportedPlatform();
    const runner = this.customExec ?? defaultExec;
    return runner(file, args, { env, timeoutMs: timeoutMs ?? this.timeoutMs });
  }

  private async runJxa(payload: unknown, script: string = MACOS_BYPILOT_JXA): Promise<unknown> {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      BYPILOT_PAYLOAD: serializeAsciiJson(payload),
    };
    const { stdout } = await this.runCommand(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script],
      env,
    );
    const trimmed = stdout.trim();
    if (!trimmed) {
      throw new Error("ByPilot macOS JXA returned empty output.");
    }
    return JSON.parse(trimmed) as unknown;
  }
}

export function createByPilotMacos(options?: ByPilotMacosOptions): ByPilotMacosWorker {
  return new ByPilotMacosWorker(options);
}

let defaultMacosWorker: ByPilotMacosWorker | undefined;

export function getDefaultByPilotMacos(): ByPilotMacosWorker {
  if (!defaultMacosWorker) defaultMacosWorker = createByPilotMacos();
  return defaultMacosWorker;
}

export { computeSnapBounds, parseByPilotKeys, validateOpenTarget };
