import { describe, expect, it } from "vitest";
import { decodePng, encodePng } from "../devices/device-frame-fit";
import {
  createByPilotLinux,
  type ByPilotLinuxOptions,
  type LinuxHelperEnvelope,
} from "./bypilot-linux";
import { DesktopNotDelivered } from "./desktop-not-delivered";

const BROWSER = "w-1.20-org-a11y-atspi-accessible-1";
const EDITOR = "w-1.23-org-a11y-atspi-accessible-7";
const VAULT = "w-1.31-org-a11y-atspi-accessible-2";

function raw(id: string, app: string, pid: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: `${app} window`,
    app_name: app,
    pid,
    bounds: { x: 100, y: 50, width: 800, height: 600 },
    is_focused: false,
    accessible: true,
    ...extra,
  };
}

const ok = (data: unknown): LinuxHelperEnvelope => ({ ok: true, data });
const effect = (delivery = "delivered_unverified") =>
  ok({ disposition: { delivery, retry: "unsafe" } });
const failed = (delivery: string, code = "ACTION_FAILED"): LinuxHelperEnvelope => ({
  ok: false,
  error: { code, message: "helper said no", disposition: { delivery, retry: "unknown" } },
});

type Reply = (args: string[]) => LinuxHelperEnvelope | undefined;

/** A helper over a small desktop: focusing a window really moves the focus. */
function desktop(
  options: { windows?: ReturnType<typeof raw>[]; reply?: Reply; png?: string } = {},
) {
  const windows = options.windows ?? [
    raw(BROWSER, "Firefox", 20, { is_focused: true }),
    raw(EDITOR, "gedit", 23),
  ];
  const calls: string[][] = [];
  const helper: ByPilotLinuxOptions["helper"] = async (args) => {
    calls.push(args);
    const reply = options.reply?.(args);
    if (reply) return reply;
    switch (args[0]) {
      case "list-windows":
        return ok(windows.map((window) => ({ ...window })));
      case "list-displays":
        return ok([
          {
            id: "screen-0",
            bounds: { x: 0, y: 0, width: 1000, height: 800 },
            is_primary: true,
            scale: 1,
          },
          {
            id: "screen-1",
            bounds: { x: 1000, y: 0, width: 500, height: 400 },
            is_primary: false,
            scale: 1,
          },
        ]);
      case "focus-window":
        for (const window of windows) window.is_focused = args[1] === `--window-id=${window.id}`;
        return ok({ focused: {} });
      case "screenshot":
        return ok({ data: options.png, format: "png", width: 1000, height: 800 });
      case "clipboard-get":
        return ok({ type: "text", text: "owner's note" });
      default:
        return effect("delivered_verified");
    }
  };
  /** The commands that change something. */
  const effects = () =>
    calls.filter(([name]) => !/^(list-|find|screenshot|clipboard-get)/.test(name));
  return { helper, calls, effects, windows };
}

const missing = () => Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });

function engine(helper: ByPilotLinuxOptions["helper"], options: Partial<ByPilotLinuxOptions> = {}) {
  return createByPilotLinux({
    helper,
    exec: async () => {
      throw missing();
    },
    readDir: async () => [],
    readFile: async () => {
      throw missing();
    },
    homeDir: "/home/owner",
    env: { LANG: "tr_TR.UTF-8", XDG_SESSION_TYPE: "x11" },
    ...options,
  });
}

const click = {
  target: "window",
  windowId: EDITOR,
  app: "gedit",
  pid: 23,
  action: "click",
} as const;

