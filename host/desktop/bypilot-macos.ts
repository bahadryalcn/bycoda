import { readdir, realpath, stat } from "node:fs/promises";
import { cpus, freemem, homedir, loadavg, totalmem } from "node:os";
import { posix } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { voiceDesktopSignal, withInputPermit } from "./desktop-voice-interruption";
import { beforeDispatch, confirmAuthority } from "./desktop-not-delivered";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import { searchByPilotFiles, type ByPilotSearchResult } from "./bypilot-file-search";
import {
  DESKTOP_POINTER_ACTIONS,
  DESKTOP_SNAP_POSITIONS,
  DESKTOP_WINDOW_ACTIONS,
} from "../../src/shared/model/host-contracts/desktop-control";
import {
  privateRegions,
  paintMasks,
  shieldFrame,
  visibleWindows,
  maskingFailed,
  type ImageFrame,
} from "./privacy/frame";
import { requireObservable } from "./privacy/text";
import { MACOS_DOCUMENT_WRITE } from "./rich-text/macos";
import { assertWriteInput } from "./rich-text/write";
import { checkPointerGesture, dragRoute } from "./pointer-gesture";
import {
  macosSystemControl,
  readMacosSystemExtras,
  type MacosSystemPorts,
} from "./system/macos-system-controls";
import {
  commandRefused,
  validateSystemInput,
  type ByPilotSystemInput,
  type ByPilotSystemResult,
  type ByPilotSystemStatus,
} from "./system/system-control";
import {
  ByPilotAppCache,
  byPilotPunctuation,
  computeSnapBounds,
  filterAppsList,
  filterOcrMatches,
  parseByPilotKeys,
  validateOpenTarget,
  type ByPilotActionResult,
  type ByPilotAuthority,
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

export type VisionBoundingBox = {
  origin: { x: number; y: number };
  size: { width: number; height: number };
};

export type ByPilotMacosDirEntry = {
  name: string;
  isDirectory(): boolean;
  isSymbolicLink?(): boolean;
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
  options?: { input?: Buffer; env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal },
) => Promise<{ stdout: string; stderr?: string }>;

export type ByPilotMacosOptions = {
  exec?: ByPilotMacosExec;
  platform?: NodeJS.Platform;
  statPath?: ByPilotMacosStatFn;
  readDir?: ByPilotMacosReadDirFn;
  homeDir?: string;
  timeoutMs?: number;
};

const MODIFIER_KEYS = new Set(["ctrl", "shift", "alt", "win"]);
const SCROLL_DIRECTIONS = new Set<ByPilotScrollDirection>(["up", "down", "left", "right"]);
const WINDOW_ACTION_SET = new Set<string>(DESKTOP_WINDOW_ACTIONS);
const SNAP_POSITION_SET = new Set<string>(DESKTOP_SNAP_POSITIONS);
const POINTER_ACTION_SET = new Set<string>(DESKTOP_POINTER_ACTIONS);

const DEFAULT_TIMEOUT_MS = 15_000;
const MDFIND_TIMEOUT_MS = 2_500;
// macOS compiles its text models on the first use after an update. That takes about 40 seconds.
const TEXT_MODEL_TIMEOUT_MS = 180_000;
const TEXT_MODEL_WAIT_MS = 3_000;
// The word "Text", 60 x 24 pixels: enough to load every model that recognition needs.
const TEXT_SAMPLE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAADwAAAAYCAAAAACDqsGOAAAAOGVYSWZNTQAqAAAACAABh2kABAAAAAEAAAAaAAAAAAACoAIABAAAAAEAAAA8oAMABAAAAAEAAAAYAAAAAJxWQqIAAAFSSURBVDgRY/zPQD5gIl8rA8MI1rycBQqa0QPwzAZ0EQSfERJVN7YyMMx6U8XAYG2BkAOz4ld/QxNB4v6HAzclCPMfXATEiONE4aJwMKJqoye3aTcDQ47GdQaGpeobjDf8UA9GsguViTAKbPM+Fq1SJ4b2/3e57f+/E7X+26LHUjcdoQaVxYDggjVrqH/8/8+f+ev/KQwL0jlv4nc2C6o7Pt+MAzrXeONFy6y1+Z+71VBlMXioNp+Ays////88g/gfoCQJASbHUPUMBCIYGCazvlyAYRWqAFpoS0oeFpOU/LTlPcP2eX2uxU+AOefnF1QdyDxUZ/+fyOC3fJq02OcP0iZ/b7F7/v8/myF+D0INKgsptN2VQVJtygwMVpf+pzKf/f+/gWHJ/zd+vIaoWhA8aPJEdssrLh5kLsPfv2wofAQHi2aEJCEWWoARUo4qP0Q1AwDSOlcB/DTO2AAAAABJRU5ErkJggg==";
const MAX_EXEC_BUFFER_BYTES = 16 * 1024 * 1024;
const DEFAULT_APP_LIMIT = 50;
const MAX_APP_LIMIT = 200;
const DEFAULT_FILE_LIMIT = 30;
const MAX_FILE_LIMIT = 100;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** macOS Carbon/HIToolbox virtual keycodes (`Events.h`). */
const MAC_VIRTUAL_KEYCODES: Record<string, number> = {
  multiply: 67,
  plus: 69,
  divide: 75,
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
 * The shared `desktop.open` allow-list with macOS rules (bundles, execute bits). `open`
 * follows a symlink, so the file it points at has to pass too.
 */
export async function validateMacOpenTarget(
  target: string,
  statPath: ByPilotStatFn = stat,
): Promise<{ kind: "url" | "app" | "path"; target: string }> {
  const validated = await validateOpenTarget(target, statPath, "darwin");
  if (validated.kind === "path") {
    const real = await realpath(validated.target).catch(() => validated.target);
    if (real !== validated.target) await validateOpenTarget(real, statPath, "darwin");
  }
  return validated;
}

type MacPressSpec =
  | { kind: "media"; mediaKeyType: number }
  | { kind: "key"; keyCode: number; char?: string; modifiers: string[] };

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
    const char = /^[a-z0-9]$/.test(mainKey) ? mainKey : byPilotPunctuation(mainKey);
    return { kind: "key", keyCode, ...(char ? { char } : {}), modifiers };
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

function validatePointerInput(input: ByPilotPointerInput): ByPilotPointerInput & {
  parsedKeys?: string[];
  pressSpec?: MacPressSpec;
  route?: { x: number; y: number }[];
} {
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
  checkPointerGesture(input);

  switch (input.action) {
    case "click":
    case "double-click":
    case "right-click":
    case "middle-click":
    case "move":
      assertNormalizedCoord(input.x, "x");
      assertNormalizedCoord(input.y, "y");
      return input;
    case "drag": {
      const from = {
        x: assertNormalizedCoord(input.x, "x"),
        y: assertNormalizedCoord(input.y, "y"),
      };
      const to = {
        x: assertNormalizedCoord(input.toX, "toX"),
        y: assertNormalizedCoord(input.toY, "toY"),
      };
      return { ...input, route: dragRoute(from, input.via, to) };
    }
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
      const parsedKeys = parseByPilotKeys(input.keys, "darwin");
      const text = parsedKeys.length === 1 && byPilotPunctuation(parsedKeys[0]);
      const pressSpec = text ? undefined : resolveMacPressSpec(parsedKeys);
      if (input.holdMs && pressSpec?.kind !== "key")
        throw new Error("Punctuation and media keys cannot be held on macOS.");
      if (text) return { ...input, action: "type", text };
      return { ...input, parsedKeys, pressSpec };
    }
    case "write":
      assertWriteInput(input);
      return input;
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

/** The caller names the app by its bundle ID when it knows it: owner names follow the language. */
function matchesApp(ownerName, filter, pid) {
  if (!filter) return true;
  var f = String(filter).trim().toLowerCase();
  if (!f) return true;
  var stripped = f.endsWith(".app") ? f.slice(0, f.length - 4) : f;
  var o = String(ownerName || "").trim().toLowerCase();
  if (o === f || o === stripped) return true;
  var app = pid ? $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid) : null;
  var bundleId = app && !app.isNil() ? ObjC.unwrap(app.bundleIdentifier) : null;
  return !!bundleId && String(bundleId).toLowerCase() === f;
}

/** Name in the system language and bundle ID for each installed app folder. */
function handleAppNames(payload) {
  var files = $.NSFileManager.defaultManager;
  return {
    ok: true,
    names: payload.paths.map(function (path) {
      var bundle = $.NSBundle.bundleWithPath(path);
      var id = bundle && !bundle.isNil() ? ObjC.unwrap(bundle.bundleIdentifier) : null;
      return { bundleId: id || null, name: ObjC.unwrap(files.displayNameAtPath(path)) || null };
    }),
  };
}

function getWindowList(onScreenOnly) {
  var optOnScreen = typeof $.kCGWindowListOptionOnScreenOnly === "number" ? $.kCGWindowListOptionOnScreenOnly : 1;
  var optExcludeDesktop = typeof $.kCGWindowListExcludeDesktopElements === "number" ? $.kCGWindowListExcludeDesktopElements : 16;
  var flags = onScreenOnly ? (optOnScreen | optExcludeDesktop) : optExcludeDesktop;
  var raw = $.CGWindowListCopyWindowInfo(flags, 0);
  var arr = raw ? ObjC.deepUnwrap(ObjC.castRefToObject(raw)) : [];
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
  if (expectedApp && !matchesApp(owner, expectedApp, pid)) {
    return { ok: false, code: "app_mismatch", message: "Target window application no longer matches." };
  }
  var bounds = parseCgBounds(found.kCGWindowBounds);
  // Named as handleListWindows names it, so that the title of an untitled window compares equal.
  var title = (typeof found.kCGWindowName === "string" && found.kCGWindowName.trim()) || owner;
  var onscreen = Boolean(found.kCGWindowIsOnscreen);
  return { ok: true, id: String(targetNum), pid: pid, app: owner, title: title, bounds: bounds, onscreen: onscreen };
}

// Private, but the only calls that tie an accessibility window to its window number and a
// sheet, popover, menu or suggestion list to the window it hangs on. Without them: refused.
try {
  [
    ["_AXUIElementGetWindow", ["int", ["id", "unsigned int *"]]],
    ["SLSMainConnectionID", ["int", []]],
    ["SLSWindowQueryWindows", ["id", ["int", "id", "int"]]],
    ["SLSWindowQueryResultCopyWindows", ["id", ["id"]]],
    ["SLSWindowIteratorAdvance", ["bool", ["id"]]],
    ["SLSWindowIteratorGetWindowID", ["unsigned int", ["id"]]],
    ["SLSWindowIteratorGetParentID", ["unsigned int", ["id"]]],
  ].forEach(function (f) { ObjC.bindFunction(f[0], f[1]); });
} catch (_e) {}

/** Parent window number of each listed window; 0 for a window of its own. */
function windowParents(list) {
  var parents = {};
  try {
    var ids = $.NSMutableArray.array;
    for (var i = 0; i < list.length; i++) ids.addObject($.NSNumber.numberWithInt(Number(list[i].kCGWindowNumber)));
    var found = $.SLSWindowQueryResultCopyWindows($.SLSWindowQueryWindows($.SLSMainConnectionID(), ids, list.length));
    while ($.SLSWindowIteratorAdvance(found))
      parents[Number($.SLSWindowIteratorGetWindowID(found))] = Number($.SLSWindowIteratorGetParentID(found));
  } catch (_e) {}
  return parents;
}
function hangsOn(parents, id, target) {
  for (var hops = 0; id && hops < 8; hops++) {
    id = parents[id];
    if (String(id) === target) return true;
  }
  return false;
}

function axWindowNumber(win) {
  var number = Ref();
  return $._AXUIElementGetWindow(win, number) === 0 ? String(number[0]) : null;
}
/** The accessibility element of exactly this window, or null. */
function axWindow(pid, windowId) {
  var app = axApp(pid);
  var all = axAttr(app, "AXWindows");
  var candidates = [axAttr(app, "AXFocusedWindow")];
  for (var i = 0; all && i < Number(all.count); i++) candidates.push(all.objectAtIndex(i));
  return candidates.find(function (win) { return win && axWindowNumber(win) === String(windowId); }) || null;
}
function axSet(node, key, value) {
  return $.AXUIElementSetAttributeValue(node, $(key), $(value)) === 0;
}
// AXValue types: 1 is a CGPoint, 2 a CGSize. Both are two doubles.
function axPair(node, key, type) {
  var value = axAttr(node, key);
  var bytes = $.NSMutableData.dataWithLength(16).mutableBytes;
  if (!value || !$.AXValueGetValue(value, type, bytes)) return null;
  return $.NSValue.valueWithBytesObjCType(bytes, "{CGPoint=dd}").pointValue;
}
function setAxPair(node, key, type, a, b) {
  var bytes = $.NSMutableData.dataWithLength(16).mutableBytes;
  $.NSValue.valueWithPoint($.NSMakePoint(a, b)).getValue(bytes);
  $.AXUIElementSetAttributeValue(node, $(key), $.AXValueCreate(type, bytes));
}
function windowRect(win) {
  var at = axPair(win, "AXPosition", 1), size = axPair(win, "AXSize", 2);
  return at && size ? { x: at.x, y: at.y, width: size.x, height: size.y } : null;
}
/** Sets the fields given. An app in assistive mode animates a move, and the new size cancels it. */
function setWindowRect(pid, win, rect) {
  var app = axApp(pid);
  var assistive = axValue(app, "AXEnhancedUserInterface") === true;
  if (assistive) axSet(app, "AXEnhancedUserInterface", false);
  try {
    if (rect.x !== undefined) setAxPair(win, "AXPosition", 1, rect.x, rect.y);
    if (rect.width !== undefined) setAxPair(win, "AXSize", 2, rect.width, rect.height);
  } finally {
    if (assistive) axSet(app, "AXEnhancedUserInterface", true);
  }
}

function activatePid(pid) {
  var running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (running) {
    running.activateWithOptions(2);
  }
}

// The frontmost normal or floating window under a point decides who receives input. Dock,
// menu bar and overlay layers (20 and up) keep transparent full-screen windows, so skip them.
function exactFront(pid, id) {
  if (getFrontmostPid() !== pid) return false;
  var list = getWindowList(true), parents;
  for (var i = 0; i < list.length; i++) {
    var w = list[i];
    if (Number(w.kCGWindowOwnerPID) !== pid || [0,101].indexOf(Number(w.kCGWindowLayer)) < 0) continue;
    if (String(w.kCGWindowNumber) === id) return true;
    parents = parents || windowParents(list);
    if (!hangsOn(parents, w.kCGWindowNumber, id)) return false;
  }
  return false;
}
function hitsWindow(pid, point, id) {
  var list = getWindowList(true);
  for (var i = 0; i < list.length; i++) {
    var layer = Number(list[i].kCGWindowLayer);
    var bounds = parseCgBounds(list[i].kCGWindowBounds);
    if (layer < 0 || (layer >= 20 && layer!==101) || !bounds || list[i].kCGWindowAlpha === 0) continue;
    if (point.x >= bounds.x && point.x < bounds.x + bounds.width &&
        point.y >= bounds.y && point.y < bounds.y + bounds.height) {
      return Number(list[i].kCGWindowOwnerPID) === pid && (String(list[i].kCGWindowNumber) === id ||
        hangsOn(windowParents(list), list[i].kCGWindowNumber, id));
    }
  }
  return false;
}

/** Compares the fields given in expected: a move names no size, a resize no position. */
function boundsReadBack(win, expected) {
  for (var i = 0; i < 10; i++) {
    var read = windowRect(win);
    if (read && rectsApproxEqual(read, Object.assign({}, read, expected), 8)) return true;
    delay(0.025);
  }
  return false;
}

function boundsResult(win, expected) {
  var read = boundsReadBack(win, expected);
  return {
    ok: true,
    verified: read,
    delivery: read ? "delivered_verified" : "delivered_unverified",
    code: read ? null : "bounds_unverified",
    message: read ? null : "Window did not take the requested bounds.",
  };
}

function sentUnverified() {
  return { ok: true, verified: false, delivery: "delivered_unverified" };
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
  var parents = windowParents(list);
  var rows = [];
  var frontMarked = false;
  for (var i = 0; i < list.length && rows.length < 200; i++) {
    var entry = list[i];
    var menu=Number(entry.kCGWindowLayer)===101;
    if (!menu && Number(entry.kCGWindowLayer) !== 0) continue;
    var winId = Number(entry.kCGWindowNumber);
    var pid = Number(entry.kCGWindowOwnerPID);
    var owner = String(entry.kCGWindowOwnerName || "").trim();
    var bounds = parseCgBounds(entry.kCGWindowBounds);
    if (!winId || !pid || !owner || !bounds || bounds.width <= 0 || bounds.height <= 0) continue;
    if (!matchesApp(owner, appFilter, pid)) continue;
    var rawTitle = typeof entry.kCGWindowName === "string" ? entry.kCGWindowName.trim() : "";
    var parent = parents[winId];
    // A popover or suggestion list without a title is a part of its window, not one more window.
    if (!rawTitle && !menu && !appFilter && (parent || entry.kCGWindowAlpha === 0)) continue;
    var isFront = !frontMarked && pid === frontPid;
    if (isFront) frontMarked = true;
    var transientFor = undefined;
    if (isFront && parent) {
      var dialog = ["AXDialog", "AXSystemDialog", "AXSheet"];
      var focused = menu ? null : axAttr(axApp(pid), "AXFocusedWindow");
      if (menu || dialog.indexOf(axValue(focused, "AXSubrole")) >= 0 || axValue(focused, "AXRole") === "AXSheet")
        transientFor = String(parent);
    }
    var scrIdx = findScreenIndexForBounds(screens, bounds);
    var maximized = screens.length > 0 && rectsApproxEqual(bounds, screens[scrIdx].visibleFrame, 6);
    rows.push({
      id: String(winId),
      title: rawTitle || owner,
      app: owner,
      pid: pid,
      minimized: false,
      maximized: maximized,
      foreground: isFront,
      transientFor: transientFor,
      bounds: bounds,
    });
  }
  return { ok: true, windows: rows };
}

function handleWindowAction(payload) {
  inputPermit = payload.inputPermit;
  if (inputStopped()) return interruptedInput(false);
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
    var target = axWindow(check.pid, input.windowId);
    if (target) {
      axSet(target, "AXMinimized", false);
      $.AXUIElementPerformAction(target, $("AXRaise"));
      axSet(axApp(check.pid), "AXFrontmost", true);
    }
    var focused = false;
    for (var i = 0; i < 8; i++) {
      if (exactFront(check.pid, input.windowId)) { focused = true; break; }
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

  var win = axWindow(check.pid, input.windowId);
  if (!win) {
    return {
      ok: false,
      verified: false,
      delivery: "not_delivered",
      code: "accessibility_window_not_found",
      message: "Could not access target window via Accessibility.",
    };
  }
  if (action === "minimize") {
    if (!axSet(win, "AXMinimized", true)) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "minimize_failed", message: "Could not minimize window." };
    }
    var isMin = false;
    for (var m = 0; m < 10 && !isMin; m++) {
      isMin = axValue(win, "AXMinimized") === true;
      if (!isMin) delay(0.025);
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
    axSet(win, "AXMinimized", false);
    var maxScrIdx = check.bounds ? findScreenIndexForBounds(screens, check.bounds) : 0;
    var vf = screens[maxScrIdx].visibleFrame;
    setWindowRect(check.pid, win, vf);
    var maximized = boundsReadBack(win, vf);
    return {
      ok: maximized,
      verified: maximized,
      delivery: maximized ? "delivered_verified" : "delivered_unverified",
      code: maximized ? null : "maximize_unverified",
      message: maximized ? null : "Window did not maximize.",
    };
  }

  if (action === "restore") {
    if (axValue(win, "AXMinimized") === true) {
      axSet(win, "AXMinimized", false);
      $.AXUIElementPerformAction(win, $("AXRaise"));
      var restored = false;
      for (var r = 0; r < 10 && !restored; r++) {
        restored = axValue(win, "AXMinimized") === false;
        if (!restored) delay(0.025);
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
        setWindowRect(check.pid, win, centered);
        $.AXUIElementPerformAction(win, $("AXRaise"));
        return boundsResult(win, centered);
      }
    }
    $.AXUIElementPerformAction(win, $("AXRaise"));
    return { ok: true, verified: true, delivery: "delivered_verified" };
  }

  if (action === "close") {
    var closeButton = axAttr(win, "AXCloseButton");
    if (!closeButton || $.AXUIElementPerformAction(closeButton, $("AXPress")) !== 0) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "close_failed", message: "Could not click window close button." };
    }
    var gone = false;
    for (var c = 0; c < 24; c++) {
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
    axSet(win, "AXMinimized", false);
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
      setWindowRect(check.pid, win, { x: tx, y: ty });
      return boundsResult(win, { x: tx, y: ty });
    }
    var tw = Math.max(64, Math.min(work.width, input.width));
    var th = Math.max(64, Math.min(work.height, input.height));
    setWindowRect(check.pid, win, { width: tw, height: th });
    return boundsResult(win, { width: tw, height: th });
  }

  if (action === "snap") {
    if (!screens.length) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "no_monitors", message: "No display monitors detected." };
    }
    axSet(win, "AXMinimized", false);
    var snapScrIdx = check.bounds ? findScreenIndexForBounds(screens, check.bounds) : 0;
    var snapRect = computeSnap(screens[snapScrIdx].visibleFrame, input.position);
    setWindowRect(check.pid, win, snapRect);
    return boundsResult(win, snapRect);
  }

  if (action === "move-to-monitor") {
    if (!screens.length) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "no_monitors", message: "No display monitors detected." };
    }
    var targetMonIdx = Number(input.monitor);
    if (!Number.isInteger(targetMonIdx) || targetMonIdx < 0 || targetMonIdx >= screens.length) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "monitor_not_found", message: "Requested monitor index does not exist." };
    }
    axSet(win, "AXMinimized", false);
    var targetVf = screens[targetMonIdx].visibleFrame;
    if (input.position) {
      var monSnap = computeSnap(targetVf, input.position);
      setWindowRect(check.pid, win, monSnap);
      return boundsResult(win, monSnap);
    } else {
      var curW = check.bounds && check.bounds.width > 0 ? check.bounds.width : Math.round(targetVf.width * 0.75);
      var curH = check.bounds && check.bounds.height > 0 ? check.bounds.height : Math.round(targetVf.height * 0.75);
      var fitW = Math.max(64, Math.min(targetVf.width, curW));
      var fitH = Math.max(64, Math.min(targetVf.height, curH));
      var monCx = targetVf.x + Math.floor((targetVf.width - fitW) / 2);
      var monCy = targetVf.y + Math.floor((targetVf.height - fitH) / 2);
      setWindowRect(check.pid, win, fitW !== curW || fitH !== curH
        ? { x: monCx, y: monCy, width: fitW, height: fitH } : { x: monCx, y: monCy });
      return boundsResult(win, { x: monCx, y: monCy, width: fitW, height: fitH });
    }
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

