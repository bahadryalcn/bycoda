import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  AGENT_DESKTOP_PROTOCOL,
  isForbiddenDesktopShortcut,
} from "../../src/shared/model/host-contracts/desktop-control";
import type { DesktopRunner } from "./desktop-control-runner";
import { chatGptKeys, sendChatGptInput, type ChatGptInput } from "./chatgpt-input";
import { sameDesktopApp } from "./desktop-control-permission";
import { CuaDriverRestarted, type CuaDriverClient, type CuaToolResult } from "./cua-driver-client";
import type { ByPilotWindowsWorker } from "./bypilot-windows";
import { maskFields, requireObservable } from "./privacy/text";

/**
 * Serves the agent-desktop command lines HostDesktopControl builds through cua-driver's MCP tools
 * and answers in the same envelope, so every gate, receipt, ref grant and Stop path stays shared.
 * Refs are `@c<generation>-<snapshot>:<row>`; a driver restart makes earlier refs foreign.
 */
type Envelope = {
  version: string;
  ok: boolean;
  command: string;
  data?: unknown;
  error?: {
    code: string;
    message?: string;
    disposition?: { delivery: string; retry: string };
  };
};
type Window = {
  window_id: number;
  pid: number;
  app_name: string;
  title: string;
  minimized?: boolean;
  is_on_screen?: boolean;
  z_index?: number | null;
  bounds?: Frame;
};
type Frame = { x: number; y: number; width?: number; height?: number; w?: number; h?: number };
type Element = {
  element_token?: string;
  element_index?: number;
  depth?: number;
  role?: string;
  label?: string;
  value?: string;
  enabled?: boolean;
  selected?: boolean;
  actions?: string[];
  frame?: Frame | null;
};
/** What an earlier snapshot saw, so ref actions can read state without a new read (which would retire its tokens). */
type SeenSnapshot = { pid: number; windowId: number; bounds?: Frame; rows: Map<string, Element> };

const SNAPSHOT_MAX_ELEMENTS = 600;
const SCREENSHOT_MAX_DIMENSION = 1280;
const SEEN_SNAPSHOTS = 16;
/** cua-driver 0.49.11 has no Windows primitive for these: SetFocus is a no-op, `click action` only knows "expand", and scroll-into-view is internal. */
const UNSUPPORTED: Record<string, string> = {
  focus: "cua-driver cannot move keyboard focus on Windows yet; click a text field instead.",
  collapse: "cua-driver can only expand; press Escape or click the control to close it.",
  "scroll-to":
    "cua-driver scrolls an element into view on its own when acting on it; use scroll for manual scrolling.",
};
export const CUA_DRIVER_UNSUPPORTED_ACTIONS = Object.keys(UNSUPPORTED);
const KEY_ALIASES: Record<string, string> = {
  enter: "return",
  esc: "escape",
  control: "ctrl",
  cmd: "win",
  command: "win",
  meta: "win",
  super: "win",
  windows: "win",
  option: "alt",
  del: "delete",
  pgup: "pageup",
  pgdn: "pagedown",
  spacebar: "space",
  volup: "volume_up",
  voldown: "volume_down",
  volmute: "volume_mute",
  mute: "volume_mute",
  playpause: "media_play_pause",
  nexttrack: "media_next",
  prevtrack: "media_prev",
};

const STORE_FRAME = "ApplicationFrameHost.exe";

class CommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const text = (result: CuaToolResult) =>
  (result.content ?? [])
    .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
    .join("\n")
    .slice(0, 300);

function flag(args: string[], name: string) {
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--") break;
    if (args[index].startsWith(`--${name}=`)) return args[index].slice(name.length + 3);
    if (args[index] === `--${name}`) return args[index + 1];
  }
  return undefined;
}
const positional = (args: string[]) => {
  const split = args.indexOf("--");
  return split < 0 ? [] : args.slice(split + 1);
};

