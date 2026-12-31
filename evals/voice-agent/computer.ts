import { createHash } from "node:crypto";
// @ts-expect-error -- pngjs ships no types.
import { PNG } from "pngjs";
import { byPilotPunctuation, parseByPilotKeys } from "../../host/desktop/bypilot-windows";
import { checkOperatorTarget, operatorWindow } from "../../host/desktop/operator-target";
import { DesktopNotDelivered } from "../../host/desktop/desktop-not-delivered";
import { maskText, protectedWindow } from "../../host/desktop/privacy/text";
import { sameDesktopApp } from "../../host/desktop/desktop-control-permission";
import type {
  DesktopControlRequest,
  DesktopControlResponse,
} from "../../src/shared/model/host-contracts/desktop-control";

/** One thing on a simulated screen. Its state lives in the application, never in the control. */
export type Control = {
  id: string;
  role: string;
  name: string;
  value?: string;
  states?: string[];
  /** Drawn by the application itself: only the picture and its recognized text show it. */
  painted?: boolean;
  click?(): void;
  doubleClick?(): void;
  /** An editable field receives its whole new text. */
  edit?(text: string): void;
  /** A click selects its whole content, as in a cell or an address bar. */
  selects?: boolean;
  /** Enter in this field. It may name the control that gets the focus next. */
  submit?(): string | void;
};
export type Screen = { title: string; rows: Control[][] };
export type App = {
  executable: string;
  /** Names the owner may use for it. */
  names: string[];
  screen(): Screen;
  /** A window this application owns; it takes the input while it is open. */
  dialog?(): Screen | undefined;
  /** True when the application handled the key itself; an id also moves the focus there. */
  key?(combo: string): boolean | string | void;
  /** Text that arrives while no field has the focus. */
  text?(text: string): void;
  /** What Ctrl+C takes while no field has the focus. */
  copy?(): string | undefined;
  /** Opens a file or address; false when it is not for this application. */
  open?(target: string): boolean;
  /** Time passes: called once for every look at the screen. */
  tick?(): void;
};
/** What goes wrong with an input, once per entry unless `times` says otherwise. */
export type Fault = {
  when(input: DesktopControlRequest, target?: Control): boolean;
  times?: number;
} & (
  | { kind: "refused"; code: string }
  /** The driver cannot tell: the effect happened (`done`) or did not. */
  | { kind: "unknown"; done: boolean }
);
export type SimulatedFile = { text: string; size?: number; modified?: string };
export type Picture = {
  title: string;
  marks: { text: string; x: number; y: number; width: number; height: number; role: string }[];
};
export type Renderer = (picture: Picture) => Promise<string>;

const WIDTH = 1200;
const HEIGHT = 800;
const DOCUMENTS = "C:\\Users\\Owner";
const EDITS = new Set(["textfield", "document", "cell"]);
export const home = (path: string) => `${DOCUMENTS}\\${path}`;
const fold = (text: string) =>
  text
    .normalize("NFC")
    .trim()
    .toLocaleLowerCase("tr")
    .replace(/\.exe$/, "");
const folder = (path: string) => path.slice(0, path.lastIndexOf("\\"));
const base = (path: string) => path.slice(path.lastIndexOf("\\") + 1);

/** A picture that changes with the screen, for runs in which nobody looks at it. */
export const blankPicture: Renderer = async (picture) => {
  // Keep changes local, so a new label elsewhere is not a changed click target.
  const width = 360,
    height = 240;
  const png = new PNG({ width, height });
  png.data.fill(255);
  const title = { x: 0.5, y: 0.03, width: 1, height: 0.06, text: picture.title };
  for (const mark of [title, ...picture.marks]) {
    const color = createHash("sha256").update(JSON.stringify(mark)).digest();
    const left = Math.max(0, Math.floor((mark.x - mark.width / 2) * width));
    const top = Math.max(0, Math.floor((mark.y - mark.height / 2) * height));
    const right = Math.min(width, Math.ceil((mark.x + mark.width / 2) * width));
    const bottom = Math.min(height, Math.ceil((mark.y + mark.height / 2) * height));
    for (let y = top; y < bottom; y++)
      for (let x = left; x < right; x++) color.copy(png.data, (y * width + x) * 4, 0, 3);
  }
  return PNG.sync.write(png).toString("base64");
};