var inputPermit;
function inputStopped() {
  return Boolean($.CGEventSourceKeyState(1, 53)) ||
    (inputPermit && !$.NSFileManager.defaultManager.fileExistsAtPath(inputPermit));
}

function interruptedInput(partial) {
  return {
    ok: false, verified: false,
    delivery: partial ? "delivered_unverified" : "not_delivered",
    code: "owner_takeover", message: "Desktop input was interrupted."
  };
}

var ownerFlags, ownerChanges, usedFlags;
/** A new source for each event: otherwise it takes over the flags of the event before it. */
function eventSource() { return $.CGEventSourceCreate(-1); }
/** A posted event changes the state of the whole desktop: its flags stay until an event sets
 * others. So what the owner holds is noted here and put back at the end. */
function setModifiers(ev, flags) {
  noteOwnerModifiers();
  // An arrow or function key has flags of its own.
  usedFlags = Number($.CGEventGetFlags(ev)) | flags;
  $.CGEventSetFlags(ev, usedFlags);
}
function noteOwnerModifiers() {
  var state = Number($.CGEventSourceFlagsState(1));
  var changes = Number($.CGEventSourceCounterForEventType(1, 12));
  if (ownerFlags === undefined) ownerFlags = state;
  // This counts modifier keys, not flags on other events: the owner pressed or let go of one.
  else if (changes !== ownerChanges) ownerFlags = state & ~usedFlags;
  ownerChanges = changes;
}
function restoreModifiers() {
  if (ownerFlags === undefined) return;
  noteOwnerModifiers();
  var ev = $.CGEventCreateKeyboardEvent(eventSource(), 255, false);
  $.CGEventSetType(ev, 12);
  $.CGEventSetFlags(ev, ownerFlags);
  $.CGEventPost(0, ev);
}

