import { z } from "zod";

export const AGENT_DESKTOP_UPSTREAM_REF = "9eb9b296192fcb70bda25e918cd6dd66abfa3d0d";
export const AGENT_DESKTOP_PROTOCOL = "2.5";
export const DESKTOP_PERMISSION_MODES = ["ask", "full"] as const;
/** Native helper behind the desktop tools; the owner picks one in Computer use settings. */
export const DESKTOP_DRIVERS = ["agent-desktop", "cua-driver"] as const;
export type DesktopDriver = (typeof DESKTOP_DRIVERS)[number];
export const DESKTOP_PROVIDERS = ["chatgpt", ...DESKTOP_DRIVERS] as const;
export type DesktopProvider = (typeof DESKTOP_PROVIDERS)[number];
const providerOrder = z
  .array(z.enum(DESKTOP_PROVIDERS))
  .min(DESKTOP_PROVIDERS.length)
  .max(DESKTOP_PROVIDERS.length);
export function desktopProviderOrder(
  config: Pick<DesktopControlConfiguration, "driver" | "providerOrder">,
): DesktopProvider[] {
  if (config.providerOrder && new Set(config.providerOrder).size === DESKTOP_PROVIDERS.length)
    return config.providerOrder;
  return [
    "chatgpt",
    config.driver,
    config.driver === "cua-driver" ? "agent-desktop" : "cua-driver",
  ];
}
export const CUA_DRIVER_RELEASE = "cua-driver-rs-v0.49.11";
export const DESKTOP_OCR_ENGINES = ["native"] as const;
export const DESKTOP_FILE_ACTIONS = [
  "read",
  "create",
  "mkdir",
  "copy",
  "move",
  "rename",
  "archive",
  "spreadsheet",
] as const;
export type DesktopOcrEngine = (typeof DESKTOP_OCR_ENGINES)[number];
export const DESKTOP_WINDOW_ACTIONS = [
  "focus",
  "minimize",
  "maximize",
  "restore",
  "close",
  "move",
  "resize",
  "snap",
  "move-to-monitor",
] as const;
export type DesktopWindowAction = (typeof DESKTOP_WINDOW_ACTIONS)[number];
export const DESKTOP_SNAP_POSITIONS = [
  "left",
  "right",
  "top",
  "bottom",
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
  "center",
] as const;
export type DesktopSnapPosition = (typeof DESKTOP_SNAP_POSITIONS)[number];
export const DESKTOP_POINTER_ACTIONS = [
  "click",
  "double-click",
  "right-click",
  "middle-click",
  "move",
  "drag",
  "scroll",
  "type",
  "paste",
  "press",
  "write",
] as const;
export type DesktopPointerAction = (typeof DESKTOP_POINTER_ACTIONS)[number];
/** Keys held during a pointer action. `win` is Command on a Mac. */
export const DESKTOP_POINTER_MODIFIERS = ["ctrl", "shift", "alt", "win"] as const;
export const DESKTOP_DRAG_BUTTONS = ["left", "right", "middle"] as const;
export const DESKTOP_CLIPBOARD_ACTIONS = ["get", "set", "clear", "set-files", "set-image"] as const;
export const DESKTOP_SYSTEM_ACTIONS = [
  "status",
  "set-volume",
  "set-mute",
  "set-brightness",
  "set-wifi",
  "set-bluetooth",
  "lock",
  "sleep",
  "sign-out",
  "restart",
  "shut-down",
] as const;
export type DesktopSystemAction = (typeof DESKTOP_SYSTEM_ACTIONS)[number];
export const DESKTOP_MODIFIER_ALIASES: Readonly<Record<string, string>> = {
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
};
/** These system shortcuts are unavailable even with a physical-input grant. `platform` is the
 * computer that receives the keys. */