describe("ByPilot Linux windows", () => {
  it("reports the helper's windows in the shared shape", async () => {
    const { helper } = desktop({
      windows: [
        raw(BROWSER, "Firefox", 20, {
          is_focused: true,
          bounds: { x: 0, y: 30, width: 1000, height: 770 },
        }),
        raw(EDITOR, "gedit", 23, { minimized: true, bounds: null }),
      ],
    });
    const linux = engine(helper);
    expect(await linux.listWindows()).toEqual([
      {
        id: BROWSER,
        title: "Firefox window",
        app: "Firefox",
        pid: 20,
        minimized: false,
        maximized: true,
        foreground: true,
        bounds: { x: 0, y: 30, width: 1000, height: 770 },
      },
      expect.objectContaining({
        id: EDITOR,
        minimized: true,
        maximized: false,
        bounds: { x: 0, y: 0, width: 0, height: 0 },
      }),
    ]);
    expect((await linux.listWindows("GEDIT")).map((window) => window.id)).toEqual([EDITOR]);
  });

  it("verifies a focus by reading the window back", async () => {
    const desk = desktop();
    await expect(
      engine(desk.helper).windowAction({ windowId: EDITOR, action: "focus" }),
    ).resolves.toMatchObject({ delivery: "delivered_verified" });
    expect(desk.windows[1].is_focused).toBe(true);
  });

  it.each([
    ["window_not_found", { windowId: "w-1.99-gone" }],
    ["pid_mismatch", { pid: 999 }],
    ["app_mismatch", { app: "Terminal" }],
  ])("refuses a changed target before any effect: %s", async (code, change) => {
    const { helper, effects } = desktop();
    const linux = engine(helper);
    const refusal = { ok: false, delivery: "not_delivered", code };
    expect(
      await linux.windowAction({
        windowId: EDITOR,
        pid: 23,
        app: "gedit",
        action: "close",
        ...change,
      }),
    ).toMatchObject(refusal);
    expect(await linux.pointerAction({ ...click, x: 0.5, y: 0.5, ...change })).toMatchObject(
      refusal,
    );
    expect(effects()).toEqual([]);
  });

  it("closes one window with Alt+F4 and confirms that it is gone", async () => {
    const desk = desktop({
      reply: (args) => {
        if (args[0] !== "press") return undefined;
        desk.windows.splice(1, 1);
        return effect();
      },
    });
    expect(await engine(desk.helper).windowAction({ windowId: EDITOR, action: "close" })).toEqual({
      ok: true,
      verified: true,
      delivery: "delivered_verified",
    });
    expect(desk.effects()).toEqual([
      ["focus-window", `--window-id=${EDITOR}`],
      ["press", "alt+f4", "--force", "--headed", `--window-id=${EDITOR}`],
    ]);
  });

  it("makes room for the title bar when a snapped window comes out larger", async () => {
    // Like a real window manager: a size is for the content, a listed window has its frame.
    const desk = desktop({
      reply: ([command, , first, second]) => {
        const { bounds } = desk.windows[1];
        const [a, b] = [first, second].map((arg) => Number(arg?.split("=")[1]));
        if (command === "resize-window")
          desk.windows[1].bounds = { ...bounds!, width: a + 2, height: b + 25 };
        if (command === "move-window")
          desk.windows[1].bounds = { ...desk.windows[1].bounds!, x: a - 1, y: b - 20 };
        return undefined;
      },
    });
    const result = await engine(desk.helper).windowAction({
      windowId: EDITOR,
      action: "snap",
      position: "left",
    });
    expect(result).toEqual({ ok: true, verified: true, delivery: "delivered_verified" });
    expect(desk.windows[1].bounds).toEqual({ x: 0, y: 0, width: 500, height: 800 });
  });

  it("does not call a half-done snap undelivered", async () => {
    const { helper, effects } = desktop({
      reply: (args) => (args[0] === "move-window" ? failed("not_delivered") : undefined),
    });
    const result = await engine(helper).windowAction({
      windowId: EDITOR,
      action: "snap",
      position: "right",
    });
    expect(effects().map((args) => args.slice(0, 1).concat(args.slice(2)))).toEqual([
      ["resize-window", "--width=500", "--height=800"],
      ["move-window", "--x=500", "--y=0"],
    ]);
    expect(result).toMatchObject({ ok: false, delivery: "delivered_unverified" });
  });
});