var heldFlags = 0;
function postMouseEvent(eventType, pt, button, clickState) {
  var ev = $.CGEventCreateMouseEvent(eventSource(), eventType, pt, button);
  if (!ev) return false;
  setModifiers(ev, heldFlags);
  if (clickState && clickState > 0) {
    $.CGEventSetIntegerValueField(ev, 1, clickState);
  }
  $.CGEventPost(0, ev);
  return true;
}

function mouseMoves() {
  return [5, 6, 7, 27].reduce(function (sum, type) { return sum + Number($.CGEventSourceCounterForEventType(1, type)); }, 0);
}
/** Where the cursor is when the owner moved it. More mouse moves than were posted are the owner's,
 * but a slight bump is none. A cursor that does not follow is not enough at the first look: under
 * load a posted move shows up some milliseconds late. */
function cursorTaken(expected, expectedMoves) {
  if (mouseMoves() > expectedMoves + 2) return currentCursorLocation();
  for (var look = 0; ; look++) {
    var at = currentCursorLocation();
    if (Math.hypot(at.x - expected.x, at.y - expected.y) <= 16) return null;
    if (look === 12) return at;
    delay(0.01);
  }
}

function mapNormalizedPoint(rect, nx, ny) {
  var px = rect.x + Math.round(nx * Math.max(0, rect.width - 1));
  var py = rect.y + Math.round(ny * Math.max(0, rect.height - 1));
  return $.CGPointMake(px, py);
}