type Placed = Control & { x: number; y: number; width: number; height: number };
type Window = { id: string; pid: number; app: App; screen: Screen; owned: boolean };
type Operation = NonNullable<DesktopControlResponse["operation"]>;
type Authority = () => boolean | Promise<boolean>;
type Grants = {
  authorized?: Authority;
  physicalAuthorized?: Authority;
  sensitiveAuthorized?: Authority;
};

/**
 * A computer that exists only in memory. It answers the requests that Bycoda's own desktop tools
 * send to the real driver, so everything above the driver is production code. State changes only
 * through these requests.
 */
export class Computer {
  permissionMode: "ask" | "full" = "full";
  ownerPresent = true;
  private readonly allowedApps = new Set<string>();
  appAllowed(app: string) {
    return (
      this.permissionMode === "full" ||
      [...this.allowedApps].some(
        (name) =>
          sameDesktopApp(name, app, "win32") ||
          (!!this.find(name) && this.find(name) === this.find(app)),
      )
    );
  }
  allowApp(app: string) {
    this.allowedApps.add(app);
  }
  readonly files = new Map<string, SimulatedFile>();
  readonly folders = new Set<string>([DOCUMENTS]);
  readonly system = {
    volumePercent: 60,
    muted: false,
    brightnessPercent: 70,
    wifiEnabled: true,
    bluetoothEnabled: true,
    batteryPercent: 81,
    charging: true,
  };
  /** Session endings the owner approved: lock, sleep, sign-out, restart, shut-down. */
  readonly power: string[] = [];
  clipboard?: string;
  /** Every input that reached an application, oldest first. */
  readonly effects: { op: string; app?: string; detail: string }[] = [];
  readonly faults: Fault[] = [];
  private readonly open: string[] = [];
  private readonly focus = new Map<string, string>();
  private allSelected = false;
  private readonly snapshots = new Map<string, { windowId: string; ids: string[] }>();
  private readonly receipts = new Map<string, Operation>();
  private serial = 0;

  constructor(
    readonly apps: App[],
    private readonly render: Renderer = blankPicture,
  ) {}

  /** Puts a file and its folders in place. */
  put(path: string, file: SimulatedFile | string) {
    this.files.set(path, typeof file === "string" ? { text: file } : file);
    for (let at = folder(path); at.length >= DOCUMENTS.length; at = folder(at))
      this.folders.add(at);
  }
  launch(executable: string) {
    const at = this.open.indexOf(executable);
    if (at >= 0) this.open.splice(at, 1);
    this.open.push(executable);
  }
  foreground() {
    const front = this.windows().at(-1);
    return front && { app: front.app.executable, title: front.screen.title };
  }

