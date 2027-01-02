import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, posix } from "node:path";
import { z } from "zod";
import { withTimeout } from "../../src/shared/lib/withTimeout";
import {
  DESKTOP_POINTER_ACTIONS,
  DESKTOP_SNAP_POSITIONS,
  DESKTOP_WINDOW_ACTIONS,
} from "../../src/shared/model/host-contracts/desktop-control";
import { decodePng, fitDevicePixels } from "../devices/device-frame-fit";
import { searchByPilotFiles, type ByPilotSearchResult } from "./bypilot-file-search";
import { validateMacOpenTarget } from "./bypilot-macos";
import {
  ByPilotAppCache,
  computeSnapBounds,
  filterOcrMatches,
  parseByPilotKeys,
  type ByPilotActionResult,
  type ByPilotAppEntry,
  type ByPilotAuthority,
  type ByPilotBounds,
  type ByPilotCaptureInput,
  type ByPilotCaptureResult,
  type ByPilotFileEntry,
  type ByPilotFindFilesInput,
  type ByPilotListAppsInput,
  type ByPilotMonitor,
  type ByPilotOcrInput,
  type ByPilotOcrResult,
  type ByPilotOpenInput,
  type ByPilotPointerInput,
  type ByPilotStatFn,
  type ByPilotWindow,
  type ByPilotWindowActionInput,
} from "./bypilot-windows";
import { beforeDispatch, confirmAuthority, DesktopNotDelivered } from "./desktop-not-delivered";
import { sameDesktopApp } from "./desktop-control-permission";
import { checkPointerGesture } from "./pointer-gesture";
import { voiceDesktopSignal } from "./desktop-voice-interruption";
import {
  filterLinuxApps,
  scanDesktopEntries,
  type LinuxAppRecord,
  type LinuxDirEntry,
} from "./linux/desktop-entries";
import { createLinuxExec, type LinuxExec } from "./linux/exec";
import {
  passwordManagerProcesses,
  recognizeText,
  xPasswordManagerWindows,
} from "./linux/screen-privacy";
import {
  isMediaKey,
  linuxSystemAction,
  pressMediaKey,
  type LinuxSystemPorts,
} from "./linux/system-controls";
import {
  maskingFailed,
  paintMasks,
  privateRegions,
  shieldFrame,
  type ImageFrame,
} from "./privacy/frame";
import { protectedWindow, requireObservable } from "./privacy/text";
import {
  commandRefused,
  neverStarted,
  systemFailure,
  validateSystemInput,
  type ByPilotSystemInput,
  type ByPilotSystemResult,
} from "./system/system-control";

export type LinuxHelperEnvelope = {
  ok: boolean;
  data?: unknown;
  error?: {
    code: string;
    message?: string;
    disposition?: { delivery?: string; retry?: string };
  };
};

export type LinuxHelper = (
  args: string[],
  options?: { signal?: AbortSignal; timeoutMs?: number; maxBuffer?: number },
) => Promise<LinuxHelperEnvelope>;

export type ByPilotLinuxOptions = {
  helper: LinuxHelper;
  exec?: LinuxExec;
  readDir?: (path: string) => Promise<LinuxDirEntry[]>;
  readFile?: (path: string) => Promise<Buffer>;
  statPath?: ByPilotStatFn;
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
};

const READ_TIMEOUT_MS = 15_000;
const EFFECT_TIMEOUT_MS = 20_000;
const CLIPBOARD_RESTORE_TIMEOUT_MS = 3_000;
const OPEN_TIMEOUT_MS = 15_000;
const TYPE_TIMEOUT_PER_CHAR_MS = 40;
const PASTE_SETTLE_MS = 500;
const CLOSE_CHECKS = 6;
const CLOSE_CHECK_MS = 250;
const SCREENSHOT_BUFFER_BYTES = 96 * 1024 * 1024;
const LIST_BUFFER_BYTES = 8 * 1024 * 1024;
const DEFAULT_APP_LIMIT = 50;
const DEFAULT_FILE_LIMIT = 30;

const WINDOW_ACTIONS = new Set<string>(DESKTOP_WINDOW_ACTIONS);
const SNAP_POSITIONS = new Set<string>(DESKTOP_SNAP_POSITIONS);
const POINTER_ACTIONS = new Set<string>(DESKTOP_POINTER_ACTIONS);
const CLICKS: Record<string, [button: string, count: number]> = {
  click: ["left", 1],
  "double-click": ["left", 2],
  "right-click": ["right", 1],
  "middle-click": ["middle", 1],
};
/** Canonical ByPilot key names that the helper spells differently. */
const HELPER_KEYS: Record<string, string> = {
  win: "super",
  enter: "return",
  delete: "forwarddelete",
  printscreen: "print",
  capslock: "caps_lock",
  numlock: "num_lock",
  scrolllock: "scroll_lock",
  apps: "menu",
  multiply: "asterisk",
  quote: "apostrophe",
  backquote: "grave",
};

const boundsSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite(),
  height: z.number().finite(),
});
const windowsSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(200),
      title: z.string(),
      app_name: z.string(),
      pid: z.number().int().positive(),
      bounds: boundsSchema.nullish(),
      is_focused: z.boolean(),
      transient_for: z.string().min(1).max(200).nullish(),
      minimized: z.boolean().nullish(),
    }),
  )
  .max(4096);