/** The same route in small steps: Finder takes a jump of 100 pixels for a selection, not for a drag
 * of the file. The number of steps is bounded, so that the drag ends before the deadline. */
function pixelRoute(from, points) {
  var total = 0, at = from, steps = [];
  function length(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  points.forEach(function (p) { total += length(at, p); at = p; });
  var step = Math.max(32, total / 200);
  at = from;
  points.forEach(function (p) {
    var count = Math.max(1, Math.ceil(length(at, p) / step));
    for (var i = 1; i <= count; i++)
      steps.push($.CGPointMake(at.x + ((p.x - at.x) * i) / count, at.y + ((p.y - at.y) * i) / count));
    at = p;
  });
  return steps;
}

// Waits while an input is down and ends early when the owner stops.
function holdInput(holdMs, repeat) {
  for (var held = 0; held < holdMs; held += 40) {
    delay(Math.min(40, holdMs - held) / 1000);
    if (inputStopped()) return false;
    if (repeat && held >= 400) $.CGEventPost(0, repeat);
  }
  return true;
}

/** The key that gives this character in the active layout, with Shift where the layout needs it. */
function keyCodeFor(char, keyCode, flags) {
  function gives(code, shift) {
    var ev = $.NSEvent.eventWithCGEvent($.CGEventCreateKeyboardEvent(null, code, true));
    return ObjC.unwrap(ev.charactersByApplyingModifiers((flags & 0x00100000) | shift)) === char;
  }
  if (!char || gives(keyCode, 0)) return { code: keyCode, flags: flags };
  for (var code = 0; code <= 50; code++) if (gives(code, 0)) return { code: code, flags: flags };
  // A shortcut with a digit means the number row, also where its digits need Shift.
  if (!flags || !/[0-9]/.test(char))
    for (code = 0; code <= 50; code++)
      if (gives(code, 0x00020000)) return { code: code, flags: flags | 0x00020000 };
  return { code: keyCode, flags: flags };
}

function postKeyCode(keyCode, flags, holdMs) {
  var down = $.CGEventCreateKeyboardEvent(eventSource(), keyCode, true);
  var up = $.CGEventCreateKeyboardEvent(eventSource(), keyCode, false);
  if (!down || !up) return false;
  setModifiers(down, flags);
  setModifiers(up, flags);
  try {
    $.CGEventPost(0, down);
    if (holdMs) {
      // A held key repeats as it does on a keyboard: macOS does not repeat posted keys.
      var repeat = $.CGEventCreateKeyboardEvent(eventSource(), keyCode, true);
      setModifiers(repeat, flags);
      $.CGEventSetIntegerValueField(repeat, 8, 1);
      holdInput(holdMs, repeat);
    } else delay(0.01);
  } finally {
    $.CGEventPost(0, up);
  }
  return true;
}

function postUnicodeText(text, pid, id) {
  var i = 0;
  while (i < text.length) {
    if (inputStopped() || (pid && !exactFront(pid,id))) return "owner_takeover";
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
    var keys = unicodeKey(text.substring(i, end));
    try {
      $.CGEventPost(0, keys[0]);
    } finally {
      $.CGEventPost(0, keys[1]);
    }
    delay(0.005);
    i = end;
  }
  return "ok";
}

/** Every item in every format, so that a copied picture or file comes back too. */
function copyPasteboard(pb) {
  var copies = $.NSMutableArray.array, items = pb.pasteboardItems;
  for (var i = 0; i < Number(items.count); i++) {
    var item = items.objectAtIndex(i), copy = $.NSPasteboardItem.alloc.init;
    for (var t = 0; t < Number(item.types.count); t++) {
      var type = item.types.objectAtIndex(t), data = item.dataForType(type);
      if (!data.isNil()) copy.setDataForType(data, type);
    }
    copies.addObject(copy);
  }
  return copies;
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

${MACOS_DOCUMENT_WRITE}
function handlePointerAction(payload) {
  inputPermit = payload.inputPermit;
  if (isScreenLocked()) {
    return { ok: false, verified: false, delivery: "not_delivered", code: "screen_locked", message: "Desktop presence is locked." };
  }
  if (inputStopped()) return interruptedInput(false);
  var input = payload.input;
  if (input.action === "write") return writeDocument(input);
  var rect = null;
  var targetPid = 0;
  var clicks = ["click", "double-click", "right-click", "middle-click"].indexOf(input.action) >= 0;
  var needsFocus = clicks || ["drag", "type", "paste", "press"].indexOf(input.action) >= 0;
  if (input.target === "window") {
    var check = verifyCgWindow(input.windowId, input.pid, input.app, true);
    if (!check.ok) {
      return { ok: false, verified: false, delivery: "not_delivered", code: check.code, message: check.message };
    }
    if (!check.bounds || check.bounds.width <= 0 || check.bounds.height <= 0) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "empty_bounds", message: "Window has empty bounds." };
    }
    targetPid = check.pid;
    if (input.expectedTitle !== undefined && (check.title !== input.expectedTitle || !exactFront(targetPid,input.windowId)))
      return {ok:false,verified:false,delivery:"not_delivered",code:"target_changed"};
    if (needsFocus && getFrontmostPid() !== targetPid) {
      activatePid(targetPid);
      for (var f = 0; f < 8 && getFrontmostPid() !== targetPid; f++) delay(0.02);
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

  if (inputStopped()) return interruptedInput(false);
  var action = input.action;
  heldFlags = modifierFlagsFromList(input.modifiers);
  if (targetPid && (action !== "move" || input.expectedTitle !== undefined)) {
    var pointed = clicks || action === "drag" ||
      (typeof input.x === "number" && (action === "paste" || action === "scroll"));
    if ((action !== "scroll" && !exactFront(targetPid,input.windowId)) ||
        (action==="move" && !hitsWindow(targetPid,mapNormalizedPoint(rect,input.x,input.y),input.windowId)) ||
        (action==="drag" && !hitsWindow(targetPid,mapNormalizedPoint(rect,input.toX,input.toY),input.windowId)) ||
        (pointed && !hitsWindow(targetPid, mapNormalizedPoint(rect, input.x, input.y),input.windowId))) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "target_changed", message: "The window lost focus, changed or is covered. Refresh the target." };
    }
  }
  if (action === "move") {
    var movePt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, movePt, 0, 0);
    delay(0.01);
    var at = currentCursorLocation();
    var moved = Math.abs(at.x - movePt.x) <= 2 && Math.abs(at.y - movePt.y) <= 2;
    return { ok: true, verified: moved, delivery: moved ? "delivered_verified" : "delivered_unverified" };
  }
  if (action === "click") {
    var clickPt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, clickPt, 0, 0);
    postMouseEvent(1, clickPt, 0, 1);
    try { holdInput(input.holdMs || 15); } finally { postMouseEvent(2, clickPt, 0, 1); }
    return sentUnverified();
  }
  if (action === "double-click") {
    var dblPt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, dblPt, 0, 0);
    postMouseEvent(1, dblPt, 0, 1);
    postMouseEvent(2, dblPt, 0, 1);
    delay(0.03);
    if (inputStopped()) return interruptedInput(true);
    postMouseEvent(1, dblPt, 0, 2);
    postMouseEvent(2, dblPt, 0, 2);
    return sentUnverified();
  }
  if (action === "right-click") {
    var rightPt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, rightPt, 0, 0);
    postMouseEvent(3, rightPt, 1, 1);
    try { holdInput(input.holdMs || 15); } finally { postMouseEvent(4, rightPt, 1, 1); }
    return sentUnverified();
  }
  if (action === "middle-click") {
    var midPt = mapNormalizedPoint(rect, input.x, input.y);
    postMouseEvent(5, midPt, 0, 0);
    postMouseEvent(25, midPt, 2, 1);
    try { holdInput(input.holdMs || 15); } finally { postMouseEvent(26, midPt, 2, 1); }
    return sentUnverified();
  }
  if (action === "drag") {
    var startPt = mapNormalizedPoint(rect, input.x, input.y);
    // Button number, then its down, up and dragged event types.
    var drag = { right: [1, 3, 4, 7], middle: [2, 25, 26, 27] }[input.button] || [0, 1, 2, 6];
    var route = pixelRoute(startPt, input.route.map(function (p) { return mapNormalizedPoint(rect, p.x, p.y); }));
    var moves = mouseMoves() + 1;
    postMouseEvent(5, startPt, 0, 0);
    delay(0.015);
    var release = startPt;
    try {
      postMouseEvent(drag[1], startPt, drag[0], 1);
      delay(0.02);
      for (var s = 0; s < route.length; s++) {
        var taken = cursorTaken(release, moves + s);
        if (taken || inputStopped()) {
          release = taken || currentCursorLocation();
          return interruptedInput(true);
        }
        release = route[s];
        postMouseEvent(drag[3], release, drag[0], 1);
        delay(0.01);
      }
      if (input.holdMs && !holdInput(input.holdMs)) return interruptedInput(true);
    } finally {
      postMouseEvent(drag[2], release, drag[0], 1);
    }
    return sentUnverified();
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
    var scrollEv = $.CGEventCreateScrollWheelEvent(eventSource(), 1, 2, wheel1, wheel2);
    if (!scrollEv) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "scroll_failed", message: "Could not create scroll event." };
    }
    setModifiers(scrollEv, heldFlags);
    $.CGEventPost(0, scrollEv);
    return sentUnverified();
  }
  if (action === "type") {
    if (input.focusedOnly && protectedFocus(targetPid || getFrontmostPid()))
      return { ok: false, verified: false, delivery: "not_delivered", code: "protected_field", message: "Protected input." };
    var typed = postUnicodeText(String(input.text), targetPid,input.windowId);
    if (typed === "owner_takeover") return interruptedInput(true);
    if (typed !== "ok") {
      return { ok: false, verified: false, delivery: "not_delivered", code: typed, message: "Could not send keyboard input." };
    }
    return sentUnverified();
  }
  if (action === "paste") {
    var pb = $.NSPasteboard.generalPasteboard;
    var pbType = $.NSPasteboardTypeString || $("public.utf8-plain-text");
    var previous = copyPasteboard(pb);
    var pasteChange = null;
    try {
      if (typeof input.x === "number" && typeof input.y === "number") {
        var pastePt = mapNormalizedPoint(rect, input.x, input.y);
        postMouseEvent(5, pastePt, 0, 0);
        postMouseEvent(1, pastePt, 0, 1);
        delay(0.015);
        postMouseEvent(2, pastePt, 0, 1);
        delay(0.025);
      }
      if (inputStopped() || (targetPid && !exactFront(targetPid,input.windowId))) return interruptedInput(typeof input.x === "number");
      // Without arguments, naming the method calls it.
      pb.clearContents;
      pb.setStringForType($(String(input.text)), pbType);
      pasteChange = Number(pb.changeCount);
      var paste = keyCodeFor("v", 9, 0x00100000);
      var pasted = postKeyCode(paste.code, paste.flags);
      // The app reads the clipboard only when it handles the key.
      delay(0.4);
      return {
        ok: pasted,
        verified: false,
        delivery: pasted || typeof input.x === "number" ? "delivered_unverified" : "not_delivered",
        code: pasted ? null : "paste_failed",
        message: pasted ? null : "Could not post Cmd+V paste shortcut.",
      };
    } finally {
      // A copy that somebody made in the meantime is newer than the one to put back.
      if (pasteChange !== null && Number(pb.changeCount) === pasteChange) {
        pb.clearContents;
        if (previous.count) pb.writeObjects(previous);
      }
    }
  }
  if (action === "press") {
    var spec = input.pressSpec;
    if (!spec) {
      return { ok: false, verified: false, delivery: "not_delivered", code: "invalid_key", message: "Missing key specification." };
    }
    if (spec.kind === "media") {
      postMediaKey(spec.mediaKeyType);
      return sentUnverified();
    }
    var key = keyCodeFor(spec.char, spec.keyCode, modifierFlagsFromList(spec.modifiers));
    var sent = postKeyCode(key.code, key.flags, input.holdMs);
    return {
      ok: sent,
      verified: false,
      delivery: sent ? "delivered_unverified" : "not_delivered",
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
    else if (payload.op === "appNames") result = handleAppNames(payload);
    else if (payload.op === "windowAction") result = handleWindowAction(payload);
    else if (payload.op === "readFrame") result = readFrame(payload);
    else if (payload.op === "pointerAction") {
      try { result = handlePointerAction(payload); } finally { restoreModifiers(); }
    }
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

// Keep the capture, window inventory and Vision request in one process. Window
// helper PNGs arrive on stdin, never in arguments, environment or a temp file.
export const MACOS_BYPILOT_OCR_JXA =
  MACOS_BYPILOT_JXA +
  String.raw`
ObjC.import("Vision");

function inventory() {
  var raw = $.CGWindowListCopyWindowInfo(17, 0);
  var list = raw && ObjC.deepUnwrap(ObjC.castRefToObject(raw));
  if (!Array.isArray(list)) throw Error("Window inventory failed.");
  return list.filter(function(w) {
    if (w.kCGWindowAlpha === 0) return false;
    // An empty helper window shows nothing. Unreadable bounds stay listed and fail closed.
    var b = parseCgBounds(w.kCGWindowBounds);
    return !b || (b.width > 0 && b.height > 0);
  }).map(function(w) {
    var app = String(w.kCGWindowOwnerName || "");
    var process = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(w.kCGWindowOwnerPID));
    if (process && !process.isNil()) {
      var bundle = ObjC.unwrap(process.bundleIdentifier);
      if (bundle) app += " " + bundle;
    }
    return { app: app, title: String(w.kCGWindowName || ""), id: String(w.kCGWindowNumber), bounds: parseCgBounds(w.kCGWindowBounds) };
  });
}

function resizeImage(image, maxDimension) {
  var w = Number($.CGImageGetWidth(image)), h = Number($.CGImageGetHeight(image));
  var scale = Math.min(1, maxDimension / Math.max(w, h));
  w = Math.max(1, Math.round(w * scale));
  h = Math.max(1, Math.round(h * scale));
  var ctx = $.CGBitmapContextCreate(null, w, h, 8, w * 4, $.CGColorSpaceCreateDeviceRGB(), 1);
  $.CGContextDrawImage(ctx, $.CGRectMake(0, 0, w, h), image);
  return $.CGBitmapContextCreateImage(ctx);
}

function readFrame(payload) {
    var result, cgImage;
    if (payload.helper) {
      var bytes = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
      var bitmap = $.NSBitmapImageRep.alloc.initWithData(bytes);
      cgImage = bitmap.CGImage;
      result = { ok: true };
    } else {
      result = handleQueryCaptureTarget(payload);
      if (!result.ok) return result;
      var before = inventory();
      var b = result.bounds;
      var source = $.CGWindowListCreateImage($.CGRectMake(b.x, b.y, b.width, b.height),
        result.mode === "window" ? 8 : 1, Number(result.windowId || 0), 1);
      if (!source || !Number($.CGImageGetWidth(source))) throw Error("Capture failed.");
      result.windows = before.concat(inventory());
      var dimensions = [payload.input.maxDimension, 960, 768, 640];
      for (var d = 0; d < dimensions.length; d++) {
        if (d && dimensions[d] >= Math.max($.CGImageGetWidth(cgImage), $.CGImageGetHeight(cgImage))) continue;
        cgImage = resizeImage(source, dimensions[d]);
        if (!payload.includeImage) break;
        var rep = $.NSBitmapImageRep.alloc.initWithCGImage(cgImage);
        var png = rep.representationUsingTypeProperties(4, $.NSDictionary.dictionary);
        result.data = ObjC.unwrap(png.base64EncodedStringWithOptions(0));
        if (Number(png.length) <= 512 * 1024) break;
      }
    }
    result.width = Number($.CGImageGetWidth(cgImage));
    result.height = Number($.CGImageGetHeight(cgImage));
    var request = $.VNRecognizeTextRequest.alloc.init;
    request.recognitionLevel =
      typeof $.VNRequestTextRecognitionLevelAccurate === "number"
        ? $.VNRequestTextRecognitionLevelAccurate
        : 0;
    request.usesLanguageCorrection = false;
    var handler = $.VNImageRequestHandler.alloc.initWithCGImageOptions(
      cgImage,
      $.NSDictionary.dictionary,
    );
    var errorRef = Ref();
    var performed = handler.performRequestsError(
      $.NSArray.arrayWithObject(request),
      errorRef,
    );
    if (!performed) {
      return { ok: false, code: "vision_failed" };
    }
    var results = request.results;
    var count = results ? Number(results.count) : 0;
    var observations = [];
    for (var i = 0; i < count; i++) {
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
    result.observations = observations;
    return result;
}
`;

const BoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
});