  private find(name: string) {
    return this.apps.find((app) =>
      [app.executable, ...app.names].some((n) => fold(n) === fold(name)),
    );
  }
  /** Back to front; an owned dialog lies directly over its application. */
  private windows(): Window[] {
    return this.open.flatMap((executable) => {
      const index = this.apps.findIndex((app) => app.executable === executable);
      const app = this.apps[index]!;
      const pid = 1000 + index;
      const dialog = app.dialog?.();
      return [
        { id: `${pid}1`, pid, app, screen: app.screen(), owned: false },
        ...(dialog ? [{ id: `${pid}2`, pid, app, screen: dialog, owned: true }] : []),
      ];
    });
  }
  private window(id: string | undefined) {
    const window =
      id === undefined ? this.windows().at(-1) : this.windows().find((w) => w.id === id);
    if (!window) throw Object.assign(new Error("Window disappeared."), { code: "WINDOW_GONE" });
    return window;
  }
  private place({ screen }: Window): Placed[] {
    const height = Math.min(0.08, 0.9 / Math.max(1, screen.rows.length));
    return screen.rows.flatMap((row, y) =>
      row.map((control, x) => ({
        ...control,
        width: 0.96 / row.length,
        height,
        x: 0.02 + ((x + 0.5) * 0.96) / row.length,
        y: 0.08 + (y + 0.5) * height,
      })),
    );
  }
  private states(window: Window, control: Control) {
    return [
      ...(control.states ?? []),
      ...(this.focus.get(window.id) === control.id ? ["focused"] : []),
    ];
  }
  private snapshot(window: Window, keep: (control: Placed) => boolean = () => true) {
    const placed = this.place(window).filter((control) => !control.painted && keep(control));
    const snapshotId = `snap-${++this.serial}`;
    this.snapshots.set(snapshotId, { windowId: window.id, ids: placed.map(({ id }) => id) });
    const lines = [
      { ref_id: ":window", role: "window", name: window.screen.title },
      ...placed.map((control, index) => ({
        ref_id: `@e${index + 1}`,
        role: control.role,
        name: control.name,
        ...(control.value === undefined ? {} : { value: control.value }),
        states: this.states(window, control),
      })),
    ];
    return {
      snapshotId,
      app: window.app.executable,
      windowId: window.id,
      complete: true,
      treeJson: lines.map((line) => JSON.stringify(line)).join("\n"),
      nextCursor: null,
    };
  }
  private picture(window: Window): Picture {
    return {
      title: window.screen.title,
      marks: this.place(window).map((control) => ({
        text: shown(control),
        role: `${control.role}${this.states(window, control).includes("focused") ? " focused" : ""}`,
        x: control.x,
        y: control.y,
        width: control.width,
        height: control.height,
      })),
    };
  }
  private ocr(window: Window, scope: "window" | "screen", query?: string) {
    const marks = this.picture(window).marks.filter(({ text }) => text);
    return {
      engine: "native" as const,
      scope,
      width: WIDTH,
      height: HEIGHT,
      fullText: [window.screen.title, ...marks.map(({ text }) => text)].join("\n"),
      matches: marks
        .filter(({ text }) => !query || fold(text).includes(fold(query)))
        .map(({ text, x, y, height }) => ({
          text,
          x,
          y,
          width: Math.min(0.4, 0.009 * text.length),
          height: height / 2,
        })),
    };
  }