describe("ByPilot Linux input", () => {
  it("focuses the window, reads it again and maps the point inside its new bounds", async () => {
    const desk = desktop({
      reply: (args) => {
        if (args[0] === "focus-window")
          desk.windows[1].bounds = { x: 200, y: 100, width: 400, height: 300 };
        return undefined;
      },
    });
    await engine(desk.helper).pointerAction({ ...click, x: 1, y: 0.5 });
    expect(desk.effects()).toEqual([
      ["focus-window", `--window-id=${EDITOR}`],
      ["mouse-click", "--xy=599,250", "--button=left", "--count=1", "--headed"],
    ]);
  });

  it("maps screen points and wheel direction on the chosen monitor", async () => {
    const { helper, effects } = desktop();
    await engine(helper).pointerAction({
      target: "screen",
      monitor: 1,
      action: "scroll",
      x: 0,
      y: 0.5,
      amount: 5,
    });
    expect(effects()).toEqual([
      ["mouse-wheel", "--x=1000", "--y=200", "--dx=0", "--dy=-5", "--headed"],
    ]);
  });

  it("passes held keys to the helper and sends nothing for a gesture it cannot make", async () => {
    const { helper, effects } = desktop();
    const linux = engine(helper);
    const screen = { target: "screen", monitor: 0, x: 0, y: 0 } as const;
    await linux.pointerAction({ ...screen, action: "click", modifiers: ["ctrl", "win"] });
    expect(effects()[0]).toEqual(
      expect.arrayContaining(["mouse-click", "--modifiers=ctrl", "--modifiers=meta"]),
    );
    const drag = { ...screen, action: "drag", toX: 1, toY: 1 } as const;
    await linux.pointerAction({ ...drag, holdMs: 700 });
    expect(effects()[1]).toContain("--drop-delay=700");
    for (const input of [
      { ...screen, action: "click", holdMs: 700 } as const,
      { ...drag, button: "right" } as const,
      { ...drag, via: [{ x: 0.5, y: 0 }] },
    ])
      await expect(linux.pointerAction(input)).resolves.toMatchObject({
        delivery: "not_delivered",
        code: "unsupported_gesture",
      });
    expect(effects()).toHaveLength(2);
  });

  it("keeps the helper's delivery states and never calls an unclear failure undelivered", async () => {
    const attempt = (reply: LinuxHelperEnvelope) =>
      engine(
        desktop({ reply: (args) => (args[0] === "mouse-click" ? reply : undefined) }).helper,
      ).pointerAction({ target: "screen", action: "click", x: 0.1, y: 0.1 });
    await expect(attempt(effect("delivered_verified"))).resolves.toMatchObject({ verified: true });
    await expect(attempt(effect())).resolves.toMatchObject({ delivery: "delivered_unverified" });
    await expect(attempt(failed("not_delivered"))).resolves.toMatchObject({
      delivery: "not_delivered",
      code: "action_failed",
    });
    const unclear = attempt(failed("delivery_uncertain"));
    await expect(unclear).rejects.toThrow("helper said no");
    await expect(unclear).rejects.not.toBeInstanceOf(DesktopNotDelivered);
  });

  it("sends nothing after the owner stopped", async () => {
    const { helper, effects } = desktop();
    const stopped = new AbortController();
    const linux = engine(helper);
    await expect(
      linux.pointerAction(
        { target: "screen", action: "press", keys: "enter" },
        { authorize: async () => false },
      ),
    ).rejects.toBeInstanceOf(DesktopNotDelivered);
    stopped.abort();
    await expect(
      linux.windowAction({ windowId: EDITOR, action: "minimize" }, { signal: stopped.signal }),
    ).rejects.toBeInstanceOf(DesktopNotDelivered);
    expect(effects()).toEqual([]);
  });

  it("preserves a reported transient parent and uses punctuation keysyms", async () => {
    const { helper, effects } = desktop({
      windows: [raw(BROWSER, "Studio", 20), raw(EDITOR, "Studio", 20, { transient_for: BROWSER })],
    });
    const linux = engine(helper);
    expect((await linux.listWindows())[1].transientFor).toBe(BROWSER);
    for (const keys of ["*", "?", "+", "quote", "backquote"])
      await linux.pointerAction({ target: "screen", action: "press", keys });
    expect(effects().map((args) => args[1])).toEqual([
      "asterisk",
      "question",
      "plus",
      "apostrophe",
      "grave",
    ]);
  });
  it("spells keys the helper's way and keeps forbidden shortcuts blocked", async () => {
    const { helper, effects } = desktop();
    const linux = engine(helper);
    await linux.pointerAction({ target: "screen", action: "press", keys: "Super+Delete" });
    expect(effects()).toEqual([["press", "super+forwarddelete", "--headed"]]);
    await linux.pointerAction({ target: "screen", action: "press", keys: "Ctrl+add" });
    expect(effects().at(-1)).toEqual(["press", "ctrl+plus", "--headed"]);
    for (const keys of ["alt+f4", "super+l"])
      await expect(
        linux.pointerAction({ target: "screen", action: "press", keys }),
      ).rejects.toBeInstanceOf(DesktopNotDelivered);
    expect(effects()).toHaveLength(2);
  });

  it("types into the deepest focused field, and says so when there is none", async () => {
    let matches = [
      { ref_id: "@s1:e1", role: "window", states: ["focused"] },
      { ref_id: "@s1:e4", role: "textfield", states: ["focused"] },
    ];
    const { helper, effects } = desktop({
      reply: (args) => (args[0] === "find" ? ok({ matches }) : undefined),
    });
    const linux = engine(helper);
    await linux.pointerAction({ target: "screen", action: "type", text: "-ışık" });
    expect(effects()).toEqual([
      ["type", "--headed", expect.stringMatching(/^--timeout-ms=/), "--", "@s1:e4", "-ışık"],
    ]);
    matches = [];
    await expect(
      linux.pointerAction({ target: "screen", action: "type", text: "a" }),
    ).resolves.toMatchObject({ delivery: "not_delivered", code: "no_focused_field" });
  });

  it("puts the owner's clipboard back after pasting, also when the keys' fate is unclear", async () => {
    let press = effect();
    const { helper, effects } = desktop({
      reply: (args) => (args[0] === "press" ? press : undefined),
    });
    const linux = engine(helper);
    const pasted = [
      ["clipboard-set", "--", "hello"],
      ["press", "ctrl+v", "--headed"],
      ["clipboard-set", "--", "owner's note"],
    ];
    await linux.pointerAction({ target: "screen", action: "paste", text: "hello" });
    expect(effects()).toEqual(pasted);
    press = failed("delivery_uncertain");
    await expect(
      linux.pointerAction({ target: "screen", action: "paste", text: "hello" }),
    ).rejects.toThrow();
    expect(effects().slice(3)).toEqual(pasted);
  });

  it("restores the clipboard with an independent bounded signal when paste is aborted", async () => {
    const controller = new AbortController();
    const seen: { args: string[]; signal?: AbortSignal; timeoutMs?: number }[] = [];
    const { helper } = desktop({
      reply: (args) => {
        if (args[0] === "press") {
          controller.abort(new Error("stopped"));
          return undefined;
        }
        return undefined;
      },
    });
    const wrapped: ByPilotLinuxOptions["helper"] = async (args, options) => {
      seen.push({ args, signal: options?.signal, timeoutMs: options?.timeoutMs });
      if (args[0] === "press") {
        controller.abort(new Error("stopped"));
        options?.signal?.throwIfAborted();
        throw new Error("aborted");
      }
      return helper(args, options);
    };
    const linux = engine(wrapped);
    await expect(
      linux.pointerAction(
        { target: "screen", action: "paste", text: "hello" },
        { signal: controller.signal, authorize: async () => true },
      ),
    ).rejects.toThrow();
    const restore = seen.at(-1);
    expect(restore?.args).toEqual(["clipboard-set", "--", "owner's note"]);
    expect(restore?.signal).toBeDefined();
    expect(restore?.signal).not.toBe(controller.signal);
    expect(restore?.signal?.aborted).toBe(false);
    expect(restore?.timeoutMs).toBeGreaterThan(0);
    expect(restore?.timeoutMs).toBeLessThanOrEqual(5_000);
  });

  it("leaves the clipboard alone when it cannot be saved", async () => {
    const { helper, effects } = desktop({
      reply: (args) => (args[0] === "clipboard-get" ? failed("not_delivered") : undefined),
    });
    await expect(
      engine(helper).pointerAction({ target: "screen", action: "paste", text: "hello" }),
    ).resolves.toMatchObject({ delivery: "not_delivered", code: "clipboard_unavailable" });
    expect(effects()).toEqual([]);
  });
});