function pngSize(data: string) {
  const bytes = Buffer.from(data, "base64");
  if (bytes.length < 24 || bytes.toString("ascii", 12, 16) !== "IHDR")
    throw new CommandError("invalid_image", "cua-driver returned an invalid screenshot.");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** `ctrl+shift+s` → `["ctrl","shift","s"]`, with common aliases mapped to cua-driver names. */
export function cuaKeys(combo: string) {
  return combo
    .toLowerCase()
    .split(/\s*\+\s*/)
    .filter(Boolean)
    .map((key) => KEY_ALIASES[key] ?? key);
}

/** Converts a delivered or refused cua-driver action into the agent-desktop disposition. */
export function cuaActionEnvelope(command: string, result: CuaToolResult): Envelope {
  const content = result.structuredContent ?? {};
  if (result.isError) {
    const refusal = content.refusal as { code?: string } | undefined;
    const refused = content.status === "refused";
    return {
      version: AGENT_DESKTOP_PROTOCOL,
      ok: false,
      command,
      error: {
        code: refusal?.code ?? (refused ? "refused" : "action_failed"),
        message: text(result),
        disposition: refused
          ? { delivery: "not_delivered", retry: "safe" }
          : { delivery: "delivery_uncertain", retry: "unsafe" },
      },
    };
  }
  // The driver sent input but saw no effect and asks for foreground (physical) delivery.
  const escalation = content.escalation as { reason?: unknown } | undefined;
  if (typeof escalation?.reason === "string")
    return {
      version: AGENT_DESKTOP_PROTOCOL,
      ok: false,
      command,
      error: {
        code: escalation.reason,
        message:
          "Foreground input may be required. Observe the target effect before considering another action.",
        disposition: { delivery: "delivery_uncertain", retry: "unsafe" },
      },
    };
  const effect = typeof content.effect === "string" ? content.effect : undefined;
  const verified = effect === "confirmed" || effect === "verified";
  return {
    version: AGENT_DESKTOP_PROTOCOL,
    ok: true,
    command,
    data: {
      ...(effect ? { effect } : {}),
      summary: text(result),
      disposition: {
        delivery: verified ? "delivered_verified" : "delivered_unverified",
        retry: "unsafe",
      },
    },
  };
}

/** Elements arrive depth-first with a `depth`; the shared renderer expects nested children. */
function localPoint(frame?: Frame | null, bounds?: Frame) {
  if (!frame || !bounds) return;
  const width = bounds.width ?? bounds.w ?? 0,
    height = bounds.height ?? bounds.h ?? 0;
  const w = frame.width ?? frame.w ?? 0,
    h = frame.height ?? frame.h ?? 0;
  if (width <= 0 || height <= 0 || w <= 0 || h <= 0) return;
  const x = (frame.x + w / 2 - bounds.x) / width;
  const y = (frame.y + h / 2 - bounds.y) / height;
  if (x >= 0 && x < 1 && y >= 0 && y < 1) return { x, y };
}
export function cuaTree(elements: Element[], publicId: string, title: string, bounds?: Frame) {
  const root: Record<string, unknown> & { children: unknown[] } = {
    role: "window",
    name: title,
    children: [],
  };
  const stack: { depth: number; node: { children: unknown[] } }[] = [{ depth: -1, node: root }];
  for (const element of elements) {
    const row = element.element_token?.split(":")[1];
    const states = [
      ...(element.enabled === false ? ["disabled"] : []),
      ...(element.selected ? ["selected"] : []),
    ];
    const node = {
      point: localPoint(element.frame, bounds),
      ...(row ? { ref_id: `@${publicId}:${row}` } : {}),
      role: element.role ?? "unknown",
      ...(element.label ? { name: element.label } : {}),
      ...(element.value !== undefined && element.value !== null ? { value: element.value } : {}),
      ...(states.length ? { states } : {}),
      children: [] as unknown[],
    };
    const depth = element.depth ?? 0;
    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ depth, node });
  }
  return root;
}