const WindowSchema = z.object({
  transientFor: z.string().optional(),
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

const AppNamesResponseSchema = z.object({
  names: z.array(z.object({ bundleId: z.string().nullable(), name: z.string().nullable() })),
});

const ActionResultSchema = z.object({
  ok: z.boolean(),
  verified: z.boolean().optional(),
  delivery: z.enum(["delivered_verified", "delivered_unverified", "not_delivered"]).optional(),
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
  observations: z.array(VisionObservationSchema).max(8000).optional(),
  data: z.string().min(1).optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  monitor: z.number().int().nonnegative().optional(),
  bounds: BoundsSchema.optional(),
  windows: visibleWindows.optional(),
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
    signal: options?.signal,
    maxBuffer: MAX_EXEC_BUFFER_BYTES,
    env: options?.env,
    input: options?.input,
  });
  return { stdout: result.stdout, stderr: result.stderr };
};

/**
 * Native macOS ByPilot desktop automation engine built on static JXA (`osascript`),
 * CoreGraphics/AppKit/System Events, Vision, and /usr/bin/open.
 */
export class ByPilotMacosWorker {
  private readonly appsCache = new ByPilotAppCache();
  private readonly customExec?: ByPilotMacosExec;
  private readonly customReadDir?: ByPilotMacosReadDirFn;
  private readonly platform: NodeJS.Platform;
  private readonly statPath: ByPilotMacosStatFn;
  private readonly readDir: ByPilotMacosReadDirFn;
  private readonly homeDir: string;
  private readonly timeoutMs: number;
  private readonly closed = new AbortController();
  private textReady?: Promise<boolean>;

  constructor(options: ByPilotMacosOptions = {}) {
    this.customExec = options.exec;
    this.customReadDir = options.readDir;
    this.platform = options.platform ?? process.platform;
    this.statPath = options.statPath ?? stat;
    this.readDir = options.readDir ?? defaultReadDir;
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

  async windowAction(
    input: ByPilotMacosWindowActionInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const validated = await beforeDispatch(() => validateWindowActionInput(input));
    await confirmAuthority(authority);
    const raw = await withInputPermit(
      (inputPermit) =>
        this.runJxa({
          op: "windowAction",
          input: validated,
          ...(inputPermit ? { inputPermit } : {}),
        }),
      authority?.signal,
    );
    return normalizeActionResult(raw);
  }

  async captureScreen(input: ByPilotCaptureInput = {}): Promise<ByPilotCaptureResult> {
    const { data, width, height, monitor, bounds, frame } = await this.readFrame(input, true);
    if (!data) throw maskingFailed();
    return {
      data: await paintMasks({ data, width, height }, frame),
      width,
      height,
      monitor,
      bounds,
      masked: true,
    };
  }

  async maskWindowImage(image: ImageFrame) {
    const { width, height, boxes } = await this.vision(
      { helper: true },
      Buffer.from(image.data, "base64"),
    );
    if (width !== image.width || height !== image.height) throw maskingFailed();
    return paintMasks(image, shieldFrame(boxes));
  }

  /** Recognizes one word on its own, outside the queue and deadline of the desktop calls: an
   * attempt that is stopped early starts from the beginning the next time. */
  private prepareText(): Promise<boolean> {
    this.textReady ??= this.recognize(
      { helper: true },
      Buffer.from(TEXT_SAMPLE_PNG, "base64"),
      TEXT_MODEL_TIMEOUT_MS,
      this.closed.signal,
    ).then(
      () => true,
      () => {
        this.textReady = undefined;
        return true;
      },
    );
    return this.textReady;
  }

  private recognize(options: object, input?: Buffer, timeoutMs?: number, signal?: AbortSignal) {
    return (this.customExec ?? defaultExec)(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", MACOS_BYPILOT_OCR_JXA],
      {
        input,
        timeoutMs: timeoutMs ?? this.timeoutMs,
        signal,
        env: {
          ...process.env,
          BYPILOT_PAYLOAD: serializeAsciiJson({ op: "readFrame", ...options }),
        },
      },
    );
  }

  private async vision(options: object, input?: Buffer) {
    this.assertSupportedPlatform();
    voiceDesktopSignal()?.throwIfAborted();
    const waited = new AbortController();
    const ready = await Promise.race([
      this.prepareText(),
      sleep(TEXT_MODEL_WAIT_MS, false, { signal: waited.signal }),
    ]).finally(() => waited.abort());
    if (!ready)
      throw new Error("macOS is preparing text recognition. Try again in about a minute.");
    const { stdout } = await this.recognize(options, input, undefined, voiceDesktopSignal());
    const result = OcrResponseSchema.parse(JSON.parse(stdout));
    if (!result.ok || !result.observations || !result.width || !result.height)
      throw maskingFailed();
    const boxes = result.observations.map((obs) => ({
      text: obs.text,
      ...visionBoxToTopLeft(obs),
    }));
    return { ...result, width: result.width, height: result.height, boxes };
  }

  private async readFrame(input: ByPilotCaptureInput, includeImage: boolean) {
    const validated = validateCaptureInput(input);
    if (input.windowId) requireObservable(input.app ?? "");
    const { windows, bounds, monitor, width, height, boxes, data } = await this.vision({
      input: validated,
      includeImage,
    });
    if (!windows || !bounds?.width || !bounds.height || monitor === undefined)
      throw maskingFailed();
    const frame = shieldFrame(boxes, privateRegions(windows, bounds, input.windowId));
    return { data, width, height, bounds, monitor, frame };
  }

  async pointerAction(
    input: ByPilotPointerInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const validated = await beforeDispatch(() => validatePointerInput(input));
    await confirmAuthority(authority);
    const raw = await withInputPermit(
      (inputPermit) =>
        this.runJxa({
          op: "pointerAction",
          input: validated,
          ...(inputPermit ? { inputPermit } : {}),
        }),
      authority?.signal,
    );
    return normalizeActionResult(raw);
  }

  async openTarget(
    input: ByPilotOpenInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const validated = await beforeDispatch(() =>
      validateMacOpenTarget(input.target, this.statPath),
    );
    this.assertSupportedPlatform();
    await confirmAuthority(authority);
    try {
      const { signal } = authority ?? {};
      await this.runCommand(
        "/usr/bin/open",
        ["--", validated.target],
        undefined,
        undefined,
        signal,
      );
      // The app decides what to do with its link; only the hand-off is known.
      if (validated.kind === "app")
        return { ok: true, verified: false, delivery: "delivered_unverified" };
      return { ok: true, verified: true, delivery: "delivered_verified" };
    } catch (error) {
      if (!commandRefused(error)) throw error;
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
    const { width, height, frame } = await this.readFrame(captureInput, false);
    return {
      engine: "native",
      scope: validated.scope,
      width,
      height,
      fullText: frame.fullText,
      matches: filterOcrMatches(frame.matches, validated.query),
    };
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
    return filterAppsList(await this.installedApps(), input.query, limit);
  }

  /** Every installed app with all its known names. */
  async installedApps(): Promise<ByPilotAppEntry[]> {
    if (!this.customReadDir && !this.customExec && this.platform !== "darwin") {
      throw new Error("ByPilot macOS engine is only supported on macOS.");
    }
    return this.appsCache.read(async () => {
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
        let dirEntries: ByPilotMacosDirEntry[];
        try {
          dirEntries = await this.readDir(root);
        } catch {
          continue;
        }
        for (const entry of dirEntries) {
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
      return this.nameApps([...seen.values()]);
    });
  }

  async findFiles(input: {
    query: string;
    folder?: string;
    limit?: number;
  }): Promise<ByPilotFileEntry[]> {
    return (await this.searchFiles(input)).files;
  }

  async searchFiles(
    input: {
      query: string;
      folder?: string;
      limit?: number;
    },
    signal?: AbortSignal,
  ): Promise<ByPilotSearchResult> {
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
        info = await withTimeout(this.statPath(folder), 2500, "File search directory check");
      } catch {
        throw new Error("folder must be an existing absolute directory.");
      }
      if (!info.isDirectory()) {
        throw new Error("folder must be an existing absolute directory.");
      }
      explicitDir = folder;
    }

    this.assertSupportedPlatform();

    signal?.throwIfAborted();
    let indexed = false;
    let indexResults: string[] = [];
    const timeout = Math.min(this.timeoutMs, MDFIND_TIMEOUT_MS);
    // Null delimiters preserve legal newlines in Finder names. If Spotlight is
    // disabled, stale, or timed out, still walk the requested locations.
    const args = ["-0", ...(explicitDir ? ["-onlyin", explicitDir] : []), "-name", query];
    try {
      const { stdout } = await withTimeout(
        this.runCommand("/usr/bin/mdfind", args, undefined, timeout),
        timeout,
        "Spotlight",
      );
      indexResults = stdout.split("\0").filter(Boolean);
      indexed = true;
    } catch {
      // The fileSearch response distinguishes index coverage from a direct walk.
    }
    return searchByPilotFiles({
      platform: "darwin",
      signal,
      query,
      folder: explicitDir,
      limit,
      timeoutMs: this.timeoutMs,
      indexed,
      indexResults,
      roots: ["Desktop", "Documents", "Downloads", "Pictures", "Movies", "Music", ""].map((name) =>
        posix.join(this.homeDir, name),
      ),
      readDir: this.customReadDir,
      statPath: this.statPath,
    });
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

  async systemAction(
    input: ByPilotSystemInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotSystemResult> {
    const validated = await beforeDispatch(() => validateSystemInput(input));
    this.assertSupportedPlatform();
    await beforeDispatch(() => authority?.signal?.throwIfAborted());

    const run = (file: string, args: string[]) =>
      this.runCommand(file, args, undefined, undefined, authority?.signal);
    const ports: MacosSystemPorts = {
      run,
      jxa: (payload, script) => this.runJxa(payload, script),
      confirm: () => confirmAuthority(authority),
    };
    if (validated.action === "set-volume" || validated.action === "set-mute") {
      const { level, muted } = validated;
      const script =
        validated.action === "set-volume"
          ? [
              // Without naming it, a new level also unmutes.
              "set wasMuted to output muted of (get volume settings)",
              `set volume output volume ${level} output muted wasMuted`,
            ]
          : [`set volume ${muted ? "with" : "without"} output muted`];
      script.push("get volume settings");
      const name = validated.action.replace("-", "_");
      await confirmAuthority(authority);
      try {
        const { stdout } = await run(
          "/usr/bin/osascript",
          script.flatMap((line) => ["-e", line]),
        );
        const system = parseVolumeSettings(stdout);
        const verified =
          validated.action === "set-volume"
            ? system.volumePercent === level
            : system.muted === muted;
        return {
          ok: verified,
          verified,
          delivery: verified ? "delivered_verified" : "delivered_unverified",
          ...(verified ? {} : { code: `${name}_unverified` }),
          system,
        };
      } catch (error) {
        if (!commandRefused(error)) throw error;
        return {
          ok: false,
          verified: false,
          delivery: "not_delivered",
          code: `${name}_failed`,
          message: error instanceof Error ? error.message : String(error),
        };
      }
    }

    if (validated.action !== "status")
      return withInputPermit(
        (inputPermit) =>
          macosSystemControl(validated, {
            ...ports,
            jxa: (payload, script) => this.runJxa({ ...(payload as object), inputPermit }, script),
          }),
        authority?.signal,
      );

    const status: ByPilotSystemStatus = await readMacosSystemExtras(ports);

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
    this.closed.abort();
    this.appsCache.clear();
  }

  /** Without these names an app is still found by its file name, so a failure costs only them. */
  private async nameApps(apps: ByPilotAppEntry[]): Promise<ByPilotAppEntry[]> {
    const parsed = await this.runJxa({ op: "appNames", paths: apps.map((app) => app.path) }).then(
      (raw) => AppNamesResponseSchema.safeParse(raw).data,
      () => undefined,
    );
    if (parsed?.names.length !== apps.length) return apps;
    return apps.map((app, index) => {
      const { bundleId, name } = parsed.names[index];
      const alias = name?.replace(/\.app$/i, "").normalize("NFC");
      return {
        ...app,
        ...(bundleId ? { bundleId } : {}),
        ...(alias && alias !== app.name ? { aliases: [alias] } : {}),
      };
    });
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
    signal?: AbortSignal,
  ): Promise<{ stdout: string; stderr?: string }> {
    this.assertSupportedPlatform();
    voiceDesktopSignal()?.throwIfAborted();
    const runner = this.customExec ?? defaultExec;
    return runner(file, args, { env, timeoutMs: timeoutMs ?? this.timeoutMs, signal });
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
