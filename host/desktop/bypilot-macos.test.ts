import { mkdtemp, rm } from "node:fs/promises";
import { encodePng, decodePng } from "../devices/device-frame-fit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { DesktopControlResponseSchema } from "../../src/shared/model/host-contracts/desktop-control";
import {
  ByPilotMacosWorker,
  MACOS_BYPILOT_JXA,
  MACOS_BYPILOT_OCR_JXA,
  cocoaToCoreGraphicsBounds,
  createByPilotMacos,
  macKeyCode,
  macMediaKeyType,
  parsePngDimensions,
  validateMacOpenTarget,
  visionBoxToTopLeft,
  type ByPilotMacosDirEntry,
  type ByPilotMacosExec,
  type ByPilotMacosReadDirFn,
  type ByPilotMacosStatFn,
} from "./bypilot-macos";

function makeFakePng(width: number, height: number, extraBytes = 0): Buffer {
  const header = Buffer.alloc(24 + extraBytes);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

function parsePayloadFromCall(options?: { env?: NodeJS.ProcessEnv }): Record<string, unknown> {
  const raw = options?.env?.BYPILOT_PAYLOAD;
  expect(typeof raw).toBe("string");
  return JSON.parse(raw as string) as Record<string, unknown>;
}

describe("cocoaToCoreGraphicsBounds", () => {
  it("converts single-monitor full frame and visibleFrame with menu bar and dock", () => {
    expect(cocoaToCoreGraphicsBounds({ x: 0, y: 0, width: 1920, height: 1080 }, 1080)).toEqual({
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
    });
    // 25pt menu bar at top, 70pt dock at bottom => visibleFrame y=70, height=985
    expect(cocoaToCoreGraphicsBounds({ x: 0, y: 70, width: 1920, height: 985 }, 1080)).toEqual({
      x: 0,
      y: 25,
      width: 1920,
      height: 985,
    });
  });

  it("converts secondary monitors positioned above, below, left, and right of primary", () => {
    // Above primary (1920x1080 above 1920x1080)
    expect(cocoaToCoreGraphicsBounds({ x: 0, y: 1080, width: 1920, height: 1080 }, 1080)).toEqual({
      x: 0,
      y: -1080,
      width: 1920,
      height: 1080,
    });
    // Below primary (1920x1080 below 1920x1080)
    expect(cocoaToCoreGraphicsBounds({ x: 0, y: -1080, width: 1920, height: 1080 }, 1080)).toEqual({
      x: 0,
      y: 1080,
      width: 1920,
      height: 1080,
    });
    // Left of primary, bottom-aligned (1440x900 left of 1920x1080)
    expect(cocoaToCoreGraphicsBounds({ x: -1440, y: 0, width: 1440, height: 900 }, 1080)).toEqual({
      x: -1440,
      y: 180,
      width: 1440,
      height: 900,
    });
    // Right of primary, top-aligned taller display (2560x1440 right of 1920x1080)
    expect(
      cocoaToCoreGraphicsBounds({ x: 1920, y: -360, width: 2560, height: 1440 }, 1080),
    ).toEqual({
      x: 1920,
      y: 0,
      width: 2560,
      height: 1440,
    });
  });
});

describe("macKeyCode and macMediaKeyType", () => {
  it("maps letters, digits, navigation, function keys, and punctuation to Events.h keycodes", () => {
    expect(macKeyCode("a")).toBe(0);
    expect(macKeyCode("s")).toBe(1);
    expect(macKeyCode("z")).toBe(6);
    expect(macKeyCode("m")).toBe(46);
    expect(macKeyCode("0")).toBe(29);
    expect(macKeyCode("5")).toBe(23);
    expect(macKeyCode("6")).toBe(22);
    expect(macKeyCode("enter")).toBe(36);
    expect(macKeyCode("return")).toBe(36);
    expect(macKeyCode("tab")).toBe(48);
    expect(macKeyCode("space")).toBe(49);
    expect(macKeyCode("backspace")).toBe(51);
    expect(macKeyCode("escape")).toBe(53);
    expect(macKeyCode("delete")).toBe(117);
    expect(macKeyCode("left")).toBe(123);
    expect(macKeyCode("right")).toBe(124);
    expect(macKeyCode("down")).toBe(125);
    expect(macKeyCode("up")).toBe(126);
    expect(macKeyCode("home")).toBe(115);
    expect(macKeyCode("end")).toBe(119);
    expect(macKeyCode("pageup")).toBe(116);
    expect(macKeyCode("pagedown")).toBe(121);
    expect(macKeyCode("f1")).toBe(122);
    expect(macKeyCode("f12")).toBe(111);
    expect(macKeyCode("f20")).toBe(90);
    expect(macKeyCode("minus")).toBe(27);
    expect(macKeyCode("equal")).toBe(24);
    expect(macKeyCode("comma")).toBe(43);
    expect(macKeyCode("period")).toBe(47);
    expect(macKeyCode("slash")).toBe(44);
    expect(macKeyCode("semicolon")).toBe(41);
    expect(macKeyCode("quote")).toBe(39);
    expect(macKeyCode("bracketleft")).toBe(33);
    expect(macKeyCode("bracketright")).toBe(30);
    expect(macKeyCode("backslash")).toBe(42);
    expect(macKeyCode("backquote")).toBe(50);
    expect(macKeyCode("unknown_key")).toBeUndefined();
    expect(macKeyCode("f24")).toBeUndefined();
  });

  it("maps volume and media keys to macOS NX_KEYTYPE values", () => {
    expect(macMediaKeyType("volume_up")).toBe(0);
    expect(macMediaKeyType("volume_down")).toBe(1);
    expect(macMediaKeyType("volume_mute")).toBe(7);
    expect(macMediaKeyType("media_play_pause")).toBe(16);
    expect(macMediaKeyType("media_next")).toBe(17);
    expect(macMediaKeyType("media_prev")).toBe(18);
    expect(macMediaKeyType("media_stop")).toBe(16);
    expect(macMediaKeyType("enter")).toBeUndefined();
  });
});

describe("parsePngDimensions", () => {
  it("reads width and height from a valid PNG IHDR chunk", () => {
    const png = makeFakePng(2560, 1440);
    expect(parsePngDimensions(png)).toEqual({ width: 2560, height: 1440 });
  });

  it("rejects truncated, non-PNG, non-IHDR, or zero-dimension buffers", () => {
    expect(() => parsePngDimensions(Buffer.alloc(10))).toThrow(/too short/i);
    expect(() => parsePngDimensions(Buffer.alloc(32))).toThrow(/signature/i);
    const badChunk = makeFakePng(100, 100);
    badChunk.write("IDAT", 12, "ascii");
    expect(() => parsePngDimensions(badChunk)).toThrow(/IHDR/i);
    expect(() => parsePngDimensions(makeFakePng(0, 100))).toThrow(/positive/i);
  });
});

/** Runs the fixed JXA script against stubbed OS calls; no event ever leaves the test. */
function jxa(options: { frontPid?: number; windows?: unknown[] } = {}) {
  const events: unknown[][] = [];
  const context = vm.createContext({
    ObjC: {
      import() {},
      unwrap: (value: unknown) => value,
      deepUnwrap: (value: unknown) => value,
      bindFunction() {},
      castRefToObject: (value: unknown) => value,
    },
    $: new Proxy(
      Object.assign((value: unknown) => value, {
        CGEventSourceKeyState: () => false,
        CGPointMake: (x: number, y: number) => ({ x, y }),
      }) as unknown as Record<string | symbol, unknown>,
      { get: (target, key) => target[key] ?? (() => ({})) },
    ),
    Application: () => ({}),
    delay: () => {},
  }) as Record<string, any>;
  vm.runInContext(MACOS_BYPILOT_JXA, context);
  const bounds = { x: 0, y: 0, width: 801, height: 601 };
  context.isScreenLocked = () => false;
  context.getScreens = () => [{ frame: bounds, visibleFrame: bounds }];
  context.getWindowList = () =>
    options.windows ?? [
      {
        kCGWindowNumber: 5,
        kCGWindowOwnerPID: 100,
        kCGWindowLayer: 0,
        kCGWindowBounds: { X: 0, Y: 0, Width: 801, Height: 601 },
      },
    ];
  const verifyCgWindow = context.verifyCgWindow;
  context.verifyCgWindow = () => ({ ok: true, pid: 100, bounds });
  context.getFrontmostPid = () => options.frontPid ?? 100;
  context.activatePid = () => {};
  context.currentCursorLocation = () => ({ x: 400, y: 300 });
  context.postMouseEvent = (...args: unknown[]) => events.push(args);
  context.postKeyCode = (...args: unknown[]) => events.push(args);
  return { context, events, verifyCgWindow };
}
const clickInput = { target: "window", windowId: "5", app: "Notes", x: 0.5, y: 0.5 };

describe("macOS JXA delivery", () => {
  it("releases a dragged button even if the cursor query fails", () => {
    const { context, events } = jxa();
    context.currentCursorLocation = () => {
      throw new Error("cursor unavailable");
    };
    expect(() =>
      context.handlePointerAction({
        input: { ...clickInput, action: "drag", toX: 0.6, toY: 0.6, route: [{ x: 0.6, y: 0.6 }] },
      }),
    ).toThrow("cursor unavailable");
    expect(events.map(([type]) => type)).toEqual([5, 1, 2]);
  });
  it("refuses keys for a background document of the foreground process", () => {
    const { context, events } = jxa();
    const [active] = context.getWindowList();
    context.getWindowList = () => [{ ...active, kCGWindowNumber: 6 }, active];
    const result = context.handlePointerAction({
      input: { ...clickInput, action: "press", pressSpec: { keyCode: 36 } },
    });
    expect(result).toMatchObject({ delivery: "not_delivered", code: "target_changed" });
    expect(events).toEqual([]);
  });
  it("draws through every point with the chosen button and releases it where the owner stops", () => {
    const { context, events } = jxa();
    let cursor: unknown = { x: 400, y: 300 };
    context.currentCursorLocation = () => cursor;
    context.postMouseEvent = (...event: unknown[]) => {
      cursor = event[1];
      events.push(event);
    };
    const route = [
      { x: 0.25, y: 0.5 },
      { x: 0.75, y: 1 },
    ];
    const input = { ...clickInput, action: "drag", toX: 0.75, toY: 1, button: "middle", route };
    expect(context.handlePointerAction({ input })).toMatchObject({ ok: true });
    const points = events.map(([, point]) => point as { x: number; y: number });
    expect(events.slice(0, 2).map(([type, , button]) => [type, button])).toEqual([
      [5, 0],
      [25, 2],
    ]);
    expect(new Set(events.slice(2, -1).map(([type]) => type))).toEqual(new Set([27]));
    expect(events.at(-1)).toEqual([26, { x: 600, y: 600 }, 2, 1]);
    expect(points).toContainEqual({ x: 200, y: 300 });
    // Finder takes a long jump for a selection instead of a drag.
    for (const [i, { x, y }] of points.slice(2).entries())
      expect(Math.hypot(x - points[i + 1].x, y - points[i + 1].y)).toBeLessThanOrEqual(32);
    events.length = 0;
    context.inputStopped = () => events.length > 2;
    expect(context.handlePointerAction({ input })).toMatchObject({ code: "owner_takeover" });
    expect(events.map(([type]) => type)).toEqual([5, 25, 27, 26]);
  });
  it("bounds the steps of the longest drag", () => {
    const { context } = jxa();
    const corner = (i: number) => ({ x: i % 2 ? 1920 : 0, y: i % 2 ? 1200 : 0 });
    const points = Array.from({ length: 150 }, (_, i) => corner(i + 1));
    const steps = context.pixelRoute(corner(0), points);
    expect(steps.length).toBeLessThanOrEqual(350);
    expect(steps.at(-1)).toEqual(points.at(-1));
  });
  it("waits for a late cursor, and stops for moves that it did not post", () => {
    const { context } = jxa();
    const expected = { x: 400, y: 300 };
    let looks = 0;
    context.currentCursorLocation = () => (++looks < 3 ? { x: 372, y: 300 } : expected);
    context.mouseMoves = () => 5;
    expect(context.cursorTaken(expected, 5)).toBeNull();
    const away = { x: 430, y: 300 };
    context.currentCursorLocation = () => away;
    expect(context.cursorTaken(expected, 5)).toBe(away);
    context.currentCursorLocation = () => expected;
    context.mouseMoves = () => 7;
    expect(context.cursorTaken(expected, 5)).toBeNull();
    context.mouseMoves = () => 8;
    expect(context.cursorTaken(expected, 5)).toBe(expected);
  });
  it("puts back the modifier keys that the owner holds", () => {
    const shift = 0x20020;
    for (const [before, during, after] of [
      [0, null, 0],
      [shift, null, shift],
      [0, shift, shift],
      [shift, 0, 0],
    ]) {
      const { context } = jxa();
      let state = before;
      let changes = 1;
      Object.assign(context.$, {
        CGEventSourceFlagsState: () => state,
        CGEventSourceCounterForEventType: () => changes,
        CGEventGetFlags: () => 0,
        CGEventSetFlags: (_event: unknown, flags: number) => (state = flags!),
      });
      context.setModifiers({}, 0x00100000);
      expect(state).toBe(0x00100000);
      if (during !== null) {
        state = 0x00100000 | during!;
        changes++;
      }
      context.restoreModifiers();
      expect(state).toBe(after);
    }
  });
  it("restores modifier keys after a failed input too", () => {
    const { context } = jxa();
    context.$.NSProcessInfo = {
      processInfo: {
        environment: { objectForKey: () => JSON.stringify({ op: "pointerAction", input: {} }) },
      },
    };
    context.handlePointerAction = () => {
      throw new Error("lost");
    };
    context.restoreModifiers = vi.fn();
    expect(JSON.parse(context.run())).toMatchObject({ ok: false, message: "lost" });
    expect(context.restoreModifiers).toHaveBeenCalledOnce();
  });
  it("finds the key for a character in the active layout", () => {
    const { context } = jxa();
    // Turkish Q: "i" is where a US keyboard has the quote, and "/" is Shift+7.
    const keys: Record<number, [string, string]> = {
      34: ["ı", "I"],
      39: ["i", "İ"],
      26: ["7", "/"],
    };
    context.$.CGEventCreateKeyboardEvent = (_source: unknown, code: number) => code;
    context.$.NSEvent = {
      eventWithCGEvent: (code: number) => ({
        charactersByApplyingModifiers: (flags: number) => keys[code]?.[flags & 0x00020000 ? 1 : 0],
      }),
    };
    const command = 0x00100000;
    expect(context.keyCodeFor("i", 34, command)).toEqual({ code: 39, flags: command });
    expect(context.keyCodeFor("/", 44, 0)).toEqual({ code: 26, flags: 0x00020000 });
    expect(context.keyCodeFor("7", 26, 0)).toEqual({ code: 26, flags: 0 });
    expect(context.keyCodeFor(undefined, 36, 0)).toEqual({ code: 36, flags: 0 });
  });
  it("accepts a list or sheet that hangs on the target and no other window of the app", () => {
    const { context } = jxa();
    const [target] = context.getWindowList();
    const list = { ...target, kCGWindowNumber: 6, kCGWindowLayer: 101 };
    const press = { ...clickInput, action: "press", pressSpec: { kind: "key", keyCode: 36 } };
    const click = { ...clickInput, action: "click" };
    context.getWindowList = () => [list, target];
    for (const [parents, ok] of [
      [{ 6: 5 }, true],
      [{ 6: 8, 8: 5 }, true],
      [{ 6: 7 }, false],
      [{ 6: 0 }, false],
      [{}, false],
    ]) {
      context.windowParents = () => parents;
      for (const input of [press, click])
        expect(Boolean(context.handlePointerAction({ input }).ok)).toBe(ok);
    }
    list.kCGWindowOwnerPID = 7;
    context.windowParents = () => ({ 6: 5 });
    expect(context.handlePointerAction({ input: click })).toMatchObject({ code: "target_changed" });
  });
  it("acts on the window with the exact number, not on one with the same title and place", () => {
    const { context } = jxa();
    const windows = [{ number: 8 }, { number: 5 }];
    context.axApp = () => "app";
    context.axAttr = (_node: unknown, key: string) =>
      key === "AXWindows"
        ? { count: windows.length, objectAtIndex: (i: number) => windows[i] }
        : windows[0];
    context.axWindowNumber = (win: { number: number }) => String(win.number);
    expect(context.axWindow(100, "5")).toBe(windows[1]);
    expect(context.axWindow(100, "6")).toBeNull();
    expect(context.handleWindowAction({ input: { windowId: "6", action: "close" } })).toMatchObject(
      { ok: false, delivery: "not_delivered" },
    );
  });
  it("turns assistive mode off while it sets the bounds, also when that fails", () => {
    const { context } = jxa();
    const calls: unknown[] = [];
    context.axApp = () => "app";
    context.axValue = () => true;
    context.axSet = (...args: unknown[]) => calls.push(args[2]);
    context.setAxPair = (_win: unknown, key: string) => {
      calls.push(key);
      if (key === "AXSize") throw new Error("gone");
    };
    expect(() => context.setWindowRect(100, {}, { x: 1, y: 2, width: 3, height: 4 })).toThrow(
      "gone",
    );
    expect(calls).toEqual([false, "AXPosition", "AXSize", true]);
  });
  it("lists an untitled window under the name of its app, but not each popover", () => {
    const { context, verifyCgWindow } = jxa();
    const [window] = context.getWindowList();
    const entry = { ...window, kCGWindowOwnerName: "System Settings", kCGWindowAlpha: 1 };
    context.getWindowList = () => [{ ...entry, kCGWindowNumber: 6 }, entry];
    context.windowParents = () => ({ 6: 5, 5: 0 });
    context.axApp = () => null;
    context.axAttr = () => null;
    expect(context.handleListWindows({}).windows).toMatchObject([
      { id: "5", title: "System Settings" },
    ]);
    context.getWindowList = () => [{ ...entry, kCGWindowNumber: 6, kCGWindowLayer: 101 }, entry];
    expect(context.handleListWindows({}).windows[0]).toMatchObject({
      id: "6",
      title: "System Settings",
      transientFor: "5",
    });
    // The check before an input compares against the listed title.
    expect(verifyCgWindow("5")).toMatchObject({ ok: true, title: "System Settings" });
  });
  it.each(["pasted", "failed", "copied"])(
    "restores the clipboard after a paste (%s)",
    (outcome) => {
      const { context } = jxa();
      let changes = 1;
      let content: unknown = "old";
      context.$.NSPasteboard = {
        generalPasteboard: {
          get changeCount() {
            return changes;
          },
          get clearContents() {
            content = null;
            return ++changes;
          },
          setStringForType: (text: unknown) => (content = text),
          writeObjects: (items: { text: unknown }) => (content = items.text),
        },
      };
      context.copyPasteboard = () => ({ count: 1, text: content });
      context.keyCodeFor = () => ({ code: 9, flags: 0 });
      context.postKeyCode = () => {
        expect(content).toBe("new");
        if (outcome === "failed") throw new Error("lost");
        if (outcome === "copied") [content, changes] = ["newer", changes + 1];
        return true;
      };
      const paste = () =>
        context.handlePointerAction({
          input: { target: "window", windowId: "5", app: "Notes", action: "paste", text: "new" },
        });
      if (outcome === "failed") expect(paste).toThrow("lost");
      else expect(paste()).toMatchObject({ ok: true });
      expect(content).toBe(outcome === "copied" ? "newer" : "old");
    },
  );
  it("holds modifier keys only for their own action and always releases a held button", () => {
    const { context, events } = jxa();
    const flags: number[] = [];
    context.postMouseEvent = (type: number) => {
      flags.push(context.heldFlags);
      events.push([type]);
    };
    context.handlePointerAction({
      input: { ...clickInput, action: "click", modifiers: ["shift", "win"] },
    });
    expect(new Set(flags)).toEqual(new Set([0x00120000]));
    flags.length = 0;
    context.handlePointerAction({ input: { ...clickInput, action: "click" } });
    expect(new Set(flags)).toEqual(new Set([0]));
    events.length = 0;
    let waited = 0;
    context.delay = (seconds: number) => (waited += seconds);
    context.inputStopped = () => waited > 0.5;
    context.handlePointerAction({ input: { ...clickInput, action: "click", holdMs: 8000 } });
    expect(events.map(([type]) => type)).toEqual([5, 1, 2]);
    expect(waited).toBeLessThan(1);
  });
  it.each(["click", "double-click", "drag", "type", "press", "paste"])(
    "posts nothing for a %s when the target never comes to the front",
    (action) => {
      const { context, events } = jxa({ frontPid: 999 });
      const result = context.handlePointerAction({
        input: {
          ...clickInput,
          action,
          toX: 0.6,
          toY: 0.6,
          route: [{ x: 0.6, y: 0.6 }],
          text: "x",
          pressSpec: {},
        },
      });
      expect(result).toMatchObject({ delivery: "not_delivered", code: "target_changed" });
      expect(events).toEqual([]);
    },
  );

  it("posts nothing when another app covers the point, ignoring system layers", () => {
    const window = (pid: number, layer: number) => ({
      kCGWindowNumber: pid === 100 ? 5 : pid,
      kCGWindowOwnerPID: pid,
      kCGWindowLayer: layer,
      kCGWindowBounds: { X: 0, Y: 0, Width: 801, Height: 601 },
    });
    const covered = jxa({ windows: [window(7, 3), window(100, 0)] });
    expect(
      covered.context.handlePointerAction({ input: { ...clickInput, action: "click" } }),
    ).toMatchObject({ code: "target_changed" });
    expect(covered.events).toEqual([]);
    const dock = jxa({ windows: [window(7, 20), window(100, 0)] });
    expect(
      dock.context.handlePointerAction({ input: { ...clickInput, action: "click" } }),
    ).toMatchObject({ ok: true });
  });

  it.each(["click", "double-click", "right-click", "middle-click", "drag", "scroll"])(
    "does not claim a %s was verified",
    (action) => {
      const { context } = jxa();
      let cursor: unknown = { x: 400, y: 300 };
      context.currentCursorLocation = () => cursor;
      context.postMouseEvent = (_type: number, point: unknown) => (cursor = point);
      const input = {
        ...clickInput,
        action,
        toX: 0.6,
        toY: 0.6,
        route: [{ x: 0.6, y: 0.6 }],
        direction: "down",
        amount: 3,
      };
      expect(context.handlePointerAction({ input })).toMatchObject({
        ok: true,
        verified: false,
        delivery: "delivered_unverified",
      });
    },
  );

  it("does not claim key input was verified", () => {
    const { context } = jxa();
    context.postUnicodeText = () => "ok";
    for (const input of [
      { action: "type", text: "x" },
      { action: "press", pressSpec: { kind: "key", keyCode: 0, modifiers: [] } },
    ])
      expect(context.handlePointerAction({ input: { ...clickInput, ...input } })).toMatchObject({
        verified: false,
        delivery: "delivered_unverified",
      });
  });

  it.each([
    { action: "maximize" },
    { action: "snap", position: "left" },
    { action: "move", x: 200, y: 150 },
    { action: "resize", width: 400, height: 300 },
    { action: "restore" },
    { action: "move-to-monitor", monitor: 0 },
  ])("verifies $action only from the bounds it reads back", (input) => {
    const { context } = jxa();
    for (const obeys of [true, false]) {
      let rect = {
        x: 5,
        y: 5,
        ...(obeys ? { width: 801, height: 601 } : { width: 100, height: 100 }),
      };
      context.axWindow = () => ({});
      context.axSet = () => true;
      context.axValue = () => false;
      context.windowRect = () => rect;
      context.setWindowRect = (_pid: number, _win: unknown, next: object) => {
        if (obeys) rect = { ...rect, ...next };
      };
      const result = context.handleWindowAction({
        input: { windowId: "5", ...input },
      });
      expect(result.verified).toBe(obeys);
      expect(result.delivery).toBe(obeys ? "delivered_verified" : "delivered_unverified");
    }
  });
});

describe("validateMacOpenTarget", () => {
  const existingFileStat = vi.fn(async () => ({ isFile: () => true, isDirectory: () => false }));

  it("allows http/https URLs and existing folders/documents", async () => {
    await expect(validateMacOpenTarget("https://example.com/install.sh")).resolves.toEqual({
      kind: "url",
      target: "https://example.com/install.sh",
    });
    const dir = await mkdtemp(join(tmpdir(), "bypilot-mac-open-"));
    try {
      await expect(validateMacOpenTarget(dir)).resolves.toEqual({ kind: "path", target: dir });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    await expect(
      validateMacOpenTarget("/Users/owner/Documents/notes.pdf", existingFileStat),
    ).resolves.toEqual({
      kind: "path",
      target: "/Users/owner/Documents/notes.pdf",
    });
  });

  it.each([
    "/Users/owner/scripts/run.command",
    "/Users/owner/scripts/deploy.sh",
    "/Users/owner/scripts/auto.scpt",
    "/Users/owner/scripts/auto.applescript",
    "/Users/owner/Downloads/installer.pkg",
    "/Users/owner/Downloads/disk.dmg",
    "/Applications/Calculator.app",
    "/Applications/Calculator.app/",
    "/Users/owner/bin/helper.tool",
    "/Users/owner/bin/build.zsh",
    "javascript:alert(1)",
    "relative/file.pdf",
  ])("rejects unsafe macOS open target: %s", async (target) => {
    await expect(validateMacOpenTarget(target, existingFileStat)).rejects.toThrow();
  });
});

describe("ByPilotMacosWorker", () => {
  it("validates inputs before spawning osascript or open", async () => {
    const exec = vi.fn<ByPilotMacosExec>();
    const pilot = createByPilotMacos({ exec });

    await expect(pilot.listWindows("a".repeat(201))).rejects.toThrow(/200/);
    await expect(pilot.windowAction({ windowId: "bad", action: "focus" })).rejects.toThrow(
      /windowId/i,
    );
    await expect(pilot.windowAction({ windowId: "42", action: "snap" })).rejects.toThrow(
      /position/i,
    );
    await expect(pilot.windowAction({ windowId: "42", action: "move", x: 10 })).rejects.toThrow(
      /y must be/i,
    );
    await expect(
      pilot.windowAction({ windowId: "42", action: "resize", width: 20, height: 200 }),
    ).rejects.toThrow(/width/i);
    await expect(
      pilot.pointerAction({ target: "window", action: "click", x: 0.5, y: 0.5 }),
    ).rejects.toThrow(/windowId/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "click", x: 1.5, y: 0.5 }),
    ).rejects.toThrow(/between 0 and 1/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "drag", x: 0.1, y: 0.2 }),
    ).rejects.toThrow(/toX/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "type", text: "hi\0there" }),
    ).rejects.toThrow(/NUL/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "type", text: "x".repeat(10_001) }),
    ).rejects.toThrow(/10000/);
    await expect(
      pilot.pointerAction({ target: "screen", action: "press", keys: "ctrl+cmd+q" }),
    ).rejects.toThrow(/forbidden/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "press", keys: "cmd+shift+q" }),
    ).rejects.toThrow(/forbidden/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "press", keys: "f24" }),
    ).rejects.toThrow(/Unsupported macOS key/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "scroll", amount: 99 }),
    ).rejects.toThrow(/amount/i);
    await expect(pilot.openTarget({ target: "/Users/owner/evil.command" })).rejects.toThrow(
      /does not exist/i,
    );

    expect(exec).not.toHaveBeenCalled();
  });

  it("lists windows via static JXA + BYPILOT_PAYLOAD and surfaces locked screen errors", async () => {
    const exec = vi.fn<ByPilotMacosExec>(async (file, args, options) => {
      expect(file).toBe("/usr/bin/osascript");
      expect(args).toEqual(["-l", "JavaScript", "-e", MACOS_BYPILOT_JXA]);
      const payload = parsePayloadFromCall(options);
      if (payload.app === "Locked") {
        return {
          stdout: JSON.stringify({
            ok: false,
            code: "screen_locked",
            message: "Desktop presence is locked.",
          }),
        };
      }
      return {
        stdout: JSON.stringify({
          ok: true,
          windows: [
            {
              id: "1024",
              title: "Release Notes",
              app: "Notes",
              pid: 512,
              minimized: false,
              maximized: false,
              foreground: true,
              bounds: { x: 100, y: 80, width: 900, height: 700 },
            },
          ],
        }),
      };
    });

    const pilot = new ByPilotMacosWorker({ exec });
    const wins = await pilot.listWindows("Notes");
    expect(wins).toHaveLength(1);
    expect(wins[0]).toMatchObject({ id: "1024", app: "Notes", foreground: true });

    await expect(pilot.listWindows("Locked")).rejects.toThrow(/Desktop presence is locked/i);
  });

  it("executes windowAction operations and preserves unverified close results", async () => {
    const seenPayloads: Record<string, unknown>[] = [];
    const exec = vi.fn<ByPilotMacosExec>(async (_file, _args, options) => {
      const payload = parsePayloadFromCall(options);
      seenPayloads.push(payload);
      const input = payload.input as { action: string };
      if (input.action === "close") {
        return {
          stdout: JSON.stringify({
            ok: true,
            verified: false,
            delivery: "delivered_unverified",
            code: "delivered_unverified",
            message: "Close request sent; window is still open.",
          }),
        };
      }
      return {
        stdout: JSON.stringify({ ok: true, verified: true, delivery: "delivered_verified" }),
      };
    });

    const pilot = createByPilotMacos({ exec });
    await expect(
      pilot.windowAction({
        windowId: "1024",
        pid: 512,
        app: "Notes",
        action: "snap",
        position: "right",
      }),
    ).resolves.toEqual({ ok: true, verified: true, delivery: "delivered_verified" });

    await expect(
      pilot.windowAction({ windowId: "1024", action: "move", x: 50, y: 60 }),
    ).resolves.toEqual({ ok: true, verified: true, delivery: "delivered_verified" });

    await expect(
      pilot.windowAction({ windowId: "1024", action: "resize", width: 800, height: 600 }),
    ).resolves.toEqual({ ok: true, verified: true, delivery: "delivered_verified" });

    const closeRes = await pilot.windowAction({ windowId: "1024", action: "close" });
    expect(closeRes).toMatchObject({
      ok: true,
      verified: false,
      delivery: "delivered_unverified",
    });
    expect(seenPayloads).toHaveLength(4);
  });

  it("captures and shields screen and helper PNGs in memory with a single Vision call per frame", async () => {
    const png = await encodePng(960, 540, new Uint8Array(960 * 540 * 3).fill(255));
    const exec = vi.fn<ByPilotMacosExec>(async (file, args, options) => {
      expect(file).toBe("/usr/bin/osascript");
      expect(args[3]).toBe(MACOS_BYPILOT_OCR_JXA);
      const payload = parsePayloadFromCall(options);
      if (options?.timeoutMs === 180_000) return { stdout: "" };
      if (payload.helper) {
        expect(options?.input).toEqual(png);
        expect(JSON.stringify(payload)).not.toContain(png.toString("base64"));
      } else expect(payload.input).toMatchObject({ monitor: 0, maxDimension: 1280 });
      return {
        stdout: JSON.stringify({
          ok: true,
          width: 960,
          height: 540,
          monitor: 0,
          windows: [],
          bounds: { x: 0, y: 0, width: 2560, height: 1440 },
          data: png.toString("base64"),
          observations: [
            {
              text: "4111 1111 1111 1111",
              origin: { x: 0.2, y: 0.7 },
              size: { width: 0.2, height: 0.2 },
            },
          ],
        }),
      };
    });
    const pilot = createByPilotMacos({ exec });
    const screen = await pilot.captureScreen({ monitor: 0, maxDimension: 1280 });
    expect(screen).toMatchObject({
      width: 960,
      height: 540,
      monitor: 0,
      masked: true,
      bounds: { x: 0, y: 0, width: 2560, height: 1440 },
    });
    const data = await pilot.maskWindowImage({
      data: png.toString("base64"),
      width: 960,
      height: 540,
    });
    expect(data).toBe(screen.data);
    const pixels = await decodePng(Buffer.from(data, "base64"));
    expect(pixels?.data[(108 * 960 + 288) * 3]).toBe(0);
    expect(pixels?.data[(432 * 960 + 288) * 3]).toBe(255);
    // The first call is the one that prepares text recognition.
    expect(exec).toHaveBeenCalledTimes(3);
  });

  it("prepares text recognition once in the background and answers other calls meanwhile", async () => {
    vi.useFakeTimers();
    try {
      let prepared = (_value: { stdout: string }) => {};
      const exec = vi.fn<ByPilotMacosExec>(async (_file, _args, options) => {
        const payload = parsePayloadFromCall(options);
        if (payload.op === "listWindows")
          return { stdout: JSON.stringify({ ok: true, windows: [] }) };
        if (options?.timeoutMs === 180_000)
          return new Promise<{ stdout: string }>((resolve) => (prepared = resolve));
        return { stdout: JSON.stringify({ ok: false }) };
      });
      const pilot = createByPilotMacos({ exec });
      for (let i = 0; i < 2; i++) {
        const capture = expect(pilot.captureScreen()).rejects.toThrow(/preparing text recognition/);
        await expect(pilot.listWindows()).resolves.toEqual([]);
        await vi.advanceTimersByTimeAsync(3_000);
        await capture;
      }
      expect(exec.mock.calls.filter(([, , o]) => o?.timeoutMs === 180_000)).toHaveLength(1);
      prepared({ stdout: "" });
      await expect(pilot.captureScreen()).rejects.toThrow(/masking failed/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a capture without Vision evidence", async () => {
    const pilot = createByPilotMacos({
      exec: async () => ({
        stdout: JSON.stringify({
          ok: true,
          data: "raw",
          width: 10,
          height: 10,
          windows: [],
          monitor: 0,
          bounds: { x: 0, y: 0, width: 10, height: 10 },
        }),
      }),
    });
    await expect(pilot.captureScreen()).rejects.toThrow(/masking failed/);
  });

  it("dispatches pointerAction click, drag takeover, scroll, Unicode type, press, and media keys", async () => {
    const payloads: Record<string, unknown>[] = [];
    const exec = vi.fn<ByPilotMacosExec>(async (_file, _args, options) => {
      const raw = options?.env?.BYPILOT_PAYLOAD ?? "";
      // Verify BYPILOT_PAYLOAD is strictly ASCII even for Turkish Unicode text
      expect(/^[\x20-\x7e]+$/.test(raw)).toBe(true);
      const payload = JSON.parse(raw) as Record<string, unknown>;
      payloads.push(payload);
      const input = payload.input as { action: string };
      if (input.action === "drag") {
        return {
          stdout: JSON.stringify({
            ok: false,
            verified: false,
            delivery: "not_delivered",
            code: "owner_takeover",
            message: "Stopped because you moved the mouse or pressed Escape.",
          }),
        };
      }
      return {
        stdout: JSON.stringify({ ok: true, verified: true, delivery: "delivered_verified" }),
      };
    });

    const pilot = createByPilotMacos({ exec });

    await expect(
      pilot.pointerAction({ target: "window", windowId: "1024", action: "click", x: 0.5, y: 0.5 }),
    ).resolves.toMatchObject({ ok: true, verified: true });

    await expect(
      pilot.pointerAction({
        target: "screen",
        monitor: 0,
        action: "drag",
        x: 0.1,
        y: 0.2,
        toX: 0.8,
        toY: 0.9,
      }),
    ).resolves.toMatchObject({
      ok: false,
      verified: false,
      delivery: "not_delivered",
      code: "owner_takeover",
    });

    await expect(
      pilot.pointerAction({ target: "screen", action: "scroll", x: 0.5, y: 0.5 }),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      pilot.pointerAction({
        target: "window",
        windowId: "1024",
        action: "type",
        text: "Merhaba ğüşıöçİı",
      }),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      pilot.pointerAction({
        target: "window",
        windowId: "1024",
        action: "press",
        keys: "Cmd+Shift+S",
      }),
    ).resolves.toMatchObject({ ok: true });

    await expect(
      pilot.pointerAction({ target: "screen", action: "press", keys: "volume_up" }),
    ).resolves.toMatchObject({ ok: true });

    const scrollInput = payloads[2].input as { direction: string; amount: number };
    expect(scrollInput).toMatchObject({ direction: "down", amount: 3 });

    const typeInput = payloads[3].input as { text: string };
    expect(typeInput.text).toBe("Merhaba ğüşıöçİı");

    const pressInput = payloads[4].input as {
      pressSpec: { kind: string; keyCode: number; modifiers: string[] };
    };
    expect(pressInput.pressSpec).toEqual({
      kind: "key",
      keyCode: 1,
      char: "s",
      modifiers: ["win", "shift"],
    });

    const mediaInput = payloads[5].input as {
      pressSpec: { kind: string; mediaKeyType: number };
    };
    expect(mediaInput.pressSpec).toEqual({ kind: "media", mediaKeyType: 0 });
    await pilot.pointerAction({ target: "screen", action: "press", keys: "plus" });
    expect(payloads[6].input).toMatchObject({ action: "type", text: "+" });
    await pilot.pointerAction({ target: "screen", action: "press", keys: "Cmd++" });
    expect(payloads[7].input).toMatchObject({
      action: "press",
      pressSpec: { keyCode: 69, modifiers: ["win"] },
    });
  });

  it("opens validated URLs and documents via /usr/bin/open -- and handles failures", async () => {
    const exec = vi.fn<ByPilotMacosExec>(async (file, args) => {
      expect(file).toBe("/usr/bin/open");
      expect(args[0]).toBe("--");
      if (args[1].includes("fail")) {
        throw Object.assign(new Error("LSOpenURLsWithRole failed"), { code: 1 });
      }
      return { stdout: "" };
    });

    const pilot = createByPilotMacos({
      exec,
      statPath: async () => ({ isFile: () => true, isDirectory: () => false }),
    });

    await expect(pilot.openTarget({ target: "https://example.com/docs" })).resolves.toEqual({
      ok: true,
      verified: true,
      delivery: "delivered_verified",
    });

    await expect(pilot.openTarget({ target: "/Users/owner/report.pdf" })).resolves.toEqual({
      ok: true,
      verified: true,
      delivery: "delivered_verified",
    });

    await expect(pilot.openTarget({ target: "https://example.com/fail" })).resolves.toMatchObject({
      ok: false,
      verified: false,
      delivery: "not_delivered",
      code: "open_failed",
    });

    pilot.close();
  });

  it("rejects execution on non-darwin platforms when no custom exec mock is provided", async () => {
    const worker = createByPilotMacos({
      platform: "win32",
      statPath: async () => ({ isFile: () => true, isDirectory: () => false }),
    });
    await expect(worker.listWindows()).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(worker.windowAction({ windowId: "1", action: "focus" })).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(worker.captureScreen()).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(
      worker.pointerAction({ target: "screen", action: "click", x: 0.5, y: 0.5 }),
    ).rejects.toThrow("ByPilot macOS engine is only supported on macOS.");
    await expect(worker.openTarget({ target: "https://example.com" })).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(worker.ocrScreen()).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(worker.listApps()).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(worker.findFiles({ query: "report" })).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(worker.listMonitors()).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(worker.systemAction({ action: "status" })).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
    await expect(worker.systemAction({ action: "set-brightness", level: 50 })).rejects.toThrow(
      "ByPilot macOS engine is only supported on macOS.",
    );
  });
});

