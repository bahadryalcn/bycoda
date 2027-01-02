import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";
import { z } from "zod";
import { LAUNCH_LOCK_SOURCE, launchWorkerData } from "../execution/launch-queue";
import {
  privateRegions,
  paintMasks,
  shieldFrame,
  visibleWindows,
  maskingFailed,
  type ImageFrame,
} from "./privacy/frame";
import { requireObservable } from "./privacy/text";
import { requestAdminClick, type ClickAuthority } from "./bypilot-admin-click";
import { voiceDesktopSignal, withInputPermit } from "./desktop-voice-interruption";
import { beforeDispatch, confirmAuthority, type DesktopAuthority } from "./desktop-not-delivered";
import { validateOpenTarget } from "./bypilot-open-target";
import { WINDOWS_DOCUMENT_WRITE } from "./rich-text/windows";
import { assertWriteInput, type writeModes } from "./rich-text/write";
import {
  checkPointerGesture,
  dragRoute,
  hasPointerGesture,
  type PointerGesture,
} from "./pointer-gesture";
import { searchByPilotFiles, type ByPilotSearchResult } from "./bypilot-file-search";
import {
  systemFailure,
  validateSystemInput,
  type ByPilotSystemInput,
  type ByPilotSystemResult,
  type ByPilotSystemStatus,
} from "./system/system-control";
import { WINDOWS_POWER_CSHARP, WINDOWS_RADIO_SCRIPT } from "./system/windows-system-controls";
import { WINDOWS_STORE_APP } from "./windows-inventory";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  DESKTOP_POINTER_ACTIONS,
  DESKTOP_MODIFIER_ALIASES,
  DESKTOP_SNAP_POSITIONS,
  DESKTOP_WINDOW_ACTIONS,
  isForbiddenDesktopShortcut,
  type DesktopPointerAction,
  type DesktopSnapPosition,
  type DesktopSystemAction,
  type DesktopWindowAction,
} from "../../src/shared/model/host-contracts/desktop-control";

export type ByPilotBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ByPilotWindow = {
  transientFor?: string;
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
export type ByPilotSystemAction = DesktopSystemAction;
export type ByPilotScrollDirection = "up" | "down" | "left" | "right";

export type ByPilotWindowActionInput = {
  windowId: string;
  pid?: number;
  app?: string;
  action: ByPilotWindowAction;
  position?: ByPilotSnapPosition;
  monitor?: number;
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
  masked?: true;
  width: number;
  height: number;
  bounds: ByPilotBounds;
  monitor: number;
};

export type ByPilotPointerInput = {
  visualBody?: { x: number; y: number };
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
  expectedTitle?: string;
  focusedOnly?: boolean;
  writeMode?: (typeof writeModes)[number];
} & PointerGesture;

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

export type ByPilotOcrBox = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ByPilotOcrInput = {
  scope?: "window" | "screen";
  windowId?: string;
  pid?: number;
  app?: string;
  monitor?: number;
  query?: string;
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
  /** macOS bundle identifier. */
  bundleId?: string;
  /** Other names of the same app, such as the name in the system language. */
  aliases?: string[];
};

export type ByPilotListAppsInput = {
  query?: string;
  limit?: number;
};

export type ByPilotFileEntry = {
  name: string;
  path: string;
  kind: "file" | "directory";
  sizeBytes?: number;
  modifiedAt?: string;
};

export type ByPilotFindFilesInput = {
  query: string;
  folder?: string;
  limit?: number;
};

export type ByPilotMonitor = {
  index: number;
  name?: string;
  primary: boolean;
  scaleFactor?: number;
  bounds: ByPilotBounds;
  workArea: ByPilotBounds;
};

export type ByPilotAuthority = DesktopAuthority;

export type ByPilotWorkerRequest =
  | { op: "listWindows"; app?: string }
  | { op: "windowAction"; input: ByPilotWindowActionInput }
  | { op: "captureScreen"; input: ByPilotCaptureInput & { maxDimension: number } }
  | { op: "ocrImage"; input: ImageFrame }
  | {
      op: "pointerAction";
      input: ByPilotPointerInput & { parsedKeys?: string[] };
      inputPermit?: string;
    }
  | { op: "openTarget"; target: string }
  | {
      op: "ocrScreen";
      input: {
        scope: "window" | "screen";
        windowId?: string;
        pid?: number;
        app?: string;
        monitor?: number;
      };
    }
  | { op: "listApps"; input: { query?: string; limit: number } }
  | { op: "findFiles"; input: { query: string; folder?: string; limit: number } }
  | { op: "listMonitors" }
  | { op: "prepareSystem"; input: ByPilotSystemInput }
  | { op: "systemAction"; input: ByPilotSystemInput };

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
  mode?: number;
}>;
export { validateOpenTarget };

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

const punctuation = new Map([
  ["plus", "+"],
  ["minus", "-"],
  ["multiply", "*"],
  ["slash", "/"],
  ["equal", "="],
  ["comma", ","],
  ["period", "."],
  ["semicolon", ";"],
  ["quote", "'"],
  ["bracketleft", "["],
  ["bracketright", "]"],
  ["backslash", "\\"],
  ["backquote", "`"],
  ["question", "?"],
  ["exclam", "!"],
  ["quotedbl", '"'],
  ["numbersign", "#"],
  ["dollar", "$"],
  ["percent", "%"],
  ["ampersand", "&"],
  ["parenleft", "("],
  ["parenright", ")"],
  ["colon", ":"],
  ["less", "<"],
  ["greater", ">"],
  ["at", "@"],
  ["asciicircum", "^"],
  ["underscore", "_"],
  ["braceleft", "{"],
  ["bar", "|"],
  ["braceright", "}"],
  ["asciitilde", "~"],
]);

export function byPilotPunctuation(key: string) {
  return (
    punctuation.get(key) ?? (/^[\p{P}\p{S}]$/u.test(key) && key.length === 1 ? key : undefined)
  );
}

const KEY_ALIASES: Record<string, string> = {
  ...Object.fromEntries(
    [...punctuation].flatMap(([name, char]) => [
      [name, name],
      [char, name],
    ]),
  ),
  divide: "slash",
  asterisk: "multiply",
  ...DESKTOP_MODIFIER_ALIASES,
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
  subtract: "minus",
  equals: "equal",
  add: "plus",
};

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

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Normalizes text for case- and diacritic-insensitive matching, including
 * Turkish dotted/dotless I (`İ`/`ı` -> `i`) so WinRT/Vision OCR accented output
 * matches ASCII queries cleanly.
 */