  // Input ---------------------------------------------------------------------------------------
  private press(window: Window, keys: string) {
    const combo = parseByPilotKeys(keys, "win32").join("+");
    const field = this.place(window).find((control) => control.id === this.focus.get(window.id));
    const handled = window.app.key?.(combo);
    if (typeof handled === "string") return this.select(window, handled);
    if (handled) return;
    if (combo === "tab") {
      const stops = this.place(window).filter((control) => control.edit || control.click);
      const at = stops.findIndex((control) => control.id === field?.id);
      const next = stops[(at + 1) % Math.max(1, stops.length)];
      if (next) this.focus.set(window.id, next.id);
      this.allSelected = !!next?.edit;
      return;
    }
    if (combo === "ctrl+c" || combo === "ctrl+x") {
      const text = field?.edit ? (field.value ?? "") : window.app.copy?.();
      if (text !== undefined) this.clipboard = text;
      if (combo === "ctrl+x") field?.edit?.("");
      return;
    }
    if (combo === "ctrl+v") return this.type(window, this.clipboard ?? "");
    if (combo === "ctrl+a") {
      this.allSelected = !!field?.edit;
      return;
    }
    if (field && !field.edit && (combo === "enter" || combo === "space")) return field.click?.();
    if (combo === "enter" && field?.submit) {
      const next = field.submit();
      if (next) this.select(window, next);
      return;
    }
    if ((combo === "backspace" || combo === "delete") && field?.edit) {
      const text = this.allSelected ? "" : (field.value ?? "").slice(0, -1);
      this.allSelected = false;
      return field.edit(text);
    }
    const text =
      combo === "space" ? " " : combo === "enter" ? "\n" : (byPilotPunctuation(combo) ?? combo);
    if (text.length === 1 && (field?.edit || window.app.text)) this.type(window, text);
  }
  /** Moves the focus; what is typed next replaces the content, as in an address bar or a cell. */
  private select(window: Window, id: string) {
    this.focus.set(window.id, id);
    this.allSelected = true;
  }
  private type(window: Window, text: string, mode = "insert-at-caret") {
    const field = this.place(window).find((control) => control.id === this.focus.get(window.id));
    if (field && /password|secure|protected/i.test([field.role, ...(field.states ?? [])].join(" ")))
      throw new Refused("protected_field");
    if (field?.edit) {
      field.edit(this.allSelected || mode === "replace-all" ? text : (field.value ?? "") + text);
      this.allSelected = false;
    } else if (window.app.text) window.app.text(text);
    // Physical keystrokes can reach an app that ignores them. Only readback can verify them.
  }
  private click(window: Window, control: Control | undefined, twice = false) {
    this.allSelected = !!control?.selects;
    if (!control) return;
    if (control.states?.includes("disabled")) return;
    if (control.edit || control.click) this.focus.set(window.id, control.id);
    if (twice && control.doubleClick) control.doubleClick();
    else control.click?.();
  }
  private at(window: Window, x: number, y: number) {
    return this.place(window).find(
      (control) =>
        Math.abs(control.x - x) <= control.width / 2 &&
        Math.abs(control.y - y) <= control.height / 2,
    );
  }

  /** Runs one input exactly once and says what a driver would know about it. */
  private effect(
    input: DesktopControlRequest & { requestId?: string },
    target: Control | undefined,
    detail: string,
    run: () => void,
    verified = false,
  ): Operation {
    const requestId = input.requestId ?? "";
    const known = this.receipts.get(requestId);
    if (known) return known;
    const fault = this.faults.find((item) => (item.times ?? 1) > 0 && item.when(input, target));
    if (fault) fault.times = (fault.times ?? 1) - 1;
    let operation: Operation = {
      requestId,
      state: "settled",
      ok: true,
      delivery: verified ? "delivered_verified" : "delivered_unverified",
      retry: "unsafe",
    };
    const refused = (errorCode: string): Operation => ({
      ...operation,
      ok: false,
      delivery: "not_delivered",
      retry: "safe",
      errorCode,
    });
    if (fault?.kind === "refused") operation = refused(fault.code);
    else
      try {
        if (fault?.kind !== "unknown" || fault.done) {
          run();
          this.effects.push({
            op: input.op,
            ...("app" in input && input.app ? { app: input.app } : {}),
            detail,
          });
        }
        if (fault?.kind === "unknown")
          operation = { ...operation, ok: false, delivery: "unknown", retry: "unknown" };
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        operation = refused(error.code);
      }
    this.receipts.set(requestId, operation);
    return operation;
  }