describe("ByPilot Linux privacy", () => {
  const white = async () =>
    (await encodePng(1000, 800, new Uint8Array(1000 * 800 * 3).fill(255))).toString("base64");
  const tsv = (words: string[]) =>
    [
      "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext",
      "4\t1\t1\t1\t1\t0\t10\t700\t600\t20\t-1\t",
      ...words.map(
        (word, i) => `5\t1\t1\t1\t1\t${i + 1}\t${10 + i * 150}\t700\t140\t20\t96\t${word}`,
      ),
    ].join("\n");
  const exec =
    (words: string[], xwininfo?: (args: string[]) => string): ByPilotLinuxOptions["exec"] =>
    async (file, args) => {
      if (file === "tesseract") return { stdout: tsv(words) };
      if (file === "xwininfo" && xwininfo) return { stdout: xwininfo(args) };
      throw missing();
    };
  const pixel = async (data: string, x: number, y: number) => {
    const pixels = (await decodePng(Buffer.from(data, "base64")))!;
    return pixels.data[(y * pixels.width + x) * pixels.channels];
  };
  const vault = () => desktop({ windows: [raw(VAULT, "KeePassXC", 31)] });

  it("paints password manager windows and secrets out before an image leaves", async () => {
    const desk = vault();
    const png = await white();
    const linux = engine(desktop({ windows: desk.windows, png }).helper, {
      exec: exec(["password:", "hunter2"]),
    });
    const capture = await linux.captureScreen({ maxDimension: 500 });
    expect(capture).toMatchObject({ masked: true, width: 500, height: 400 });
    expect(await pixel(capture.data, 200, 150)).toBe(0); // the vault window
    expect(await pixel(capture.data, 40, 355)).toBe(0); // the recognized password
    expect(await pixel(capture.data, 480, 20)).toBe(255);
    const ocr = await linux.ocrScreen({});
    expect(ocr.fullText).toBe("[redacted:password]");
    expect(JSON.stringify(ocr)).not.toContain("hunter2");
    await expect(linux.captureScreen({ windowId: VAULT, app: "KeePassXC" })).rejects.toThrow(
      "PASSWORD_MANAGER_BLOCKED",
    );
  });

  it("returns no image when text recognition is missing", async () => {
    const linux = engine(desktop({ png: await white() }).helper);
    await expect(linux.captureScreen()).rejects.toThrow("Install tesseract-ocr");
    await expect(
      linux.maskWindowImage({ data: await white(), width: 1000, height: 800 }),
    ).rejects.toThrow("Install tesseract-ocr");
  });

  it("finds a password manager that accessibility does not list, or returns nothing", async () => {
    const png = await white();
    const running: Partial<ByPilotLinuxOptions> = {
      readDir: async (path) => (path === "/proc" ? [{ name: "31", isDirectory: () => true }] : []),
      readFile: async () => Buffer.from("keepassxc\n"),
    };
    const xwininfo = (args: string[]) =>
      args[0] === "-id"
        ? "  Map State: IsViewable\n"
        : '     0x1400003 "Database": ("keepassxc" "KeePassXC")  300x200+0+0  +600+100\n';
    const x11 = engine(desktop({ png }).helper, { ...running, exec: exec([], xwininfo) });
    expect(await pixel((await x11.captureScreen()).data, 700, 200)).toBe(0);
    const wayland = engine(desktop({ png }).helper, {
      ...running,
      exec: exec([], xwininfo),
      env: { WAYLAND_DISPLAY: "wayland-0" },
    });
    await expect(wayland.captureScreen()).rejects.toThrow("password manager is running");
    const blind = engine(desktop({ png }).helper, { ...running, exec: exec([]) });
    await expect(blind.ocrScreen()).rejects.toThrow("password manager is running");
  });

  it("aborts pending non-voice helper and tesseract stages on caller signal without spawning later stages", async () => {
    const png = await white();
    const helperCalls: string[] = [];
    let helperEntered!: () => void;
    const helperStarted = new Promise<void>((resolve) => {
      helperEntered = resolve;
    });
    let helperAborted = false;
    const blockingHelper: ByPilotLinuxOptions["helper"] = async (args, options) => {
      helperCalls.push(args[0]);
      if (args[0] === "list-displays") {
        helperEntered();
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener(
            "abort",
            () => {
              helperAborted = true;
              reject(options.signal?.reason ?? new Error("aborted"));
            },
            { once: true },
          );
        });
      }
      return { ok: true, data: [] };
    };
    const helperController = new AbortController();
    const linuxHelperOnly = engine(blockingHelper);
    const pendingList = linuxHelperOnly.listWindows(undefined, helperController.signal);
    await helperStarted;
    helperController.abort(new Error("stopped"));
    await expect(pendingList).rejects.toThrow("stopped");
    expect(helperAborted).toBe(true);
    expect(helperCalls).toEqual(["list-displays"]);

    const execCalls: string[] = [];
    let ocrEntered!: () => void;
    const ocrStarted = new Promise<void>((resolve) => {
      ocrEntered = resolve;
    });
    let ocrAborted = false;
    const blockingExec: ByPilotLinuxOptions["exec"] = async (file, _args, options) => {
      execCalls.push(file);
      ocrEntered();
      return new Promise((_resolve, reject) => {
        options.signal?.addEventListener(
          "abort",
          () => {
            ocrAborted = true;
            reject(options.signal?.reason ?? new Error("aborted"));
          },
          { once: true },
        );
      });
    };
    const ocrController = new AbortController();
    const linuxOcr = engine(desktop({ png }).helper, { exec: blockingExec });
    const pendingCapture = linuxOcr.captureScreen({}, ocrController.signal);
    await ocrStarted;
    ocrController.abort(new Error("stopped"));
    await expect(pendingCapture).rejects.toThrow("stopped");
    expect(ocrAborted).toBe(true);
    expect(execCalls).toEqual(["tesseract"]);
  });
});