export function foldOcrText(value: string): string {
  return value
    .replace(/[\u0130\u0131]/g, "i")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Filters OCR text boxes case- and diacritic-insensitively, prioritizing exact raw
 * matches, then exact folded matches, then word-boundary matches, then substring
 * matches, capped at 500 entries.
 */
export function filterOcrMatches(boxes: readonly ByPilotOcrBox[], query?: string): ByPilotOcrBox[] {
  const trimmed = query?.trim() ?? "";
  if (trimmed.length === 0) {
    return boxes.slice(0, 500);
  }
  const rawNeedle = trimmed.toLowerCase();
  const needle = foldOcrText(trimmed);
  const boundaryPattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])${escapeRegExp(needle)}(?:$|[^\\p{L}\\p{N}])`,
    "u",
  );
  const exactRaw: ByPilotOcrBox[] = [];
  const exactFolded: ByPilotOcrBox[] = [];
  const boundary: ByPilotOcrBox[] = [];
  const substring: ByPilotOcrBox[] = [];
  for (const box of boxes) {
    const rawHay = box.text.trim().toLowerCase();
    const hay = foldOcrText(box.text.trim());
    if (!hay.includes(needle)) continue;
    if (rawHay === rawNeedle) exactRaw.push(box);
    else if (hay === needle) exactFolded.push(box);
    else if (boundaryPattern.test(hay)) boundary.push(box);
    else substring.push(box);
  }
  return [...exactRaw, ...exactFolded, ...boundary, ...substring].slice(0, 500);
}

// Cache the full inventory, never an individual search. Closing a worker also
// detaches pending scans so a late completion cannot repopulate a fresh cache.
export class ByPilotAppCache {
  private cached?: { entries: ByPilotAppEntry[]; at: number };
  private pending?: Promise<ByPilotAppEntry[]>;

  async read(scan: () => Promise<ByPilotAppEntry[]>): Promise<ByPilotAppEntry[]> {
    if (this.cached && elapsedSince(this.cached.at) < APPS_CACHE_TTL_MS) return this.cached.entries;
    if (this.pending) return this.pending;
    const pending = scan();
    this.pending = pending;
    try {
      const entries = await pending;
      if (this.pending === pending) this.cached = { entries, at: monotonicNow() };
      return entries;
    } finally {
      if (this.pending === pending) this.pending = undefined;
    }
  }

  clear() {
    this.cached = undefined;
    this.pending = undefined;
  }
}

const appNameOrder = new Intl.Collator(undefined, { sensitivity: "base" });

/** Rank folded names by exact match, prefix, then substring, with alphabetical ties. */
export function filterAppsList(
  apps: readonly ByPilotAppEntry[],
  query: string | undefined,
  limit: number,
): ByPilotAppEntry[] {
  const needle = foldOcrText(query?.trim() ?? "");
  const candidates = needle
    ? apps.filter((app) => {
        if (foldOcrText(app.name).includes(needle)) return true;
        if (app.executable && foldOcrText(app.executable).includes(needle)) return true;
        if (app.path && foldOcrText(app.path).includes(needle)) return true;
        return !!app.aliases?.some((alias) => foldOcrText(alias).includes(needle));
      })
    : [...apps];

  candidates.sort((a, b) => {
    if (needle) {
      const aName = foldOcrText(a.name);
      const bName = foldOcrText(b.name);
      const aRank = aName === needle ? 0 : aName.startsWith(needle) ? 1 : 2;
      const bRank = bName === needle ? 0 : bName.startsWith(needle) ? 1 : 2;
      if (aRank !== bRank) return aRank - bRank;
    }
    return appNameOrder.compare(a.name, b.name);
  });

  return candidates.slice(0, limit).map((entry) => ({ ...entry }));
}

/**
 * Parses and canonicalizes a ByPilot keyboard shortcut combo.
 * Rejects unknown keys, invalid multi-key chords, and the platform's forbidden system chords.
 */
export function parseByPilotKeys(combo: string, platform: NodeJS.Platform = "win32"): string[] {
  if (typeof combo !== "string") throw new Error("Key combination must be a string.");
  const trimmed = combo.normalize("NFKC").trim();
  if (trimmed.length === 0 || trimmed.length > 100 || hasControlChars(trimmed)) {
    throw new Error("Key combination is empty or contains invalid characters.");
  }
  if (isForbiddenDesktopShortcut(trimmed, platform)) {
    throw new Error("That system shortcut is forbidden for desktop automation.");
  }
  // A final literal plus is distinct from a trailing separator ("ctrl++" vs "ctrl+").
  const chord = trimmed.replace(/(^|\+\s*)\+$/u, "$1plus");
  const rawParts = chord.split("+").map((part) => part.trim().toLowerCase());
  if (rawParts.some((part) => part.length === 0)) {
    throw new Error("Key combination contains an empty key token.");
  }
  const modifiers: string[] = [];
  const mainKeys: string[] = [];
  for (const part of rawParts) {
    let canonical = Object.hasOwn(KEY_ALIASES, part) ? KEY_ALIASES[part] : undefined;
    if (!canonical) {
      if (/^[a-z0-9]$/.test(part) || byPilotPunctuation(part)) {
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
  if (isForbiddenDesktopShortcut(result.join("+"), platform)) {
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
  if (input.action === "move-to-monitor") {
    assertIntRange(input.monitor, "monitor", 0, 16);
    if (input.position !== undefined && !SNAP_POSITION_SET.has(input.position)) {
      throw new Error("move-to-monitor position must be a valid snap position.");
    }
  } else if (input.monitor !== undefined) {
    throw new Error("monitor is only valid for the move-to-monitor window action.");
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
): ByPilotPointerInput & { parsedKeys?: string[]; route?: { x: number; y: number }[] } {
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
      if (input.x !== undefined || input.y !== undefined) {
        assertNormalizedCoord(input.x, "x");
        assertNormalizedCoord(input.y, "y");
      }
      if (typeof input.text !== "string" || input.text.length === 0) {
        throw new Error("paste action requires non-empty text.");
      }
      if (input.text.length > 10_000) {
        throw new Error("paste text exceeds maximum length of 10000 characters.");
      }
      if (input.text.includes("\0")) {
        throw new Error("paste text must not contain NUL bytes.");
      }
      return input;
    case "press": {
      if (typeof input.keys !== "string" || input.keys.trim().length === 0) {
        throw new Error("press action requires a key combination.");
      }
      const parsedKeys = parseByPilotKeys(input.keys).map((key) => byPilotPunctuation(key) ?? key);
      return { ...input, parsedKeys };
    }
    case "write":
      assertWriteInput(input);
      return input;
  }
}

function validateOcrInput(input: ByPilotOcrInput): {
  scope: "window" | "screen";
  windowId?: string;
  pid?: number;
  app?: string;
  monitor?: number;
  query?: string;
} {
  if (input.scope !== undefined && input.scope !== "window" && input.scope !== "screen") {
    throw new Error("scope must be 'window' or 'screen'.");
  }
  if (input.windowId !== undefined && !isValidWindowId(input.windowId)) {
    throw new Error("windowId must be a valid positive window handle.");
  }
  if (input.pid !== undefined) assertIntRange(input.pid, "pid", 1, 0x7fffffff);
  if (input.monitor !== undefined) assertIntRange(input.monitor, "monitor", 0, 16);
  if (input.app !== undefined && (typeof input.app !== "string" || input.app.length > 200)) {
    throw new Error("app must be a string up to 200 characters.");
  }
  if (
    input.query !== undefined &&
    (typeof input.query !== "string" || input.query.length > 200 || hasControlChars(input.query))
  ) {
    throw new Error("query must be a string up to 200 characters without control characters.");
  }
  const scope: "window" | "screen" =
    input.scope !== "screen" && input.windowId ? "window" : "screen";
  return {
    scope,
    windowId: scope === "window" ? input.windowId : undefined,
    pid: scope === "window" ? input.pid : undefined,
    app: scope === "window" ? input.app : undefined,
    monitor: scope === "screen" ? input.monitor : undefined,
    query: input.query,
  };
}

function validateListAppsInput(input: ByPilotListAppsInput): { query?: string; limit: number } {
  if (
    input.query !== undefined &&
    (typeof input.query !== "string" || input.query.length > 200 || hasControlChars(input.query))
  ) {
    throw new Error("query must be a string up to 200 characters without control characters.");
  }
  const limit = input.limit === undefined ? 50 : assertIntRange(input.limit, "limit", 1, 200);
  const query = input.query?.trim();
  return query ? { query, limit } : { limit };
}

async function validateFindFilesInput(
  input: ByPilotFindFilesInput,
  statPath: ByPilotStatFn,
): Promise<{ query: string; folder?: string; limit: number }> {
  if (typeof input.query !== "string") {
    throw new Error("query must be a string.");
  }
  const query = input.query.trim();
  if (query.length === 0 || query.length > 200 || query.includes("\0") || hasControlChars(query)) {
    throw new Error(
      "query must be a non-empty string up to 200 characters without control characters.",
    );
  }
  let folder: string | undefined;
  if (input.folder !== undefined) {
    if (typeof input.folder !== "string") {
      throw new Error("folder must be a string.");
    }
    const trimmed = input.folder.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length > 2048 ||
      trimmed.includes("\0") ||
      hasControlChars(trimmed)
    ) {
      throw new Error("folder must be a valid path up to 2048 characters.");
    }
    const isWindowsDrive = /^[a-zA-Z]:[\\/]/.test(trimmed);
    const isUncPath = trimmed.startsWith("\\\\");
    if (!isWindowsDrive && !isUncPath && !isAbsolute(trimmed)) {
      throw new Error("folder must be an absolute directory path.");
    }
    let info: { isFile(): boolean; isDirectory(): boolean };
    try {
      info = await withTimeout(statPath(trimmed), 2500, "File search directory check");
    } catch {
      throw new Error("folder does not exist or cannot be accessed.");
    }
    if (!info.isDirectory()) {
      throw new Error("folder must be an existing directory.");
    }
    folder = trimmed;
  }
  const limit = input.limit === undefined ? 30 : assertIntRange(input.limit, "limit", 1, 100);
  return folder ? { query, folder, limit } : { query, limit };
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
#if DOCUMENT_WRITE
using System.Windows.Automation;
#endif

public static class BycodaByPilot {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct MONITORINFOEX {
    public int cbSize;
    public RECT rcMonitor;
    public RECT rcWork;
    public uint dwFlags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)]
    public string szDevice;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct MEMORYSTATUSEX {
    public uint dwLength;
    public uint dwMemoryLoad;
    public ulong ullTotalPhys;
    public ulong ullAvailPhys;
    public ulong ullTotalPageFile;
    public ulong ullAvailPageFile;
    public ulong ullTotalVirtual;
    public ulong ullAvailVirtual;
    public ulong ullAvailExtendedVirtual;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct SYSTEM_POWER_STATUS {
    public byte ACLineStatus;
    public byte BatteryFlag;
    public byte BatteryLifePercent;
    public byte SystemStatusFlag;
    public int BatteryLifeTime;
    public int BatteryFullLifeTime;
  }
  [StructLayout(LayoutKind.Sequential)]
  private struct FILETIME {
    public uint dwLowDateTime;
    public uint dwHighDateTime;
  }
  [ComImport, Guid("AA509086-5CA9-4C25-8F95-589D3C07B48A")]
  private class VirtualDesktopManagerCom { }
  [ComImport, Guid("A5CD92FF-29BE-454C-8D04-D82879FB3F1B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IVirtualDesktopManager {
    [PreserveSig] int IsWindowOnCurrentVirtualDesktop(IntPtr topLevelWindow, [MarshalAs(UnmanagedType.Bool)] out bool current);
    [PreserveSig] int GetWindowDesktopId(IntPtr topLevelWindow, out Guid desktopId);
  }
  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
  private class MMDeviceEnumeratorCom { }
  [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IMMDeviceEnumerator {
    int EnumAudioEndpoints(int dataFlow, int dwStateMask, out IntPtr ppDevices);
    int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
  }
  [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IMMDevice {
    int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
  }
  [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IAudioEndpointVolume {
    int RegisterControlChangeNotify(IntPtr pNotify);
    int UnregisterControlChangeNotify(IntPtr pNotify);
    int GetChannelCount(out uint pnChannelCount);
    int SetMasterVolumeLevel(float fLevelDB, ref Guid pguidEventContext);
    int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
    int GetMasterVolumeLevel(out float pfLevelDB);
    int GetMasterVolumeLevelScalar(out float pfLevel);
    int SetChannelVolumeLevel(uint nChannel, float fLevelDB, ref Guid pguidEventContext);
    int SetChannelVolumeLevelScalar(uint nChannel, float fLevel, ref Guid pguidEventContext);
    int GetChannelVolumeLevel(uint nChannel, out float pfLevelDB);
    int GetChannelVolumeLevelScalar(uint nChannel, out float pfLevel);
    int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
    int GetMute([MarshalAs(UnmanagedType.Bool)] out bool pbMute);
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
  [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint cmd);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassNameW(IntPtr hwnd,StringBuilder name,int size);
  [StructLayout(LayoutKind.Sequential)]
  private struct GuiInfo {
    public int size, flags;
    public IntPtr active, focus, capture, menu, move, caret;
    public RECT caretRect;
  }
  [DllImport("user32.dll")] private static extern bool GetGUIThreadInfo(uint thread,ref GuiInfo info);
  private static bool ActiveMenu(IntPtr hwnd, IntPtr fg) {
    uint p, q;
    var name = new StringBuilder(64);
    if (GetClassNameW(hwnd,name,64)==0 || name.ToString()!="#32768" ||
        GetWindowThreadProcessId(hwnd,out p)!=GetWindowThreadProcessId(fg,out q)||p!=q) return false;
    var info = new GuiInfo { size=Marshal.SizeOf(typeof(GuiInfo)) };
    return GetGUIThreadInfo(0,ref info) && (info.flags & 4)!=0 && info.menu!=IntPtr.Zero &&
      GetAncestor(info.menu,2)==fg;
  }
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
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern bool GetMonitorInfoW(IntPtr hMonitor, ref MONITORINFOEX lpmi);
  [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(IntPtr hmonitor, int dpiType, out uint dpiX, out uint dpiY);
  [DllImport("user32.dll", SetLastError=true)] private static extern bool OpenClipboard(IntPtr hWndNewOwner);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr CreateWindowExW(uint exStyle, string cls, string name, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr instance, IntPtr param);
  [DllImport("user32.dll")] private static extern bool DestroyWindow(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] private static extern uint EnumClipboardFormats(uint format);
  [DllImport("user32.dll")] private static extern int CountClipboardFormats();
  [DllImport("user32.dll", SetLastError=true)] private static extern bool CloseClipboard();
  [DllImport("user32.dll", SetLastError=true)] private static extern bool EmptyClipboard();
  [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
  [DllImport("user32.dll", SetLastError=true)] private static extern IntPtr GetClipboardData(uint uFormat);
  [DllImport("user32.dll", SetLastError=true)] private static extern IntPtr SetClipboardData(uint uFormat, IntPtr hMem);
  [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr GlobalAlloc(uint uFlags, UIntPtr dwBytes);
  [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr GlobalLock(IntPtr hMem);
  [DllImport("kernel32.dll", SetLastError=true)] private static extern bool GlobalUnlock(IntPtr hMem);
  [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr GlobalFree(IntPtr hMem);
  [DllImport("kernel32.dll", SetLastError=true)] private static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX lpBuffer);
  [DllImport("kernel32.dll")] private static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS lpSystemPowerStatus);
  [DllImport("kernel32.dll", SetLastError=true)] private static extern bool GetSystemTimes(out FILETIME idleTime, out FILETIME kernelTime, out FILETIME userTime);
  [DllImport("user32.dll")] private static extern int GetSystemMetrics(int nIndex);
  [DllImport("user32.dll")] private static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll", SetLastError=true)] private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll")] private static extern IntPtr GetKeyboardLayout(uint threadId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)] private static extern short VkKeyScanExW(char ch, IntPtr layout);
  [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hwnd);
  [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hwnd, IntPtr hdc);
  [DllImport("user32.dll")] private static extern bool PrintWindow(IntPtr hwnd, IntPtr hdcBlt, uint nFlags);
  [DllImport("gdi32.dll")] private static extern bool BitBlt(IntPtr hdcDest, int xDest, int yDest, int width, int height, IntPtr hdcSrc, int xSrc, int ySrc, uint rop);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attribute, out int value, int cbAttribute);
  [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(IntPtr hwnd, uint attribute, out RECT value, int cbAttribute);
  [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] private static extern IntPtr GetCurrentProcess();
  [DllImport("advapi32.dll")] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] private static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int returned);
  [DllImport("user32.dll")] private static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] private static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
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

  ${WINDOWS_STORE_APP.replace("GetWindowText(", "GetWindowTextW(")}
  private static string WindowAppName(IntPtr hwnd, uint pid, Dictionary<uint, string> cache) {
    string name = ReadProcessImageName(pid, cache);
    uint app = AppProcess(hwnd, pid, name);
    return app == pid ? name : (ReadProcessImageName(app, cache) ?? name);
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
    return ListWindows(appFilter, false);
  }

  public static object[] ListWindows(string appFilter, bool privacy) {
    var rows = new List<object>();
    var cache = new Dictionary<uint, string>();
    var titleBuf = new StringBuilder(4001);
    IntPtr fg = GetForegroundWindow();
    bool menuFront = false;
    bool complete = EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
      if (!IsWindowVisible(hwnd)) return true;
      bool menu = !privacy && !menuFront && ActiveMenu(hwnd,fg);
      IntPtr owner = menu ? fg : GetWindow(hwnd,4);
      int exStyle = GetWindowLongW(hwnd, -20);
      if (!privacy && !menu && hwnd!=fg && ((exStyle & 0x00000080) != 0 && (exStyle & 0x00040000) == 0)) return true;
      int cloaked = 0;
      if (DwmGetWindowAttribute(hwnd, 14, out cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
      int len = GetWindowTextW(hwnd, titleBuf, titleBuf.Capacity);
      string title = len > 0 ? titleBuf.ToString() : "";
      if (!privacy && !menu && string.IsNullOrWhiteSpace(title) && owner==IntPtr.Zero) return true;
      if (privacy && IsIconic(hwnd)) return true;
      uint pid;
      if (GetWindowThreadProcessId(hwnd, out pid) == 0) return true;
      string name = WindowAppName(hwnd, pid, cache);
      if (string.IsNullOrEmpty(name)) {
        if (!privacy) return true;
        name = "";
      }
      if (!MatchesApp(name, appFilter)) return true;
      uint checkedPid;
      if (GetWindowThreadProcessId(hwnd, out checkedPid) == 0 || checkedPid != pid) return true;
      RECT r = GetFrameRect(hwnd);
      if (privacy && (r.Right <= r.Left || r.Bottom <= r.Top)) {
        // An empty helper window shows nothing. A window whose size cannot be read stays listed,
        // so masking fails closed when it belongs to a password manager.
        RECT raw;
        if (GetWindowRect(hwnd, out raw) || !IsWindow(hwnd)) return true;
      }
      if (menu) menuFront=true;
      rows.Add(new {
        id = hwnd.ToInt64().ToString(CultureInfo.InvariantCulture),
        transientFor = owner==IntPtr.Zero ? null : owner.ToInt64().ToString(CultureInfo.InvariantCulture),
        title = title,
        app = name,
        pid = (int)pid,
        minimized = IsIconic(hwnd),
        maximized = IsZoomed(hwnd),
        foreground = menu || (!menuFront && hwnd == fg),
        bounds = BoundsObj(r)
      });
      return privacy || rows.Count < 200;
    }, IntPtr.Zero);
    if (privacy && !complete) throw new InvalidOperationException("Window inventory failed.");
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
      string image = WindowAppName(hwnd, pid, null);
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

    // Background processes are subject to Windows' foreground lock; a brief Alt key pulse
    // grants foreground handoff cleanly without leaving any modifier held.
    var altPulse = new INPUT[] { MakeKeyVk(0x12, false, false), MakeKeyVk(0x12, false, true) };
    SendInput((uint)altPulse.Length, altPulse, Marshal.SizeOf(typeof(INPUT)));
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

  private struct MonEntry { public IntPtr Handle; public MONITORINFOEX Info; }

  private static List<MonEntry> GetMonitors() {
    var list = new List<MonEntry>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr hMon, IntPtr hdc, ref RECT r, IntPtr data) {
      var mi = new MONITORINFOEX();
      mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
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

  private static double GetMonitorScaleFactor(IntPtr hMon) {
    try {
      uint dpiX, dpiY;
      if (GetDpiForMonitor(hMon, 0, out dpiX, out dpiY) == 0 && dpiX >= 48 && dpiX <= 960) {
        return Math.Round((double)dpiX / 96.0, 4);
      }
    } catch { }
    return 1.0;
  }

  // The documented shell API identifies a window's desktop, not a desktop
  // ordinal. Do not infer an identity during focus handoffs or Shell transitions.
  public static string ForegroundVirtualDesktopId() {
    IntPtr hwnd = GetForegroundWindow();
    uint pid;
    if (hwnd == IntPtr.Zero || IsSessionLocked() || !IsWindowVisible(hwnd) || IsIconic(hwnd)
        || GetWindowThreadProcessId(hwnd, out pid) == 0) return null;
    object manager = null;
    try {
      manager = new VirtualDesktopManagerCom();
      var desktop = (IVirtualDesktopManager)manager;
      Guid id;
      bool current;
      uint checkedPid;
      if (desktop.GetWindowDesktopId(hwnd, out id) != 0 || id == Guid.Empty ||
          desktop.IsWindowOnCurrentVirtualDesktop(hwnd, out current) != 0 || !current ||
          GetForegroundWindow() != hwnd || GetWindowThreadProcessId(hwnd, out checkedPid) == 0 ||
          checkedPid != pid) return null;
      return id.ToString("D");
    } catch (COMException) {
      return null;
    } catch (InvalidCastException) {
      return null;
    } finally {
      if (manager != null) Marshal.ReleaseComObject(manager);
    }
  }

  public static object[] ListMonitors() {
    var monitors = GetMonitors();
    var rows = new List<object>(monitors.Count);
    for (int i = 0; i < monitors.Count && i < 16; i++) {
      var m = monitors[i];
      string name = string.IsNullOrWhiteSpace(m.Info.szDevice) ? null : m.Info.szDevice.Trim();
      rows.Add(new {
        index = i,
        name = name,
        primary = (m.Info.dwFlags & 1) != 0,
        scaleFactor = GetMonitorScaleFactor(m.Handle),
        bounds = BoundsObj(m.Info.rcMonitor),
        workArea = BoundsObj(m.Info.rcWork)
      });
    }
    return rows.ToArray();
  }

  private static bool ComputeSnapRect(RECT work, string position, out int tx, out int ty, out int tw, out int th) {
    int wx = work.Left; int wy = work.Top;
    int ww = Math.Max(64, work.Right - work.Left);
    int wh = Math.Max(64, work.Bottom - work.Top);
    int halfW = ww / 2;
    int halfH = wh / 2;
    tx = wx; ty = wy; tw = ww; th = wh;
    switch (position) {
      case "left": tw = halfW; return true;
      case "right": tx = wx + halfW; tw = ww - halfW; return true;
      case "top": th = halfH; return true;
      case "bottom": ty = wy + halfH; th = wh - halfH; return true;
      case "top-left": tw = halfW; th = halfH; return true;
      case "top-right": tx = wx + halfW; tw = ww - halfW; th = halfH; return true;
      case "bottom-left": ty = wy + halfH; tw = halfW; th = wh - halfH; return true;
      case "bottom-right": tx = wx + halfW; ty = wy + halfH; tw = ww - halfW; th = wh - halfH; return true;
      case "center":
        tw = Math.Max(64, Math.Min(ww, (int)Math.Round(ww * 0.75)));
        th = Math.Max(64, Math.Min(wh, (int)Math.Round(wh * 0.75)));
        tx = wx + (ww - tw) / 2;
        ty = wy + (wh - th) / 2;
        return true;
      default:
        return false;
    }
  }

  private static int FindMonitorIndex(List<MonEntry> monitors, IntPtr hMon) {
    for (int i = 0; i < monitors.Count; i++) {
      if (monitors[i].Handle == hMon) return i;
    }
    return 0;
  }

  public static object WindowAction(string windowId, long pid, string app, string action, string position, int monitorIndex, int x, int y, int width, int height) {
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
      var mi = new MONITORINFOEX();
      mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
      if (!GetMonitorInfoW(hMon, ref mi)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "monitor_info_failed", message = "Could not query monitor work area." };
      }
      RestoreIfIconicOrZoomed(hwnd);
      int tx, ty, tw, th;
      if (!ComputeSnapRect(mi.rcWork, position, out tx, out ty, out tw, out th)) {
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
    if (action == "move-to-monitor") {
      var monitors = GetMonitors();
      if (monitorIndex < 0 || monitorIndex >= monitors.Count) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "monitor_not_found", message = "Requested monitor index does not exist." };
      }
      RestoreIfIconicOrZoomed(hwnd);
      RECT work = monitors[monitorIndex].Info.rcWork;
      int wx = work.Left; int wy = work.Top;
      int ww = Math.Max(64, work.Right - work.Left);
      int wh = Math.Max(64, work.Bottom - work.Top);
      int tx, ty, tw, th;
      if (!string.IsNullOrEmpty(position)) {
        if (!ComputeSnapRect(work, position, out tx, out ty, out tw, out th)) {
          return new { ok = false, verified = false, delivery = "not_delivered", code = "invalid_position", message = "Unsupported snap position." };
        }
      } else {
        RECT curFrame = GetFrameRect(hwnd);
        int curW = Math.Max(64, curFrame.Right - curFrame.Left);
        int curH = Math.Max(64, curFrame.Bottom - curFrame.Top);
        tw = Math.Min(ww, curW);
        th = Math.Min(wh, curH);
        tx = wx + (ww - tw) / 2;
        ty = wy + (wh - th) / 2;
      }
      RECT winRect; GetWindowRect(hwnd, out winRect);
      RECT frameRect = GetFrameRect(hwnd);
      int padLeft = Math.Max(0, frameRect.Left - winRect.Left);
      int padTop = Math.Max(0, frameRect.Top - winRect.Top);
      int padRight = Math.Max(0, winRect.Right - frameRect.Right);
      int padBottom = Math.Max(0, winRect.Bottom - frameRect.Bottom);
      bool moved = SetWindowPos(hwnd, IntPtr.Zero, tx - padLeft, ty - padTop, tw + padLeft + padRight, th + padTop + padBottom, 0x0004 | 0x0010);
      return new {
        ok = moved,
        verified = moved,
        delivery = moved ? "delivered_verified" : "not_delivered",
        code = moved ? null : "move_to_monitor_failed",
        message = moved ? null : "SetWindowPos move-to-monitor failed."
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
    absX = (int)Math.Max(0L, Math.Min(65535L, (((long)px - vx) * 65536L + 32768L) / vw));
    absY = (int)Math.Max(0L, Math.Min(65535L, (((long)py - vy) * 65536L + 32768L) / vh));
  }

  private static bool IsElevated(IntPtr process) {
    IntPtr token;
    if (process == IntPtr.Zero || !OpenProcessToken(process, 8, out token)) return false;
    try {
      int elevated, size;
      return GetTokenInformation(token, 20, out elevated, 4, out size) && elevated != 0;
    } finally { CloseHandle(token); }
  }

  private static bool NeedsElevation(uint pid) {
    IntPtr process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return false;
    try { return IsElevated(process) && !IsElevated(GetCurrentProcess()); }
    finally { CloseHandle(process); }
  }

  private static bool HitsWindow(IntPtr hwnd, int x, int y) {
    return GetAncestor(WindowFromPoint(new POINT { X = x, Y = y }), 2) == hwnd;
  }

  private static uint SendClick(int px, int py, string action, out uint count) {
    return SendClick(px, py, action, 0, null, out count);
  }

  private static uint SendClick(int px, int py, string action, int holdMs, string inputPermit, out uint count) {
    int ax, ay;
    PhysicalToAbsolute(px, py, out ax, out ay);
    count = action == "double-click" ? 5u : 3u;
    uint down = action == "right-click" ? 8u : action == "middle-click" ? 32u : 2u;
    var inputs = new INPUT[count];
    inputs[0].u.mi = new MOUSEINPUT { dx = ax, dy = ay, dwFlags = 0x0001 | 0x8000 | 0x4000 };
    for (int i = 1; i < inputs.Length; i++) inputs[i].u.mi.dwFlags = (i % 2 == 1) ? down : down * 2;
    if (holdMs > 0) {
      uint pressed = SendInput(2, inputs, Marshal.SizeOf(typeof(INPUT)));
      if (pressed < 2) return pressed;
      try { HoldInput(holdMs, inputPermit, null); }
      finally { if (SendMouse(down * 2, 0, 0, 0)) pressed++; }
      return pressed;
    }
    uint sent = SendInput(count, inputs, Marshal.SizeOf(typeof(INPUT)));
    if (sent == 2 || sent == 4) SendMouse(down * 2, 0, 0, 0);
    return sent;
  }

  // Waits while an input is down and ends early when the owner stops. A held key repeats as it
  // does on a keyboard, because Windows does not repeat injected keys.
  private static bool HoldInput(int holdMs, string inputPermit, INPUT[] repeat) {
    var clock = System.Diagnostics.Stopwatch.StartNew();
    while (clock.ElapsedMilliseconds < holdMs) {
      Thread.Sleep((int)Math.Max(1, Math.Min(33, holdMs - clock.ElapsedMilliseconds)));
      if (InputStopped(inputPermit)) return false;
      if (repeat != null && clock.ElapsedMilliseconds >= 400)
        SendInput((uint)repeat.Length, repeat, Marshal.SizeOf(typeof(INPUT)));
    }
    return true;
  }

  // Holds modifier keys around one mouse action and always releases those Windows accepted.
  private static object WithModifiers(string[] modifiers, Func<object> act) {
    var held = new List<INPUT>();
    try {
      foreach (string key in modifiers ?? new string[0]) {
        ushort vk; bool extended;
        if (!ResolveKey(key, out vk, out extended) ||
            SendInput(1, new INPUT[] { MakeKeyVk(vk, extended, false) }, Marshal.SizeOf(typeof(INPUT))) != 1)
          return new { ok = false, verified = false, delivery = "not_delivered", code = "input_blocked", message = "A held key was blocked by Windows." };
        held.Add(MakeKeyVk(vk, extended, true));
      }
      return act();
    } finally {
      for (int i = held.Count - 1; i >= 0; i--)
        SendInput(1, new INPUT[] { held[i] }, Marshal.SizeOf(typeof(INPUT)));
    }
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

  private static bool InputStopped(string inputPermit) {
    return IsEscapeDown() || (!String.IsNullOrEmpty(inputPermit) && !Directory.Exists(inputPermit));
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

  private static INPUT[] BuildChord(string[] keys, IntPtr layout) {
    var down = new List<INPUT>();
    foreach (string key in keys) {
      ushort vk; bool extended;
      if (ResolveKey(key, out vk, out extended)) {
        down.Add(MakeKeyVk(vk, extended, false));
        continue;
      }
      if (key.Length != 1) return null;
      char ch = key[0];
      // Standalone arithmetic keys have layout-independent keypad equivalents.
      if (keys.Length == 1 && "+-*/".IndexOf(ch) >= 0) {
        vk = (ushort)(ch == '+' ? 0x6B : ch == '-' ? 0x6D : ch == '*' ? 0x6A : 0x6F);
        down.Add(MakeKeyVk(vk, ch == '/', false));
        continue;
      }
      int scan = layout == IntPtr.Zero ? -1 : VkKeyScanExW(ch, layout);
      if (scan < 0 || (scan & 0xF800) != 0) {
        if (keys.Length != 1) return null; // Unicode packets cannot represent a shortcut.
        down.Add(MakeKeyUnicode(ch, false));
        continue;
      }
      // Windows represents AltGr with Ctrl+Alt. Never press an explicit modifier twice.
      foreach (ushort modifier in new ushort[] { 0x10, 0x11, 0x12 }) {
        if ((scan & (0x100 << (modifier - 0x10))) != 0 &&
            !down.Exists(input => input.u.ki.wVk == modifier))
          down.Add(MakeKeyVk(modifier, false, false));
      }
      down.Add(MakeKeyVk((ushort)(scan & 0xFF), false, false));
    }
    for (int i = down.Count - 1; i >= 0; i--) {
      INPUT up = down[i];
      up.u.ki.dwFlags |= 0x0002;
      down.Add(up);
    }
    return down.ToArray();
  }

  private static uint SendChord(INPUT[] chord) {
    return SendChord(chord, 0, null);
  }

  private static uint SendChord(INPUT[] chord, int holdMs, string inputPermit) {
    int size = Marshal.SizeOf(typeof(INPUT));
    uint sent = 0;
    try {
      if (holdMs > 0) {
        int downs = chord.Length / 2;
        sent = SendInput((uint)downs, chord, size);
        if (sent < downs) return sent;
        HoldInput(holdMs, inputPermit, new INPUT[] { chord[downs - 1] });
        var ups = new INPUT[downs];
        Array.Copy(chord, downs, ups, 0, downs);
        sent += SendInput((uint)downs, ups, size);
        return sent;
      }
      sent = SendInput((uint)chord.Length, chord, size);
      return sent;
    } finally {
      // The mirrored suffix releases exactly the downs Windows accepted. Never gate cleanup on stop.
      int held = Math.Min((int)sent, chord.Length - (int)sent);
      for (int i = chord.Length - held; i < chord.Length; i++)
        SendInput(1, new INPUT[] { chord[i] }, size);
    }
  }

  public static object PointerAction(
    string target, string windowId, long pid, string app, int monitorIndex,
    string action, bool hasCoords, double nx, double ny, bool hasTo, double toX, double toY,
    string direction, int amount, string text, string[] keys, string inputPermit, bool pinned, string expectedTitle,
    string[] modifiers, int holdMs, string button, double[] routeX, double[] routeY
  ) {
    if (IsSessionLocked()) {
      return new { ok = false, verified = false, delivery = "not_delivered", code = "session_locked", message = "Desktop session is locked." };
    }
    if (InputStopped(inputPermit)) {
      return new { ok = false, verified = false, delivery = "not_delivered", code = "owner_takeover", message = "Desktop input was interrupted." };
    }

    RECT rect;
    IntPtr hwnd = IntPtr.Zero;
    uint windowPid = 0;
    bool click = action == "click" || action == "double-click" || action == "right-click" || action == "middle-click";
    if (target == "window") {
      string code; string message;
      if (!VerifyWindow(windowId, pid, app, out hwnd, out code, out message)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = code, message = message };
      }
      GetWindowThreadProcessId(hwnd, out windowPid);
      bool menu = ActiveMenu(hwnd,GetForegroundWindow());
      if (pinned) {
        var name = new StringBuilder(4001);
        GetWindowTextW(hwnd,name,name.Capacity);
        if (name.ToString()!=expectedTitle || (!menu && hwnd!=GetForegroundWindow()))
          return new { ok=false, verified=false, delivery="not_delivered", code="target_changed" };
      }
      bool needsFocus = click || action == "drag" || action == "type"
                     || action == "paste" || action == "press";
      if (needsFocus && !menu && GetForegroundWindow() != hwnd) {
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

    if (hwnd != IntPtr.Zero && (action != "move" || pinned)) {
      uint currentPid;
      if (GetWindowThreadProcessId(hwnd, out currentPid) == 0 || currentPid != windowPid ||
          (action != "scroll" && GetForegroundWindow() != hwnd && !ActiveMenu(hwnd,GetForegroundWindow())) ||
          (action == "move" && !HitsWindow(hwnd,px,py)) ||
          (action == "drag" && !HitsWindow(hwnd,rect.Left+(int)Math.Round(toX*(rw-1)),rect.Top+(int)Math.Round(toY*(rh-1)))) ||
          ((click || action == "drag" || (hasCoords && (action == "paste" || action == "scroll"))) && !HitsWindow(hwnd, px, py))) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "target_changed", message = "The window lost focus, changed or is covered. Refresh the target." };
      }
      if (NeedsElevation(windowPid)) {
        if (click && !String.IsNullOrWhiteSpace(app)) {
          return new { ok = false, verified = false, delivery = "not_delivered", code = "target-elevated",
            message = "The administrator click requires Windows approval.", windowId = windowId, pid = windowPid,
            x = px, y = py, left = rect.Left, top = rect.Top, right = rect.Right, bottom = rect.Bottom };
        }
        return new { ok = false, verified = false, delivery = "not_delivered", code = "target-elevated", message = "Only window-targeted clicks can request Windows approval." };
      }
    }
    if (InputStopped(inputPermit)) {
      return new { ok = false, verified = false, delivery = "not_delivered", code = "owner_takeover", message = "Desktop input was interrupted." };
    }
    if (action == "move") {
      bool ok = MoveMouseTo(px, py);
      return new { ok = ok, verified = ok, delivery = ok ? "delivered_verified" : "not_delivered", code = ok ? null : "input_blocked", message = ok ? null : "Mouse move was blocked." };
    }
    if (click) return WithModifiers(modifiers, () => {
      uint count;
      uint sent = SendClick(px, py, action, holdMs, inputPermit, out count);
      return new { ok = sent == count, verified = false, delivery = sent > 0 ? "delivered_unverified" : "not_delivered",
        code = sent == count ? null : sent == 0 ? "input_blocked" : "partial_input",
        message = sent == count ? null : sent == 0 ? "Mouse input was blocked by Windows." : "Only part of the click was sent. Inspect the window before continuing." };
    });
    if (action == "drag") return WithModifiers(modifiers, () => {
      uint down = button == "right" ? 8u : button == "middle" ? 32u : 2u;
      int ex = rect.Left + (int)Math.Round(toX * Math.Max(1, rw - 1));
      int ey = rect.Top + (int)Math.Round(toY * Math.Max(1, rh - 1));
      int startAx, startAy;
      PhysicalToAbsolute(px, py, out startAx, out startAy);
      if (!MoveMouseTo(px, py)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "input_blocked", message = "Drag start move was blocked." };
      }
      if (!SendMouse(down | 0x8000u | 0x4000u, startAx, startAy, 0)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "input_blocked", message = "Mouse button down was blocked." };
      }
      bool released = false;
      try {
        POINT lastPos;
        if (!GetCursorPos(out lastPos)) { lastPos.X = px; lastPos.Y = py; }
        for (int step = 0; step < routeX.Length; step++) {
          Thread.Sleep(routeX.Length > 12 ? 10 : 15);
          POINT cur;
          if (InputStopped(inputPermit) || (GetCursorPos(out cur) && (Math.Abs(cur.X - lastPos.X) > 16 || Math.Abs(cur.Y - lastPos.Y) > 16))) {
            released = SendMouse(down * 2, 0, 0, 0);
            return new { ok = false, verified = false, delivery = "delivered_unverified", code = "owner_takeover", message = "The drag was interrupted." };
          }
          int sx = rect.Left + (int)Math.Round(routeX[step] * Math.Max(1, rw - 1));
          int sy = rect.Top + (int)Math.Round(routeY[step] * Math.Max(1, rh - 1));
          if (!MoveMouseTo(sx, sy)) {
            return new { ok = false, verified = false, delivery = "delivered_unverified", code = "partial_input", message = "Drag was interrupted before the destination." };
          }
          if (!GetCursorPos(out lastPos)) { lastPos.X = sx; lastPos.Y = sy; }
        }
        if (holdMs > 0 && !HoldInput(holdMs, inputPermit, null))
          return new { ok = false, verified = false, delivery = "delivered_unverified", code = "owner_takeover", message = "The drag was interrupted." };
        int endAx, endAy;
        PhysicalToAbsolute(ex, ey, out endAx, out endAy);
        released = SendMouse((down * 2) | 0x8000u | 0x4000u, endAx, endAy, 0);
        if (!released) return new { ok = false, verified = false, delivery = "delivered_unverified", code = "partial_input", message = "Drag release was blocked by Windows." };
        // Windows accepted the drag; nothing reads what it did.
        return new { ok = true, verified = false, delivery = "delivered_unverified", code = (string)null, message = (string)null };
      } finally {
        if (!released) SendMouse(down * 2, 0, 0, 0);
      }
    });
    if (action == "scroll") return WithModifiers(modifiers, () => {
      if (hasCoords && !MoveMouseTo(px, py)) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "input_blocked", message = "Could not position the pointer for scrolling." };
      }
      int delta = Math.Max(1, amount) * 120;
      uint flags = (direction == "left" || direction == "right") ? 0x1000u : 0x0800u;
      int signedDelta = (direction == "down" || direction == "left") ? -delta : delta;
      bool ok = SendMouse(flags, 0, 0, unchecked((uint)signedDelta));
      return new { ok = ok, verified = false, delivery = ok ? "delivered_unverified" : "not_delivered", code = ok ? null : "input_blocked", message = ok ? null : "Scroll input was blocked." };
    });
    string prevText = null;
    uint originalSequence = 0;
    if (action == "paste") {
      if (!TryGetClipboardText(out prevText, out originalSequence)) {
        // Never replace files, images, rich formats or unreadable clipboard data.
        // Enter and Tab can submit a form, so don't simulate them for a paste.
        if (String.IsNullOrEmpty(text) || Array.Exists(text.ToCharArray(), char.IsControl)) {
          return new { ok = false, verified = false, delivery = "not_delivered", code = "clipboard_preserved", message = "Cannot safely paste multiline text while the clipboard contains other data. The clipboard was preserved." };
        }
        action = "type";
      }
      if (hasCoords) {
        if (InputStopped(inputPermit)) return new { ok = false, verified = false, delivery = "not_delivered", code = "owner_takeover", message = "Paste was interrupted." };
        uint count;
        uint sent = SendClick(px, py, "click", out count);
        if (sent != count) {
          return new { ok = false, verified = false, delivery = sent == 0 ? "not_delivered" : "delivered_unverified", code = "input_blocked", message = "Mouse click before paste was blocked by Windows." };
        }
        Thread.Sleep(40);
      }
    }
    if (action == "type") {
#if DOCUMENT_WRITE
      if (pinned) {
        try {
          var focused = AutomationElement.FocusedElement;
          if (focused != null && focused.Current.IsPassword)
            return new { ok = false, verified = false, delivery = "not_delivered", code = "protected_field", message = "Protected input." };
        } catch {
          return new { ok = false, verified = false, delivery = "not_delivered", code = "focus_unconfirmed", message = "Cannot check focused control." };
        }
      }
#endif
      string normalized = (text ?? "").Replace("\r\n", "\n").Replace("\r", "\n");
      var batch = new List<INPUT>(64);
      int size = Marshal.SizeOf(typeof(INPUT));
      for (int i = 0; i < normalized.Length; i++) {
        if ((i & 31) == 0 && (InputStopped(inputPermit) || (hwnd != IntPtr.Zero && GetForegroundWindow() != hwnd))) {
          return new { ok = false, verified = false, delivery = "delivered_unverified", code = "owner_takeover", message = "Text entry was interrupted." };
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
      // Windows accepted the keys; nothing reads the text back.
      return new { ok = true, verified = false, delivery = "delivered_unverified", code = (string)null, message = (string)null };
    }
    if (action == "paste") {
      if (InputStopped(inputPermit)) return new { ok = false, verified = false, delivery = hasCoords ? "delivered_unverified" : "not_delivered", code = "owner_takeover", message = "Paste was interrupted." };
      uint pasteSequence;
      if (!TryReplaceClipboard(text, originalSequence, out pasteSequence)) {
        uint unused;
        if (pasteSequence != 0 && prevText != null && !TryReplaceClipboard(prevText, pasteSequence, out unused)) {
          return new { ok = false, verified = false, delivery = hasCoords ? "delivered_unverified" : "not_delivered", code = "clipboard_restore_failed", message = "Could not restore the previous clipboard." };
        }
        return new { ok = false, verified = false, delivery = hasCoords ? "delivered_unverified" : "not_delivered", code = "clipboard_unavailable", message = "The Windows clipboard changed or was unavailable." };
      }
      uint sent = 0;
      bool restored;
      try {
        if (GetClipboardSequenceNumber() != pasteSequence || InputStopped(inputPermit) ||
            (hwnd != IntPtr.Zero && GetForegroundWindow() != hwnd)) {
          return new { ok = false, verified = false, delivery = hasCoords ? "delivered_unverified" : "not_delivered", code = "owner_takeover", message = "The clipboard or foreground window changed before paste." };
        }
        var chord = new INPUT[] {
          MakeKeyVk(0x11, false, false),
          MakeKeyVk(0x56, false, false),
          MakeKeyVk(0x56, false, true),
          MakeKeyVk(0x11, false, true)
        };
        sent = SendChord(chord);
        Thread.Sleep(80);
      } finally {
        uint unused;
        restored = GetClipboardSequenceNumber() != pasteSequence || TryReplaceClipboard(prevText, pasteSequence, out unused);
      }
      return new {
        ok = sent == 4 && restored,
        verified = false,
        delivery = sent > 0 || hasCoords ? "delivered_unverified" : "not_delivered",
        code = !restored ? "clipboard_restore_failed" : sent == 4 ? null : "input_blocked",
        message = !restored ? "Could not restore the previous clipboard." : sent == 4 ? null : "Paste shortcut was blocked by Windows."
      };
    }
    if (action == "press") {
      if (keys == null || keys.Length == 0) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "invalid_keys", message = "No keys provided." };
      }
      IntPtr targetWindow = hwnd != IntPtr.Zero ? hwnd : GetForegroundWindow();
      uint targetPid;
      uint thread = GetWindowThreadProcessId(targetWindow, out targetPid);
      var chord = BuildChord(keys, thread == 0 ? IntPtr.Zero : GetKeyboardLayout(thread));
      if (chord == null)
        return new { ok = false, verified = false, delivery = "not_delivered", code = "invalid_keys", message = "Unsupported shortcut on the target keyboard layout." };
      if (InputStopped(inputPermit) || (targetWindow != GetForegroundWindow() && !ActiveMenu(targetWindow, GetForegroundWindow())))
        return new { ok = false, verified = false, delivery = "not_delivered", code = "owner_takeover", message = "Desktop input was interrupted." };
      uint sent = SendChord(chord, holdMs, inputPermit);
      bool ok = sent == (uint)chord.Length;
      return new { ok = ok, verified = false, delivery = sent > 0 ? "delivered_unverified" : "not_delivered", code = ok ? null : sent > 0 ? "partial_input" : "input_blocked", message = ok ? null : "Key press was blocked by Windows." };
    }
    return new { ok = false, verified = false, delivery = "not_delivered", code = "unknown_action", message = "Unsupported pointer action." };
  }

  private static bool OpenClipboardWithRetry(IntPtr owner) {
    for (int i = 0; i < 10; i++) {
      if (OpenClipboard(owner)) return true;
      Thread.Sleep(15);
    }
    return false;
  }

  private static bool TryGetClipboardText(out string text, out uint sequence) {
    sequence = 0;
    text = null;
    if (!OpenClipboardWithRetry(IntPtr.Zero)) return false;
    try {
      sequence = GetClipboardSequenceNumber();
      if (sequence == 0) return false;
      int count = CountClipboardFormats();
      if (count == 0) return true;
      uint format = 0;
      for (int i = 0; i < count; i++) {
        format = EnumClipboardFormats(format);
        if (format != 1 && format != 7 && format != 13 && format != 16) return false;
      }
      if (!IsClipboardFormatAvailable(13u)) return false;
      IntPtr handle = GetClipboardData(13u);
      if (handle == IntPtr.Zero) return false;
      IntPtr ptr = GlobalLock(handle);
      if (ptr == IntPtr.Zero) return false;
      try {
        text = Marshal.PtrToStringUni(ptr);
        return text != null;
      } finally {
        GlobalUnlock(handle);
      }
    } finally {
      CloseClipboard();
    }
  }

  private static bool TryReplaceClipboard(string value, uint expected, out uint sequence) {
    sequence = 0;
    // A real, message-only clipboard owner is required for SetClipboardData.
    IntPtr owner = CreateWindowExW(0, "STATIC", null, 0, 0, 0, 0, 0, new IntPtr(-3), IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    if (owner == IntPtr.Zero) return false;
    if (!OpenClipboardWithRetry(owner)) { DestroyWindow(owner); return false; }
    try {
      if (GetClipboardSequenceNumber() != expected) return false;
      if (value == null) return EmptyClipboard();
      string s = value;
      uint byteCount = (uint)((s.Length + 1) * 2);
      IntPtr hGlobal = GlobalAlloc(0x0002u, new UIntPtr(byteCount));
      if (hGlobal == IntPtr.Zero) return false;
      IntPtr ptr = GlobalLock(hGlobal);
      if (ptr == IntPtr.Zero) {
        GlobalFree(hGlobal);
        return false;
      }
      try {
        char[] chars = s.ToCharArray();
        if (chars.Length > 0) Marshal.Copy(chars, 0, ptr, chars.Length);
        Marshal.WriteInt16(ptr, chars.Length * 2, 0);
      } finally {
        GlobalUnlock(hGlobal);
      }
      if (!EmptyClipboard()) {
        GlobalFree(hGlobal);
        return false;
      }
      if (SetClipboardData(13u, hGlobal) == IntPtr.Zero) {
        sequence = GetClipboardSequenceNumber();
        GlobalFree(hGlobal);
        return false;
      }
      sequence = GetClipboardSequenceNumber();
      return sequence != 0;
    } finally {
      CloseClipboard();
      DestroyWindow(owner);
    }
  }

  public static string[] FileSearchRoots() {
    var roots = new List<string>();
    Action<string> addRoot = delegate(string candidate) {
      if (!string.IsNullOrWhiteSpace(candidate)) roots.Add(candidate);
    };
    addRoot(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
    addRoot(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments));
    string profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    if (!string.IsNullOrWhiteSpace(profile)) {
      addRoot(Path.Combine(profile, "Downloads"));
      addRoot(Path.Combine(profile, "Pictures"));
      addRoot(Path.Combine(profile, "Videos"));
      addRoot(Path.Combine(profile, "Music"));
      addRoot(profile);
    }
    foreach (DriveInfo drive in DriveInfo.GetDrives()) {
      try {
        if (drive.DriveType == DriveType.Fixed && drive.IsReady) addRoot(drive.RootDirectory.FullName);
      } catch (IOException) { }
    }
    return roots.ToArray();
  }

  private static ulong FileTimeToUInt64(FILETIME ft) {
    return ((ulong)ft.dwHighDateTime << 32) | ft.dwLowDateTime;
  }

  private static double? SampleCpuLoadPercent() {
    FILETIME i1, k1, u1, i2, k2, u2;
    if (!GetSystemTimes(out i1, out k1, out u1)) return null;
    Thread.Sleep(60);
    if (!GetSystemTimes(out i2, out k2, out u2)) return null;
    ulong idle = FileTimeToUInt64(i2) - FileTimeToUInt64(i1);
    ulong kernel = FileTimeToUInt64(k2) - FileTimeToUInt64(k1);
    ulong user = FileTimeToUInt64(u2) - FileTimeToUInt64(u1);
    ulong total = kernel + user;
    if (total == 0) return 0.0;
    double busy = total > idle ? (double)(total - idle) : 0.0;
    return Math.Round(Math.Max(0.0, Math.Min(100.0, (busy * 100.0) / (double)total)), 1);
  }

  private static bool TryReadAudioState(out int volumePercent, out bool muted) {
    volumePercent = 0;
    muted = false;
    IMMDeviceEnumerator en = null;
    IMMDevice dev = null;
    object volObj = null;
    try {
      en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) return false;
      Guid iid = typeof(IAudioEndpointVolume).GUID;
      if (dev.Activate(ref iid, 23, IntPtr.Zero, out volObj) != 0 || volObj == null) return false;
      var vol = (IAudioEndpointVolume)volObj;
      float scalar;
      if (vol.GetMasterVolumeLevelScalar(out scalar) != 0) return false;
      if (vol.GetMute(out muted) != 0) return false;
      volumePercent = (int)Math.Round(Math.Max(0.0f, Math.Min(1.0f, scalar)) * 100.0f);
      return true;
    } catch {
      return false;
    } finally {
      if (volObj != null) Marshal.ReleaseComObject(volObj);
      if (dev != null) Marshal.ReleaseComObject(dev);
      if (en != null) Marshal.ReleaseComObject(en);
    }
  }

  private static object Stopped() {
    return new { ok = false, verified = false, delivery = "not_delivered", code = "owner_takeover", message = "The change was stopped before it was sent." };
  }
  private static object AudioFailed(bool attempted) {
    return attempted
      ? new { ok = false, verified = false, delivery = "delivered_unverified", code = "audio_unconfirmed", message = "Windows did not confirm the audio change." }
      : new { ok = false, verified = false, delivery = "not_delivered", code = "audio_unavailable", message = "No default audio output device is available." };
  }

  public static object SetSystemVolume(int level, string permit) {
    bool attempted = false;
    int target = Math.Max(0, Math.Min(100, level));
    IMMDeviceEnumerator en = null;
    IMMDevice dev = null;
    object volObj = null;
    try {
      en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "audio_unavailable", message = "No default audio output device is available." };
      }
      Guid iid = typeof(IAudioEndpointVolume).GUID;
      if (dev.Activate(ref iid, 23, IntPtr.Zero, out volObj) != 0 || volObj == null) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "audio_unavailable", message = "Audio endpoint volume interface is unavailable." };
      }
      var vol = (IAudioEndpointVolume)volObj;
      Guid ctx = Guid.Empty;
      if (InputStopped(permit)) return Stopped();
      attempted = true;
      int hr = vol.SetMasterVolumeLevelScalar(target / 100.0f, ref ctx);
      if (hr != 0) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "set_volume_failed", message = "Could not change system volume." };
      }
      float actualScalar;
      bool actualMuted = false;
      bool readOk = vol.GetMasterVolumeLevelScalar(out actualScalar) == 0;
      vol.GetMute(out actualMuted);
      int actualPercent = readOk ? (int)Math.Round(Math.Max(0.0f, Math.Min(1.0f, actualScalar)) * 100.0f) : target;
      bool verified = readOk && Math.Abs(actualPercent - target) <= 2;
      return new {
        ok = true,
        verified = verified,
        delivery = verified ? "delivered_verified" : "delivered_unverified",
        code = (string)null,
        message = (string)null,
        system = new { volumePercent = actualPercent, muted = actualMuted }
      };
    } catch {
      return AudioFailed(attempted);
    } finally {
      if (volObj != null) Marshal.ReleaseComObject(volObj);
      if (dev != null) Marshal.ReleaseComObject(dev);
      if (en != null) Marshal.ReleaseComObject(en);
    }
  }

  public static object SetSystemMute(bool muted, string permit) {
    bool attempted = false;
    IMMDeviceEnumerator en = null;
    IMMDevice dev = null;
    object volObj = null;
    try {
      en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
      if (en.GetDefaultAudioEndpoint(0, 1, out dev) != 0 || dev == null) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "audio_unavailable", message = "No default audio output device is available." };
      }
      Guid iid = typeof(IAudioEndpointVolume).GUID;
      if (dev.Activate(ref iid, 23, IntPtr.Zero, out volObj) != 0 || volObj == null) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "audio_unavailable", message = "Audio endpoint volume interface is unavailable." };
      }
      var vol = (IAudioEndpointVolume)volObj;
      Guid ctx = Guid.Empty;
      if (InputStopped(permit)) return Stopped();
      attempted = true;
      int hr = vol.SetMute(muted, ref ctx);
      if (hr != 0) {
        return new { ok = false, verified = false, delivery = "not_delivered", code = "set_mute_failed", message = "Could not change system mute state." };
      }
      bool actualMuted;
      bool readOk = vol.GetMute(out actualMuted) == 0;
      float actualScalar;
      int? actualPercent = null;
      if (vol.GetMasterVolumeLevelScalar(out actualScalar) == 0) {
        actualPercent = (int)Math.Round(Math.Max(0.0f, Math.Min(1.0f, actualScalar)) * 100.0f);
      }
      bool verified = readOk && actualMuted == muted;
      return new {
        ok = true,
        verified = verified,
        delivery = verified ? "delivered_verified" : "delivered_unverified",
        code = (string)null,
        message = (string)null,
        system = new { volumePercent = actualPercent, muted = readOk ? actualMuted : muted }
      };
    } catch {
      return AudioFailed(attempted);
    } finally {
      if (volObj != null) Marshal.ReleaseComObject(volObj);
      if (dev != null) Marshal.ReleaseComObject(dev);
      if (en != null) Marshal.ReleaseComObject(en);
    }
  }

  public static object GetSystemStatus() {
    int? volumePercent = null;
    bool? muted = null;
    int vol; bool m;
    if (TryReadAudioState(out vol, out m)) {
      volumePercent = vol;
      muted = m;
    }

    int? batteryPercent = null;
    bool? charging = null;
    SYSTEM_POWER_STATUS ps;
    if (GetSystemPowerStatus(out ps) && ps.BatteryFlag != 128 && ps.BatteryFlag != 255) {
      if (ps.BatteryLifePercent <= 100) batteryPercent = (int)ps.BatteryLifePercent;
      if (ps.ACLineStatus == 0 || ps.ACLineStatus == 1) {
        charging = ps.ACLineStatus == 1 || (ps.BatteryFlag & 8) != 0;
      }
    }

    double? cpuLoadPercent = SampleCpuLoadPercent();

    double? memoryUsedPercent = null;
    long? memoryTotalBytes = null;
    long? memoryAvailableBytes = null;
    var mem = new MEMORYSTATUSEX();
    mem.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
    if (GlobalMemoryStatusEx(ref mem) && mem.ullTotalPhys > 0) {
      memoryTotalBytes = (long)mem.ullTotalPhys;
      memoryAvailableBytes = (long)mem.ullAvailPhys;
      double used = mem.ullTotalPhys >= mem.ullAvailPhys
        ? ((double)(mem.ullTotalPhys - mem.ullAvailPhys) * 100.0) / (double)mem.ullTotalPhys
        : (double)mem.dwMemoryLoad;
      memoryUsedPercent = Math.Round(Math.Max(0.0, Math.Min(100.0, used)), 1);
    }

    int monitorsCount = GetMonitors().Count;

    return new {
      volumePercent = volumePercent,
      muted = muted,
      batteryPercent = batteryPercent,
      charging = charging,
      cpuLoadPercent = cpuLoadPercent,
      memoryUsedPercent = memoryUsedPercent,
      memoryTotalBytes = memoryTotalBytes,
      memoryAvailableBytes = memoryAvailableBytes,
      monitorsCount = monitorsCount
    };
  }

  public static object OpenTarget(string target) {
    IntPtr res = ShellExecuteW(IntPtr.Zero, "open", target, null, null, 1);
    long code = res.ToInt64();
    bool ok = code > 32;
    // 28 to 30: the app was reached but its answer timed out, failed or was busy.
    if (code >= 28 && code <= 30) return new { ok = false, verified = false, delivery = "delivered_unverified", code = "open_unconfirmed", message = "Windows did not confirm that the target opened." };
    return new {
      ok = ok,
      verified = ok,
      delivery = ok ? "delivered_verified" : "not_delivered",
      code = ok ? null : "open_failed",
      message = ok ? null : ("ShellExecuteW failed with code " + code.ToString(CultureInfo.InvariantCulture) + ".")
    };
  }
#if DOCUMENT_WRITE
${WINDOWS_DOCUMENT_WRITE}
#endif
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
# Only document writing needs UI Automation: without it every other action still compiles.
$script:documentWrite = $false
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
  $wpf = Join-Path ([Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()) 'WPF'
  Add-Type -ReferencedAssemblies System.Drawing, "$wpf\WindowsBase.dll", "$wpf\UIAutomationClient.dll", "$wpf\UIAutomationTypes.dll" -TypeDefinition ('#define DOCUMENT_WRITE' + [Environment]::NewLine + $src)
  $script:documentWrite = $true
} catch {
  Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $src
}
[BycodaByPilot]::InitDpi()
$script:winRtReady = $false
$script:asTaskGeneric = $null
function Ensure-WinRt {
  if ($null -ne $script:asTaskGeneric) { return }
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asyncOpName = 'IAsyncOperation' + [char]96 + '1'
  $script:asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq $asyncOpName
  })[0]
}
function Ensure-WinRtOcr {
  if ($script:winRtReady) { return }
  Ensure-WinRt
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.DataWriter, Windows.Foundation, ContentType=WindowsRuntime]
  $script:winRtReady = $true
}
function Await-WinRt($WinRtTask, $ResultType) {
  $asTask = $script:asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}
function Clamp-Unit([double]$v) {
  if ([double]::IsNaN($v) -or [double]::IsInfinity($v)) { return 0.0 }
  if ($v -lt 0.0) { return 0.0 }
  if ($v -gt 1.0) { return 1.0 }
  return [Math]::Round($v, 6)
}
${WINDOWS_RADIO_SCRIPT}
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $op = [string]$req.op
    if ($req.inputPermit -and -not [System.IO.Directory]::Exists([string]$req.inputPermit)) {
      $res = @{ ok = $false; verified = $false; delivery = 'not_delivered'; code = 'owner_takeover'; message = 'Desktop input was interrupted.' }
    } elseif ($op -eq 'listWindows') {
      $appFilter = if ($null -ne $req.app) { [string]$req.app } else { '' }
      $wins = [BycodaByPilot]::ListWindows($appFilter)
      $res = @{ ok = $true; windows = @($wins) }
    } elseif ($op -eq 'windowAction') {
      $inp = $req.input
      $pidVal = if ($null -ne $inp.pid) { [long]$inp.pid } else { [long]0 }
      $appVal = if ($null -ne $inp.app) { [string]$inp.app } else { '' }
      $posVal = if ($null -ne $inp.position) { [string]$inp.position } else { '' }
      $monVal = if ($null -ne $inp.monitor) { [int]$inp.monitor } else { -1 }
      $xVal = if ($null -ne $inp.x) { [int]$inp.x } else { 0 }
      $yVal = if ($null -ne $inp.y) { [int]$inp.y } else { 0 }
      $wVal = if ($null -ne $inp.width) { [int]$inp.width } else { 0 }
      $hVal = if ($null -ne $inp.height) { [int]$inp.height } else { 0 }
      $res = [BycodaByPilot]::WindowAction([string]$inp.windowId, $pidVal, $appVal, [string]$inp.action, $posVal, $monVal, $xVal, $yVal, $wVal, $hVal)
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
      $modVal = if ($null -ne $inp.modifiers) { [string[]]@($inp.modifiers) } else { [string[]]@() }
      $holdVal = if ($null -ne $inp.holdMs) { [int]$inp.holdMs } else { 0 }
      $routeX = [double[]]@(@($inp.route) | Where-Object { $null -ne $_ } | ForEach-Object { [double]$_.x })
      $routeY = [double[]]@(@($inp.route) | Where-Object { $null -ne $_ } | ForEach-Object { [double]$_.y })
      if ($inp.action -eq 'write' -and -not $script:documentWrite) {
        $res = @{ ok = $false; verified = $false; delivery = 'not_delivered'; code = 'document_write_unavailable'; message = 'Windows UI Automation is unavailable, so the document could not be checked.' }
      } elseif ($inp.action -eq 'write') {
        $body = $inp.visualBody
        $res = [BycodaByPilot]::WriteDocument($widVal, $pidVal, $appVal, [string]$inp.expectedTitle, [string]$inp.writeMode, $txtVal, [string]$req.inputPermit, [double]$body.x, [double]$body.y, [bool]$inp.focusedOnly)
      } else {
        $res = [BycodaByPilot]::PointerAction([string]$inp.target, $widVal, $pidVal, $appVal, $monVal, [string]$inp.action, $hasCoords, $nx, $ny, $hasTo, $tx, $ty, $dirVal, $amtVal, $txtVal, $keysVal, [string]$req.inputPermit, ($null -ne $inp.expectedTitle), [string]$inp.expectedTitle, $modVal, $holdVal, [string]$inp.button, $routeX, $routeY)
      }
    } elseif ($op -eq 'openTarget') {
      # Without a handler Windows offers its store and still reports success.
      $scheme = if ([string]$req.target -match '^([A-Za-z][A-Za-z0-9+.-]+):') { $Matches[1] } else { '' }
      $handler = if ($scheme) { [Microsoft.Win32.Registry]::ClassesRoot.OpenSubKey($scheme) } else { $null }
      if ($scheme -and $null -eq $handler) {
        $res = @{ ok = $false; verified = $false; delivery = 'not_delivered'; code = 'app_link_unhandled'; message = "No installed app opens $scheme links." }
      } else {
        $res = [BycodaByPilot]::OpenTarget([string]$req.target)
      }
      if ($null -ne $handler) { $handler.Close() }
    } elseif ($op -eq 'listMonitors') {
      $mons = [BycodaByPilot]::ListMonitors()
      $res = @{ ok = $true; monitors = @($mons) }
      try { $res.virtualDesktopId = [BycodaByPilot]::ForegroundVirtualDesktopId() } catch { }
    } elseif ($op -eq 'findFiles') {
      $inp = $req.input
      $qVal = [string]$inp.query
      $fVal = if ($null -ne $inp.folder) { [string]$inp.folder } else { '' }
      $limVal = if ($null -ne $inp.limit) { [int]$inp.limit } else { 30 }
      $combined = New-Object 'System.Collections.Generic.List[object]'
      $seenFilePaths = @{}
      $indexed = $false
      if ([string]::IsNullOrWhiteSpace($fVal)) {
        $conn = $null
        $rs = $null
        try {
          $escaped = $qVal.Replace("'", "''").Replace('[', '[[]').Replace('%', '[%]').Replace('_', '[_]')
          $conn = New-Object -ComObject ADODB.Connection
          $conn.ConnectionTimeout = 2
          $conn.CommandTimeout = 2
          $conn.Open("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
          $sql = "SELECT TOP $limVal System.ItemPathDisplay, System.FileName, System.Size, System.DateModified, System.ItemType FROM SystemIndex WHERE System.FileName LIKE '%$escaped%' ORDER BY System.DateModified DESC"
          $rs = $conn.Execute($sql)
          $indexed = $true
          while (-not $rs.EOF -and $combined.Count -lt $limVal) {
            try {
              $itemPath = [string]$rs.Fields.Item('System.ItemPathDisplay').Value
              if (-not [string]::IsNullOrWhiteSpace($itemPath) -and (-not $seenFilePaths.ContainsKey($itemPath))) {
                $seenFilePaths[$itemPath] = $true
                $isDir = [System.IO.Directory]::Exists($itemPath)
                $isFile = (-not $isDir) -and [System.IO.File]::Exists($itemPath)
                if ($isDir -or $isFile) {
                  $itemName = [string]$rs.Fields.Item('System.FileName').Value
                  if ([string]::IsNullOrWhiteSpace($itemName)) { $itemName = [System.IO.Path]::GetFileName($itemPath) }
                  $entryObj = @{
                    name = $itemName
                    path = $itemPath
                    kind = if ($isDir) { 'directory' } else { 'file' }
                  }
                  if ($isFile) {
                    try {
                      $fi = New-Object System.IO.FileInfo($itemPath)
                      $entryObj.sizeBytes = [long]$fi.Length
                      $entryObj.modifiedAt = $fi.LastWriteTimeUtc.ToString('o')
                    } catch {}
                  } else {
                    try {
                      $di = New-Object System.IO.DirectoryInfo($itemPath)
                      $entryObj.modifiedAt = $di.LastWriteTimeUtc.ToString('o')
                    } catch {}
                  }
                  [void]$combined.Add($entryObj)
                }
              }
            } catch {}
            $rs.MoveNext()
          }
        } catch {} finally {
          if ($null -ne $rs) { try { $rs.Close() } catch {} }
          if ($null -ne $conn) { try { $conn.Close() } catch {} }
        }
      }
      $res = @{ ok = $true; files = @($combined.ToArray()); indexed = $indexed; roots = @([BycodaByPilot]::FileSearchRoots()) }
    } elseif ($op -eq 'listApps') {
      $inp = $req.input
      $qVal = if ($null -ne $inp.query) { ([string]$inp.query).Trim().ToLowerInvariant() } else { '' }
      $limVal = if ($null -ne $inp.limit) { [int]$inp.limit } else { 50 }
      $byName = New-Object 'System.Collections.Generic.Dictionary[string, object]'
      $addApp = {
        param([string]$name, [string]$exe, [string]$path, [string[]]$aliases)
        if ([string]::IsNullOrWhiteSpace($name)) { return }
        $cleanName = $name.Trim()
        $key = $cleanName.ToLowerInvariant()
        $cleanExe = if ([string]::IsNullOrWhiteSpace($exe)) { $null } else { $exe.Trim() }
        $cleanPath = if ([string]::IsNullOrWhiteSpace($path)) { $null } else { $path.Trim() }
        if ($byName.ContainsKey($key)) {
          $cur = $byName[$key]
          $curHasExe = ($null -ne $cur.executable) -and $cur.executable.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)
          $newHasExe = ($null -ne $cleanExe) -and $cleanExe.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)
          if ((-not $curHasExe -and $newHasExe) -or (($null -eq $cur.path) -and ($null -ne $cleanPath))) {
            $byName[$key] = @{ name = $cleanName; executable = if ($null -ne $cleanExe) { $cleanExe } else { $cur.executable }; path = if ($null -ne $cleanPath) { $cleanPath } else { $cur.path }; aliases = @($cur.aliases) + @($aliases) }
          }
        } else {
          $byName[$key] = @{ name = $cleanName; executable = $cleanExe; path = $cleanPath; aliases = @($aliases) }
        }
      }
      foreach ($regPath in @('HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\*', 'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\*')) {
        try {
          foreach ($item in @(Get-ItemProperty -Path $regPath -ErrorAction SilentlyContinue)) {
            $exeName = [string]$item.PSChildName
            if ([string]::IsNullOrWhiteSpace($exeName)) { continue }
            $rawPath = [string]$item.'(default)'
            $p = if ([string]::IsNullOrWhiteSpace($rawPath)) { $null } else { [Environment]::ExpandEnvironmentVariables($rawPath.Trim().Trim('"')) }
            $appName = [System.IO.Path]::GetFileNameWithoutExtension($exeName)
            & $addApp $appName $exeName $p
          }
        } catch {}
      }
      # A Store app runs under the executable in its manifest, not under its Start menu name.
      $packages = @{}
      try { foreach ($pkg in @(Get-AppxPackage -ErrorAction SilentlyContinue)) { $packages[[string]$pkg.PackageFamilyName] = $pkg } } catch {}
      try {
        foreach ($sa in @(Get-StartApps -ErrorAction SilentlyContinue)) {
          $appName = [string]$sa.Name
          $appId = [string]$sa.AppID
          $exeName = $null
          $p = $null
          $aliases = @()
          $bang = $appId.IndexOf('!')
          $pkg = if ($bang -gt 0) { $packages[$appId.Substring(0, $bang)] } else { $null }
          if ($null -ne $pkg) {
            try {
              [xml]$manifest = [System.IO.File]::ReadAllText((Join-Path $pkg.InstallLocation 'AppxManifest.xml'))
              foreach ($app in @($manifest.Package.Applications.Application)) {
                if ([string]$app.Id -eq $appId.Substring($bang + 1) -and $app.Executable) { $exeName = [System.IO.Path]::GetFileName([string]$app.Executable) }
              }
              $short = ([string]$pkg.Name).Split('.')[-1]
              $aliases = @($short, ($short -replace '^Windows(?=.)', ''))
            } catch {}
          }
          if (-not [string]::IsNullOrWhiteSpace($appId) -and $appId.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)) {
            try { $exeName = [System.IO.Path]::GetFileName($appId) } catch {}
            if ($appId -match '^[a-zA-Z]:[\\/]' -or $appId.StartsWith('\\')) { $p = $appId }
          }
          & $addApp $appName $exeName $p $aliases
        }
      } catch {}
      $shell = $null
      try { $shell = New-Object -ComObject WScript.Shell } catch {}
      foreach ($base in @([Environment]::GetFolderPath('CommonStartMenu'), [Environment]::GetFolderPath('StartMenu'))) {
        try {
          if ([string]::IsNullOrWhiteSpace($base)) { continue }
          $prog = Join-Path $base 'Programs'
          if (Test-Path -LiteralPath $prog) {
            foreach ($lnk in @(Get-ChildItem -LiteralPath $prog -Filter '*.lnk' -Recurse -File -ErrorAction SilentlyContinue)) {
              $appName = [System.IO.Path]::GetFileNameWithoutExtension($lnk.Name)
              # Other arguments open something inside a host app, such as a web app in Chrome.
              $exeName = $null
              try {
                $target = $shell.CreateShortcut($lnk.FullName)
                $arguments = ([string]$target.Arguments).Trim()
                if ($arguments -match '--processStart\s+"?([^"\s]+\.exe)') { $exeName = $Matches[1] }
                elseif ((-not $arguments -or $arguments -match '^--source-shortcut-location=\S+$') -and ([string]$target.TargetPath).EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)) { $exeName = [System.IO.Path]::GetFileName([string]$target.TargetPath) }
              } catch {}
              & $addApp $appName $exeName $lnk.FullName
            }
          }
        } catch {}
      }
      $exact = New-Object 'System.Collections.Generic.List[object]'
      $prefix = New-Object 'System.Collections.Generic.List[object]'
      $other = New-Object 'System.Collections.Generic.List[object]'
      foreach ($entry in $byName.Values) {
        $nLow = ([string]$entry.name).ToLowerInvariant()
        $eLow = if ($null -ne $entry.executable) { ([string]$entry.executable).ToLowerInvariant() } else { '' }
        $pLow = if ($null -ne $entry.path) { ([string]$entry.path).ToLowerInvariant() } else { '' }
        if ($qVal.Length -eq 0) {
          $other.Add($entry)
        } elseif ($nLow -eq $qVal) {
          $exact.Add($entry)
        } elseif ($nLow.StartsWith($qVal)) {
          $prefix.Add($entry)
        } elseif ($nLow.Contains($qVal) -or $eLow.Contains($qVal) -or $pLow.Contains($qVal)) {
          $other.Add($entry)
        }
      }
      $cmp = [Comparison[object]]{ param($a, $b) [string]::Compare([string]$a.name, [string]$b.name, [StringComparison]::OrdinalIgnoreCase) }
      $exact.Sort($cmp); $prefix.Sort($cmp); $other.Sort($cmp)
      $merged = New-Object 'System.Collections.Generic.List[object]'
      foreach ($bucket in @($exact, $prefix, $other)) {
        foreach ($item in $bucket) {
          if ($merged.Count -ge $limVal) { break }
          $merged.Add($item)
        }
        if ($merged.Count -ge $limVal) { break }
      }
      $res = @{ ok = $true; apps = @($merged.ToArray()) }
    } elseif ($op -in @('ocrScreen', 'captureScreen', 'ocrImage')) {
      $inp = $req.input
      $scopeVal = if ($op -eq 'ocrImage' -or $inp.windowId) { 'window' } else { 'screen' }
      if ($op -eq 'ocrImage') {
        $cap = @{ ok = $true; data = $inp.data; width = $inp.width; height = $inp.height }
      } else {
        $monVal = if ($null -ne $inp.monitor) { [int]$inp.monitor } else { -1 }
        $maxDim = if ($op -eq 'captureScreen') { [int]$inp.maxDimension } else { 1920 }
        $inventory = [BycodaByPilot]::ListWindows('', $true)
        $cap = [BycodaByPilot]::CaptureScreen($monVal, [string]$inp.windowId, [long]$inp.pid, [string]$inp.app, $maxDim)
        $inventory += [BycodaByPilot]::ListWindows('', $true)
      }
      if (-not $cap.ok) {
        $res = $cap
      } else {
        try {
          Ensure-WinRtOcr
          $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
          if ($null -eq $engine) {
            $firstLang = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | Select-Object -First 1
            if ($null -ne $firstLang) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($firstLang) }
          }
          if ($null -eq $engine) {
            $res = @{ ok = $false; code = 'ocr_unavailable'; message = 'Windows OCR is unavailable on this machine.' }
          } else {
            $pngBytes = [System.Convert]::FromBase64String([string]$cap.data)
            $ras = $null; $writer = $null; $softBmp = $null
            try {
              $ras = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
              $writer = New-Object Windows.Storage.Streams.DataWriter($ras)
              $writer.WriteBytes($pngBytes)
              $null = Await-WinRt ($writer.StoreAsync()) ([uint32])
              $null = $writer.DetachStream()
              $writer.Dispose(); $writer = $null
              $ras.Seek(0)
              $decoder = Await-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
              if ($decoder.PixelWidth -ne $cap.width -or $decoder.PixelHeight -ne $cap.height) { throw 'Unexpected image dimensions' }
              $softBmp = Await-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
              $ocr = Await-WinRt ($engine.RecognizeAsync($softBmp)) ([Windows.Media.Ocr.OcrResult])
            } finally {
              if ($null -ne $writer) { $writer.Dispose() }
              if ($null -ne $softBmp) { $softBmp.Dispose() }
              if ($null -ne $ras) { $ras.Dispose() }
            }
            $iw = [double]([Math]::Max(1, [int]$cap.width))
            $ih = [double]([Math]::Max(1, [int]$cap.height))
            $boxes = New-Object 'System.Collections.Generic.List[object]'
            foreach ($ln in @($ocr.Lines)) {
              if ($boxes.Count -ge 8000) { throw 'Incomplete OCR' }
              $words = @($ln.Words)
              if ($words.Count -eq 0) { throw 'Incomplete OCR' }
              $minX = [double]::MaxValue; $minY = [double]::MaxValue
              $maxX = 0.0; $maxY = 0.0
              foreach ($wd in $words) {
                $r = $wd.BoundingRect
                if ($r.X -lt $minX) { $minX = [double]$r.X }
                if ($r.Y -lt $minY) { $minY = [double]$r.Y }
                $rx = [double]$r.X + [double]$r.Width
                $ry = [double]$r.Y + [double]$r.Height
                if ($rx -gt $maxX) { $maxX = $rx }
                if ($ry -gt $maxY) { $maxY = $ry }
              }
              $lw = [Math]::Max(0.0, $maxX - $minX)
              $lh = [Math]::Max(0.0, $maxY - $minY)
              $boxes.Add(@{
                text = [string]$ln.Text
                x = Clamp-Unit (($minX + ($lw / 2.0)) / $iw)
                y = Clamp-Unit (($minY + ($lh / 2.0)) / $ih)
                width = Clamp-Unit ($lw / $iw)
                height = Clamp-Unit ($lh / $ih)
              })
              if ($words.Count -gt 1) {
                foreach ($wd in $words) {
                  if ($boxes.Count -ge 8000) { throw 'Incomplete OCR' }
                  $r = $wd.BoundingRect
                  $boxes.Add(@{
                    word = $true
                    text = [string]$wd.Text
                    x = Clamp-Unit (([double]$r.X + ([double]$r.Width / 2.0)) / $iw)
                    y = Clamp-Unit (([double]$r.Y + ([double]$r.Height / 2.0)) / $ih)
                    width = Clamp-Unit ([double]$r.Width / $iw)
                    height = Clamp-Unit ([double]$r.Height / $ih)
                  })
                }
              }
            }
            $res = @{
              ok = $true
              engine = 'native'
              scope = $scopeVal
              width = [int]$cap.width
              height = [int]$cap.height
              matches = @($boxes.ToArray())
            }
            if ($op -ne 'ocrImage') {
              $res.windows = @($inventory)
              $res.bounds = $cap.bounds
              $res.monitor = $cap.monitor
              if ($op -eq 'captureScreen') { $res.data = $cap.data }
            }
          }
        } catch {
          $res = @{ ok = $false; code = 'ocr_unavailable'; message = 'Windows OCR is unavailable on this machine.' }
        }
      }
    } elseif ($op -eq 'prepareSystem') {
      # The slow part of a change. The Host checks its approval again before it sends the change.
      $script:readyRadios = $null; $script:readyBrightness = $null
      $act = [string]$req.input.action
      if ($act -eq 'set-wifi') { $script:readyRadios = @{ kind = 'WiFi'; items = @(Get-Radios 'WiFi') } }
      elseif ($act -eq 'set-bluetooth') { $script:readyRadios = @{ kind = 'Bluetooth'; items = @(Get-Radios 'Bluetooth') } }
      elseif ($act -eq 'set-brightness') {
        try { $script:readyBrightness = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1 } catch { }
      }
      $res = @{ ok = $true }
    } elseif ($op -eq 'systemAction') {
      $inp = $req.input
      $act = [string]$inp.action
      if ($act -eq 'status') {
        $st = [BycodaByPilot]::GetSystemStatus()
        $brightness = $null
        try {
          $b = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1
          if ($null -ne $b -and $null -ne $b.CurrentBrightness) { $brightness = [int]$b.CurrentBrightness }
        } catch { $brightness = $null }
        $sys = @{
          volumePercent = $st.volumePercent
          muted = $st.muted
          brightnessPercent = $brightness
          wifiEnabled = Read-Radio 'WiFi'
          bluetoothEnabled = Read-Radio 'Bluetooth'
          batteryPercent = $st.batteryPercent
          charging = $st.charging
          cpuLoadPercent = $st.cpuLoadPercent
          memoryUsedPercent = $st.memoryUsedPercent
          memoryTotalBytes = $st.memoryTotalBytes
          memoryAvailableBytes = $st.memoryAvailableBytes
          monitorsCount = $st.monitorsCount
        }
        $res = @{ ok = $true; verified = $true; delivery = 'delivered_verified'; system = $sys }
      } elseif ($act -eq 'set-volume') {
        $res = [BycodaByPilot]::SetSystemVolume([int]$inp.level, [string]$req.inputPermit)
      } elseif ($act -eq 'set-mute') {
        $res = [BycodaByPilot]::SetSystemMute([bool]$inp.muted, [string]$req.inputPermit)
      } elseif ($act -eq 'set-brightness') {
        $attempted = $false
        try {
          $bm = $script:readyBrightness
          $script:readyBrightness = $null
          if ($null -eq $bm) { $bm = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1 }
          if ($null -eq $bm) {
            $res = @{ ok = $false; verified = $false; delivery = 'not_delivered'; code = 'brightness_unsupported'; message = 'Display brightness control is not supported on this monitor.' }
          } elseif (Test-Stopped) {
            $res = $script:stopped
          } else {
            $lvl = [byte]$inp.level
            $attempted = $true
            $null = Invoke-CimMethod -InputObject $bm -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = $lvl } -ErrorAction Stop
            $actual = $null
            try {
              $b2 = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction Stop | Select-Object -First 1
              if ($null -ne $b2 -and $null -ne $b2.CurrentBrightness) { $actual = [int]$b2.CurrentBrightness }
            } catch {}
            $verified = ($null -ne $actual) -and ([Math]::Abs($actual - [int]$lvl) -le 2)
            $res = @{
              ok = $true
              verified = $verified
              delivery = if ($verified) { 'delivered_verified' } else { 'delivered_unverified' }
              system = @{ brightnessPercent = if ($null -ne $actual) { $actual } else { [int]$lvl } }
            }
          }
        } catch {
          $res = if ($attempted) {
            @{ ok = $false; verified = $false; delivery = 'delivered_unverified'; code = 'brightness_unconfirmed'; message = 'Windows did not confirm the brightness change.' }
          } else {
            @{ ok = $false; verified = $false; delivery = 'not_delivered'; code = 'brightness_unsupported'; message = 'Display brightness control is not supported on this monitor.' }
          }
        }
      } elseif ($act -eq 'set-wifi') {
        $res = Set-Radio 'WiFi' 'wifi' ([bool]$inp.enabled)
      } elseif ($act -eq 'set-bluetooth') {
        $res = Set-Radio 'Bluetooth' 'bluetooth' ([bool]$inp.enabled)
      } else {
        $res = [BycodaPower]::Run($act, [string]$req.inputPermit)
      }
    } else {
      $res = @{ ok = $false; verified = $false; code = 'unknown_op'; message = "Unknown operation: $op" }
    }
    $json = $res | ConvertTo-Json -Depth 6 -Compress
  } catch {
    if ($op -in @('ocrScreen', 'captureScreen', 'ocrImage')) {
      $json = '{"ok":false,"code":"privacy_failed"}'
    } else {
      $msg = if ($_.Exception -and $_.Exception.Message) { $_.Exception.Message } else { [string]$_ }
      $json = (@{ ok = $false; verified = $false; code = 'worker_error'; message = $msg } | ConvertTo-Json -Depth 3 -Compress)
    }
  }
  [Console]::Out.WriteLine($json)
  [Console]::Out.Flush()
}
`;