  private describe(window: Window, front: Window | undefined) {
    return {
      id: window.id,
      title: window.screen.title,
      app: window.app.executable,
      pid: window.pid,
      foreground: window.id === front?.id,
      ...(window.owned ? { transientFor: `${window.pid}1` } : {}),
      bounds: { x: 0, y: 0, width: WIDTH, height: HEIGHT },
    };
  }
  async request(input: DesktopControlRequest, grants?: Grants): Promise<DesktopControlResponse> {
    if ("app" in input && input.app && !this.appAllowed(input.app))
      throw new DesktopNotDelivered("Application not approved.");
    const pin = operatorWindow.getStore();
    if (pin && (input.op === "pointer" || input.op === "window")) {
      const windows = this.windows();
      const live = windows.find((w) => w.id === pin.id);
      try {
        await checkOperatorTarget(
          pin,
          input,
          live && this.describe(live, windows.at(-1)),
          async () => ({
            masked: true,
            data: await this.render(this.picture(live!)),
          }),
        );
      } catch (error) {
        if (!(error instanceof DesktopNotDelivered)) throw error;
        return { operation: this.missing(input.requestId, "target_changed") };
      }
    }
    if (grants || this.permissionMode === "ask") {
      const physical =
        (input.op === "act" && input.headed) ||
        ["pointer", "window", "open", "files.manage", "system"].includes(input.op);
      const sensitive =
        input.op === "clipboard" ||
        ((input.op === "ocr" || (input.op === "waitFor" && input.kind === "text")) &&
          (input.scope ?? "screen") === "screen");
      if (
        !(await grants?.authorized?.()) ||
        (physical && !(await grants?.physicalAuthorized?.())) ||
        (sensitive && !(await grants?.sensitiveAuthorized?.()))
      ) {
        if ("requestId" in input && input.requestId)
          return { operation: this.missing(input.requestId, "AUTHORITY_REVOKED") };
        if (physical || sensitive || grants)
          throw new DesktopNotDelivered("Authorization expired.");
      }
    }
    switch (input.op) {
      case "status":
        return {
          status: {
            installed: true,
            verified: true,
            enabled: true,
            stopped: false,
            active: false,
            capabilities: {
              driver: "agent-desktop",
              ready: true,
              physicalInputEnabled: true,
              byPilot: true,
              physicalOnlyActions: [],
              unsupportedActions: [],
            },
            upstreamRef: "simulated",
            protocol: "simulated",
          },
        };
      case "windows.list": {
        for (const app of this.apps) app.tick?.();
        const windows = this.windows();
        return {
          windows: windows
            .filter(
              ({ app, screen }) =>
                (!input.app || this.find(input.app) === app) &&
                this.appAllowed(app.executable) &&
                !protectedWindow(app.executable, screen.title),
            )
            .map((window) => ({
              ...this.describe(window, windows.at(-1)),
              title: maskText(window.screen.title),
            })),
        };
      }
      case "apps.list":
        return {
          apps: this.apps
            .filter(({ executable, names }) =>
              [executable, ...names].some((name) => fold(name).includes(fold(input.query ?? ""))),
            )
            .slice(0, input.limit ?? 50)
            .map(({ executable, names }) => ({ name: names[0]!, executable })),
        };
      case "monitors.list": {
        const bounds = { x: 0, y: 0, width: WIDTH, height: HEIGHT };
        return {
          monitors: [{ index: 0, primary: true, scaleFactor: 1, bounds, workArea: bounds }],
        };
      }
      case "snapshot":
        return { snapshot: { ...this.snapshot(this.target(input)), app: input.app } };
      case "find": {
        const { role, name, text } = input.query;
        const has = (value: string | undefined, query: string | undefined) =>
          !query || fold(value ?? "").includes(fold(query));
        const found = this.snapshot(
          this.target(input),
          (control) =>
            has(control.role, role) &&
            has(control.name, name) &&
            has(`${control.name} ${control.value ?? ""}`, text),
        );
        return { snapshot: { ...found, app: input.app } };
      }
      case "ocr":
        return {
          ocr: this.ocr(this.target(input), input.scope ?? "screen", input.query),
        };
      case "screenshot": {
        const window = this.target(input);
        return {
          screenshot: {
            app: window.app.executable,
            windowId: window.id,
            mimeType: "image/png",
            data: await this.render(this.picture(window)),
            width: WIDTH,
            height: HEIGHT,
          },
        };
      }
      case "wait":
        return { ok: true };
      case "waitFor": {
        for (const app of this.apps) app.tick?.();
        if (input.kind === "window") {
          const window = this.windows().find(
            ({ app, screen }) =>
              (!input.app || this.find(input.app) === app) &&
              (!input.title || fold(screen.title).includes(fold(input.title))),
          );
          return {
            waitResult: {
              found: !!window,
              elapsedMs: 1,
              ...(window
                ? {
                    window: {
                      id: window.id,
                      title: window.screen.title,
                      app: window.app.executable,
                      pid: window.pid,
                    },
                  }
                : {}),
            },
          };
        }
        const match = this.ocr(this.target(input), "window", input.query).matches[0];
        return { waitResult: { found: !!match, elapsedMs: 1, ...(match ? { match } : {}) } };
      }
      case "launch": {
        const app = this.find(input.app);
        if (!app) return { operation: this.missing(input.requestId, "APP_NOT_FOUND") };
        if (this.open.includes(app.executable)) {
          return {
            operation: {
              requestId: input.requestId,
              state: "settled",
              ok: true,
              delivery: "not_delivered",
              retry: "safe",
              outcome: "window_reused",
            },
          };
        }
        const operation = this.effect(input, undefined, app.executable, () =>
          this.launch(app.executable),
        );
        const window = this.windows().at(-1);
        if (!operation.ok || !window) return { operation };
        return {
          operation: { ...operation, delivery: "delivered_verified" },
          windows: [
            {
              id: window.id,
              title: window.screen.title,
              app: window.app.executable,
              pid: window.pid,
            },
          ],
        };
      }
      case "window": {
        const window = this.target(input);
        return {
          operation: this.effect(input, undefined, input.action, () => {
            if (input.action === "focus") this.launch(window.app.executable);
            if (input.action === "close" || input.action === "minimize")
              this.open.splice(this.open.indexOf(window.app.executable), 1);
          }),
        };
      }
      case "pointer":
        return { operation: this.pointer(input) };
      case "act":
        return this.act(input);
      case "open":
        return {
          operation: this.effect(input, undefined, input.target, () => {
            const target = /^https?:/i.test(input.target) ? input.target : this.path(input.target);
            const app = this.apps.find((item) => item.open?.(target));
            if (!app) throw new Refused("TARGET_NOT_FOUND");
            this.launch(app.executable);
          }),
        };
      case "clipboard": {
        const operation = this.effect(
          input,
          undefined,
          input.action,
          () => {
            if (input.action === "set") this.clipboard = input.text;
            if (input.action === "clear") this.clipboard = undefined;
          },
          true,
        );
        return {
          operation,
          ...(input.action === "get"
            ? {
                clipboard: {
                  found: this.clipboard !== undefined,
                  ...(this.clipboard === undefined ? {} : { text: this.clipboard }),
                },
              }
            : {}),
        };
      }
      case "system": {
        if (input.action === "status") return { system: { ...this.system, monitorsCount: 1 } };
        const operation = this.effect(
          input,
          undefined,
          input.action,
          () => {
            const { system } = this;
            if (input.action === "set-volume") system.volumePercent = input.level!;
            else if (input.action === "set-brightness") system.brightnessPercent = input.level!;
            else if (input.action === "set-mute") system.muted = input.muted!;
            else if (input.action === "set-wifi") system.wifiEnabled = input.enabled!;
            else if (input.action === "set-bluetooth") system.bluetoothEnabled = input.enabled!;
            else this.power.push(input.action);
          },
          true,
        );
        return { operation, system: { ...this.system } };
      }
      case "files.find": {
        const within = input.folder ? this.path(input.folder) : DOCUMENTS;
        const matches = (path: string) =>
          fold(path).startsWith(fold(within)) &&
          fold(base(path)).includes(fold(input.query.replaceAll("*", "")));
        const found = [
          ...[...this.folders].filter(matches).map((path) => ({
            name: base(path),
            path,
            kind: "directory" as const,
          })),
          ...[...this.files]
            .filter(([path]) => matches(path))
            .map(([path, file]) => ({
              name: base(path),
              path,
              kind: "file" as const,
              sizeBytes: file.size ?? file.text.length,
              ...(file.modified ? { modifiedAt: file.modified } : {}),
            })),
        ].slice(0, input.limit ?? 50);
        return {
          files: found,
          fileSearch: {
            partial: false,
            indexed: true,
            visited: this.files.size + this.folders.size,
            reasons: [],
          },
        };
      }
      case "files.manage":
        return this.manage(input);
      default:
        throw new Error(`The simulated computer does not answer ${input.op}.`);
    }
  }