export function isForbiddenDesktopShortcut(value: string, platform: string): boolean {
  const normalized = value.normalize("NFKC").toLowerCase();
  const keys = normalized
    .split(/[\s+-]+/)
    .filter(Boolean)
    .map((key) =>
      Object.prototype.hasOwnProperty.call(DESKTOP_MODIFIER_ALIASES, key)
        ? DESKTOP_MODIFIER_ALIASES[key]
        : key,
    );
  const compact = normalized.replace(/[^a-z0-9]/g, "");
  // macOS: Command+Control+Q locks the screen, Command+Shift+Q logs out (with or without
  // Option). Command+L and Option+F4 are ordinary app shortcuts there.
  if (platform === "darwin")
    return (
      keys.includes("q") &&
      keys.includes("win") &&
      (keys.includes("ctrl") || keys.includes("shift"))
    );
  // Only the exact chords: Alt+F4 and Win+L (any order); Ctrl+Win+Left etc. stay allowed.
  return (
    (keys.includes("alt") && keys.includes("f4")) ||
    (keys.includes("win") && keys.includes("l")) ||
    /^(?:altf4|f4alt|(?:win(?:dows)?|meta|super)l|l(?:win(?:dows)?|meta|super))$/.test(compact)
  );
}
function requestSchema(bounded: boolean) {
  const text = (max: number) => (bounded ? z.string().min(1).max(max) : z.string());
  const plain = (max: number) => (bounded ? z.string().max(max) : z.string());
  const findQuery = z.strictObject({
    role: text(100).optional(),
    name: text(500).optional(),
    text: text(500).optional(),
    exact: z.boolean().optional(),
  });
  return z.discriminatedUnion("op", [
    z.strictObject({ op: z.literal("status") }),
    z.strictObject({
      op: z.literal("configure"),
      expectedVersion: z.number().int().nonnegative(),
      configuration: z.strictObject({
        enabled: z.boolean(),
        binaryPath: plain(4096),
        binarySha256: plain(64),
        allowedApps: z.array(text(200)).max(50),
        allowPhysicalInput: z.boolean(),
        permissionMode: z.enum(DESKTOP_PERMISSION_MODES).optional(),
        allowAllApps: z.boolean().optional(),
        driver: z.enum(DESKTOP_DRIVERS).optional(),
        providerOrder: providerOrder.optional(),
      }),
    }),
    z.strictObject({
      op: z.literal("snapshot"),
      app: text(200),
      windowId: text(200).optional(),
      maxChars: z.number().int().min(1000).max(40000).optional(),
      cursor: text(300).optional(),
    }),
    z.strictObject({ op: z.literal("windows.list"), app: text(200).optional() }),
    z.strictObject({ op: z.literal("launch"), requestId: text(200), app: text(200) }),
    z.strictObject({
      op: z.literal("window"),
      requestId: text(200),
      app: text(200),
      windowId: text(200),
      action: z.enum(DESKTOP_WINDOW_ACTIONS),
      position: z.enum(DESKTOP_SNAP_POSITIONS).optional(),
      monitor: z.number().int().min(0).max(16).optional(),
      x: z.number().int().min(-32768).max(32768).optional(),
      y: z.number().int().min(-32768).max(32768).optional(),
      width: z.number().int().min(64).max(16384).optional(),
      height: z.number().int().min(64).max(16384).optional(),
    }),
    z.strictObject({
      op: z.literal("pointer"),
      requestId: text(200),
      target: z.enum(["window", "screen"]),
      app: text(200).optional(),
      windowId: text(200).optional(),
      monitor: z.number().int().min(0).max(16).optional(),
      action: z.enum(DESKTOP_POINTER_ACTIONS),
      x: z.number().min(0).max(1).optional(),
      y: z.number().min(0).max(1).optional(),
      toX: z.number().min(0).max(1).optional(),
      toY: z.number().min(0).max(1).optional(),
      direction: z.enum(["up", "down", "left", "right"]).optional(),
      amount: z.number().int().min(1).max(50).optional(),
      text: plain(10000).optional(),
      keys: text(100).optional(),
      modifiers: z.array(z.enum(DESKTOP_POINTER_MODIFIERS)).min(1).max(4).optional(),
      /** How long a click or key stays down, or a drag rests on its end before the release. */
      holdMs: z.number().int().min(50).max(8000).optional(),
      button: z.enum(DESKTOP_DRAG_BUTTONS).optional(),
      /** drag: points the pointer passes on its way, such as a drawn line. */
      via: z
        .array(z.strictObject({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }))
        .min(1)
        .max(200)
        .optional(),
      /** write only: the exact document window and how the text enters it. */
      pid: z.number().int().positive().optional(),
      expectedTitle: z.string().min(1).max(2048).optional(),
      writeMode: z.enum(["insert-at-caret", "append", "replace-all"]).optional(),
    }),
    z.strictObject({
      op: z.literal("open"),
      requestId: text(200),
      target: text(2048),
    }),
    z.strictObject({
      op: z.literal("files.manage"),
      requestId: text(200),
      action: z.enum(DESKTOP_FILE_ACTIONS),
      path: text(2048),
      destination: text(2048).optional(),
      paths: z.array(text(2048)).min(1).max(100).optional(),
      text: plain(100000).optional(),
      rows: z
        .array(
          z
            .array(z.union([plain(4096), z.number().finite(), z.boolean(), z.null()]))
            .min(1)
            .max(50),
        )
        .min(1)
        .max(1000)
        .optional(),
      sumColumn: z.number().int().min(1).max(50).optional(),
      offset: z.number().int().min(0).optional(),
      maxChars: z.number().int().min(200).max(100000).optional(),
    }),
    z.strictObject({
      op: z.literal("ocr"),
      scope: z.enum(["window", "screen"]).optional(),
      app: text(200).optional(),
      windowId: text(200).optional(),
      monitor: z.number().int().min(0).max(16).optional(),
      query: text(200).optional(),
    }),
    z.strictObject({
      op: z.literal("apps.list"),
      query: text(200).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    z.strictObject({
      op: z.literal("files.find"),
      query: text(200),
      folder: text(2048).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    z.strictObject({ op: z.literal("monitors.list") }),
    z.strictObject({
      op: z.literal("system"),
      requestId: text(200).optional(),
      action: z.enum(DESKTOP_SYSTEM_ACTIONS),
      level: z.number().int().min(0).max(100).optional(),
      muted: z.boolean().optional(),
      enabled: z.boolean().optional(),
    }),
    z.strictObject({
      op: z.literal("waitFor"),
      kind: z.enum(["window", "text"]),
      app: text(200).optional(),
      title: text(200).optional(),
      query: text(200).optional(),
      scope: z.enum(["window", "screen"]).optional(),
      windowId: text(200).optional(),
      monitor: z.number().int().min(0).max(16).optional(),
      /** Wait until it is no longer there. */
      gone: z.boolean().optional(),
      timeoutMs: z.number().int().min(100).max(15000),
    }),
    z.strictObject({
      op: z.literal("clipboard"),
      requestId: text(200),
      action: z.enum(DESKTOP_CLIPBOARD_ACTIONS),
      text: plain(10000).optional(),
      paths: z.array(text(2048)).min(1).max(100).optional(),
    }),
    z.strictObject({
      op: z.literal("find"),
      app: text(200),
      windowId: text(200),
      query: bounded
        ? findQuery.refine(
            (query) => !!(query.role || query.name || query.text),
            "Choose at least one desktop search filter.",
          )
        : findQuery,
    }),
    z.strictObject({
      op: z.literal("screenshot"),
      scope: z.enum(["window", "screen"]).optional(),
      app: text(200).optional(),
      windowId: text(200).optional(),
      monitor: z.number().int().min(0).max(16).optional(),
    }),
    z.strictObject({
      op: z.literal("wait"),
      snapshotId: text(100),
      ref: text(200),
      predicate: z.enum(["exists", "visible", "enabled"]),
      timeoutMs: z.number().int().min(1).max(10000),
    }),
    z.strictObject({
      op: z.literal("act"),
      requestId: text(200),
      snapshotId: text(100),
      ref: text(200),
      action: z.enum([
        "click",
        "set-value",
        "clear",
        "type",
        "select",
        "check",
        "uncheck",
        "toggle",
        "expand",
        "collapse",
        "scroll-to",
        "focus",
        "double-click",
        "right-click",
        "press",
        "scroll",
        "hover",
        "drag",
        "focus-window",
        "minimize-window",
        "maximize-window",
        "restore-window",
        "close-window",
      ]),
      text: plain(10000).optional(),
      headed: z.boolean().optional(),
      /** drag: destination ref from the same snapshot. */
      toRef: text(200).optional(),
      /** scroll only. */
      direction: z.enum(["up", "down", "left", "right"]).optional(),
      amount: z.number().int().min(1).max(50).optional(),
    }),
    z.strictObject({ op: z.literal("stop") }),
    z.strictObject({ op: z.literal("resume") }),
  ]);
}
export const DesktopControlRequestSchema = requestSchema(false);
export const DesktopControlRequestValidationSchema = requestSchema(true);
export type DesktopControlRequest = z.infer<typeof DesktopControlRequestValidationSchema>;
/**
 * Owner-only: ask every time or full access. It has no control of its own: the Assistant
 * access settings write it together with the standing permission.
 */
export type DesktopPermissionMode = (typeof DESKTOP_PERMISSION_MODES)[number];
export type DesktopControlConfiguration = {
  enabled: boolean;
  binaryPath: string;
  binarySha256: string;
  allowedApps: string[];
  allowPhysicalInput: boolean;
  permissionMode: DesktopPermissionMode;
  /** Only honored in full access: any running app may be targeted. */
  allowAllApps: boolean;
  driver: DesktopDriver;
  providerOrder?: DesktopProvider[];
  version: number;
};
export const DesktopControlConfigurationSchema = z.strictObject({
  enabled: z.boolean(),
  binaryPath: z.string(),
  binarySha256: z.string(),
  allowedApps: z.array(z.string()).max(50),
  allowPhysicalInput: z.boolean(),
  permissionMode: z.enum(DESKTOP_PERMISSION_MODES),
  allowAllApps: z.boolean(),
  driver: z.enum(DESKTOP_DRIVERS),
  providerOrder: providerOrder.optional(),
  version: z.number().int().nonnegative(),
});
export const DesktopControlOperationSchema = z.strictObject({
  requestId: z.string(),
  elapsedMs: z.number().int().nonnegative().optional(),
  state: z.enum(["unknown", "settled"]),
  ok: z.boolean(),
  delivery: z.enum([
    "unknown",
    "not_delivered",
    "delivery_uncertain",
    "delivered_unverified",
    "delivered_verified",
  ]),
  retry: z.enum(["unknown", "safe", "unsafe"]),
  outcome: z.literal("window_reused").optional(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
});
export const DesktopSystemPermissionsSchema = z.strictObject({
  accessibility: z.enum([
    "granted",
    "denied",
    "not-determined",
    "restricted",
    "not-required",
    "unknown",
  ]),
  screenRecording: z.enum([
    "granted",
    "denied",
    "not-determined",
    "restricted",
    "not-required",
    "unknown",
  ]),
  elevated: z.boolean().optional(),
  source: z.enum(["agent-desktop", "cua-driver", "unavailable"]),
  checkedAt: z.string(),
});
export type DesktopSystemPermissionsReport = z.infer<typeof DesktopSystemPermissionsSchema>;
export type DesktopControlOperation = z.infer<typeof DesktopControlOperationSchema>;
/** `treeJson` is one page of line-per-node text; pass `nextCursor` to read more. */
const DesktopSnapshotSchema = z.strictObject({
  snapshotId: z.string(),
  app: z.string(),
  windowId: z.string(),
  complete: z.boolean(),
  treeJson: z.string(),
  nextCursor: z.string().nullable().optional(),
  totalChars: z.number().int().nonnegative().optional(),
});
export const DesktopControlResponseSchema = z.strictObject({
  configuration: DesktopControlConfigurationSchema.optional(),
  status: z
    .strictObject({
      installed: z.boolean(),
      verified: z.boolean(),
      enabled: z.boolean(),
      stopped: z.boolean(),
      active: z.boolean(),
      capabilities: z
        .strictObject({
          driver: z.enum(DESKTOP_DRIVERS),
          ready: z.boolean(),
          physicalInputEnabled: z.boolean(),
          byPilot: z.boolean().optional(),
          providers: z
            .strictObject({
              // Absent providers are not supported by this Host. False means not prepared.
              chatgpt: z.enum(["running", "closed", "unavailable"]).optional(),
              "cua-driver": z.boolean().optional(),
              "agent-desktop": z.boolean(),
            })
            .optional(),
          physicalOnlyActions: z.array(z.string()),
          unsupportedActions: z.array(z.string()),
        })
        .optional(),
      permissions: DesktopSystemPermissionsSchema.optional(),
      currentAction: z.strictObject({ app: z.string(), action: z.string() }).optional(),
      upstreamRef: z.string(),
      protocol: z.string(),
      message: z.string().optional(),
    })
    .optional(),
  snapshot: DesktopSnapshotSchema.optional(),
  next: z.union([DesktopSnapshotSchema, z.strictObject({ error: z.string().max(300) })]).optional(),
  refsExpired: z.boolean().optional(),
  windows: z
    .array(
      z.strictObject({
        id: z.string(),
        title: z.string(),
        app: z.string(),
        pid: z.number().int().positive(),
        minimized: z.boolean().optional(),
        maximized: z.boolean().optional(),
        foreground: z.boolean().optional(),
        transientFor: z.string().optional(),
        bounds: z
          .strictObject({
            x: z.number().int(),
            y: z.number().int(),
            width: z.number().int().nonnegative(),
            height: z.number().int().nonnegative(),
          })
          .optional(),
      }),
    )
    .max(200)
    .optional(),
  screenshot: z
    .strictObject({
      app: z.string(),
      windowId: z.string(),
      mimeType: z.literal("image/png"),
      data: z.string(),
      width: z.number().int().positive().max(16384),
      height: z.number().int().positive().max(16384),
      scope: z.enum(["window", "screen"]).optional(),
      monitor: z.number().int().min(0).max(16).optional(),
      bounds: z
        .strictObject({
          x: z.number().int(),
          y: z.number().int(),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        })
        .optional(),
    })
    .optional(),
  operation: DesktopControlOperationSchema.optional(),
  clipboard: z.strictObject({ found: z.boolean(), text: z.string().optional() }).optional(),
  ocr: z
    .strictObject({
      engine: z.enum(DESKTOP_OCR_ENGINES),
      scope: z.enum(["window", "screen"]),
      width: z.number().int().nonnegative(),
      height: z.number().int().nonnegative(),
      fullText: z.string(),
      matches: z
        .array(
          z.strictObject({
            text: z.string(),
            x: z.number().min(0).max(1),
            y: z.number().min(0).max(1),
            width: z.number().min(0).max(1),
            height: z.number().min(0).max(1),
          }),
        )
        .max(500),
    })
    .optional(),
  apps: z
    .array(
      z.strictObject({
        name: z.string(),
        executable: z.string().optional(),
        path: z.string().optional(),
      }),
    )
    .max(200)
    .optional(),
  files: z
    .array(
      z.strictObject({
        name: z.string(),
        path: z.string(),
        kind: z.enum(["file", "directory"]),
        sizeBytes: z.number().int().nonnegative().optional(),
        modifiedAt: z.string().optional(),
      }),
    )
    .max(100)
    .optional(),
  fileSearch: z
    .strictObject({
      partial: z.boolean(),
      indexed: z.boolean(),
      visited: z.number().int().nonnegative(),
      reasons: z.array(z.enum(["limit", "timeout", "skipped", "index_only", "scope"])).max(5),
    })
    .optional(),
  /** Windows desktop hosting the foreground window, omitted when indeterminate. */
  virtualDesktopId: z.guid().optional(),
  monitors: z
    .array(
      z.strictObject({
        index: z.number().int().nonnegative(),
        name: z.string().optional(),
        primary: z.boolean(),
        scaleFactor: z.number().positive().optional(),
        bounds: z.strictObject({
          x: z.number().int(),
          y: z.number().int(),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        }),
        workArea: z.strictObject({
          x: z.number().int(),
          y: z.number().int(),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
        }),
      }),
    )
    .max(16)
    .optional(),
  system: z
    .strictObject({
      volumePercent: z.number().int().min(0).max(100).optional(),
      muted: z.boolean().optional(),
      brightnessPercent: z.number().int().min(0).max(100).optional(),
      wifiEnabled: z.boolean().optional(),
      bluetoothEnabled: z.boolean().optional(),
      batteryPercent: z.number().int().min(0).max(100).optional(),
      charging: z.boolean().optional(),
      cpuLoadPercent: z.number().min(0).max(100).optional(),
      memoryUsedPercent: z.number().min(0).max(100).optional(),
      memoryTotalBytes: z.number().int().nonnegative().optional(),
      memoryAvailableBytes: z.number().int().nonnegative().optional(),
      monitorsCount: z.number().int().nonnegative().optional(),
    })
    .optional(),
  waitResult: z
    .strictObject({
      found: z.boolean(),
      elapsedMs: z.number().int().nonnegative(),
      window: z
        .strictObject({
          id: z.string(),
          title: z.string(),
          app: z.string(),
          pid: z.number().int().positive(),
        })
        .optional(),
      match: z
        .strictObject({
          text: z.string(),
          x: z.number().min(0).max(1),
          y: z.number().min(0).max(1),
          width: z.number().min(0).max(1),
          height: z.number().min(0).max(1),
        })
        .optional(),
    })
    .optional(),
  dataJson: z.string().optional(),
  ok: z.boolean().optional(),
});
export type DesktopControlResponse = z.infer<typeof DesktopControlResponseSchema>;