// Inline CommonJS runs in both the bundled Host and source tests, keeping Windows CreateProcessW off the main loop.
const BYPILOT_WORKER_THREAD_SOURCE = `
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
  transientFor: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined),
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

const coerceArray = <T extends z.ZodTypeAny>(itemSchema: T, max: number) =>
  z.preprocess(
    (value) => (value == null ? [] : Array.isArray(value) ? value : [value]),
    z.array(itemSchema).max(max),
  );

const OcrBoxSchema = z.object({
  text: z.string(),
  word: z.boolean().optional(),
  x: z.number().transform(clampUnit),
  y: z.number().transform(clampUnit),
  width: z.number().transform(clampUnit),
  height: z.number().transform(clampUnit),
});

const OcrResponseSchema = z.object({
  ok: z.boolean(),
  engine: z.literal("native").optional(),
  scope: z.enum(["window", "screen"]).optional(),
  width: z.number().int().nonnegative().optional(),
  height: z.number().int().nonnegative().optional(),
  data: z.string().min(1).optional(),
  bounds: BoundsSchema.optional(),
  monitor: z.number().int().nonnegative().optional(),
  windows: visibleWindows.optional(),
  matches: z.array(OcrBoxSchema).max(8000).optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const AppEntrySchema = z.object({
  name: z.string().min(1),
  executable: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  aliases: coerceArray(z.string().nullable(), 20).nullable().optional(),
});

const ListAppsResponseSchema = z.object({
  ok: z.boolean(),
  apps: coerceArray(AppEntrySchema, 2000).optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const APPS_CACHE_TTL_MS = 60_000;
const APPS_CACHE_FETCH_LIMIT = 2000;

const FileEntrySchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  kind: z.enum(["file", "directory"]),
  sizeBytes: z.number().int().nonnegative().nullable().optional(),
  modifiedAt: z.string().nullable().optional(),
});

const FindFilesResponseSchema = z.object({
  ok: z.boolean(),
  files: coerceArray(FileEntrySchema, 100).optional(),
  indexed: z.boolean().optional(),
  roots: z.array(z.string().min(1)).max(64).optional(),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const MonitorSchema = z.object({
  index: z.number().int().nonnegative(),
  name: z.string().nullable().optional(),
  primary: z.boolean(),
  scaleFactor: z.number().positive().nullable().optional(),
  bounds: BoundsSchema,
  workArea: BoundsSchema,
});

const ListMonitorsResponseSchema = z.object({
  ok: z.boolean(),
  monitors: coerceArray(MonitorSchema, 16).optional(),
  virtualDesktopId: z
    .guid()
    .toLowerCase()
    .refine((id) => !/^([0-]+|[f-]+)$/.test(id))
    .optional()
    .catch(undefined),
  code: z.string().nullable().optional(),
  message: z.string().nullable().optional(),
});

const SystemStatusSchema = z.object({
  volumePercent: z.number().int().min(0).max(100).nullable().optional(),
  muted: z.boolean().nullable().optional(),
  brightnessPercent: z.number().int().min(0).max(100).nullable().optional(),
  wifiEnabled: z.boolean().nullable().optional(),
  bluetoothEnabled: z.boolean().nullable().optional(),
  batteryPercent: z.number().int().min(0).max(100).nullable().optional(),
  charging: z.boolean().nullable().optional(),
  cpuLoadPercent: z.number().min(0).max(100).nullable().optional(),
  memoryUsedPercent: z.number().min(0).max(100).nullable().optional(),
  memoryTotalBytes: z.number().int().nonnegative().nullable().optional(),
  memoryAvailableBytes: z.number().int().nonnegative().nullable().optional(),
  monitorsCount: z.number().int().nonnegative().nullable().optional(),
});

const SystemActionResponseSchema = ActionResultSchema.extend({
  system: SystemStatusSchema.nullable().optional(),
});

const MAX_LINE_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const BOOTSTRAP_CSHARP_B64 = Buffer.from(
  WINDOWS_BYPILOT_CSHARP + WINDOWS_POWER_CSHARP,
  "utf8",
).toString("base64");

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

function normalizeSystemStatus(raw: z.infer<typeof SystemStatusSchema>): ByPilotSystemStatus {
  const status: ByPilotSystemStatus = {};
  if (typeof raw.volumePercent === "number") status.volumePercent = raw.volumePercent;
  if (typeof raw.muted === "boolean") status.muted = raw.muted;
  if (typeof raw.brightnessPercent === "number") status.brightnessPercent = raw.brightnessPercent;
  if (typeof raw.wifiEnabled === "boolean") status.wifiEnabled = raw.wifiEnabled;
  if (typeof raw.bluetoothEnabled === "boolean") status.bluetoothEnabled = raw.bluetoothEnabled;
  if (typeof raw.batteryPercent === "number") status.batteryPercent = raw.batteryPercent;
  if (typeof raw.charging === "boolean") status.charging = raw.charging;
  if (typeof raw.cpuLoadPercent === "number") status.cpuLoadPercent = raw.cpuLoadPercent;
  if (typeof raw.memoryUsedPercent === "number") status.memoryUsedPercent = raw.memoryUsedPercent;
  if (typeof raw.memoryTotalBytes === "number") status.memoryTotalBytes = raw.memoryTotalBytes;
  if (typeof raw.memoryAvailableBytes === "number") {
    status.memoryAvailableBytes = raw.memoryAvailableBytes;
  }
  if (typeof raw.monitorsCount === "number") status.monitorsCount = raw.monitorsCount;
  return status;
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
  private readonly appsCache = new ByPilotAppCache();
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

  async windowAction(
    input: ByPilotWindowActionInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const validated = await beforeDispatch(() => validateWindowActionInput(input));
    const raw = await this.dispatch({ op: "windowAction", input: validated }, authority);
    return normalizeActionResult(raw);
  }

  async captureScreen(input: ByPilotCaptureInput = {}): Promise<ByPilotCaptureResult> {
    const validated = validateCaptureInput(input);
    if (input.windowId) requireObservable(input.app ?? "");
    const raw = await this.dispatch({ op: "captureScreen", input: validated });
    const { data, width, height, bounds, monitor, frame } = this.readFrame(raw, input.windowId);
    if (!data) throw maskingFailed();
    return {
      data: await paintMasks({ data, width, height }, frame),
      width,
      height,
      bounds,
      monitor,
      masked: true,
    };
  }

  async maskWindowImage(image: ImageFrame) {
    const raw = await this.dispatch({ op: "ocrImage", input: image });
    const result = OcrResponseSchema.parse(raw);
    if (
      !result.ok ||
      !result.matches ||
      image.width !== result.width ||
      image.height !== result.height
    )
      throw maskingFailed();
    return paintMasks(image, shieldFrame(result.matches));
  }

  private readFrame(raw: unknown, windowId?: string) {
    const result = OcrResponseSchema.parse(raw);
    const { width, height, bounds, monitor, windows, matches, data } = result;
    if (
      !result.ok ||
      !width ||
      !height ||
      !bounds?.width ||
      !bounds.height ||
      monitor === undefined ||
      !windows ||
      !matches
    ) {
      if (result.code === "ocr_unavailable")
        throw new Error("Windows OCR is unavailable on this machine.");
      throw maskingFailed();
    }
    const privateAreas = privateRegions(windows, bounds, windowId);
    const frame = shieldFrame(matches, privateAreas);
    return { data, width, height, bounds, monitor, frame };
  }

  async pointerAction(
    input: ByPilotPointerInput,
    authority?: ClickAuthority,
  ): Promise<ByPilotActionResult> {
    const validated = await beforeDispatch(() => validatePointerInput(input));
    const raw = await this.dispatch({ op: "pointerAction", input: validated }, authority);
    const result = normalizeActionResult(raw);
    // The administrator helper sends one plain click, never another gesture in its place.
    if (
      authority &&
      this.platform === "win32" &&
      result.code === "target-elevated" &&
      !hasPointerGesture(validated)
    ) {
      return (await requestAdminClick(validated, raw, authority)) ?? result;
    }
    return result;
  }

  async openTarget(
    input: ByPilotOpenInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const validated = await beforeDispatch(() => validateOpenTarget(input.target, this.statPath));
    const raw = await this.dispatch({ op: "openTarget", target: validated.target }, authority);
    const result = normalizeActionResult(raw);
    // The app decides what to do with its link; only the hand-off is known.
    return validated.kind === "app" && result.ok
      ? { ...result, verified: false, delivery: "delivered_unverified" }
      : result;
  }

  async ocrScreen(input: ByPilotOcrInput = {}): Promise<ByPilotOcrResult> {
    const validated = validateOcrInput(input);
    if (validated.scope === "window") requireObservable(input.app ?? "");
    const raw = await this.dispatch({
      op: "ocrScreen",
      input: {
        scope: validated.scope,
        ...(validated.scope === "window" && validated.windowId !== undefined
          ? { windowId: validated.windowId }
          : {}),
        ...(validated.pid !== undefined ? { pid: validated.pid } : {}),
        ...(validated.app !== undefined ? { app: validated.app } : {}),
        ...(validated.monitor !== undefined ? { monitor: validated.monitor } : {}),
      },
    });
    const { width, height, frame } = this.readFrame(
      raw,
      validated.scope === "window" ? validated.windowId : undefined,
    );
    return {
      engine: "native",
      scope: validated.scope,
      width,
      height,
      fullText: frame.fullText,
      matches: filterOcrMatches(frame.matches, validated.query),
    };
  }

  async listApps(input: ByPilotListAppsInput = {}): Promise<ByPilotAppEntry[]> {
    const validated = validateListAppsInput(input);
    return filterAppsList(await this.installedApps(), validated.query, validated.limit);
  }

  /** Every installed app with all its known names. */
  installedApps(): Promise<ByPilotAppEntry[]> {
    return this.appsCache.read(async () => {
      const raw = await this.dispatch({
        op: "listApps",
        input: { limit: APPS_CACHE_FETCH_LIMIT },
      });
      const parsed = ListAppsResponseSchema.parse(raw);
      if (!parsed.ok) {
        throw new Error(
          parsed.message ?? parsed.code ?? "Could not enumerate installed applications.",
        );
      }
      return (parsed.apps ?? []).map((app) => {
        const entry: ByPilotAppEntry = { name: app.name };
        if (app.executable) entry.executable = app.executable;
        if (app.path) entry.path = app.path;
        const aliases = (app.aliases ?? []).filter((alias): alias is string => !!alias);
        if (aliases.length) entry.aliases = aliases;
        return entry;
      });
    });
  }

  async findFiles(input: ByPilotFindFilesInput): Promise<ByPilotFileEntry[]> {
    return (await this.searchFiles(input)).files;
  }

  async searchFiles(
    input: ByPilotFindFilesInput,
    signal?: AbortSignal,
  ): Promise<ByPilotSearchResult> {
    const validated = await validateFindFilesInput(input, this.statPath);
    signal?.throwIfAborted();
    if (!this.executor && this.platform !== "win32")
      throw new Error("ByPilot Windows engine is only supported on Windows.");
    // A scoped walk does not need to start PowerShell or query the entire system index.
    const raw = validated.folder
      ? { ok: true }
      : await this.dispatch({ op: "findFiles", input: validated });
    const parsed = FindFilesResponseSchema.parse(raw);
    if (!parsed.ok) {
      throw new Error(parsed.message ?? parsed.code ?? "File search failed.");
    }
    const indexResults = (parsed.files ?? []).map((file) => {
      const entry: ByPilotFileEntry = {
        name: file.name,
        path: file.path,
        kind: file.kind,
      };
      if (typeof file.sizeBytes === "number") entry.sizeBytes = file.sizeBytes;
      if (file.modifiedAt) entry.modifiedAt = file.modifiedAt;
      return entry;
    });
    return searchByPilotFiles({
      ...validated,
      signal,
      platform: "win32",
      timeoutMs: this.timeoutMs,
      indexed: parsed.indexed ?? false,
      indexResults,
      roots: parsed.roots ?? [],
      statPath: this.statPath,
    });
  }

  async listMonitors(): Promise<ByPilotMonitor[]> {
    return (await this.monitorInventory()).monitors;
  }

  async monitorInventory(): Promise<{ monitors: ByPilotMonitor[]; virtualDesktopId?: string }> {
    const raw = await this.dispatch({ op: "listMonitors" });
    const parsed = ListMonitorsResponseSchema.parse(raw);
    if (!parsed.ok) {
      throw new Error(parsed.message ?? parsed.code ?? "Could not enumerate display monitors.");
    }
    const monitors = (parsed.monitors ?? []).map((mon) => {
      const entry: ByPilotMonitor = {
        index: mon.index,
        primary: mon.primary,
        bounds: mon.bounds,
        workArea: mon.workArea,
      };
      if (mon.name) entry.name = mon.name;
      if (typeof mon.scaleFactor === "number") entry.scaleFactor = mon.scaleFactor;
      return entry;
    });
    return parsed.virtualDesktopId
      ? { monitors, virtualDesktopId: parsed.virtualDesktopId }
      : { monitors };
  }

  async systemAction(
    input: ByPilotSystemInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotSystemResult> {
    const validated = await beforeDispatch(() => validateSystemInput(input));
    if (authority?.authorize && validated.action !== "status") {
      // Starting the worker and finding the device can take seconds. Doing that first leaves
      // nothing slow between the last approval check and the change.
      const ready = ActionResultSchema.parse(
        await beforeDispatch(() =>
          this.enqueue({ op: "prepareSystem", input: validated }, authority),
        ),
      );
      if (!ready.ok)
        return systemFailure(
          ready.code ?? "system_unavailable",
          ready.message ?? "Windows could not prepare the change.",
        );
    }
    const raw = await this.dispatch({ op: "systemAction", input: validated }, authority);
    const parsed = SystemActionResponseSchema.parse(raw);
    const result: ByPilotSystemResult = {
      ok: parsed.ok,
      verified: parsed.verified ?? parsed.ok,
    };
    if (parsed.delivery) result.delivery = parsed.delivery;
    if (parsed.code) result.code = parsed.code;
    if (parsed.message) result.message = parsed.message;
    if (parsed.system) result.system = normalizeSystemStatus(parsed.system);
    return result;
  }

  close(): void {
    this.appsCache.clear();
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

  private dispatch(request: ByPilotWorkerRequest, authority?: ByPilotAuthority): Promise<unknown> {
    if (
      request.op === "pointerAction" ||
      request.op === "windowAction" ||
      request.op === "openTarget" ||
      (request.op === "systemAction" && request.input.action !== "status")
    ) {
      return withInputPermit(
        (inputPermit) =>
          this.enqueue(inputPermit ? { ...request, inputPermit } : request, authority),
        authority?.signal,
      );
    }
    return this.enqueue(request);
  }

  private async enqueue(
    request: ByPilotWorkerRequest & { inputPermit?: string },
    authority?: ByPilotAuthority,
  ): Promise<unknown> {
    if (this.executor) {
      if (authority) await confirmAuthority(authority);
      return this.executor(request, this.timeoutMs);
    }
    if (this.platform !== "win32") {
      return Promise.reject(new Error("ByPilot Windows engine is only supported on Windows."));
    }
    const line = serializeAsciiJson(request);
    const interrupt = voiceDesktopSignal();
    const start = async () => {
      // Checked again here: the request may have waited behind another one.
      await beforeDispatch(() => interrupt?.throwIfAborted());
      if (authority) await confirmAuthority(authority);
      return this.queryJson(line);
    };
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
export const ocrScreen = (input?: ByPilotOcrInput) => getDefaultByPilotWindows().ocrScreen(input);
export const listApps = (input?: ByPilotListAppsInput) =>
  getDefaultByPilotWindows().listApps(input);
export const findFiles = (input: ByPilotFindFilesInput) =>
  getDefaultByPilotWindows().findFiles(input);
export const listMonitors = () => getDefaultByPilotWindows().listMonitors();
export const systemAction = (input: ByPilotSystemInput) =>
  getDefaultByPilotWindows().systemAction(input);
export const closeByPilotWindows = (): void => {
  defaultWorker?.close();
  defaultWorker = undefined;
};