  private missing(requestId: string, errorCode: string): Operation {
    return {
      requestId,
      state: "settled",
      ok: false,
      delivery: "not_delivered",
      retry: "safe",
      errorCode,
    };
  }
  private target(input: { app?: string; windowId?: string }) {
    if (input.app) {
      const app = this.find(input.app);
      const window = this.windows().findLast(
        (item) => item.app === app && (!input.windowId || item.id === input.windowId),
      );
      if (!window)
        throw Object.assign(new Error("The app is not running."), { code: "APP_NOT_RUNNING" });
      return window;
    }
    return this.window(input.windowId);
  }
  private path(path: string) {
    const full = path.replaceAll("/", "\\").replace(/^(?:~|%USERPROFILE%)/i, DOCUMENTS);
    const known = [...this.files.keys(), ...this.folders].find((item) => fold(item) === fold(full));
    return known ?? full.replace(/\\$/, "");
  }
  private pointer(input: Extract<DesktopControlRequest, { op: "pointer" }>): Operation {
    const window = input.target === "window" ? this.target(input) : this.window(undefined);
    const control =
      input.x !== undefined && input.y !== undefined
        ? this.at(window, input.x, input.y)
        : undefined;
    const front = this.windows().at(-1);
    if (front?.id !== window.id) return this.missing(input.requestId, "TARGET_NOT_FOREGROUND");
    const detail = [input.action, control?.name, input.keys, input.text].filter(Boolean).join(" ");
    return this.effect(input, control, detail, () => {
      if (input.action === "click") this.click(window, control);
      else if (input.action === "double-click") this.click(window, control, true);
      else if (input.action === "press") this.press(window, input.keys!);
      else if (["type", "paste", "write"].includes(input.action)) {
        if (
          (input.pid !== undefined && input.pid !== window.pid) ||
          (input.expectedTitle !== undefined &&
            input.expectedTitle !==
              (operatorWindow.getStore() ? maskText(window.screen.title) : window.screen.title))
        )
          throw new Refused("TARGET_CHANGED");
        if (input.action === "write") {
          const field = this.place(window).find((c) => c.id === this.focus.get(window.id));
          if (field?.role !== "document" || !field.edit) throw new Refused("no_editor");
          if (
            this.allSelected &&
            field.value &&
            !operatorWindow.getStore() &&
            input.writeMode === "insert-at-caret"
          )
            throw new Refused("selection_active");
        }
        this.type(window, input.text!, input.writeMode);
      }
    });
  }
  private act(input: Extract<DesktopControlRequest, { op: "act" }>): DesktopControlResponse {
    const snapshot = this.snapshots.get(input.snapshotId);
    const window = snapshot && this.windows().find(({ id }) => id === snapshot.windowId);
    const id = snapshot?.ids[Number(/^@e(\d+)$/.exec(input.ref)?.[1]) - 1];
    const control = window && this.place(window).find((item) => item.id === id);
    if (!window || (!control && input.ref !== ":window"))
      return { operation: this.missing(input.requestId, "STALE_REF"), refsExpired: true };
    const text = input.text ?? "";
    const operation = this.effect(
      input,
      control,
      `${input.action} ${control?.name ?? ""} ${text}`,
      () => {
        if (input.action === "press") {
          if (control) this.focus.set(window.id, control.id);
          return this.press(window, text);
        }
        if (input.action === "focus-window") return this.launch(window.app.executable);
        if (input.action === "close-window") {
          this.open.splice(this.open.indexOf(window.app.executable), 1);
          return;
        }
        if (["scroll", "scroll-to", "hover", "expand", "collapse"].includes(input.action)) return;
        if (input.action === "type") {
          if (control) this.focus.set(window.id, control.id);
          return this.type(window, text);
        }
        if (!control) throw new Refused("ACTION_NOT_SUPPORTED");
        if (["set-value", "clear"].includes(input.action)) {
          if (!control.edit) throw new Refused("ACTION_NOT_SUPPORTED");
          this.focus.set(window.id, control.id);
          return control.edit(input.action === "clear" ? "" : text);
        }
        if (input.action === "focus") return void this.focus.set(window.id, control.id);
        const checked = control.states?.includes("checked");
        if ((input.action === "check" && checked) || (input.action === "uncheck" && !checked))
          return;
        this.click(window, control, input.action === "double-click");
      },
    );
    this.snapshots.delete(input.snapshotId);
    const after = this.windows().findLast(({ app }) => app === window.app);
    return {
      operation,
      refsExpired: true,
      ...(after ? { next: this.snapshot(after) } : {}),
    };
  }
  private manage(
    input: Extract<DesktopControlRequest, { op: "files.manage" }>,
  ): DesktopControlResponse {
    const path = this.path(input.path);
    const file = this.files.get(path);
    if (input.action === "read") {
      if (!file) return { operation: this.missing(input.requestId, "FILE_NOT_FOUND") };
      return {
        operation: this.effect(input, undefined, `read ${path}`, () => {}, true),
        dataJson: JSON.stringify({ path, text: file.text }),
      };
    }
    let destination = input.destination && this.path(input.destination);
    // A folder as the destination keeps the name.
    if (destination && this.folders.has(destination)) destination += `\\${base(path)}`;
    if (destination && !destination.includes("\\")) destination = `${folder(path)}\\${destination}`;
    const result = destination ?? path;
    const operation = this.effect(
      input,
      undefined,
      `${input.action} ${path}${destination ? ` ${destination}` : ""}`,
      () => {
        const free = () => {
          if (this.files.has(result) || this.folders.has(result)) throw new Refused("FILE_EXISTS");
        };
        const parent = () => {
          if (!this.folders.has(folder(result))) throw new Refused("FOLDER_NOT_FOUND");
        };
        switch (input.action) {
          case "mkdir":
            free();
            this.folders.add(path);
            return;
          case "create":
            free();
            parent();
            this.files.set(path, { text: input.text ?? "" });
            return;
          case "copy":
          case "move":
          case "rename":
            if (!file) throw new Refused("FILE_NOT_FOUND");
            free();
            parent();
            this.files.set(result, file);
            if (input.action !== "copy") this.files.delete(path);
            return;
          case "archive": {
            const members = (input.paths ?? [input.path]).map((item) => this.path(item));
            if (members.some((item) => !this.files.has(item))) throw new Refused("FILE_NOT_FOUND");
            const archive = input.paths ? result : destination!;
            this.files.set(archive, { text: members.map(base).join("\n") });
            return;
          }
          case "spreadsheet":
            free();
            parent();
            this.files.set(path, {
              text: (input.rows ?? []).map((row) => row.join("\t")).join("\n"),
            });
        }
      },
      true,
    );
    return { operation, ...(operation.ok ? { dataJson: JSON.stringify({ path: result }) } : {}) };
  }
}

class Refused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
/** What a person sees of a control: a field shows its content, everything else its label. */
function shown(control: Control): string {
  if (EDITS.has(control.role)) return control.value || control.name;
  const mark = control.states?.includes("checked") ? " ✓" : "";
  return `${control.name}${control.value === undefined ? "" : ` ${control.value}`}${mark}`;
}