describe("ByPilot Linux apps, files and system", () => {
  const entry = (lines: string[]) =>
    ["[Desktop Entry]", "Type=Application", ...lines, "[Desktop Action new]", "Name=Other"].join(
      "\n",
    );
  const files: Record<string, string> = {
    "/home/owner/.local/share/applications/hidden.desktop": entry(["Name=Hidden", "Hidden=true"]),
    "/usr/share/applications/hidden.desktop": entry(["Name=Hidden"]),
    "/usr/share/applications/org.gnome.Calculator.desktop": entry([
      "Name=Calculator",
      "Name[tr]=Hesap Makinesi",
      "Name[de]=Taschenrechner",
      "Exec=gnome-calculator %U",
    ]),
    "/var/lib/flatpak/exports/share/applications/org.gimp.GIMP.desktop": entry([
      "Name=GIMP",
      "Exec=/usr/bin/flatpak run --branch=stable org.gimp.GIMP @@u %U @@",
    ]),
    "/usr/share/applications/tool.desktop": entry(["Name=Tool", "Exec=python3 /opt/tool.py"]),
    "/usr/share/applications/service.desktop": entry(["Name=Service", "NoDisplay=true"]),
  };
  const installed: Partial<ByPilotLinuxOptions> = {
    readDir: async (dir) =>
      Object.keys(files)
        .filter((file) => file.slice(0, file.lastIndexOf("/")) === dir)
        .map((file) => ({ name: file.slice(dir.length + 1), isDirectory: () => false })),
    readFile: async (file) => Buffer.from(files[file]),
  };

  it("lists visible apps and finds them by any of their names", async () => {
    const linux = engine(desktop().helper, installed);
    expect((await linux.listApps()).map((app) => app.name)).toEqual(["Calculator", "GIMP", "Tool"]);
    const calculator = {
      name: "Calculator",
      executable: "gnome-calculator",
      path: "/usr/share/applications/org.gnome.Calculator.desktop",
      aliases: ["Hesap Makinesi", "gnome-calculator", "org.gnome.Calculator"],
    };
    for (const query of ["hesap", "Taschenrechner", "gnome-calc"])
      expect(await linux.listApps({ query })).toEqual([calculator]);
    // A flatpak app is its own id; a script behind an interpreter has no program identity.
    expect((await linux.listApps({ query: "org.gimp" }))[0]?.executable).toBe("org.gimp.GIMP");
    expect((await linux.listApps({ query: "tool" }))[0]).not.toHaveProperty("executable");
  });

  it("opens documents and refuses anything that would run", async () => {
    const opened: string[][] = [];
    const linux = engine(desktop().helper, {
      exec: async (file, args) => {
        if (file === "gio") throw missing();
        opened.push([file, ...args]);
        return { stdout: "" };
      },
      statPath: async (path) => ({
        isFile: () => true,
        isDirectory: () => false,
        mode: path.includes("tool") ? 0o755 : 0o644,
      }),
    });
    for (const target of ["/home/owner/app.desktop", "/home/owner/run.sh", "/home/owner/tool.txt"])
      await expect(linux.openTarget({ target })).rejects.toBeInstanceOf(DesktopNotDelivered);
    await expect(linux.openTarget({ target: "/home/owner/notes.pdf" })).resolves.toMatchObject({
      delivery: "delivered_verified",
    });
    expect(opened).toEqual([["xdg-open", "/home/owner/notes.pdf"]]);
  });

  it("uses the next audio tool when one is missing and refuses what it cannot do", async () => {
    const ran: string[] = [];
    const linux = engine(desktop().helper, {
      exec: async (file, args) => {
        if (file !== "pactl") throw missing();
        ran.push(args.join(" "));
        return {
          stdout: args[0] === "get-sink-mute" ? "Mute: no" : "Volume: front-left: 1 / 40% / 0 dB",
        };
      },
    });
    await expect(linux.systemAction({ action: "set-volume", level: 40 })).resolves.toMatchObject({
      delivery: "delivered_verified",
      system: { volumePercent: 40, muted: false },
    });
    expect(ran[0]).toBe("set-sink-volume @DEFAULT_SINK@ 40%");
    for (const action of ["sleep", "lock"] as const)
      await expect(linux.systemAction({ action })).resolves.toMatchObject({
        delivery: "not_delivered",
        code: "unsupported_action",
      });
    await expect(
      linux.pointerAction({ target: "screen", action: "press", keys: "playpause" }),
    ).resolves.toMatchObject({ delivery: "not_delivered", code: "unsupported_key" });
  });
});