export function createCuaDriverRunner(
  client: CuaDriverClient,
  platform: NodeJS.Platform = process.platform,
  sendInput: typeof sendChatGptInput = sendChatGptInput,
  readWindows?: (app: string, includeChat: boolean) => Promise<Window[]>,
  byPilot?: Pick<ByPilotWindowsWorker, "windowAction" | "pointerAction">,
): DesktopRunner {
  const publicId = (snapshotId: string) => `c${client.generation}-${snapshotId}`;
  /** `@c2-s0000000a:7` → `s0000000a:7`, only for refs minted by the running process. */
  const token = (ref: string) => {
    const match = /^@c(\d+)-(s[0-9a-f]{8}):(\d+)$/.exec(ref);
    if (!match || Number(match[1]) !== client.generation)
      throw new CommandError(
        "stale_element_token",
        "The desktop ref came from an earlier driver run; take a fresh snapshot.",
      );
    return `${match[2]}:${match[3]}`;
  };
  const seen = new Map<string, SeenSnapshot & { chatWindow?: Window }>();
  const remember = (id: string, window: Window, bounds: unknown, elements: Element[]) => {
    seen.delete(id);
    seen.set(id, {
      pid: window.pid,
      windowId: window.window_id,
      bounds: (bounds as Frame | undefined) ?? window.bounds,
      rows: new Map(
        elements.flatMap((element) => {
          const row = element.element_token?.split(":")[1];
          return row ? [[row, element] as const] : [];
        }),
      ),
    });
    for (const key of seen.keys()) if (seen.size > SEEN_SNAPSHOTS) seen.delete(key);
  };
  /** The element and window a ref came from; refs are only granted from snapshots this runner served. */
  const located = (ref: string) => {
    const element_token = token(ref);
    const [snapshot, row] = ref.slice(1).split(":");
    const state = seen.get(snapshot);
    const element = state?.rows.get(row);
    if (!state || !element)
      throw new CommandError("stale_element_token", "Take a fresh snapshot before this action.");
    return { element_token, element, row: Number(row), ...state };
  };

  return async (binary, rawArgs, options) => {
    const signal = AbortSignal.any([options.signal, AbortSignal.timeout(options.timeoutMs)]);
    let expectedGeneration: number | undefined;
    const actionToken = (ref: string) => {
      const value = token(ref);
      expectedGeneration = client.generation;
      return value;
    };
    const windowToken = (ref: string, window: Window) => {
      if (!ref.endsWith(":window")) return actionToken(ref);
      const id = ref.slice(1, -":window".length);
      const state = seen.get(id);
      if (
        !id.startsWith("c" + client.generation + "-") ||
        !state ||
        state.pid !== window.pid ||
        state.windowId !== window.window_id
      )
        throw new CommandError("stale_element_token", "Observe this window again before input.");
      expectedGeneration = client.generation;
    };
    const call = async (name: string, input: Record<string, unknown>) =>
      client.call(binary, name, input, { signal, expectedGeneration });
    const observe = async (name: string, input: Record<string, unknown>) => {
      const result = await call(name, input);
      if (result.isError)
        throw new CommandError("observation_failed", text(result) || `${name} failed.`);
      return result;
    };
    // The driver's `app` filter matches localized display names; match the executable here.
    const inventory = async (app?: string, includeChat = false) => {
      if (
        app &&
        platform === "win32" &&
        readWindows &&
        (command === "list-windows" || command === "snapshot" || command === "focus-window")
      ) {
        const scoped = await readWindows(app, includeChat);
        signal.throwIfAborted();
        return scoped.filter((window) => window.title.trim() !== "");
      }
      const result = await observe("list_windows", {});
      const windows = result.structuredContent?.windows;
      if (!Array.isArray(windows))
        throw new CommandError(
          "window_inventory_unavailable",
          "The desktop helper returned no window inventory.",
        );
      const listed = (windows as Window[]).filter((window) => window.title.trim() !== "");
      // The driver names every Store app window after the shared frame process.
      if (
        !app ||
        platform !== "win32" ||
        !readWindows ||
        !listed.some((window) => sameDesktopApp(window.app_name, STORE_FRAME, platform))
      )
        return listed;
      const own = new Map((await readWindows(app, false)).map((w) => [w.window_id, w.app_name]));
      signal.throwIfAborted();
      return listed.map((window) => ({
        ...window,
        app_name: own.get(window.window_id) ?? window.app_name,
      }));
    };
    const windowsOf = async (app: string) =>
      (await inventory(app)).filter((window) => sameDesktopApp(window.app_name, app, platform));
    /** The driver resolves a bare name fuzzily ("notepad" can open Notepad++); require an exact app. */
    const launchTarget = async (name: string): Promise<Record<string, string>> => {
      const executable = /\.exe$/i.test(name) ? name : `${name}.exe`;
      const windows = process.env.SystemRoot ?? "C:\\Windows";
      for (const path of [join(windows, "System32", executable), join(windows, executable)])
        if (
          await stat(path).then(
            (entry) => entry.isFile(),
            () => false,
          )
        )
          return { path };
      const result = await observe("list_apps", {});
      const apps = (result.structuredContent?.apps ?? []) as {
        name?: string;
        bundle_id?: string | null;
        launch_path?: string | null;
      }[];
      const exe = (value?: string | null) =>
        value ? basename(/^"([^"]+)"/.exec(value)?.[1] ?? value.split(/\s+--?/)[0]) : "";
      const paths = new Set(
        apps
          .filter(
            (app) =>
              !!app.launch_path &&
              ((!!app.name && sameDesktopApp(app.name, name, platform)) ||
                // "Microsoft.WindowsCalculator_8wekyb3d8bbwe" is known as "WindowsCalculator".
                (/^shell:/i.test(app.launch_path) &&
                  !!app.bundle_id &&
                  sameDesktopApp(
                    app.bundle_id.replace(/_[^_]*$/, "").replace(/^.*\./, ""),
                    name,
                    platform,
                  )) ||
                sameDesktopApp(exe(app.bundle_id), executable, platform) ||
                sameDesktopApp(exe(app.launch_path), executable, platform)),
          )
          .map((app) => app.launch_path!),
      );
      if (paths.size !== 1)
        throw new CommandError(
          paths.size ? "ambiguous_app" : "app_not_found",
          paths.size
            ? `More than one installed app matches "${name}".`
            : `No installed app is named "${name}".`,
        );
      const [path] = paths;
      // The driver finds the process of a Store app only when it activates the app by its ID.
      const store = /^shell:appsFolder\\(.+![^!]+)$/i.exec(path)?.[1];
      return store ? { aumid: store } : { launch_path: path };
    };
    // Keep the first listed window consistent with a snapshot made without an explicit ID.
    const visibleWindow = (window: Window) => !window.minimized && window.is_on_screen !== false;
    const rankWindows = (a: Window, b: Window) =>
      Number(visibleWindow(b)) - Number(visibleWindow(a)) || (b.z_index ?? -1) - (a.z_index ?? -1);
    const selectWindow = (windows: Window[], windowId?: string, expectedPid?: string) => {
      if (windowId) {
        const window = windows.find(
          (item) =>
            String(item.window_id) === windowId &&
            (expectedPid === undefined || String(item.pid) === expectedPid),
        );
        if (!window)
          throw new CommandError("window_not_found", "The selected desktop window is unavailable.");
        return window;
      }
      const ranked = windows.sort(rankWindows);
      if (!ranked[0]) throw new CommandError("window_not_found", "The app has no open window.");
      return ranked[0];
    };
    const windowOf = async (app: string, windowId?: string, expectedPid?: string) =>
      selectWindow(await windowsOf(app), windowId, expectedPid);
    const elementsOf = async (window: Window, query?: string) => {
      const result = await observe("get_window_state", {
        pid: window.pid,
        window_id: window.window_id,
        tree_format: "elements",
        include_screenshot: false,
        max_elements: SNAPSHOT_MAX_ELEMENTS,
        ...(query ? { query } : {}),
      });
      const content = result.structuredContent ?? {};
      requireObservable(window.app_name, String(content.window_title ?? window.title));
      return {
        snapshotId: String(content.snapshot_id ?? ""),
        elements: maskFields((content.elements ?? []) as Element[]),
        complete: content.elements_complete === true && content.truncated !== true,
        title: String(content.window_title ?? window.title),
        bounds: content.window_bounds,
      };
    };
    /** Bounded predicate check on the element a ref names; reads state without retiring tokens. */
    const verify = async (
      target: ReturnType<typeof located>,
      expect: Record<string, boolean>,
      timeoutMs: number,
    ) => {
      const result = await observe("verify_state", {
        pid: target.pid,
        window_id: target.windowId,
        timeout_ms: timeoutMs,
        stable_samples: 1,
        expect: [
          {
            element: {
              selector: {
                ...(target.element.role ? { role: target.element.role } : {}),
                ...(target.element.label ? { label_contains: target.element.label } : {}),
              },
              ...expect,
            },
          },
        ],
      });
      const predicate = (
        result.structuredContent?.predicates as { observed_json?: string }[] | undefined
      )?.[0];
      let index: number | undefined;
      try {
        index = (JSON.parse(predicate?.observed_json ?? "{}") as Element).element_index;
      } catch {
        index = undefined;
      }
      return { status: String(result.structuredContent?.status ?? "unknown"), index };
    };
    /** UIA frames and desktop input use physical virtual-desktop pixels, including
     * negative origins. Multiplying those coordinates by display DPI scales twice. */
    const screenPoint = async (target: ReturnType<typeof located>) => {
      const frame = target.element.frame;
      const bounds = target.bounds;
      const current = (await windowsOfPid(target.pid)).find(
        (window) => window.window_id === target.windowId,
      )?.bounds;
      if (!frame || !bounds || !current)
        throw new CommandError("element_not_located", "The element has no screen position.");
      const width = bounds.width ?? bounds.w ?? 0;
      const height = bounds.height ?? bounds.h ?? 0;
      if (
        current.x !== bounds.x ||
        current.y !== bounds.y ||
        (current.width ?? current.w) !== width ||
        (current.height ?? current.h) !== height
      )
        throw new CommandError("stale_element_token", "The window moved; take a fresh snapshot.");
      const point = localPoint(frame, bounds);
      if (!point)
        throw new CommandError(
          "element_not_located",
          "The element is outside the selected window.",
        );
      return {
        x: current.x + Math.min(width - 1, Math.round(point.x * width)),
        y: current.y + Math.min(height - 1, Math.round(point.y * height)),
      };
    };
    const windowsOfPid = async (pid: number) =>
      ((await observe("list_windows", { pid })).structuredContent?.windows ?? []) as Window[];

    const args = rawArgs[0] === "--session" ? rawArgs.slice(2) : rawArgs;
    const headed = args[0] === "--headed";
    const rest = headed ? args.slice(1) : args;
    const command = rest[0];
    const envelope = (data: unknown): Envelope => ({
      version: AGENT_DESKTOP_PROTOCOL,
      ok: true,
      command,
      data,
    });
    // A snapshot pins the exact app, window and process. A native fallback may run only
    // before any effect and with the same grant, generation and target.
    const throughChat = async (
      ref: string,
      action: ChatGptInput["action"],
      value: string,
      role?: string,
    ): Promise<Envelope | undefined> => {
      const id = ref.slice(1).split(":")[0];
      const target = seen.get(id)?.chatWindow;
      const native = action === "press" || action === "click";
      if (!headed) throw new CommandError("foreground_required", "Physical input is required.");
      if (!target || !options.useChatGpt || !id.startsWith("c" + client.generation + "-"))
        throw new CommandError("stale_element_token", "Observe the window again.");
      expectedGeneration = client.generation;
      const validate = async () => {
        signal.throwIfAborted();
        await options.checkInput?.();
        const windows = await inventory(target.app_name);
        if (
          !windows.some(
            (w) =>
              w.pid === target.pid &&
              w.window_id === target.window_id &&
              w.title === target.title &&
              sameDesktopApp(w.app_name, target.app_name, platform),
          )
        )
          throw new CommandError("target_changed", "The selected window changed.");
        return windows.some((w) => sameDesktopApp(w.app_name, "ChatGPT", platform));
      };
      const check = async () => {
        if (!(await validate()))
          throw new CommandError("chatgpt_unavailable", "ChatGPT is closed.");
      };
      if (native && !(await validate())) return;
      if (!native) await check();
      const result = await sendInput({
        windowId: target.window_id,
        executable: target.app_name.toLowerCase().replace(/(\.exe)?$/, ".exe"),
        action,
        text: value,
        role,
        signal,
        check,
      });
      if (result === "sent") return cuaActionEnvelope(command, {});
      if (result === "unknown") return cuaActionEnvelope(command, { isError: true });
      if (native && (result === "chatgpt_unavailable" || result === "control_unmatched")) {
        await validate();
        return;
      }
      throw new CommandError(result, "No input was sent.");
    };
    const bringToFront = async (pid: number, windowId: number): Promise<Envelope> => {
      const result = await call("bring_to_front", { pid, window_id: windowId });
      const report = result.structuredContent ?? {};
      if (result.isError || report.escalation) return cuaActionEnvelope(command, result);
      // Windows Cua Driver reports HWNDs instead of a generic action effect.
      const hasHandles =
        "landed_on_target" in report || "target_hwnd" in report || "now_fg_hwnd" in report;
      const matches = (value: unknown) =>
        typeof value === "string" && /^0x[0-9a-f]+$/i.test(value) && Number(value) === windowId;
      const verified = hasHandles
        ? report.landed_on_target === true &&
          matches(report.target_hwnd) &&
          matches(report.now_fg_hwnd)
        : report.effect === "confirmed" || report.effect === "verified";
      if (verified)
        return cuaActionEnvelope(command, {
          ...result,
          structuredContent: { ...report, effect: "confirmed" },
        });
      if (!hasHandles && command === "focus-window") return cuaActionEnvelope(command, result);
      return {
        version: AGENT_DESKTOP_PROTOCOL,
        ok: false,
        command,
        error: {
          code: "focus_not_acquired",
          message: "The selected window could not be verified in the foreground.",
          disposition: { delivery: "delivery_uncertain", retry: "unsafe" },
        },
      };
    };
    const run = async (): Promise<Envelope> => {
      switch (command) {
        case "list-apps": {
          const app = flag(rest, "app")!;
          const pids = [...new Set((await windowsOf(app)).map((window) => window.pid))];
          return envelope({ apps: pids.map((pid) => ({ name: app, pid })) });
        }
        case "list-windows": {
          const windows = (await windowsOf(flag(rest, "app")!)).sort(rankWindows);
          return envelope(
            windows.map((window) => ({
              id: String(window.window_id),
              title: window.title,
              app_name: window.app_name,
              pid: window.pid,
            })),
          );
        }
        case "snapshot": {
          const app = flag(rest, "app")!;
          const windows = await inventory(app, options.useChatGpt === true);
          const window = selectWindow(
            windows.filter((item) => sameDesktopApp(item.app_name, app, platform)),
            flag(rest, "window-id"),
          );
          const chat =
            platform === "win32" &&
            options.useChatGpt &&
            windows.some((item) => sameDesktopApp(item.app_name, "ChatGPT", platform));
          const state = await elementsOf(window);
          const id = publicId(state.snapshotId);
          remember(id, window, state.bounds, state.elements);
          const tree = cuaTree(state.elements, id, state.title, seen.get(id)?.bounds);
          if (chat) {
            seen.get(id)!.chatWindow = { ...window };
            tree.actions = ["press", "focus-window", "type at current focus (headed=true)"];
            tree.children.unshift({
              role: "action",
              name: "Optional append only if one document exists (desktop.act type, headed=true)",
              ref_id: "@" + id + ":chatgpt-document",
            });
          }
          return envelope({
            app: window.app_name,
            window: { id: String(window.window_id) },
            snapshot_id: id,
            complete: state.complete,
            tree: { ...tree, ref_id: "@" + id + ":window" },
          });
        }
        case "find": {
          const window = await windowOf(flag(rest, "app")!, flag(rest, "window-id"));
          const role = flag(rest, "role")?.toLowerCase();
          const name = flag(rest, "name");
          const search = flag(rest, "text");
          const exact = rest.includes("--exact");
          const same = (value: string | undefined, wanted: string) =>
            !!value &&
            (exact ? value === wanted : value.toLowerCase().includes(wanted.toLowerCase()));
          const state = await elementsOf(window, name ?? search);
          const id = publicId(state.snapshotId);
          remember(id, window, state.bounds, state.elements);
          if (platform === "win32" && options.useChatGpt) seen.get(id)!.chatWindow = { ...window };
          const matches = state.elements.filter(
            (element) =>
              (!role || element.role?.toLowerCase() === role) &&
              (!name || same(element.label, name)) &&
              (!search || same(element.label, search) || same(element.value, search)),
          );
          return envelope({
            snapshot_id: id,
            matches: matches.slice(0, 50).map((element) => {
              const row = element.element_token?.split(":")[1];
              return {
                ref_id: row ? `@${id}:${row}` : null,
                role: element.role ?? "unknown",
                ...(element.label ? { name: element.label.slice(0, 4000) } : {}),
                value: element.value?.slice(0, 16000) ?? null,
                states: [
                  ...(element.enabled === false ? ["disabled"] : []),
                  ...(element.selected ? ["selected"] : []),
                ],
                interactive: (element.actions?.length ?? 0) > 0,
              };
            }),
            truncated: matches.length > 50 || !state.complete,
          });
        }
        case "screenshot": {
          const window = await windowOf(flag(rest, "app")!, flag(rest, "window-id"));
          const result = await observe("get_window_state", {
            pid: window.pid,
            window_id: window.window_id,
            include_accessibility_tree: false,
            display_only: true,
            max_image_dimension: SCREENSHOT_MAX_DIMENSION,
          });
          const image = result.content?.find((part) => part.type === "image" && part.data);
          if (!image?.data || image.mimeType !== "image/png")
            throw new CommandError("invalid_image", "cua-driver returned no PNG screenshot.");
          return envelope({ data: image.data, format: "png", ...pngSize(image.data) });
        }
        case "wait": {
          const target = located(flag(rest, "element") ?? "");
          const predicate = flag(rest, "predicate");
          // shortcut: the driver has no on-screen predicate, so "visible" waits for existence; add one when verify_state gains it.
          const expect: Record<string, boolean> =
            predicate === "enabled" ? { enabled: true } : { exists: true };
          const timeout = Math.min(10000, Math.max(0, Number(flag(rest, "timeout")) || 0));
          // The selector matches by role and label, so without either it names no element.
          if (!target.element.role && !target.element.label)
            throw new CommandError(
              "state_unknown",
              "The element has no role or label to wait on; take a snapshot and wait on another element.",
            );
          const { status, index } = await verify(target, expect, timeout);
          // A same-named control elsewhere must not satisfy a wait on this exact row.
          if (status === "satisfied" && index !== target.row)
            throw new CommandError(
              "state_unknown",
              "The state could not be read for this exact element.",
            );
          if (status !== "satisfied")
            throw new CommandError(
              "timeout",
              `The element did not become ${predicate} within ${timeout} ms (${status}).`,
            );
          return envelope({ found: true, predicate });
        }
        case "launch": {
          const target = positional(rest)[0];
          const absolute = /^[a-z]:[\\/]/i.test(target) || target.startsWith("\\\\");
          return cuaActionEnvelope(
            command,
            await call("launch_app", absolute ? { path: target } : await launchTarget(target)),
          );
        }
        case "clipboard-get": {
          const result = await observe("clipboard_read", { include_text: true });
          const value = result.structuredContent?.text;
          return envelope(
            typeof value === "string" && value !== ""
              ? { type: "text", text: value.slice(0, 10000) }
              : { type: "text", found: false },
          );
        }
        case "clipboard-set":
          if (rest.some((part) => /^--(?:file-url|image)=/.test(part)))
            throw new CommandError(
              "unsupported_command",
              "Cua Driver copies only text. Choose agent-desktop in Computer use to copy files.",
            );
          return cuaActionEnvelope(
            command,
            await call("clipboard_write", { text: positional(rest)[0] }),
          );
        case "clipboard-clear":
          return cuaActionEnvelope(command, await call("clipboard_write", { text: "" }));
        case "press": {
          const window = await windowOf(
            flag(rest, "app")!,
            flag(rest, "window-id"),
            flag(rest, "expected-pid"),
          );
          const keys = cuaKeys(positional(rest)[0] ?? "");
          const ref = flag(rest, "observed-ref");
          if (ref) windowToken(ref, window);
          if (!keys.length) throw new CommandError("invalid_key", "No key was given.");
          // The aliases turn Cmd into Win and Option into Alt, so check the chord actually sent.
          if (isForbiddenDesktopShortcut(keys.join("+"), "win32"))
            throw new CommandError("invalid_key", "Alt+F4 and Win+L stay blocked.");
          if (
            headed &&
            ref &&
            options.useChatGpt &&
            seen.get(ref.slice(1).split(":")[0])?.chatWindow
          ) {
            const chord = chatGptKeys(keys);
            if (chord) {
              const result = await throughChat(ref, "press", chord);
              if (result) return result;
            }
          }
          const target = { pid: window.pid, window_id: window.window_id };
          const mode = headed ? { delivery_mode: "foreground" } : {};
          return cuaActionEnvelope(
            command,
            await (keys.length === 1
              ? call("press_key", { ...target, key: keys[0], ...mode })
              : call("hotkey", { ...target, keys, ...mode })),
          );
        }
        case "focus-window": {
          const window = await windowOf(
            flag(rest, "app")!,
            flag(rest, "window-id"),
            flag(rest, "expected-pid"),
          );
          const ref = flag(rest, "observed-ref");
          if (ref) windowToken(ref, window);
          return bringToFront(window.pid, window.window_id);
        }
        case "minimize-window":
        case "maximize-window":
        case "restore-window":
        case "close-window": {
          if (!byPilot || platform !== "win32")
            throw new CommandError(
              "unsupported_action",
              `"${command}" requires ByPilot on Windows.`,
            );
          const window = await windowOf(
            flag(rest, "app")!,
            flag(rest, "window-id"),
            flag(rest, "expected-pid"),
          );
          const ref = flag(rest, "observed-ref");
          if (ref) windowToken(ref, window);
          const action = command.replace("-window", "") as
            | "minimize"
            | "maximize"
            | "restore"
            | "close";
          const result = await byPilot.windowAction({
            windowId: String(window.window_id),
            pid: window.pid,
            app: window.app_name,
            action,
          });
          if (!result.ok)
            throw new CommandError(
              result.code ?? "window_action_failed",
              result.message ?? `Could not ${action} the selected window.`,
            );
          return envelope({
            summary: result.message ?? `Window ${action} completed.`,
            disposition: {
              delivery:
                result.delivery ??
                (result.verified ? "delivered_verified" : "delivered_unverified"),
              retry: "unsafe",
            },
          });
        }
      }
      if (UNSUPPORTED[command]) throw new CommandError("unsupported_action", UNSUPPORTED[command]);
      const mode = headed ? { delivery_mode: "foreground" } : {};
      if (command === "drag") {
        const fromRef = flag(rest, "from") ?? "";
        actionToken(fromRef);
        const from = located(fromRef);
        const to = located(flag(rest, "to") ?? "");
        if (from.pid !== to.pid || from.windowId !== to.windowId)
          throw new CommandError("cross_window_drag", "Both drag ends must be in one window.");
        const [start, end] = [await screenPoint(from), await screenPoint(to)];
        const front = await bringToFront(from.pid, from.windowId);
        if (!front.ok) return front;
        return cuaActionEnvelope(
          command,
          await call("drag", {
            scope: "desktop",
            from_x: start.x,
            from_y: start.y,
            to_x: end.x,
            to_y: end.y,
            delivery_mode: "foreground",
          }),
        );
      }
      const [ref, value] = positional(rest);
      if (command === "type" && (ref?.endsWith(":chatgpt-document") || ref?.endsWith(":window"))) {
        if (options.useChatGpt) {
          const result = await throughChat(ref, ref.endsWith(":window") ? "type" : "append", value);
          if (result) return result;
        }
        if (ref.endsWith(":window") && headed && byPilot && platform === "win32") {
          const id = ref.slice(1).split(":")[0];
          const snap = seen.get(id);
          if (!snap) throw new CommandError("stale_element_token", "Observe the window again.");
          const result = await byPilot.pointerAction({
            target: "window",
            windowId: String(snap.windowId),
            pid: snap.pid,
            action: "type",
            text: value ?? "",
          });
          if (!result.ok)
            throw new CommandError(
              result.code ?? "type_failed",
              result.message ?? "Could not type into the target window.",
            );
          return envelope({
            summary: result.message ?? "Typed into window.",
            disposition: {
              delivery: result.delivery ?? "delivered_verified",
              retry: "unsafe",
            },
          });
        }
      }
      const element_token = actionToken(ref);
      switch (command) {
        case "hover": {
          const target = located(ref);
          const point = await screenPoint(target);
          const front = await bringToFront(target.pid, target.windowId);
          if (!front.ok) return front;
          return cuaActionEnvelope(
            command,
            await call("move_cursor", { scope: "desktop", ...point }),
          );
        }
        case "check":
        case "uncheck": {
          const target = located(ref);
          if (!target.element.actions?.includes("toggle"))
            throw new CommandError("not_toggleable", "The element is not a checkbox or toggle.");
          const wanted = { selected: command === "check" };
          const before = await verify(target, wanted, 0);
          // The selector matches by role and label; act only when it resolved to this exact row.
          if (before.index !== target.row || before.status === "unknown")
            throw new CommandError(
              "state_unknown",
              "The toggle state could not be read for this exact element.",
            );
          if (before.status === "satisfied")
            return envelope({
              summary: `Already ${command === "check" ? "checked" : "unchecked"}.`,
              disposition: { delivery: "not_delivered", retry: "safe" },
            });
          const clicked = cuaActionEnvelope(
            command,
            await call("click", { element_token, ...mode }),
          );
          if (!clicked.ok) return clicked;
          const after = await verify(target, wanted, 3000);
          return after.status === "satisfied" && after.index === target.row
            ? envelope({
                summary: command === "check" ? "Checked." : "Unchecked.",
                disposition: { delivery: "delivered_verified", retry: "unsafe" },
              })
            : clicked;
        }
        case "click": {
          if (headed && options.useChatGpt) {
            const target = located(ref);
            const { role, label, enabled } = target.element;
            if (
              target.chatWindow &&
              role &&
              label &&
              enabled !== false &&
              [...target.rows.values()].filter((row) => row.role === role && row.label === label)
                .length === 1
            ) {
              const state = await verify(target, { enabled: true }, 0);
              if (state.status === "satisfied" && state.index === target.row) {
                const result = await throughChat(ref, "click", label, role);
                if (result) return result;
              }
            }
          }
          return cuaActionEnvelope(command, await call("click", { element_token, ...mode }));
        }
        case "toggle":
          return cuaActionEnvelope(command, await call("click", { element_token, ...mode }));
        case "double-click":
          return cuaActionEnvelope(
            command,
            await call("click", { element_token, count: 2, ...mode }),
          );
        case "right-click":
          return cuaActionEnvelope(
            command,
            await call("click", { element_token, button: "right", ...mode }),
          );
        case "expand":
          return cuaActionEnvelope(
            command,
            await call("click", { element_token, action: "expand", ...mode }),
          );
        case "set-value":
        case "select":
          return cuaActionEnvelope(
            command,
            await call("set_value", { element_token, value, ...mode }),
          );
        case "clear":
          return cuaActionEnvelope(
            command,
            await call("set_value", { element_token, value: "", ...mode }),
          );
        case "type":
          return cuaActionEnvelope(
            command,
            await call("type_text", { element_token, text: value, ...mode }),
          );
        case "scroll": {
          const amount = flag(rest, "amount");
          return cuaActionEnvelope(
            command,
            await call("scroll", {
              element_token,
              direction: flag(rest, "direction"),
              ...(amount ? { amount: Number(amount) } : {}),
              ...mode,
            }),
          );
        }
      }
      throw new CommandError(
        "unsupported_action",
        `"${command}" is not available with cua-driver.`,
      );
    };
    let result: Envelope;
    try {
      result = await run();
    } catch (error) {
      const failure =
        error instanceof CuaDriverRestarted && !["drag", "hover"].includes(command)
          ? new CommandError("stale_element_token", error.message)
          : error;
      if (!(failure instanceof CommandError)) throw error;
      result = {
        version: AGENT_DESKTOP_PROTOCOL,
        ok: false,
        command,
        error: {
          code: failure.code,
          message: failure.message,
          disposition: { delivery: "not_delivered", retry: "safe" },
        },
      };
    }
    return { stdout: JSON.stringify(result), exitCode: result.ok ? 0 : 1 };
  };
}