describe("visionBoxToTopLeft", () => {
  it("converts Vision bottom-left normalized bounding boxes to top-left center coordinates", () => {
    // Top-left corner in Vision (y near 1) => y near 0 in top-left coords
    expect(
      visionBoxToTopLeft({ origin: { x: 0, y: 0.8 }, size: { width: 0.2, height: 0.2 } }),
    ).toEqual({ x: 0.1, y: 0.1, width: 0.2, height: 0.2 });

    // Bottom-right corner in Vision (y = 0) => y near 1 in top-left coords
    expect(
      visionBoxToTopLeft({ origin: { x: 0.8, y: 0 }, size: { width: 0.2, height: 0.2 } }),
    ).toEqual({ x: 0.9, y: 0.9, width: 0.2, height: 0.2 });

    // Asymmetric box in lower-left quadrant
    expect(
      visionBoxToTopLeft({ origin: { x: 0.1, y: 0.2 }, size: { width: 0.4, height: 0.2 } }),
    ).toEqual({ x: 0.3, y: 0.7, width: 0.4, height: 0.2 });
  });

  it("clamps out-of-range values into [0, 1] without negative zero", () => {
    const clamped = visionBoxToTopLeft({
      origin: { x: -0.2, y: 1.2 },
      size: { width: 0.1, height: 0.1 },
    });
    expect(clamped).toEqual({ x: 0, y: 0, width: 0.1, height: 0.1 });
    expect(Object.is(clamped.x, -0)).toBe(false);
    expect(Object.is(clamped.y, -0)).toBe(false);
  });
});