const displaysSchema = z
  .array(
    z.object({
      id: z.string(),
      bounds: boundsSchema,
      is_primary: z.boolean(),
      scale: z.number().positive(),
    }),
  )
  .min(1)
  .max(16);
const screenshotSchema = z.object({
  data: z.string().min(1),
  format: z.literal("png"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
const findSchema = z.object({
  matches: z.array(
    z.object({
      ref_id: z.string().nullish(),
      role: z.string(),
      states: z.array(z.string()),
    }),
  ),
});
const clipboardSchema = z.object({
  type: z.string(),
  found: z.boolean().optional(),
  text: z.string().optional(),
  file_urls: z.array(z.string()).optional(),
  path: z.string().optional(),
});

type Signalled = { signal?: AbortSignal };
type Scene = { windows: ByPilotWindow[]; monitors: ByPilotMonitor[] };
type PointerInput = ByPilotPointerInput & { parsedKeys?: string[] };

function notDelivered(code: string, message: string): ByPilotActionResult {
  return { ok: false, verified: false, delivery: "not_delivered", code, message };
}

const delivered = (verified: boolean): ByPilotActionResult => ({
  ok: true,
  verified,
  delivery: verified ? "delivered_verified" : "delivered_unverified",
});

/** Something already reached the desktop, so a later refusal cannot claim that nothing did. */
function partway(result: ByPilotActionResult): ByPilotActionResult {
  return result.delivery === "not_delivered"
    ? { ...result, delivery: "delivered_unverified" }
    : result;
}

/** Runs the steps that follow a delivered effect. */
async function afterEffect(run: () => Promise<ByPilotActionResult>): Promise<ByPilotActionResult> {
  try {
    return partway(await run());
  } catch (error) {
    if (!(error instanceof DesktopNotDelivered)) throw error;
    return partway(notDelivered("interrupted", error.message));
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function hasControlChars(value: string) {
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point
  return /[\u0000-\u001f\u007f]/.test(value);
}

function assertIntRange(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
    throw new Error(`${label} must be an integer between ${min} and ${max}.`);
  return value;
}

function assertUnit(value: unknown, label: string) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1)
    throw new Error(`${label} must be a normalized coordinate between 0 and 1.`);
}

/** Ids are opaque text from the helper, never numbers. */
function assertTarget(input: { windowId?: string; pid?: number; app?: string; monitor?: number }) {
  const { windowId, pid, app, monitor } = input;
  if (windowId !== undefined && !/^w-[\w.-]{1,198}$/.test(windowId))
    throw new Error("windowId must be an id from the window list.");
  if (pid !== undefined) assertIntRange(pid, "pid", 1, 0x7fffffff);
  if (monitor !== undefined) assertIntRange(monitor, "monitor", 0, 16);
  if (app !== undefined && (typeof app !== "string" || app.length > 200))
    throw new Error("app must be a string up to 200 characters.");
}

function validateWindowAction(input: ByPilotWindowActionInput) {
  assertTarget(input);
  if (!input.windowId) throw new Error("windowId must be an id from the window list.");
  if (!WINDOW_ACTIONS.has(input.action))
    throw new Error(`Unsupported window action: ${String(input.action)}`);
  if (input.position !== undefined && !SNAP_POSITIONS.has(input.position))
    throw new Error("position must be a valid snap position.");
  if (input.action === "snap" && !input.position)
    throw new Error("snap action requires a valid snap position.");
  if (input.action === "move-to-monitor") assertIntRange(input.monitor, "monitor", 0, 16);
  else if (input.monitor !== undefined)
    throw new Error("monitor is only valid for the move-to-monitor window action.");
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

function validatePointer(input: ByPilotPointerInput): PointerInput {
  assertTarget(input);
  if (input.target !== "window" && input.target !== "screen")
    throw new Error("target must be 'window' or 'screen'.");
  if (input.target === "window" && !input.windowId)
    throw new Error("window target requires a valid windowId.");
  if (!POINTER_ACTIONS.has(input.action))
    throw new Error(`Unsupported pointer action: ${String(input.action)}`);
  checkPointerGesture(input);
  const point = () => {
    assertUnit(input.x, "x");
    assertUnit(input.y, "y");
  };
  const optionalPoint = () => {
    if (input.x !== undefined || input.y !== undefined) point();
  };
  const text = () => {
    if (typeof input.text !== "string" || !input.text || input.text.length > 10_000)
      throw new Error(`${input.action} requires text of 1 to 10000 characters.`);
    if (input.text.includes("\0")) throw new Error("Text must not contain NUL bytes.");
  };
  switch (input.action) {
    case "click":
    case "double-click":
    case "right-click":
    case "middle-click":
    case "move":
      point();
      return input;
    case "drag":
      point();
      assertUnit(input.toX, "toX");
      assertUnit(input.toY, "toY");
      return input;
    case "scroll": {
      optionalPoint();
      const direction = input.direction ?? "down";
      if (!["up", "down", "left", "right"].includes(direction))
        throw new Error(`Unsupported scroll direction: ${String(direction)}`);
      const amount = input.amount === undefined ? 3 : assertIntRange(input.amount, "amount", 1, 50);
      return { ...input, direction, amount };
    }
    case "type":
      text();
      return input;
    case "paste":
      optionalPoint();
      text();
      return input;
    case "press": {
      if (typeof input.keys !== "string" || !input.keys.trim())
        throw new Error("press action requires a key combination.");
      return { ...input, parsedKeys: parseByPilotKeys(input.keys, "linux") };
    }
    case "write":
      return input;
  }
}

/** The helper names an app after its program; the caller may use any of its names. */
const sameApp = (listed: string, wanted: string) =>
  listed.toLowerCase() === wanted.trim().toLowerCase() || sameDesktopApp(listed, wanted, "linux");

function findWindow(
  windows: ByPilotWindow[],
  target: { windowId?: string; pid?: number; app?: string },
): { window: ByPilotWindow } | { refusal: ByPilotActionResult } {
  const window = windows.find((candidate) => candidate.id === target.windowId);
  if (!window)
    return { refusal: notDelivered("window_not_found", "Target window no longer exists.") };
  if (target.pid !== undefined && window.pid !== target.pid)
    return { refusal: notDelivered("pid_mismatch", "Target window PID no longer matches.") };
  if (target.app && !sameApp(window.app, target.app))
    return {
      refusal: notDelivered("app_mismatch", "Target window application no longer matches."),
    };
  return { window };
}

/** A normalized point inside the bounds, in the helper's screen coordinates. */
function pointIn(bounds: ByPilotBounds, x: number, y: number) {
  const at = (start: number, size: number, unit: number) =>
    Math.round(start + Math.min(size - 1, Math.max(0, unit * size)));
  return `${at(bounds.x, bounds.width, x)},${at(bounds.y, bounds.height, y)}`;
}

function monitorOf(monitors: ByPilotMonitor[], bounds: ByPilotBounds) {
  const cx = bounds.x + bounds.width / 2;
  const cy = bounds.y + bounds.height / 2;
  return (
    monitors.find(
      ({ bounds: area }) =>
        cx >= area.x && cx < area.x + area.width && cy >= area.y && cy < area.y + area.height,
    ) ?? monitors[0]
  );
}

const matchesBounds = (actual: ByPilotBounds, wanted: ByPilotBounds) =>
  Math.abs(actual.x - wanted.x) <= 8 &&
  Math.abs(actual.y - wanted.y) <= 8 &&
  Math.abs(actual.width - wanted.width) <= 8 &&
  Math.abs(actual.height - wanted.height) <= 8;

/**
 * Linux ByPilot engine. Desktop access goes through the bundled agent-desktop helper, which
 * covers X11 and Wayland; window managers and compositors decide what each of them allows.
 */
export class ByPilotLinuxWorker {
  private readonly helper: LinuxHelper;
  private readonly exec: LinuxExec;
  private readonly readDir: (path: string) => Promise<LinuxDirEntry[]>;
  private readonly readFile: (path: string) => Promise<Buffer>;
  private readonly statPath: ByPilotStatFn;
  private readonly homeDir: string;
  private readonly env: NodeJS.ProcessEnv;
  private apps: LinuxAppRecord[] = [];
  private readonly appsCache = new ByPilotAppCache();

  constructor(options: ByPilotLinuxOptions) {
    this.helper = options.helper;
    this.env = options.env ?? process.env;
    this.exec = options.exec ?? createLinuxExec(this.env);
    this.readDir = options.readDir ?? ((path) => readdir(path, { withFileTypes: true }));
    this.readFile = options.readFile ?? ((path) => readFile(path));
    this.statPath = options.statPath ?? stat;
    this.homeDir = options.homeDir ?? homedir();
  }

  private readSignal(signal?: AbortSignal) {
    const signals = [signal, voiceDesktopSignal()].filter((value) => value !== undefined);
    return signals.length ? AbortSignal.any(signals) : undefined;
  }

  private async read(args: string[], { signal }: Signalled = {}, maxBuffer = LIST_BUFFER_BYTES) {
    const lifetime = this.readSignal(signal);
    lifetime?.throwIfAborted();
    const envelope = await this.helper(args, {
      signal: lifetime,
      timeoutMs: READ_TIMEOUT_MS,
      maxBuffer,
    });
    if (!envelope.ok)
      throw new Error(
        `[${envelope.error?.code ?? "UNKNOWN"}] ${envelope.error?.message ?? "The desktop helper failed."}`,
      );
    return envelope.data;
  }

  private signalFor(authority?: ByPilotAuthority) {
    const signals = [authority?.signal, voiceDesktopSignal()].filter(
      (signal) => signal !== undefined,
    );
    return signals.length ? AbortSignal.any(signals) : undefined;
  }

  private async confirm(authority?: ByPilotAuthority) {
    await confirmAuthority(authority);
    await beforeDispatch(() => voiceDesktopSignal()?.throwIfAborted());
  }

  /** One helper command with an effect, confirmed right before it and never retried. */
  private async effect(
    args: string[],
    authority?: ByPilotAuthority,
    timeoutMs = EFFECT_TIMEOUT_MS,
  ): Promise<ByPilotActionResult> {
    await this.confirm(authority);
    const envelope = await this.helper(args, { signal: this.signalFor(authority), timeoutMs });
    if (!envelope.ok) {
      const {
        code = "UNKNOWN",
        message = "The desktop helper failed.",
        disposition,
      } = envelope.error ?? {};
      if (disposition?.delivery === "not_delivered")
        return notDelivered(code.toLowerCase(), message);
      // Anything else may have reached the desktop: leave the outcome unknown.
      throw new Error(`[${code}] ${message}`);
    }
    const data = envelope.data as { disposition?: { delivery?: string } } | undefined;
    const delivery = data?.disposition?.delivery;
    if (delivery === "not_delivered")
      return notDelivered("not_delivered", "The desktop helper did not send the input.");
    return delivered(delivery === "delivered_verified");
  }

  private async monitors(options?: Signalled): Promise<ByPilotMonitor[]> {
    const displays = displaysSchema.parse(await this.read(["list-displays"], options));
    return displays.map(({ id, bounds, is_primary, scale }, index) => ({
      index,
      name: id,
      primary: is_primary,
      scaleFactor: scale,
      bounds,
      // X11 and Wayland report no panel-free area through the helper.
      workArea: bounds,
    }));
  }

  private async windows(monitors: ByPilotMonitor[], options?: Signalled) {
    const raw = windowsSchema.parse(await this.read(["list-windows"], options));
    return raw.map((window): ByPilotWindow => {
      const bounds = window.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
      const minimized = window.minimized === true;
      const screen = monitorOf(monitors, bounds).bounds;
      return {
        id: window.id,
        title: window.title,
        app: window.app_name,
        pid: window.pid,
        minimized,
        // The helper has no maximized flag: a window as wide as its monitor and nearly as tall
        // (panels take the rest) is reported as maximized.
        maximized:
          !minimized && bounds.width >= screen.width && bounds.height >= screen.height * 0.9,
        foreground: window.is_focused,
        ...(window.transient_for &&
        raw.some((w) => w.id === window.transient_for && w.pid === window.pid && w.id !== window.id)
          ? { transientFor: window.transient_for }
          : {}),
        bounds,
      };
    });
  }

  private async scene(options?: Signalled): Promise<Scene> {
    const monitors = await this.monitors(options);
    return { monitors, windows: await this.windows(monitors, options) };
  }

  async listWindows(app?: string, signal?: AbortSignal): Promise<ByPilotWindow[]> {
    if (app !== undefined && (typeof app !== "string" || app.length > 200))
      throw new Error("app filter must be a string up to 200 characters.");
    const { windows } = await this.scene({ signal });
    return app?.trim() ? windows.filter((window) => sameApp(window.app, app)) : windows;
  }

  async listMonitors(signal?: AbortSignal): Promise<ByPilotMonitor[]> {
    return this.monitors({ signal });
  }

  async windowAction(
    input: ByPilotWindowActionInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const validated = await beforeDispatch(() => validateWindowAction(input));
    const signal = this.signalFor(authority);
    const scene = await beforeDispatch(() => this.scene({ signal }));
    const found = findWindow(scene.windows, validated);
    if ("refusal" in found) return found.refusal;
    const { window } = found;
    const target = `--window-id=${window.id}`;

    switch (validated.action) {
      case "focus":
        return this.verifiedByReadBack(
          await this.effect(["focus-window", target], authority),
          window.id,
          signal,
          (after) => after.foreground,
        );
      case "minimize":
      case "maximize":
        return this.effect([validated.action, target], authority);
      case "restore":
        return this.verifiedByReadBack(
          await this.effect(["restore", target], authority),
          window.id,
          signal,
          (after) => !after.minimized,
        );
      case "move":
        return this.effect(
          ["move-window", target, `--x=${validated.x}`, `--y=${validated.y}`],
          authority,
        );
      case "resize":
        return this.effect(
          ["resize-window", target, `--width=${validated.width}`, `--height=${validated.height}`],
          authority,
        );
      case "close":
        return this.closeWindow(window, authority);
      case "snap":
        return this.place(
          window,
          computeSnapBounds(monitorOf(scene.monitors, window.bounds).workArea, validated.position!),
          authority,
        );
      case "move-to-monitor": {
        const next = scene.monitors[validated.monitor!];
        if (!next) return notDelivered("monitor_not_found", "No monitor has that index.");
        if (validated.position)
          return this.place(
            window,
            computeSnapBounds(next.workArea, validated.position),
            authority,
          );
        // Keep the place relative to the monitor, shrinking only what no longer fits.
        const from = monitorOf(scene.monitors, window.bounds).workArea;
        const to = next.workArea;
        const width = Math.min(window.bounds.width, to.width);
        const height = Math.min(window.bounds.height, to.height);
        const clamp = (value: number, min: number, max: number) =>
          Math.min(max, Math.max(min, value));
        return this.place(
          window,
          {
            x: clamp(to.x + (window.bounds.x - from.x), to.x, to.x + to.width - width),
            y: clamp(to.y + (window.bounds.y - from.y), to.y, to.y + to.height - height),
            width,
            height,
          },
          authority,
        );
      }
    }
  }

  /** Reading back after an effect: a failed read leaves it unverified, not failed. */
  private async reread(windowId: string, signal?: AbortSignal) {
    try {
      const { windows } = await this.scene({ signal });
      return windows.find((window) => window.id === windowId) ?? null;
    } catch {
      return undefined;
    }
  }

  /** For actions the helper sends without reading the window back itself. */
  private async verifiedByReadBack(
    result: ByPilotActionResult,
    windowId: string,
    signal: AbortSignal | undefined,
    holds: (window: ByPilotWindow) => boolean,
  ) {
    if (!result.ok || result.verified) return result;
    const after = await this.reread(windowId, signal);
    return after && holds(after) ? delivered(true) : result;
  }

  private async place(
    window: ByPilotWindow,
    bounds: ByPilotBounds,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    if (!window.bounds.width)
      return notDelivered("bounds_unavailable", "This desktop does not report window bounds.");
    const target = `--window-id=${window.id}`;
    const first =
      window.maximized || window.minimized
        ? await this.effect(["restore", target], authority)
        : undefined;
    if (first && !first.ok) return first;
    const rest = async (ask = bounds, corrected = false): Promise<ByPilotActionResult> => {
      const sized = await this.effect(
        [
          "resize-window",
          target,
          `--width=${Math.round(ask.width)}`,
          `--height=${Math.round(ask.height)}`,
        ],
        authority,
      );
      if (!sized.ok) return sized;
      return afterEffect(async () => {
        const moved = await this.effect(
          ["move-window", target, `--x=${Math.round(ask.x)}`, `--y=${Math.round(ask.y)}`],
          authority,
        );
        if (!moved.ok) return moved;
        const after = await this.reread(window.id, this.signalFor(authority));
        if (after && matchesBounds(after.bounds, bounds)) return delivered(true);
        // The helper places the content, while the window list includes the title bar and borders.
        // Asking once more without them makes the whole window fit.
        if (after && !corrected)
          return rest(
            {
              x: 2 * bounds.x - after.bounds.x,
              y: 2 * bounds.y - after.bounds.y,
              width: Math.max(1, 2 * bounds.width - after.bounds.width),
              height: Math.max(1, 2 * bounds.height - after.bounds.height),
            },
            true,
          );
        return {
          ...delivered(false),
          code: "bounds_unverified",
          message: "Window did not take the requested bounds.",
        };
      });
    };
    return first ? afterEffect(() => rest()) : rest();
  }

  /** The helper only quits whole applications, so one window is closed with Alt+F4. */
  private async closeWindow(
    window: ByPilotWindow,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const focused = await this.effect(["focus-window", `--window-id=${window.id}`], authority);
    if (!focused.ok) return focused;
    const signal = this.signalFor(authority);
    const front = await this.reread(window.id, signal);
    if (!front?.foreground || front.pid !== window.pid)
      return notDelivered("not_foreground", "The window did not come to the front.");
    const sent = await this.effect(
      // --force: the helper blocks Alt+F4 by default, and closing is what was asked for.
      ["press", "alt+f4", "--force", "--headed", `--window-id=${window.id}`],
      authority,
    );
    if (!sent.ok) return sent;
    for (let attempt = 0; attempt < CLOSE_CHECKS; attempt++) {
      if ((await this.reread(window.id, signal)) === null) return delivered(true);
      await sleep(CLOSE_CHECK_MS);
    }
    return {
      ...delivered(false),
      code: "close_unverified",
      message: "The window is still open. It may be asking to save changes.",
    };
  }

  async pointerAction(
    input: ByPilotPointerInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const validated = await beforeDispatch(() => validatePointer(input));
    if (validated.action === "write")
      return notDelivered(
        "unsupported_action",
        "Writing into documents is not available on Linux.",
      );
    const signal = this.signalFor(authority);
    const media = validated.parsedKeys?.find(isMediaKey);
    // The Linux helper presses and releases at once and drags straight with the left button.
    if (
      (validated.holdMs && validated.action !== "drag") ||
      validated.button ||
      validated.via ||
      (validated.action === "drag" && validated.modifiers)
    )
      return notDelivered(
        "unsupported_gesture",
        "On Linux a click or key cannot be held, and a drag is a straight left-button drag without held keys.",
      );
    if (media) {
      if (validated.parsedKeys!.length > 1)
        return notDelivered("unsupported_key", "Media keys cannot be combined with modifiers.");
      return pressMediaKey(media, this.systemPorts(authority));
    }

    let window: ByPilotWindow | undefined;
    let area: ByPilotBounds | undefined;
    const needsPoint =
      validated.action !== "press" &&
      validated.action !== "type" &&
      !(validated.action === "paste" && validated.x === undefined);
    if (needsPoint || validated.target === "window") {
      let scene = await beforeDispatch(() => this.scene({ signal }));
      if (validated.target === "window") {
        let found = findWindow(scene.windows, validated);
        if ("refusal" in found) return found.refusal;
        if (
          validated.expectedTitle !== undefined &&
          (!found.window.foreground || found.window.title !== validated.expectedTitle)
        )
          return notDelivered("target_changed", "The selected window lost focus or changed.");
        if (!found.window.foreground || found.window.minimized) {
          const result = await this.effect(
            ["focus-window", `--window-id=${found.window.id}`],
            authority,
          );
          if (!result.ok) return result;
          // Focusing moves and restores windows: check the target and read its bounds again.
          scene = await beforeDispatch(() => this.scene({ signal }));
          found = findWindow(scene.windows, validated);
          if ("refusal" in found) return found.refusal;
          if (!found.window.foreground)
            return notDelivered("not_foreground", "The window did not come to the front.");
        }
        window = found.window;
        area = window.bounds;
      } else {
        const monitor = scene.monitors[validated.monitor ?? 0];
        if (!monitor) return notDelivered("monitor_not_found", "No monitor has that index.");
        area = monitor.bounds;
      }
    }

    if (needsPoint && !area?.width)
      return notDelivered("bounds_unavailable", "This desktop does not report window bounds.");
    return this.input(validated, window, area, authority);
  }

  private async input(
    input: PointerInput,
    window: ByPilotWindow | undefined,
    area: ByPilotBounds | undefined,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const at = (x = 0.5, y = 0.5) => pointIn(area!, x, y);
    const held = (input.modifiers ?? []).map(
      (key) => `--modifiers=${key === "win" ? "meta" : key}`,
    );
    switch (input.action) {
      case "move":
        return this.effect(["mouse-move", `--xy=${at(input.x, input.y)}`, "--headed"], authority);
      case "click":
      case "double-click":
      case "right-click":
      case "middle-click": {
        const [button, count] = CLICKS[input.action];
        return this.effect(
          [
            "mouse-click",
            `--xy=${at(input.x, input.y)}`,
            `--button=${button}`,
            `--count=${count}`,
            ...held,
            "--headed",
          ],
          authority,
        );
      }
      case "drag":
        return this.effect(
          [
            "drag",
            `--from-xy=${at(input.x, input.y)}`,
            `--to-xy=${at(input.toX, input.toY)}`,
            ...(input.holdMs ? [`--drop-delay=${input.holdMs}`] : []),
            "--headed",
          ],
          authority,
        );
      case "scroll": {
        const [x, y] = at(input.x, input.y).split(",");
        const amount = input.amount!;
        const [dx, dy] = {
          up: [0, amount],
          down: [0, -amount],
          left: [-amount, 0],
          right: [amount, 0],
        }[input.direction!];
        return this.effect(
          ["mouse-wheel", `--x=${x}`, `--y=${y}`, `--dx=${dx}`, `--dy=${dy}`, ...held, "--headed"],
          authority,
        );
      }
      case "press":
        return this.effect(
          [
            "press",
            input.parsedKeys!.map((key) => HELPER_KEYS[key] ?? key).join("+"),
            "--headed",
            ...(window ? [`--window-id=${window.id}`] : []),
          ],
          authority,
        );
      case "type":
        return this.typeText(input.text!, window, authority);
      case "paste":
        return this.paste(input, window, area, authority);
      default:
        return notDelivered("unsupported_action", "This action is not available on Linux.");
    }
  }

  /** The helper types into an element, so the field that has the keyboard is looked up first. */
  private async typeText(
    text: string,
    window: ByPilotWindow | undefined,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const signal = this.signalFor(authority);
    const field = await beforeDispatch(async () => {
      const target = window ?? (await this.scene({ signal })).windows.find((w) => w.foreground);
      if (!target) return undefined;
      const found = findSchema.parse(
        await this.read(["find", `--window-id=${target.id}`, "--state=focused", "--limit=20"], {
          signal,
        }),
      );
      // Ancestors of the focused field report focus too: the deepest one comes last.
      return found.matches.findLast((match) => match.ref_id)?.ref_id ?? undefined;
    });
    if (!field)
      return notDelivered(
        "no_focused_field",
        "No focused text field is visible to accessibility. Click the field first, or use paste.",
      );
    const budget = EFFECT_TIMEOUT_MS + text.length * TYPE_TIMEOUT_PER_CHAR_MS;
    return this.effect(
      ["type", "--headed", `--timeout-ms=${budget}`, "--", field, text],
      authority,
      budget + 5_000,
    );
  }

  /** Text, files or an image the owner had copied, as arguments that put it back. */
  private async savedClipboard(directory: string, signal?: AbortSignal): Promise<string[]> {
    const saved = clipboardSchema.parse(
      await this.read(
        ["clipboard-get", "--format=auto", `--out=${join(directory, "clipboard.png")}`],
        { signal },
      ),
    );
    if (saved.found === false) return ["clipboard-clear"];
    if (saved.text !== undefined) return ["clipboard-set", "--", saved.text];
    if (saved.file_urls?.length)
      return ["clipboard-set", ...saved.file_urls.map((file) => `--file-url=${file}`)];
    if (saved.path) return ["clipboard-set", `--image=${saved.path}`];
    throw new Error("The clipboard holds something that cannot be put back.");
  }

  private async paste(
    input: PointerInput,
    window: ByPilotWindow | undefined,
    area: ByPilotBounds | undefined,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    const signal = this.signalFor(authority);
    const directory = await mkdtemp(join(tmpdir(), "bycoda-paste-"));
    try {
      let restore: string[];
      try {
        restore = await this.savedClipboard(directory, signal);
      } catch (error) {
        signal?.throwIfAborted();
        return notDelivered(
          "clipboard_unavailable",
          `The clipboard could not be saved, so it was left alone. ${error instanceof Error ? error.message : ""}`,
        );
      }
      let clicked = false;
      if (input.x !== undefined) {
        const click = await this.effect(
          ["mouse-click", `--xy=${pointIn(area!, input.x, input.y!)}`, "--headed"],
          authority,
        );
        if (!click.ok) return click;
        clicked = true;
      }
      const run = async () => {
        let replaced = false;
        let result: ByPilotActionResult;
        try {
          const set = await this.effect(["clipboard-set", "--", input.text!], authority);
          if (!set.ok) return set;
          replaced = true;
          result = await this.effect(
            ["press", "ctrl+v", "--headed", ...(window ? [`--window-id=${window.id}`] : [])],
            authority,
          );
          // The target reads the clipboard after the keys arrive.
          if (result.ok) await sleep(PASTE_SETTLE_MS);
        } catch (error) {
          // An unclear failure may still have replaced the clipboard or sent the keys.
          if (!(error instanceof DesktopNotDelivered)) {
            replaced = true;
            await sleep(PASTE_SETTLE_MS);
          }
          throw error;
        } finally {
          if (replaced) {
            // Give restoration its own short-lived signal so an aborted Stop/voice signal cannot drop the owner's previous clipboard.
            const restored = await this.helper(restore, {
              signal: AbortSignal.timeout(CLIPBOARD_RESTORE_TIMEOUT_MS),
              timeoutMs: CLIPBOARD_RESTORE_TIMEOUT_MS,
            }).catch(() => undefined);
            if (!restored?.ok)
              console.warn("ByPilot could not put the clipboard back after pasting.");
          }
        }
        return result;
      };
      return await (clicked ? afterEffect(run) : run());
    } finally {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  async openTarget(
    input: ByPilotOpenInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotActionResult> {
    // Same allow-list as macOS: folders, web and app links, and files that are never run.
    const validated = await beforeDispatch(() =>
      validateMacOpenTarget(input.target, this.statPath),
    );
    await this.confirm(authority);
    const signal = this.signalFor(authority);
    const openers: [string, string[]][] = [
      ["gio", ["open", validated.target]],
      ["xdg-open", [validated.target]],
    ];
    for (const [file, args] of openers) {
      try {
        await this.exec(file, args, { timeoutMs: OPEN_TIMEOUT_MS, signal });
        // A link is handled by the app, so only the hand-off is known.
        return delivered(validated.kind !== "app");
      } catch (error) {
        if (neverStarted(error)) continue;
        if (!commandRefused(error)) throw error;
        return notDelivered("open_failed", error instanceof Error ? error.message : String(error));
      }
    }
    return notDelivered("open_failed", "Opening needs gio or xdg-open on this computer.");
  }

  /** Password manager windows the helper's list cannot show must still be painted over. */
  private async unlistedManagers(windows: ByPilotWindow[], signal?: AbortSignal) {
    signal?.throwIfAborted();
    const running = await passwordManagerProcesses({
      readDir: this.readDir,
      readFile: this.readFile,
    });
    signal?.throwIfAborted();
    if (running.every((pid) => windows.some((window) => window.pid === pid && window.bounds.width)))
      return [];
    // Only X11 lets another client see every window.
    if (!this.env.WAYLAND_DISPLAY && this.env.XDG_SESSION_TYPE !== "wayland") {
      try {
        return await xPasswordManagerWindows(this.exec, signal);
      } catch {
        signal?.throwIfAborted();
      }
    }
    throw new Error(
      "A password manager is running and its windows cannot be located, so no image was returned. Close it, or install x11-utils on an X11 session.",
    );
  }

  /** A screenshot with what the privacy frame says about it. The raw image never leaves here. */
  private async readFrame(input: ByPilotCaptureInput, callerSignal?: AbortSignal) {
    assertTarget(input);
    const { windowId } = input;
    if (windowId) requireObservable(input.app ?? "");
    const signal = this.readSignal(callerSignal);
    signal?.throwIfAborted();
    const before = await this.scene({ signal });
    signal?.throwIfAborted();
    let windowArea: ByPilotBounds | undefined;
    let monitor = before.monitors[input.monitor ?? 0];
    if (windowId) {
      const found = findWindow(before.windows, input);
      if ("refusal" in found) throw new Error(found.refusal.message);
      requireObservable(found.window.app, found.window.title);
      windowArea = found.window.bounds;
      monitor = monitorOf(before.monitors, windowArea);
    }
    const bounds = windowArea ?? monitor?.bounds;
    if (!bounds?.width || !bounds.height) throw maskingFailed();
    const shot = screenshotSchema.parse(
      await this.read(
        ["screenshot", windowId ? `--window-id=${windowId}` : `--screen=${monitor.index}`],
        { signal },
        SCREENSHOT_BUFFER_BYTES,
      ),
    );
    signal?.throwIfAborted();
    // Windows that moved while the picture was taken are covered in both places.
    const after = await this.scene({ signal });
    signal?.throwIfAborted();
    const seen = [...before.windows, ...after.windows].filter((window) => !window.minimized);
    if (seen.some((window) => protectedWindow(window.app, window.title) && !window.bounds.width))
      throw maskingFailed();
    const regions = privateRegions(
      [
        ...seen.filter((window) => window.bounds.width),
        ...(await this.unlistedManagers(before.windows, signal)),
      ],
      bounds,
      windowId,
    );
    signal?.throwIfAborted();
    const boxes = await recognizeText(this.exec, Buffer.from(shot.data, "base64"), shot, signal);
    signal?.throwIfAborted();
    return { shot, bounds, monitor: monitor.index, frame: shieldFrame(boxes, regions) };
  }

  async captureScreen(
    input: ByPilotCaptureInput = {},
    signal?: AbortSignal,
  ): Promise<ByPilotCaptureResult> {
    const maxDimension =
      input.maxDimension === undefined
        ? 1280
        : assertIntRange(input.maxDimension, "maxDimension", 64, 4096);
    const { shot, bounds, monitor, frame } = await this.readFrame(input, signal);
    let data = await paintMasks(shot, frame);
    let { width, height } = shot;
    if (Math.max(width, height) > maxDimension) {
      const pixels = await decodePng(Buffer.from(data, "base64"));
      const fitted = pixels && (await fitDevicePixels(pixels, maxDimension));
      if (!fitted) throw maskingFailed();
      data = fitted.png.toString("base64");
      const scale = maxDimension / Math.max(width, height);
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
    }
    return { data, width, height, bounds, monitor, masked: true };
  }

  async maskWindowImage(image: ImageFrame, signal?: AbortSignal): Promise<string> {
    const lifetime = this.readSignal(signal);
    lifetime?.throwIfAborted();
    const boxes = await recognizeText(
      this.exec,
      Buffer.from(image.data, "base64"),
      image,
      lifetime,
    );
    lifetime?.throwIfAborted();
    return paintMasks(image, shieldFrame(boxes));
  }

  async ocrScreen(input: ByPilotOcrInput = {}, signal?: AbortSignal): Promise<ByPilotOcrResult> {
    if (input.scope !== undefined && input.scope !== "window" && input.scope !== "screen")
      throw new Error("scope must be 'window' or 'screen'.");
    if (
      input.query !== undefined &&
      (typeof input.query !== "string" || input.query.length > 200 || hasControlChars(input.query))
    )
      throw new Error("query must be a printable string up to 200 characters.");
    const scope = input.scope ?? (input.windowId ? "window" : "screen");
    if (scope === "window" && !input.windowId)
      throw new Error("window scope requires a valid windowId.");
    const { shot, frame } = await this.readFrame(
      scope === "window"
        ? { windowId: input.windowId, pid: input.pid, app: input.app }
        : { monitor: input.monitor },
      signal,
    );
    return {
      engine: "native",
      scope,
      width: shot.width,
      height: shot.height,
      fullText: frame.fullText,
      matches: filterOcrMatches(frame.matches, input.query),
    };
  }

  async listApps(input: ByPilotListAppsInput = {}): Promise<ByPilotAppEntry[]> {
    const { query } = input;
    if (
      query !== undefined &&
      (typeof query !== "string" || query.length > 200 || hasControlChars(query))
    )
      throw new Error("query must be a printable string up to 200 characters.");
    const limit =
      input.limit === undefined ? DEFAULT_APP_LIMIT : assertIntRange(input.limit, "limit", 1, 200);
    await this.installedApps();
    return filterLinuxApps(this.apps, query, limit);
  }

  installedApps(): Promise<ByPilotAppEntry[]> {
    // The shared cache holds the entries; their searchable names are kept beside it.
    return this.appsCache.read(async () => {
      this.apps = await scanDesktopEntries({
        readDir: this.readDir,
        readFile: this.readFile,
        homeDir: this.homeDir,
        env: this.env,
      });
      return this.apps.map((record) => record.entry);
    });
  }

  async findFiles(input: ByPilotFindFilesInput): Promise<ByPilotFileEntry[]> {
    return (await this.searchFiles(input)).files;
  }

  async searchFiles(
    input: ByPilotFindFilesInput,
    signal?: AbortSignal,
  ): Promise<ByPilotSearchResult> {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    if (!query || query.length > 200 || hasControlChars(query))
      throw new Error("query must be a non-empty printable string up to 200 characters.");
    const limit =
      input.limit === undefined ? DEFAULT_FILE_LIMIT : assertIntRange(input.limit, "limit", 1, 100);
    const folder = input.folder?.trim();
    if (input.folder !== undefined) {
      const info =
        folder && folder.length <= 2048 && !hasControlChars(folder) && folder.startsWith("/")
          ? await withTimeout(this.statPath(folder), 2500, "File search directory check").catch(
              () => undefined,
            )
          : undefined;
      if (!info?.isDirectory()) throw new Error("folder must be an existing absolute directory.");
    }
    signal?.throwIfAborted();
    return searchByPilotFiles({
      // Linux has no file index that is always there.
      platform: "linux",
      signal,
      query,
      folder,
      limit,
      timeoutMs: READ_TIMEOUT_MS,
      indexed: false,
      indexResults: [],
      roots: ["Desktop", "Documents", "Downloads", "Pictures", "Videos", "Music", ""].map((name) =>
        posix.join(this.homeDir, name),
      ),
      readDir: this.readDir,
      statPath: this.statPath,
    });
  }

  private systemPorts(authority?: ByPilotAuthority): LinuxSystemPorts {
    const signal = this.signalFor(authority);
    return {
      exec: this.exec,
      confirm: () => this.confirm(authority),
      signal,
      env: this.env,
      readDir: this.readDir,
      readFile: this.readFile,
      monitorsCount: async () => (await this.monitors({ signal })).length,
    };
  }

  async systemAction(
    input: ByPilotSystemInput,
    authority?: ByPilotAuthority,
  ): Promise<ByPilotSystemResult> {
    const validated = await beforeDispatch(() => validateSystemInput(input));
    try {
      return await linuxSystemAction(validated, this.systemPorts(authority));
    } catch (error) {
      if (error instanceof DesktopNotDelivered)
        return systemFailure("not_delivered", error.message);
      throw error;
    }
  }

  close(): void {
    this.apps = [];
    this.appsCache.clear();
  }
}

export function createByPilotLinux(options: ByPilotLinuxOptions): ByPilotLinuxWorker {
  return new ByPilotLinuxWorker(options);
}