describe("ByPilotMacosWorker extended capabilities", () => {
  it("ranks query matches after Vision OCR in one process", async () => {
    const exec = vi.fn<ByPilotMacosExec>(async (file, args, options) => {
      if (file === "/usr/bin/osascript" && args[3] === MACOS_BYPILOT_OCR_JXA) {
        if (options?.timeoutMs === 180_000) return { stdout: "" };
        expect(parsePayloadFromCall(options).input).toMatchObject({ windowId: "2048" });
        return {
          stdout: JSON.stringify({
            ok: true,
            width: 1000,
            height: 500,
            monitor: 0,
            windows: [],
            bounds: { x: 0, y: 0, width: 1000, height: 500 },
            observations: [
              {
                text: "Autosave enabled",
                origin: { x: 0.1, y: 0.7 },
                size: { width: 0.2, height: 0.1 },
              },
              { text: "Save As...", origin: { x: 0.2, y: 0.5 }, size: { width: 0.2, height: 0.1 } },
              { text: "Cancel", origin: { x: 0.5, y: 0.1 }, size: { width: 0.2, height: 0.1 } },
              { text: "Save", origin: { x: 0.7, y: 0.1 }, size: { width: 0.2, height: 0.1 } },
            ],
          }),
        };
      }
      throw new Error(`Unexpected command: ${file}`);
    });

    const pilot = createByPilotMacos({ exec });
    const result = await pilot.ocrScreen({ scope: "window", windowId: "2048", query: "save" });

    expect(exec).toHaveBeenCalledTimes(2);
    expect(result.engine).toBe("native");
    expect(result.scope).toBe("window");
    expect(result.width).toBe(1000);
    expect(result.height).toBe(500);
    expect(result.fullText).toBe("Autosave enabled\nSave As...\nCancel\nSave");
    // Exact ("Save") > word-boundary ("Save As...") > substring ("Autosave enabled")
    expect(result.matches.map((m) => m.text)).toEqual(["Save", "Save As...", "Autosave enabled"]);
    expect(result.matches[0]).toEqual({
      text: "Save",
      x: 0.8,
      y: 0.85,
      width: 0.2,
      height: 0.1,
    });
    expect(() => DesktopControlResponseSchema.parse({ ocr: result })).not.toThrow();
  });

  it("validates ocrScreen inputs and fails closed on Vision failure", async () => {
    const exec = vi.fn<ByPilotMacosExec>(async () => ({
      stdout: JSON.stringify({ ok: false, code: "vision_failed" }),
    }));
    const pilot = createByPilotMacos({ exec });
    await expect(pilot.ocrScreen({ scope: "window" })).rejects.toThrow(/windowId/i);
    await expect(pilot.ocrScreen({ query: "bad\nquery" })).rejects.toThrow(/query/i);
    expect(exec).not.toHaveBeenCalled();

    await expect(pilot.ocrScreen({ scope: "screen" })).rejects.toThrow(/masking failed/i);
  });

  it("lists macOS app bundles across standard folders at depth 2 with dedupe, query ranking, and limit", async () => {
    const dir = (name: string): ByPilotMacosDirEntry => ({ name, isDirectory: () => true });
    const file = (name: string): ByPilotMacosDirEntry => ({ name, isDirectory: () => false });
    const fsTree: Record<string, ByPilotMacosDirEntry[]> = {
      "/Applications": [
        dir("Safari.app"),
        dir("Visual Studio Code.app"),
        dir("Term.app"),
        dir("Termius.app"),
        dir("iTerm.app"),
        file("README.txt"),
        dir(".Hidden"),
      ],
      "/Applications/Safari.app": [dir("Contents")],
      "/System/Applications": [dir("Safari.app"), dir("Notes.app"), dir("Utilities")],
      "/System/Applications/Utilities": [dir("Terminal.app"), dir("Activity Monitor.app")],
      "/Users/alice/Applications": [dir("notes.app"), dir("My Custom Tool.app")],
    };
    const readDir = vi.fn<ByPilotMacosReadDirFn>(async (dirPath) => {
      const entries = fsTree[dirPath];
      if (!entries) throw new Error(`ENOENT: ${dirPath}`);
      return entries;
    });

    // Without names from the system, so a real Mac adds no bundle IDs to this list.
    const exec = vi.fn<ByPilotMacosExec>().mockRejectedValue(new Error("No osascript"));
    const pilot = createByPilotMacos({ readDir, exec, homeDir: "/Users/alice" });

    // Full scan deduplicates Safari (from /Applications) & Notes (from /System/Applications)
    // and never recurses into Safari.app/Contents
    const [allApps, safari] = await Promise.all([
      pilot.listApps(),
      pilot.listApps({ query: "safari" }),
    ]);
    expect(safari.map((app) => app.name)).toEqual(["Safari"]);
    expect(readDir.mock.calls.filter(([path]) => path === "/Applications")).toHaveLength(1);
    expect(allApps).toContainEqual({
      name: "Terminal",
      path: "/System/Applications/Utilities/Terminal.app",
    });
    expect(allApps).toContainEqual({ name: "Safari", path: "/Applications/Safari.app" });
    expect(allApps.filter((a) => a.name.toLowerCase() === "safari")).toHaveLength(1);
    expect(allApps.filter((a) => a.name.toLowerCase() === "notes")).toHaveLength(1);
    expect(readDir).not.toHaveBeenCalledWith("/Applications/Safari.app");
    expect(readDir).not.toHaveBeenCalledWith("/Applications/.Hidden");
    expect(() => DesktopControlResponseSchema.parse({ apps: allApps })).not.toThrow();

    // Query ranking: exact ("Term") > prefix ("Terminal", "Termius") > substring ("iTerm")
    const callsAfterFirstScan = readDir.mock.calls.length;
    const termApps = await pilot.listApps({ query: "term" });
    expect(termApps.map((a) => a.name)).toEqual(["Term", "Terminal", "Termius", "iTerm"]);
    // Subsequent queries within 60s reuse the cached app list with zero extra filesystem scans
    expect(readDir.mock.calls.length).toBe(callsAfterFirstScan);

    // Limit cap
    const capped = await pilot.listApps({ query: "term", limit: 2 });
    expect(capped.map((a) => a.name)).toEqual(["Term", "Terminal"]);
    expect(readDir.mock.calls.length).toBe(callsAfterFirstScan);

    // close() clears the cache so the next listApps rescans
    pilot.close();
    await pilot.listApps({ query: "safari" });
    expect(readDir.mock.calls.length).toBeGreaterThan(callsAfterFirstScan);

    // Validation
    await expect(pilot.listApps({ limit: 0 })).rejects.toThrow(/limit/i);
    await expect(pilot.listApps({ limit: 201 })).rejects.toThrow(/limit/i);
    await expect(pilot.listApps({ query: "bad\0app" })).rejects.toThrow(/query/i);
  });

  it("finds files via mdfind, validates inputs, stats entries, and sorts by mtime descending", async () => {
    const calls: { file: string; args: string[]; timeoutMs?: number }[] = [];
    const exec = vi.fn<ByPilotMacosExec>(async (file, args, options) => {
      calls.push({ file, args, timeoutMs: options?.timeoutMs });
      if (args[1] === "-name") {
        return {
          stdout: [
            "/Users/alice/Desktop/report-old.pdf",
            "/Users/alice/Documents/report-new.pdf",
            "/Users/alice/Documents/report-folder",
            "/Users/alice/Desktop/report-old.pdf", // duplicate
            "/Users/alice/Documents/disappeared.pdf",
          ].join("\0"),
        };
      }
      return { stdout: "/Users/alice/Projects/report-custom.md\0" };
    });

    const statsByPath: Record<
      string,
      { isFile: () => boolean; isDirectory: () => boolean; size?: number; mtime: Date }
    > = {
      "/Users/alice/Projects": {
        isFile: () => false,
        isDirectory: () => true,
        mtime: new Date("2026-01-01T00:00:00.000Z"),
      },
      "/Users/alice/Desktop/report-old.pdf": {
        isFile: () => true,
        isDirectory: () => false,
        size: 1024,
        mtime: new Date("2026-01-10T10:00:00.000Z"),
      },
      "/Users/alice/Documents/report-new.pdf": {
        isFile: () => true,
        isDirectory: () => false,
        size: 4096,
        mtime: new Date("2026-03-15T12:00:00.000Z"),
      },
      "/Users/alice/Documents/report-folder": {
        isFile: () => false,
        isDirectory: () => true,
        mtime: new Date("2026-02-20T08:30:00.000Z"),
      },
      "/Users/alice/Projects/report-custom.md": {
        isFile: () => true,
        isDirectory: () => false,
        size: 256,
        mtime: new Date("2026-04-01T09:00:00.000Z"),
      },
    };
    const statPath = vi.fn<ByPilotMacosStatFn>(async (targetPath) => {
      const found = statsByPath[targetPath];
      if (!found) throw new Error(`ENOENT: ${targetPath}`);
      return found;
    });

    const pilot = createByPilotMacos({
      exec,
      statPath,
      readDir: async () => [],
      homeDir: "/Users/alice",
    });

    // Validation before spawning mdfind
    await expect(pilot.findFiles({ query: "   " })).rejects.toThrow(/query/i);
    await expect(pilot.findFiles({ query: "a".repeat(201) })).rejects.toThrow(/query/i);
    await expect(pilot.findFiles({ query: "bad\nquery" })).rejects.toThrow(/query/i);
    await expect(pilot.findFiles({ query: "report", folder: "relative/dir" })).rejects.toThrow(
      /folder/i,
    );
    await expect(
      pilot.findFiles({ query: "report", folder: "/Users/alice/Desktop/report-old.pdf" }),
    ).rejects.toThrow(/folder/i);
    await expect(pilot.findFiles({ query: "report", limit: 101 })).rejects.toThrow(/limit/i);
    expect(exec).not.toHaveBeenCalled();

    // Whole-computer Spotlight search when folder is omitted
    const results = await pilot.findFiles({ query: "report", limit: 10 });
    expect(calls.map((c) => c.args)).toEqual([["-0", "-name", "report"]]);
    expect(calls.every((c) => c.file === "/usr/bin/mdfind" && c.timeoutMs === 2_500)).toBe(true);
    expect(results).toEqual([
      {
        name: "report-new.pdf",
        path: "/Users/alice/Documents/report-new.pdf",
        kind: "file",
        sizeBytes: 4096,
        modifiedAt: "2026-03-15T12:00:00.000Z",
      },
      {
        name: "report-folder",
        path: "/Users/alice/Documents/report-folder",
        kind: "directory",
        modifiedAt: "2026-02-20T08:30:00.000Z",
      },
      {
        name: "report-old.pdf",
        path: "/Users/alice/Desktop/report-old.pdf",
        kind: "file",
        sizeBytes: 1024,
        modifiedAt: "2026-01-10T10:00:00.000Z",
      },
    ]);
    expect(() => DesktopControlResponseSchema.parse({ files: results })).not.toThrow();

    // Explicit folder search + limit
    const scoped = await pilot.findFiles({
      query: "report",
      folder: "/Users/alice/Projects",
      limit: 1,
    });
    expect(scoped).toHaveLength(1);
    expect(scoped[0].name).toBe("report-custom.md");
  });

  it("finds a file beyond 8000 entries when Spotlight is unavailable without traversing symlinks", async () => {
    const root = "/Users/alice/Projects";
    const dir = (name: string) => ({ name, isDirectory: () => true });
    const file = (name: string) => ({ name, isDirectory: () => false });
    const entries = Array.from({ length: 8200 }, (_, i) => file("note-" + i));
    const readDir = vi.fn<ByPilotMacosReadDirFn>(async (path) => {
      if (path === root)
        return [...entries, dir("nested"), { ...dir("link"), isSymbolicLink: () => true }];
      if (path === root + "/nested") return [file("report.md")];
      throw new Error("Unexpected read");
    });
    const worker = createByPilotMacos({
      exec: async () => {
        throw new Error("Spotlight unavailable");
      },
      readDir,
      statPath: async (path) => ({
        isDirectory: () => path === root,
        isFile: () => path.endsWith(".md"),
      }),
    });
    expect(await worker.findFiles({ query: "report", folder: root })).toEqual([
      { name: "report.md", kind: "file", path: root + "/nested/report.md" },
    ]);
    expect(readDir.mock.calls.map(([path]) => path)).toEqual([root, root + "/nested"]);
  });

  it("lists monitors from NSScreen.screens with Cocoa-to-CG conversion and primary flag", async () => {
    const exec = vi.fn<ByPilotMacosExec>(async (file, args, options) => {
      expect(file).toBe("/usr/bin/osascript");
      expect(args).toEqual(["-l", "JavaScript", "-e", MACOS_BYPILOT_JXA]);
      expect(parsePayloadFromCall(options)).toEqual({ op: "listMonitors" });
      return {
        stdout: JSON.stringify({
          ok: true,
          primaryHeight: 1080,
          monitors: [
            {
              index: 0,
              name: "Built-in Retina Display",
              scaleFactor: 2,
              cocoaFrame: { x: 0, y: 0, width: 1920, height: 1080 },
              cocoaVisibleFrame: { x: 0, y: 70, width: 1920, height: 985 },
            },
            {
              index: 1,
              name: "Studio Display",
              scaleFactor: 2,
              cocoaFrame: { x: 1920, y: -360, width: 2560, height: 1440 },
              cocoaVisibleFrame: { x: 1920, y: -360, width: 2560, height: 1415 },
            },
          ],
        }),
      };
    });

    const pilot = createByPilotMacos({ exec });
    const monitors = await pilot.listMonitors();
    expect(monitors).toEqual([
      {
        index: 0,
        name: "Built-in Retina Display",
        primary: true,
        scaleFactor: 2,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        workArea: { x: 0, y: 25, width: 1920, height: 985 },
      },
      {
        index: 1,
        name: "Studio Display",
        primary: false,
        scaleFactor: 2,
        bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
        workArea: { x: 1920, y: 25, width: 2560, height: 1415 },
      },
    ]);
    expect(() => DesktopControlResponseSchema.parse({ monitors })).not.toThrow();
  });

  it("supports windowAction move-to-monitor validation and dispatch", async () => {
    const seen: Record<string, unknown>[] = [];
    const exec = vi.fn<ByPilotMacosExec>(async (_file, _args, options) => {
      const payload = parsePayloadFromCall(options);
      seen.push(payload);
      const input = payload.input as { monitor?: number };
      if (input.monitor === 5) {
        return {
          stdout: JSON.stringify({
            ok: false,
            verified: false,
            delivery: "not_delivered",
            code: "monitor_not_found",
            message: "Requested monitor index does not exist.",
          }),
        };
      }
      return {
        stdout: JSON.stringify({ ok: true, verified: true, delivery: "delivered_verified" }),
      };
    });

    const pilot = createByPilotMacos({ exec });

    // Validation errors before spawning
    await expect(
      pilot.windowAction({ windowId: "1024", action: "move-to-monitor" }),
    ).rejects.toThrow(/monitor/i);
    await expect(
      pilot.windowAction({ windowId: "1024", action: "move-to-monitor", monitor: 17 }),
    ).rejects.toThrow(/monitor/i);
    await expect(
      pilot.windowAction({ windowId: "1024", action: "focus", monitor: 1 }),
    ).rejects.toThrow(/only valid for the move-to-monitor/i);
    expect(exec).not.toHaveBeenCalled();

    await expect(
      pilot.windowAction({ windowId: "1024", action: "move-to-monitor", monitor: 1 }),
    ).resolves.toEqual({ ok: true, verified: true, delivery: "delivered_verified" });

    await expect(
      pilot.windowAction({
        windowId: "1024",
        action: "move-to-monitor",
        monitor: 1,
        position: "left",
      }),
    ).resolves.toEqual({ ok: true, verified: true, delivery: "delivered_verified" });

    await expect(
      pilot.windowAction({ windowId: "1024", action: "move-to-monitor", monitor: 5 }),
    ).resolves.toMatchObject({
      ok: false,
      verified: false,
      delivery: "not_delivered",
      code: "monitor_not_found",
    });

    expect(seen[0].input).toMatchObject({ action: "move-to-monitor", monitor: 1 });
    expect(seen[1].input).toMatchObject({
      action: "move-to-monitor",
      monitor: 1,
      position: "left",
    });
  });

  it("supports pointerAction paste with validation, optional click coords, and clipboard restore JXA", async () => {
    const payloads: Record<string, unknown>[] = [];
    const exec = vi.fn<ByPilotMacosExec>(async (_file, _args, options) => {
      const raw = options?.env?.BYPILOT_PAYLOAD ?? "";
      expect(/^[\x20-\x7e]+$/.test(raw)).toBe(true);
      payloads.push(JSON.parse(raw) as Record<string, unknown>);
      return {
        stdout: JSON.stringify({ ok: true, verified: true, delivery: "delivered_verified" }),
      };
    });

    const pilot = createByPilotMacos({ exec });

    // Validation
    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "" }),
    ).rejects.toThrow(/non-empty/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "a\0b" }),
    ).rejects.toThrow(/NUL/i);
    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "a".repeat(10_001) }),
    ).rejects.toThrow(/10000/);
    await expect(
      pilot.pointerAction({ target: "screen", action: "paste", text: "hello", x: 0.5 }),
    ).rejects.toThrow(/y must be/i);
    expect(exec).not.toHaveBeenCalled();

    // Without click coords
    await expect(
      pilot.pointerAction({
        target: "window",
        windowId: "1024",
        action: "paste",
        text: "Merhaba dünya 🚀",
      }),
    ).resolves.toEqual({ ok: true, verified: true, delivery: "delivered_verified" });

    // With click coords
    await expect(
      pilot.pointerAction({
        target: "window",
        windowId: "1024",
        action: "paste",
        text: "Hello",
        x: 0.25,
        y: 0.75,
      }),
    ).resolves.toEqual({ ok: true, verified: true, delivery: "delivered_verified" });

    expect(payloads[0].input).toMatchObject({ action: "paste", text: "Merhaba dünya 🚀" });
    expect(payloads[1].input).toMatchObject({ action: "paste", text: "Hello", x: 0.25, y: 0.75 });
  });

  it("keeps mute when it sets the volume and reports what the system says", async () => {
    let volume = { level: 80, muted: true };
    let obeys = true;
    const exec = vi.fn<ByPilotMacosExec>(async (_file, args) => {
      const script = args.join("\n");
      const level = /set volume output volume (\d+) output muted wasMuted/.exec(script)?.[1];
      if (obeys && level) volume = { ...volume, level: Number(level) };
      if (obeys && script.includes("without output muted")) volume = { ...volume, muted: false };
      return {
        stdout: `output volume:${volume.level}, input volume:50, alert volume:100, output muted:${volume.muted}\n`,
      };
    });
    const pilot = createByPilotMacos({ exec });
    await expect(pilot.systemAction({ action: "set-volume", level: 42 })).resolves.toMatchObject({
      verified: true,
      system: { volumePercent: 42, muted: true },
    });
    await expect(pilot.systemAction({ action: "set-mute", muted: false })).resolves.toMatchObject({
      verified: true,
      system: { volumePercent: 42, muted: false },
    });
    obeys = false;
    await expect(pilot.systemAction({ action: "set-volume", level: 10 })).resolves.toMatchObject({
      verified: false,
      system: { volumePercent: 42, muted: false },
    });
  });

  it("handles systemAction status and validates volume, mute, and brightness", async () => {
    const exec = vi.fn<ByPilotMacosExec>(async (file, args, options) => {
      if (file === "/usr/bin/osascript" && args[1] === "get volume settings") {
        return {
          stdout: "output volume:65, input volume:50, alert volume:100, output muted:false\n",
        };
      }
      if (file === "/usr/bin/pmset" && args[0] === "-g" && args[1] === "batt") {
        return {
          stdout:
            "Now drawing from 'AC Power'\n -InternalBattery-0 (id=12345)\t87%; charging; 0:42 remaining present: true\n",
        };
      }
      if (file === "/usr/bin/osascript" && args[0] === "-l") {
        const payload = parsePayloadFromCall(options);
        if (payload.op === "brightness")
          return { stdout: JSON.stringify({ ok: true, brightnessPercent: 55 }) };
        expect(payload).toEqual({ op: "listMonitors" });
        return {
          stdout: JSON.stringify({
            ok: true,
            primaryHeight: 1080,
            monitors: [
              {
                index: 0,
                name: "Primary",
                scaleFactor: 2,
                cocoaFrame: { x: 0, y: 0, width: 1920, height: 1080 },
                cocoaVisibleFrame: { x: 0, y: 70, width: 1920, height: 985 },
              },
            ],
          }),
        };
      }
      return { stdout: "" };
    });

    const pilot = createByPilotMacos({ exec });

    // Validation before spawning
    await expect(pilot.systemAction({ action: "set-volume", level: 101 })).rejects.toThrow(
      /level/i,
    );
    await expect(pilot.systemAction({ action: "set-volume", level: -1 })).rejects.toThrow(/level/i);
    await expect(pilot.systemAction({ action: "set-mute" })).rejects.toThrow(/muted/i);
    await expect(pilot.systemAction({ action: "set-brightness", level: 150 })).rejects.toThrow(
      /level/i,
    );
    expect(exec).not.toHaveBeenCalled();

    // status
    const statusRes = await pilot.systemAction({ action: "status" });
    expect(statusRes.ok).toBe(true);
    expect(statusRes.verified).toBe(true);
    expect(statusRes.delivery).toBe("delivered_verified");
    expect(statusRes.system).toMatchObject({
      volumePercent: 65,
      muted: false,
      batteryPercent: 87,
      charging: true,
      monitorsCount: 1,
      brightnessPercent: 55,
    });
    expect(statusRes.system?.memoryTotalBytes).toBeGreaterThan(0);
    expect(statusRes.system?.memoryUsedPercent).toBeGreaterThanOrEqual(0);
    expect(statusRes.system?.cpuLoadPercent).toBeGreaterThanOrEqual(0);
    expect(() => DesktopControlResponseSchema.parse({ system: statusRes.system })).not.toThrow();
  });
});
