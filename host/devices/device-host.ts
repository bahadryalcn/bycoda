import { spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import { HostDomainRefusalError } from "../domains/context";
import { existsSync } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, unlink } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { homedir } from "node:os";
import { createServer, type Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { pendingDiscoveryNotice } from "../../src/shared/model/deviceDiscovery";
import { writeFileAtomic } from "../storage/atomic-write";
import { deviceBinaryCommand, deviceCommand, stopDeviceChild } from "./device-process";
import {
  assertDeviceAuthority,
  DeviceAuthorityRevokedError,
  type DeviceEffectContext,
} from "./device-authority";
import { openAndroidSource } from "./android-source";
import { DeviceSources, type SourceSubscription, type SourceViewer } from "./device-source";
import { DeviceStreams, liveDevicePlatform } from "./device-stream";
import {
  androidDeviceControl,
  androidPackageTarget,
  androidTextArgument,
  quoteAndroidShell,
} from "./android-device-control";
import {
  deviceLongPressMs,
  deviceOpenUrl,
  deviceScrollAmount,
  iosBundleId,
} from "./device-action-values";
import { AndroidDeviceTouch } from "./android-device-touch";
import { DeviceInputRefusedError, isInputRefusal } from "./android-input-refusal";
import {
  deviceOffMessage,
  emulatorFailure,
  parseAdbDevices,
  parseAndroidVersion,
  parseAvdNames,
  tooOldToView,
  type AndroidVersion,
} from "./android-readiness";
import { androidSdkRoot, pathDirectories, standaloneToolDirectories } from "./android-sdk";
import { DeviceControlLeases } from "./device-control-leases";
import { iosCaptureDisplay } from "./ios-display";
import { inspectionFingerprint, inspectionNodes, type InspectionNode } from "./device-inspection";
import { openSimulatorSource } from "./simulator-source";
import { cachedExpoGo, expoPreviewUrl } from "./expo-go";
import {
  androidRawPixels,
  decodePng,
  deviceFrameMaxEdge,
  fitDevicePixels,
} from "./device-frame-fit";
import {
  AGENT_DEVICE_VERSION,
  DEVICE_HUB_VERSION,
  DEVICE_PERMISSIONS,
  DEVICE_STILL_MIN_GAP_MS,
  type DeviceAction,
  type DeviceFrame,
  type DeviceHostStatus,
  type DeviceSummary,
  type DeviceTouch,
} from "../../src/shared/model/host-contracts/native-devices";

export * from "./device-authority";
export { AGENT_DEVICE_VERSION, DEVICE_HUB_VERSION };
/** Use native screen points, not the CLI's cropped alert viewport scaling. */
export function elementPressArgs(nodes: unknown, label: string): string[] {
  if (!Array.isArray(nodes))
    throw new Error("DEVICE_SNAPSHOT_FAILED: No accessible elements were returned.");
  const matches = nodes.filter(
    (node) =>
      node &&
      node.label === label &&
      node.enabled !== false &&
      node.hittable === true &&
      ["Button", "Link", "button", "link"].includes(node.type ?? node.kind),
  );
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? "DEVICE_ELEMENT_AMBIGUOUS: Several enabled controls have this label. Inspect the screen and choose a coordinate."
        : "DEVICE_ELEMENT_NOT_FOUND: No visible enabled control has this label. Inspect the selected app.",
    );
  const rect = matches[0].rect;
  if (
    !rect ||
    ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) ||
    rect.width <= 0 ||
    rect.height <= 0
  )
    throw new Error(
      "DEVICE_ELEMENT_BOUNDS_INVALID: The selected control has no usable screen bounds.",
    );
  const x = Math.round(rect.x + rect.width / 2),
    y = Math.round(rect.y + rect.height / 2);
  if (x < 0 || y < 0 || x > 20000 || y > 20000) throw new Error("Invalid device coordinate");
  return ["press", String(x), String(y)];
}
const TOOLS = {
  hub: { name: "expo-device-hub", version: DEVICE_HUB_VERSION, entry: "dist/server/cli.mjs" },
  agent: { name: "agent-device", version: AGENT_DEVICE_VERSION, entry: "bin/agent-device.mjs" },
};
/** Install staging and replaced-cache siblings; the live cache is the bare version name. */
const TOOL_LEFTOVER = /\.(stage|previous)-[0-9a-f-]{36}$/;
type HubDevices = {
  simulators?: DeviceSummary[];
  emulators?: DeviceSummary[];
  errors?: { message: string }[];
};
const DISCOVERY_TTL_MS = 1000;
const ACTIVE_DISCOVERY_REFRESH_MS = 650;
type DeviceDiscoverySources = {
  hub?: PromiseSettledResult<HubDevices>;
  native?: PromiseSettledResult<DeviceSummary[] | undefined>;
  androidSdk?: PromiseSettledResult<DeviceSummary[]>;
};
type DeviceDiscovery = DeviceDiscoverySources & {
  key: string;
  /** A verified snapshot stays usable only through its original one-second lifetime. */
  previousCompletedAt?: number;
  previous?: DeviceDiscoverySources;
  ready: Promise<void>;
  nativeComplete?: Promise<void>;
  complete: Promise<void>;
  completedAt?: number;
};
/**
 * Draws with the computer's GPU. Without a window the emulator otherwise selects software
 * rendering, which drops frames in every animation. The emulator uses the last `-gpu` it is given.
 */
const GPU_RENDERING = ["-gpu", "host"];
/** The emulator process ended by itself, so the same device may be booted another way. */
class EmulatorExitedError extends Error {}
const TEXT_SIZE_CATEGORY = {
  small: "small",
  default: "large",
  large: "extra-large",
  extraLarge: "extra-extra-large",
};

function iosOrAndroidTarget(app: unknown): string {
  try {
    return iosBundleId(app);
  } catch {
    return androidPackageTarget(app as string);
  }
}

/** Validate before routing. Whether a device takes these keys is known once its platform is. */
export function validateDeviceAction(action: DeviceAction) {
  if (action.type === "key" && (action.key === "backspace" || action.key === "enter")) return;
  if (action.type === "type" && action.text.startsWith("-")) {
    androidTextArgument(action.text);
    return;
  }
  deviceActionArgs(action);
}

export function deviceActionArgs(
  action: DeviceAction,
  platform?: DeviceSummary["platform"],
): string[] {
  const coordinate = (value: number) => {
    if (!Number.isInteger(value) || value < 0 || value > 20000)
      throw new Error("Invalid device coordinate: use an integer between 0 and 20000.");
    return String(value);
  };
  const text = (value: unknown) => {
    if (
      typeof value !== "string" ||
      !value ||
      value.length > 4096 ||
      value.includes("\0") ||
      value.startsWith("-")
    )
      throw new Error(
        "Invalid device text: use 1 to 4096 characters, without NUL or a leading hyphen.",
      );
    return value;
  };
  switch (action.type) {
    case "openApp": {
      if (typeof action.app !== "string") throw new Error("Invalid device app target");
      const app = action.app.trim();
      if (!app || app.length > 256 || /[\0\r\n]/.test(action.app) || app.startsWith("-"))
        throw new Error("Invalid device app target");
      return ["open", app];
    }
    case "press":
      return ["press", coordinate(action.x), coordinate(action.y)];
    case "swipe":
      return [
        "swipe",
        coordinate(action.x),
        coordinate(action.y),
        coordinate(action.endX),
        coordinate(action.endY),
      ];
    case "type":
      return ["type", text(action.text)];
    case "openUrl":
      return ["open", deviceOpenUrl(action.url)];
    case "alert":
      if (action.decision !== "accept" && action.decision !== "dismiss")
        throw new Error("Invalid device alert decision");
      return ["alert", action.decision];
    case "permission": {
      if (!(DEVICE_PERMISSIONS as readonly string[]).includes(action.permission))
        throw new Error("Invalid device permission");
      if (typeof action.grant !== "boolean") throw new Error("Invalid device permission change");
      if (platform === "android" && action.permission === "photos")
        throw new Error(
          "DEVICE_ACTION_UNSUPPORTED: Android has no photos permission; use media-library.",
        );
      // Without a platform (the owner pre-check) either form may be right; performAction
      // repeats this check once the device and its platform are known.
      const app =
        platform === "ios"
          ? iosBundleId(action.app)
          : platform === "android"
            ? androidPackageTarget(action.app)
            : iosOrAndroidTarget(action.app);
      return [
        "settings",
        "permission",
        action.grant ? "grant" : "deny",
        action.permission,
        "--app",
        app,
      ];
    }
    case "longPress":
      return [
        "longpress",
        coordinate(action.x),
        coordinate(action.y),
        String(deviceLongPressMs(action.durationMs)),
      ];
    case "scroll": {
      if (!["up", "down", "left", "right"].includes(action.direction))
        throw new Error("Invalid scroll direction");
      const amount = deviceScrollAmount(action.amount);
      return ["scroll", action.direction, ...(amount === undefined ? [] : [String(amount)])];
    }
    case "fill":
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(action.inspectionId) || !/^\d{1,3}$/.test(action.nodeId))
        throw new Error("Invalid device inspection identity");
      text(action.text);
      return ["snapshot", "-i"];
    case "home":
      return ["home"];
    case "key":
      if (action.key === "back") return ["back"];
      if (action.key === "appSwitcher") return ["app-switcher"];
      if (action.key === "enter") return ["keyboard", "enter"];
      throw new Error("Unsupported device key");
    case "rotate":
      if (action.orientation !== "portrait" && action.orientation !== "landscape")
        throw new Error("Invalid device orientation");
      return ["orientation", action.orientation === "portrait" ? "portrait" : "landscape-left"];
    case "appearance":
      if (action.mode !== "light" && action.mode !== "dark")
        throw new Error("Invalid device appearance mode");
      return ["settings", "appearance", action.mode];
    case "textSize": {
      if (typeof action.size !== "string" || !Object.hasOwn(TEXT_SIZE_CATEGORY, action.size))
        throw new Error("Invalid device text size");
      // The CLI's closest Android rung to 1.3 is 1.35. On iOS use Dynamic Type categories.
      const category =
        platform === "android" && action.size === "extraLarge"
          ? "extra-extra-extra-large"
          : TEXT_SIZE_CATEGORY[action.size];
      return ["settings", "text-size", category];
    }
    case "fold":
      if (!["closed", "half-open", "open"].includes(action.posture))
        throw new Error("Invalid device fold posture");
      return ["fold", action.posture];
    case "snapshot":
      return ["snapshot", "-i"];
    case "pressElement":
      if (!action.label.trim() || action.label.length > 300 || /[\0\r\n]/.test(action.label))
        throw new Error("Invalid device element label");
      return ["snapshot", "-i"];
    case "pressNode":
      if (!/^[A-Za-z0-9_-]{1,200}$/.test(action.inspectionId) || !/^\d{1,3}$/.test(action.nodeId))
        throw new Error("Invalid device inspection identity");
      return ["snapshot", "-i"];
    case "waitForText": {
      const timeout = action.timeoutMs ?? 30_000;
      if (
        !action.text.trim() ||
        action.text.startsWith("-") ||
        action.text.length > 300 ||
        /[\0\r\n]/.test(action.text) ||
        !Number.isInteger(timeout) ||
        timeout < 1 ||
        timeout > 120_000
      )
        throw new Error("Invalid device text expectation");
      return ["wait", "text", action.text, String(timeout)];
    }
    default:
      throw new Error("Unsupported device action");
  }
}
function localPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("No loopback port"));
        return;
      }
      const port = address.port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function fittedFrame(fitted: {
  png: Buffer;
  sourceWidth: number;
  sourceHeight: number;
}): DeviceFrame {
  return {
    mime: "image/png",
    base64: fitted.png.toString("base64"),
    capturedAt: new Date().toISOString(),
    sourceWidth: fitted.sourceWidth,
    sourceHeight: fitted.sourceHeight,
  };
}
/** Live picture and input of this Host's own devices, for the device media socket. */
export type DeviceMediaAccess = {
  watch(id: string, viewer: SourceViewer): Promise<SourceSubscription>;
  /** Applies one touch in call order. The caller owns the lease check. */
  touch(id: string, holder: object, touch: DeviceTouch): void;
  /** Lifts the pointer this holder still has down. */
  cancel(id: string, holder: object): void;
};
/** One owner per host. No hub origin, daemon endpoint or token is returned to clients. */
export class DeviceHost {
  readonly control = new DeviceControlLeases();
  private readonly androidTouch = new AndroidDeviceTouch({
    adbPath: () => this.androidBinary("adb"),
  });
  private readonly inspections = new Map<
    string,
    {
      deviceId: string;
      scope: string;
      expiresAt: number;
      nodes: InspectionNode[];
      fingerprint: string;
    }
  >();
  /** iOS simulator screen size in points, read once from its device type profile. */
  private readonly iosScreens = new Map<string, { width: number; height: number }>();
  private child?: ChildProcess;
  private origin?: string;
  private error?: string;
  private disposed = false;
  private closing = false;
  private disposal?: Promise<void>;
  private serial: Promise<unknown> = Promise.resolve();
  private installQueue: Promise<unknown> = Promise.resolve();
  private readonly deviceSerial = new Map<string, Promise<unknown>>();
  private readonly capturePending = new Map<string, Promise<DeviceFrame>>();
  private readonly interruptedCaptures = new Set<string>();
  private lastCapture?: { id: string; maxEdge?: number; frame: DeviceFrame; time: number };
  /** AVD name per connected emulator serial; each lookup is an adb round trip. */
  private readonly emulatorNames = new Map<string, string>();
  /** Android version per connected serial, read once per connection. */
  private readonly androidVersions = new Map<string, AndroidVersion>();
  /** What keeps connected phones or emulators from being used, from the last full listing. */
  private androidProblems: string[] = [];
  private readonly agentSessions = new Set<string>();
  private readonly agentTargets = new Map<string, string>();
  private readonly stateDir: string;
  private iosSupport?: { checkedAt: number; result: Promise<boolean> };
  private discovery?: DeviceDiscovery;
  private touchInventory?: { key: string; at: number; devices: Promise<DeviceSummary[]> };
  /** One live session per device: complete pictures and touch. */
  private readonly sources = new DeviceSources({
    device: (id) => {
      if (!this.origin)
        throw new HostDomainRefusalError(
          "DEVICE_SERVICE_STOPPED",
          "conflict",
          false,
          "Device hub is stopped",
        );
      return liveDevicePlatform(this.streamPorts, id);
    },
    open: async (id, platform, events, signal) => {
      if (!this.origin) throw new Error("Device hub is stopped");
      return platform === "ios"
        ? openSimulatorSource(this.origin, id, events)
        : openAndroidSource(
            { adb: this.androidBinary("adb"), packageRoot: this.hubPackageRoot() },
            id,
            events,
            signal,
          );
    },
    closed: () => this.closing || this.disposed,
  });
  readonly media: DeviceMediaAccess = {
    watch: (id, viewer) => this.sources.watch(id, viewer),
    touch: (id, holder, touch) => {
      if (this.capturePending.has(id)) this.interruptedCaptures.add(id);
      if (this.lastCapture?.id === id) this.lastCapture = undefined;
      this.sources.touch(id, holder, touch);
    },
    cancel: (id, holder) => this.sources.cancel(id, holder),
  };
  private readonly streamPorts: ConstructorParameters<typeof DeviceStreams>[0] = {
    device: (id) => this.device(id, true),
    platform: () => this.platform,
    video: (id, signal, publish) =>
      this.sources.pipe(id, signal, ({ data, display, restart }) =>
        publish(data, display, restart),
      ),
    adb: () => this.androidBinary("adb"),
    env: () => this.env,
    closed: () => this.closing || this.disposed,
  };
  /** Live H.264 view for polling clients; reads stay outside the per-device lane. */
  readonly streams = new DeviceStreams(this.streamPorts);
  constructor(
    private readonly baseDir: string,
    private readonly options: {
      nodePath?: string;
      npmCliPath?: string;
      platform?: NodeJS.Platform;
      env?: NodeJS.ProcessEnv;
    } = {},
  ) {
    this.stateDir = join(baseDir, "devices", "agent-state");
  }
  private get nodePath() {
    return this.options.nodePath ?? process.execPath;
  }
  private get platform() {
    return this.options.platform ?? process.platform;
  }
  private get env() {
    const env = { ...(this.options.env ?? process.env) };
    const androidRoot = androidSdkRoot(this.platform, env);
    if (androidRoot) {
      env.ANDROID_HOME = androidRoot;
      // The emulator and the hub must not resolve the older name to another SDK.
      if (env.ANDROID_SDK_ROOT) env.ANDROID_SDK_ROOT = androidRoot;
    }
    const developer = "/Applications/Xcode.app/Contents/Developer";
    if (
      this.platform === "darwin" &&
      !env.DEVELOPER_DIR &&
      existsSync(join(developer, "usr/bin/simctl"))
    )
      env.DEVELOPER_DIR = developer;
    const javaHome = "/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home";
    if (this.platform === "darwin" && !env.JAVA_HOME && existsSync(join(javaHome, "bin/java")))
      env.JAVA_HOME = javaHome;
    const searchPaths = [
      ...(androidRoot ? [join(androidRoot, "platform-tools"), join(androidRoot, "emulator")] : []),
      ...(env.JAVA_HOME ? [join(env.JAVA_HOME, "bin")] : []),
      ...pathDirectories(env),
      ...standaloneToolDirectories(this.platform, env),
    ];
    env.PATH = [...new Set(searchPaths)].join(delimiter);
    return env;
  }
  private dir(tool: keyof typeof TOOLS) {
    const spec = TOOLS[tool];
    return join(this.baseDir, "tools", spec.name, spec.version);
  }
  private entry(tool: keyof typeof TOOLS) {
    return join(this.dir(tool), "node_modules", TOOLS[tool].name, TOOLS[tool].entry);
  }
  private hubPackageRoot() {
    return join(this.dir("hub"), "node_modules", TOOLS.hub.name);
  }
  private async installed(tool: keyof typeof TOOLS) {
    try {
      return (
        (await readFile(join(this.dir(tool), ".install-complete"), "utf8")) ===
          TOOLS[tool].version && existsSync(this.entry(tool))
      );
    } catch {
      return false;
    }
  }
  private runExclusive<T>(operation: () => Promise<T>, effect?: DeviceEffectContext): Promise<T> {
    if (this.closing) return Promise.reject(new Error("Device host is disposed"));
    const next = Promise.allSettled([
      this.serial,
      ...this.deviceSerial.values(),
      ...this.capturePending.values(),
    ]).then(async () => {
      if (this.disposed) throw new Error("Device host is disposed");
      await assertDeviceAuthority(effect);
      const result = await operation();
      await assertDeviceAuthority(effect);
      return result;
    });
    this.serial = next;
    return next;
  }
  /** A viewer read waits for prior input but never holds the next input behind it. */
  private runForDevice<T>(
    id: string,
    operation: () => Promise<T>,
    effect?: DeviceEffectContext,
    publish?: (result: T) => void,
    viewer = false,
  ): Promise<T> {
    if (this.closing) return Promise.reject(new Error("Device host is disposed"));
    const next = Promise.allSettled([this.serial, this.deviceSerial.get(id)]).then(async () => {
      if (this.disposed) throw new Error("Device host is disposed");
      await assertDeviceAuthority(effect);
      const result = await operation();
      await assertDeviceAuthority(effect);
      // Publish only after rechecking the original request's authority.
      publish?.(result);
      return result;
    });
    if (viewer) return next;
    this.deviceSerial.set(id, next);
    void next
      .finally(() => {
        if (this.deviceSerial.get(id) === next) this.deviceSerial.delete(id);
      })
      .catch(() => {});
    return next;
  }
  private async command(
    effect: DeviceEffectContext | undefined,
    ...args: Parameters<typeof deviceCommand>
  ) {
    await assertDeviceAuthority(effect);
    const work = deviceCommand(...args);
    return effect?.track ? effect.track(work) : work;
  }
  private async binaryCommand(
    effect: DeviceEffectContext | undefined,
    ...args: Parameters<typeof deviceBinaryCommand>
  ) {
    await assertDeviceAuthority(effect);
    const work = deviceBinaryCommand(...args);
    return effect?.track ? effect.track(work) : work;
  }
  async status(effect?: DeviceEffectContext): Promise<DeviceHostStatus> {
    await assertDeviceAuthority(effect);
    // CommandLineTools also ships xcrun, but cannot run the iOS simulator.
    if (
      this.platform === "darwin" &&
      (!this.iosSupport || Date.now() - this.iosSupport.checkedAt > 10_000)
    ) {
      this.iosSupport = {
        checkedAt: Date.now(),
        result: deviceCommand("/usr/bin/xcrun", ["--find", "simctl"], {
          env: this.env,
          timeoutMs: 5000,
        }).then(
          (path) => !!path.trim(),
          () => false,
        ),
      };
    }
    const ios = this.platform === "darwin" && (await this.iosSupport!.result);
    // A phone needs only adb; emulators also need the rest of an SDK.
    const android = !!this.findAndroidBinary("adb");
    const installed = await this.installed("hub");
    const result: DeviceHostStatus = {
      running:
        !!this.origin &&
        !!this.child &&
        this.child.exitCode === null &&
        this.child.signalCode === null,
      installed,
      agentInstalled: await this.installed("agent"),
      platform: this.platform,
      controlProtocol: 1,
      lastError: this.error,
      platforms: [
        {
          platform: "ios",
          available: ios,
          reason: ios
            ? undefined
            : "iOS Simulator requires a Mac with Xcode and a simulator runtime.",
        },
        {
          platform: "android",
          available: android,
          reason: android
            ? undefined
            : "Android tools were not found on this computer. Install Android SDK Platform-Tools for a phone or Android Studio for emulators; for another location, set ANDROID_HOME.",
        },
      ],
    };
    await assertDeviceAuthority(effect);
    return result;
  }

  // Touch and preview need only the current ADB serial. Share one native read.
  private async runningAndroid(id: string) {
    const key = this.discoveryKey();
    let cached = this.touchInventory;
    if (!cached || cached.key !== key || elapsedSince(cached.at) >= DISCOVERY_TTL_MS) {
      const devices = this.listConnectedAndroid();
      cached = { key, at: monotonicNow(), devices };
      this.touchInventory = cached;
      void devices.catch(() => {
        if (this.touchInventory?.devices === devices) this.touchInventory = undefined;
      });
    }
    const devices = await cached.devices;
    return this.touchInventory === cached && this.discoveryKey() === key
      ? devices.find((device) => device.id === id && device.booted)
      : undefined;
  }

  async sendTouch(
    id: string,
    leaseId: string,
    touch: DeviceTouch,
    effect: DeviceEffectContext,
    admitted?: () => void,
  ) {
    if (this.closing || this.disposed || !this.origin) throw new Error("Device host is stopped");
    if (touch.phase === "down" && !(await this.runningAndroid(id)))
      throw new Error("Live touch requires a running Android device");
    await assertDeviceAuthority(effect);
    admitted?.();
    try {
      if (this.capturePending.has(id)) this.interruptedCaptures.add(id);
      await this.androidTouch.send(this.hubPackageRoot(), id, leaseId, touch, effect);
    } finally {
      if (this.lastCapture?.id === id) this.lastCapture = undefined;
    }
  }

  async prepareTouch(id: string, leaseId: string, effect: DeviceEffectContext) {
    if (this.closing || this.disposed || !this.origin) return;
    if (!(await this.runningAndroid(id))) return;
    // A viewer's live session already carries input; a second one would only cost time.
    if (this.sources.live(id)) return;
    await assertDeviceAuthority(effect);
    if (this.closing || this.disposed || !this.origin) return;
    await this.androidTouch.prepare(this.hubPackageRoot(), id, leaseId, effect);
  }

  releaseTouch(id: string, leaseId: string) {
    return this.androidTouch.release(id, leaseId);
  }
  /** Also runs on first use. npm (bundled beside Node) runs as Node JS, no shell or global install. */
  setup(agentAccess: boolean, effect?: DeviceEffectContext): Promise<DeviceHostStatus> {
    return this.runExclusive(async () => {
      await this.installTools(agentAccess ? ["hub", "agent"] : ["hub"], effect);
      return this.status(effect);
    }, effect);
  }
  /**
   * Installs run one at a time: device lanes install on demand in parallel, and a finished
   * install's leftover sweep would delete another install's in-flight stage.
   */
  private installTools(tools: (keyof typeof TOOLS)[], effect?: DeviceEffectContext) {
    const next = this.installQueue.then(() => this.installToolsNow(tools, effect));
    this.installQueue = next.catch(() => {});
    return next;
  }
  private async installToolsNow(tools: (keyof typeof TOOLS)[], effect?: DeviceEffectContext) {
    if (!(await this.status(effect)).platforms.some((item) => item.available))
      throw new Error("Install a simulator/emulator SDK before device tools.");
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (major < 22 || (major === 22 && minor < 12))
      throw new Error("Device tools require Node.js 22.12 or newer.");
    const npmDirectories = [
      dirname(this.nodePath),
      dirname(dirname(this.nodePath)),
      join(this.baseDir, "runtime"),
      join(homedir(), ".bycoda-host", "runtime"),
      ...(this.env.PATH ?? "").split(delimiter),
    ].filter(Boolean);
    const npm =
      this.options.npmCliPath ??
      npmDirectories
        .flatMap((directory) => [
          join(directory, "node_modules/npm/bin/npm-cli.js"),
          join(directory, "../lib/node_modules/npm/bin/npm-cli.js"),
        ])
        .find(existsSync);
    if (!npm)
      throw new Error("npm CLI is unavailable beside the host Node runtime. Configure npmCliPath.");
    for (const tool of tools) {
      await assertDeviceAuthority(effect);
      const spec = TOOLS[tool];
      const dir = this.dir(tool);
      const installed = await this.installed(tool);
      await assertDeviceAuthority(effect);
      if (installed) continue;
      const stage = `${dir}.stage-${randomUUID()}`;
      try {
        await mkdir(stage, { recursive: true, mode: 0o700 });
        await assertDeviceAuthority(effect);
        await writeFileAtomic(
          join(stage, "package.json"),
          JSON.stringify({ private: true, dependencies: { [spec.name]: spec.version } }),
          { mode: 0o600 },
        );
        await this.command(
          effect,
          this.nodePath,
          [npm, "install", "--no-audit", "--no-fund", "--omit=dev"],
          { cwd: stage, env: this.env, timeoutMs: 600_000 },
        );
        await assertDeviceAuthority(effect);
        if (!existsSync(join(stage, "node_modules", spec.name, spec.entry)))
          throw new Error("Device tool install did not produce the expected executable");
        await writeFileAtomic(join(stage, ".install-complete"), spec.version, { mode: 0o600 });
        await this.promoteTool(stage, dir, effect);
      } finally {
        // Every writer above has settled. A promoted stage is already renamed away, so this only discards a failed one.
        await rm(stage, { recursive: true, force: true }).catch(() => {});
      }
    }
    // A previous cache can be the only recoverable copy until its replacement is live.
    await this.sweepToolLeftovers(tools);
  }
  /**
   * Removes stage and replaced-cache siblings left by earlier installs. Runs inside
   * the install queue, so no other install is in flight, and only matches the UUID-suffixed names, never a live version directory.
   */
  private async sweepToolLeftovers(tools: (keyof typeof TOOLS)[]) {
    // shortcut: assumes one Host per data directory; a second Host sharing it could lose an in-flight stage, upgrade to a lock marker if that becomes possible.
    for (const tool of tools) {
      const parent = dirname(this.dir(tool));
      const names = await readdir(parent).catch(() => [] as string[]);
      await Promise.all(
        names
          .filter((name) => TOOL_LEFTOVER.test(name))
          .map((name) => rm(join(parent, name), { recursive: true, force: true }).catch(() => {})),
      );
    }
  }
  private async promoteTool(stage: string, dir: string, effect?: DeviceEffectContext) {
    await assertDeviceAuthority(effect);
    let previous: string | undefined;
    if (existsSync(dir)) {
      previous = `${dir}.previous-${randomUUID()}`;
      await rename(dir, previous);
    }
    try {
      await assertDeviceAuthority(effect);
      await rename(stage, dir);
    } catch (cause) {
      // Only this invocation moved this exact cache aside. Restoring it is
      // owned rollback, not permission to install or overwrite another live path.
      if (previous && !existsSync(dir)) {
        try {
          await rename(previous, dir);
        } catch (rollback) {
          throw new AggregateError(
            [cause, rollback],
            "Device tool promotion failed; the preserved cache requires owner recovery.",
          );
        }
      }
      throw cause;
    }
    // The replaced cache is obsolete once the new one is live. A failed removal is retried by the next sweep.
    if (previous) await rm(previous, { recursive: true, force: true }).catch(() => {});
  }
  start(effect?: DeviceEffectContext): Promise<DeviceHostStatus> {
    return this.runExclusive(async () => {
      if ((await this.status(effect)).running) return this.status(effect);
      if (!(await this.installed("hub"))) await this.installTools(["hub"], effect);
      const port = await localPort();
      const origin = `http://127.0.0.1:${port}`;
      await assertDeviceAuthority(effect);
      const child = spawn(
        this.nodePath,
        [
          this.entry("hub"),
          "--port",
          String(port),
          "--host",
          "127.0.0.1",
          "--hide-sidebar",
          "--hide-boot-device",
          ...(this.platform === "win32" ? ["--platform", "android"] : []),
        ],
        {
          env: this.hubEnv,
          cwd: this.dir("hub"),
          windowsHide: true,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      this.child = child;
      this.error = undefined;
      child.stdout?.resume();
      child.stderr?.on("data", (value: Buffer) => {
        this.error = value.toString().slice(-2000);
      });
      child.once("error", (cause) => {
        this.error = cause.message;
      });
      child.once("close", () => {
        if (this.child === child) {
          this.origin = undefined;
          this.child = undefined;
        }
      });
      try {
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
          if (child.exitCode !== null || child.signalCode !== null)
            throw new Error(this.error ?? "Device hub exited during startup");
          await assertDeviceAuthority(effect);
          try {
            // The first /api/devices answer runs device discovery and takes about 2 s
            // on Windows, so a probe may use the rest of the startup window.
            // A hub that is not listening yet still refuses at once and is retried.
            const response = await fetch(`${origin}/api/devices`, {
              signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
              redirect: "error",
            });
            await response.body?.cancel();
            if (response.ok) {
              this.origin = origin;
              return this.status(effect);
            }
          } catch (cause) {
            if (cause instanceof DeviceAuthorityRevokedError) throw cause;
            /* bounded readiness retry */
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        throw new Error("Device hub did not become ready in 30 seconds");
      } catch (cause) {
        await stopDeviceChild(child);
        this.error = String(cause);
        throw cause;
      }
    }, effect);
  }
  private async request(
    path: string,
    init?: RequestInit,
    effect?: DeviceEffectContext,
  ): Promise<Response> {
    if (!this.origin || !(await this.status(effect)).running)
      throw new HostDomainRefusalError(
        "DEVICE_SERVICE_STOPPED",
        "conflict",
        false,
        "Device hub is stopped",
      );
    await assertDeviceAuthority(effect);
    const response = await fetch(`${this.origin}${path}`, {
      ...init,
      signal: AbortSignal.timeout(init?.method === "POST" ? 180_000 : 20_000),
      redirect: "error",
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Device hub request failed (${response.status})`);
    }
    return response;
  }
  private discoveryKey() {
    const env = this.env;
    return JSON.stringify([
      this.platform,
      this.origin,
      this.child?.pid,
      env.ANDROID_HOME,
      env.ANDROID_SDK_ROOT,
      env.DEVELOPER_DIR,
      env.PATH,
    ]);
  }
  /** Windows lists Android as its native platform; elsewhere it is a source of its own. */
  private get canDiscoverAndroidSdk() {
    return this.platform !== "win32" && !!this.findAndroidBinary("adb");
  }
  private beginDiscovery(refreshAfterMs: number) {
    const key = this.discoveryKey();
    const canDiscoverNative = this.platform === "darwin" || this.platform === "win32";
    const canDiscoverAndroidSdk = this.canDiscoverAndroidSdk;
    let discovery = this.discovery;
    if (
      !discovery ||
      discovery.key !== key ||
      (discovery.completedAt !== undefined && elapsedSince(discovery.completedAt) >= refreshAfterMs)
    ) {
      let ready!: () => void;
      const current: DeviceDiscovery = {
        key,
        previousCompletedAt: discovery?.key === key ? discovery.completedAt : undefined,
        // Keep the last settled sources visible while refreshing the same SDKs.
        // New results, including an empty list, replace these source by source.
        previous:
          discovery?.key === key
            ? {
                hub: discovery.hub,
                native: discovery.native,
                androidSdk: discovery.androidSdk,
              }
            : undefined,
        ready: new Promise<void>((resolve) => {
          ready = resolve;
        }),
        complete: Promise.resolve(),
      };
      const observe = <T>(
        promise: Promise<T>,
        save: (result: PromiseSettledResult<T>) => void,
        usable: (value: T) => boolean,
      ) =>
        promise.then(
          (value) => {
            save({ status: "fulfilled", value });
            if (usable(value)) ready();
          },
          (reason) => {
            save({ status: "rejected", reason });
          },
        );
      current.complete = Promise.all([
        observe(
          this.request("/api/devices").then((response) => response.json() as Promise<HubDevices>),
          (value) => {
            current.hub = value;
          },
          (value) =>
            (!canDiscoverNative && !canDiscoverAndroidSdk) ||
            !!(value.simulators?.length || value.emulators?.length),
        ),
        (current.nativeComplete = observe(
          canDiscoverNative
            ? this.platform === "darwin"
              ? this.listIos()
              : this.listAndroid()
            : Promise.resolve(undefined),
          (value) => {
            current.native = value;
            if (this.platform === "win32" && value.status === "fulfilled" && value.value)
              this.invalidateMissingAndroid(value.value);
          },
          // Empty native enumeration is authoritative for that platform, but
          // is not a usable device that should hide a healthy pending source.
          (value) => (value?.length ?? 0) > 0,
        )),
        observe(
          canDiscoverAndroidSdk ? this.listAndroid() : Promise.resolve([] as DeviceSummary[]),
          (value) => {
            current.androidSdk = value;
            if (value.status === "fulfilled" && canDiscoverAndroidSdk)
              this.invalidateMissingAndroid(value.value);
          },
          (value) => canDiscoverAndroidSdk && value.length > 0,
        ),
      ]).then(() => {
        current.completedAt = monotonicNow();
      });
      this.discovery = discovery = current;
    }
    return discovery;
  }
  async list(
    effect?: DeviceEffectContext,
  ): Promise<{ devices: DeviceSummary[]; errors: string[] }> {
    await assertDeviceAuthority(effect);
    const nativePlatform = this.platform === "darwin" ? "ios" : "android";
    const canDiscoverNative = this.platform === "darwin" || this.platform === "win32";
    const canDiscoverAndroidSdk = this.canDiscoverAndroidSdk;
    const discovery = this.beginDiscovery(DISCOVERY_TTL_MS);
    await Promise.race([discovery.ready, discovery.complete]);
    // Gather sources that settle together, without holding healthy results for
    // the optional hub's 20s timeout. Later reads share the same pending discovery.
    if (discovery.completedAt === undefined) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          discovery.complete,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 100);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    const pending = (source: string) => ({
      status: "rejected" as const,
      reason: pendingDiscoveryNotice(source),
    });
    const hub = discovery.hub ?? discovery.previous?.hub ?? pending("Optional hub");
    const native = discovery.native ?? discovery.previous?.native ?? pending("Native");
    const androidSdk = discovery.androidSdk ?? discovery.previous?.androidSdk ?? pending("Android");
    if (
      hub.status === "rejected" &&
      (native.status === "rejected" || !native.value) &&
      (!canDiscoverAndroidSdk || androidSdk.status === "rejected")
    ) {
      throw hub.reason;
    }
    const result = hub.status === "fulfilled" ? hub.value : {};
    let devices = [...(result.simulators ?? []), ...(result.emulators ?? [])]
      .filter(
        (item) =>
          item &&
          typeof item.id === "string" &&
          typeof item.name === "string" &&
          ["ios", "android"].includes(item.platform),
      )
      .slice(0, 200);
    // The hub asks avdmanager, which needs Java and may belong to another SDK than the emulator.
    // With an SDK, its own tools name every phone and emulator this Host can start.
    let errors = (result.errors ?? [])
      .map((value) => String(value.message).slice(0, 500))
      .filter((error) => !canDiscoverAndroidSdk || !/android/i.test(error))
      // The hub looks for simulators on every system; only a Mac can have them.
      .filter((error) => this.platform === "darwin" || !/apple|xcrun|simctl/i.test(error));
    // The hub hides simulators without usage history and cannot invoke Windows
    // avdmanager.bat. Native discovery includes fresh devices without a shell.
    if (canDiscoverNative) {
      if (native.status === "fulfilled" && native.value) {
        devices = [
          ...devices.filter((device) => device.platform !== nativePlatform),
          ...native.value,
        ].slice(0, 200);
        errors = errors.filter((error) => !error.toLowerCase().includes(nativePlatform));
      } else if (native.status === "rejected") {
        // Preserve working hub results and expose the actionable SDK failure. The
        // hub's own error for this platform (Windows avdmanager.bat) is only noise.
        errors = errors.filter((error) => !error.toLowerCase().includes(nativePlatform));
        errors.push(String(native.reason).slice(0, 500));
      }
    }
    // A Mac hub failure can still affect optional discovery capabilities.
    if (hub.status === "rejected" && this.platform === "darwin")
      errors.push(String(hub.reason).slice(0, 500));
    if (canDiscoverAndroidSdk) {
      if (androidSdk.status === "fulfilled")
        devices = [
          ...devices.filter((device) => device.platform !== "android"),
          ...androidSdk.value,
        ];
      else errors.push(String(androidSdk.reason).slice(0, 500));
    }
    // Retained devices are presentation data, not proof the refresh completed.
    // The Windows hub only enumerates Android, already replaced by the fresh SDK result.
    const nativeCoversHub =
      this.platform === "win32" &&
      discovery.native?.status === "fulfilled" &&
      !!discovery.native.value;
    if (!nativeCoversHub && !discovery.hub && discovery.previous?.hub)
      errors.push(pending("Optional hub").reason);
    if (!discovery.native && discovery.previous?.native) errors.push(pending("Native").reason);
    if (!discovery.androidSdk && discovery.previous?.androidSdk)
      errors.push(pending("Android").reason);
    const android = this.platform === "win32" ? native : androidSdk;
    if (android.status === "fulfilled") errors.push(...this.androidProblems);
    await assertDeviceAuthority(effect);
    return { devices: devices.slice(0, 200), errors };
  }
  private invalidateMissingAndroid(devices: DeviceSummary[]) {
    const cached = this.touchInventory;
    if (!cached) return;
    const online = new Set(devices.filter((device) => device.booted).map((device) => device.id));
    void cached.devices.then(
      (known) => {
        if (this.touchInventory === cached && known.some((device) => !online.has(device.id)))
          this.touchInventory = undefined;
      },
      () => {},
    );
  }
  private async listConnectedAndroid(): Promise<DeviceSummary[]> {
    const output = await deviceCommand(this.androidBinary("adb"), ["devices", "-l"], {
      env: this.env,
      timeoutMs: 10_000,
    });
    return parseAdbDevices(output)
      .filter((device) => device.online)
      .slice(0, 200)
      .map(({ serial, model, emulator }) => ({
        id: serial,
        name: model ?? serial,
        platform: "android" as const,
        version: this.androidVersions.get(serial)?.release ?? "Android",
        booted: true,
        physical: !emulator,
      }));
  }
  private async listIos(): Promise<DeviceSummary[]> {
    const result = JSON.parse(
      await deviceCommand("/usr/bin/xcrun", ["simctl", "list", "devices", "available", "--json"], {
        env: this.env,
        timeoutMs: 10_000,
      }),
    ) as {
      devices?: Record<
        string,
        {
          udid: string;
          name: string;
          state: string;
          isAvailable?: boolean;
          deviceTypeIdentifier?: string;
        }[]
      >;
    };
    return Object.entries(result.devices ?? {})
      .flatMap(([runtime, devices]) =>
        runtime.includes(".iOS-")
          ? devices
              .filter(
                (device) =>
                  device.isAvailable !== false &&
                  typeof device.udid === "string" &&
                  typeof device.name === "string",
              )
              .map((device) => ({
                id: device.udid,
                name: device.name,
                platform: "ios" as const,
                version: `iOS ${runtime.split(".iOS-")[1].replaceAll("-", ".")}`,
                booted: device.state === "Booted",
                physical: false,
                ...(device.deviceTypeIdentifier ===
                "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo"
                  ? { supportsFold: true }
                  : {}),
              }))
          : [],
      )
      .slice(0, 200);
  }
  private findAndroidBinary(tool: "adb" | "emulator"): string | undefined {
    const file = `${tool}${this.platform === "win32" ? ".exe" : ""}`;
    // The SDK's own folders come first on this PATH.
    return pathDirectories(this.env)
      .map((directory) => join(directory, file))
      .find((candidate) => existsSync(candidate));
  }
  private androidBinary(tool: "adb" | "emulator") {
    const found = this.findAndroidBinary(tool);
    if (found) return found;
    const sdk = this.env.ANDROID_HOME ?? this.env.ANDROID_SDK_ROOT;
    if (!sdk)
      throw new Error(
        `Android SDK tool '${tool}' was not found. Set ANDROID_HOME or ANDROID_SDK_ROOT to the Android SDK, or add '${tool}' to PATH.`,
      );
    const folder = tool === "adb" ? "platform-tools" : "emulator";
    throw new Error(
      `Android SDK tool '${tool}' was not found in '${join(sdk, folder)}' or on PATH. Install Android SDK ${folder} and try again.`,
    );
  }
  /** `onlineOnly` skips the AVD list, which cannot change while an emulator boots. */
  private async listAndroid(onlineOnly = false): Promise<DeviceSummary[]> {
    const options = { env: this.env, timeoutMs: 10_000 };
    const adb = this.androidBinary("adb");
    const emulator = !onlineOnly ? this.findAndroidBinary("emulator") : undefined;
    let emulatorProblem: string | undefined;
    const [connected, names] = await Promise.all([
      deviceCommand(adb, ["devices", "-l"], options),
      emulator
        ? deviceCommand(emulator, ["-list-avds"], options).then(
            (output) => parseAvdNames(output).slice(0, 200),
            (cause) => {
              // A broken emulator install must not hide a connected phone.
              emulatorProblem = `DEVICE_EMULATORS_UNAVAILABLE: Emulators could not be listed. ${String(cause)}`;
              return [];
            },
          )
        : [],
    ]);
    const rows = parseAdbDevices(connected).slice(0, 200);
    // A serial that left the adb list may come back as another AVD.
    const online = new Set(rows.filter((row) => row.online).map((row) => row.serial));
    for (const known of [this.emulatorNames, this.androidVersions])
      for (const serial of known.keys()) if (!online.has(serial)) known.delete(serial);
    if (!onlineOnly)
      await Promise.all([...online].map((serial) => this.readAndroidVersion(adb, serial, options)));
    const devices: DeviceSummary[] = names.map((name) => ({
      id: name,
      name,
      platform: "android",
      version: "Android",
      booted: false,
      physical: false,
    }));
    for (const { serial, online, emulator, model } of rows) {
      // An emulator is offline while it boots; its AVD entry already stands for it.
      if (!online && emulator) continue;
      const name = emulator ? await this.emulatorName(adb, serial, options) : (model ?? serial);
      // Only an emulator can replace its stopped AVD placeholder. Display names
      // are not identities: several physical phones may have the same model.
      const entry = emulator
        ? devices.find((device) => !device.physical && !device.booted && device.id === name)
        : undefined;
      const connected: DeviceSummary = {
        id: serial,
        name,
        platform: "android",
        version: this.androidVersions.get(serial)?.release ?? "Android",
        booted: online,
        physical: !emulator,
      };
      if (entry) Object.assign(entry, connected);
      else devices.push(connected);
    }
    if (!onlineOnly)
      this.androidProblems = [
        ...rows.flatMap((row) => (!row.emulator && row.problem ? [row.problem] : [])),
        ...rows.flatMap((row) => {
          const old = tooOldToView(row.serial, this.androidVersions.get(row.serial));
          return old ? [old] : [];
        }),
        ...(emulatorProblem ? [emulatorProblem.slice(0, 500)] : []),
      ];
    return devices.slice(0, 200);
  }
  /** Optional detail: a phone that does not answer at once is listed without its version. */
  private async readAndroidVersion(
    adb: string,
    serial: string,
    options: { env: NodeJS.ProcessEnv },
  ) {
    if (this.androidVersions.has(serial)) return;
    const version = parseAndroidVersion(
      await deviceCommand(
        adb,
        ["-s", serial, "shell", "getprop ro.build.version.release; getprop ro.build.version.sdk"],
        { ...options, timeoutMs: 1000 },
      ).catch(() => ""),
    );
    if (version) this.androidVersions.set(serial, version);
  }
  private async emulatorName(
    adb: string,
    serial: string,
    options: { env: NodeJS.ProcessEnv; timeoutMs: number },
  ): Promise<string> {
    const known = this.emulatorNames.get(serial);
    if (known) return known;
    // An emulator whose console does not answer is still usable under its serial.
    const name = (
      await deviceCommand(adb, ["-s", serial, "emu", "avd", "name"], options).catch(() => "")
    )
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line && line !== "OK");
    if (name) this.emulatorNames.set(serial, name);
    return name ?? serial;
  }
  private async inventoryForDevice(id: string) {
    let inventory = await this.list();
    const pending = this.discovery;
    const selected = inventory.devices.find((device) => device.id === id);
    const nativePlatform =
      this.platform === "darwin" ? "ios" : this.platform === "win32" ? "android" : undefined;
    if (pending?.nativeComplete && selected && selected.platform === nativePlatform) {
      // The hub can expose this target before native enumeration replaces it.
      // Await only that authority; an unrelated slow hub must not hold it back.
      await pending.nativeComplete;
      inventory = await this.list();
      if (pending.native?.status === "fulfilled" && pending.native.value !== undefined)
        return inventory;
    }
    const previous = pending?.previous;
    const retainedHub = previous?.hub?.status === "fulfilled" ? previous.hub.value : undefined;
    const retainedNative =
      previous?.native?.status === "fulfilled" ? previous.native.value : undefined;
    const retainedAndroid =
      previous?.androidSdk?.status === "fulfilled" ? previous.androidSdk.value : undefined;
    const retainedTarget = [
      ...(retainedHub?.simulators ?? []),
      ...(retainedHub?.emulators ?? []),
      ...(retainedNative ?? []),
      ...(retainedAndroid ?? []),
    ].some((device) => device.id === id);
    // A fast source (for example ADB) can return before another platform has
    // enumerated. Partial absence cannot reject a selected target, and retained
    // presentation data cannot authorize an action before authoritative refresh.
    if (pending && (retainedTarget || !inventory.devices.some((device) => device.id === id))) {
      // Completion may race the partial list's return; re-read even if this
      // promise settled before the caller resumed.
      await pending.complete;
      inventory = await this.list();
    }
    return inventory;
  }
  private async device(id: string, preview = false) {
    if (typeof id !== "string" || !id || id.length > 200) throw new Error("Invalid device ID");
    // On reconnect a live serial can be ready long before the stopped AVD catalog.
    // Retain full discovery for hub targets and any existing authoritative refresh.
    if (preview && this.platform === "win32" && !this.discovery && this.findAndroidBinary("adb")) {
      const online = await this.runningAndroid(id);
      if (online && !this.discovery) return online;
    }
    // Start one shared refresh before expiry while a device is active. Never use retained
    // presentation data after expiry, an SDK change, or a fresh native removal.
    if (this.discovery) {
      const current = this.beginDiscovery(ACTIVE_DISCOVERY_REFRESH_MS);
      const previous =
        current.previousCompletedAt !== undefined &&
        elapsedSince(current.previousCompletedAt) < DISCOVERY_TTL_MS
          ? current.previous
          : undefined;
      const native = current.native ?? previous?.native;
      if (native?.status === "fulfilled") {
        const verified = native.value?.find((item) => item.id === id && item.booted);
        if (verified) return verified;
      }
      const android = current.androidSdk ?? previous?.androidSdk;
      if (android?.status === "fulfilled") {
        const verified = android.value.find((item) => item.id === id && item.booted);
        if (verified) return verified;
      }
    }
    const device = (await this.inventoryForDevice(id)).devices.find((item) => item.id === id);
    if (!device)
      throw new HostDomainRefusalError(
        "DEVICE_UNAVAILABLE",
        "conflict",
        false,
        "Device is no longer available; refresh the list",
      );
    return device;
  }
  async preflight(deviceId?: string, effect?: DeviceEffectContext) {
    await assertDeviceAuthority(effect);
    const status = await this.status(effect);
    const inventory = await (deviceId ? this.inventoryForDevice(deviceId) : this.list()).catch(
      (cause) => ({
        devices: [] as DeviceSummary[],
        errors: [String(cause)],
      }),
    );
    const device = deviceId ? inventory.devices.find((item) => item.id === deviceId) : undefined;
    await assertDeviceAuthority(effect);
    return {
      status,
      ...inventory,
      device,
      checks: {
        sdk: device
          ? status.platforms.find((item) => item.platform === device.platform)?.available === true
          : status.platforms.some((item) => item.available),
        device: deviceId ? !!device : inventory.devices.length > 0,
        tools: status.installed,
        agentControl: status.agentInstalled,
      },
    };
  }
  async prepareExpo(
    id: string,
    sdkVersion: string,
    install: boolean,
    effect?: DeviceEffectContext,
  ) {
    return this.runExclusive(async () => {
      const device = await this.device(id);
      const app = device.platform === "ios" ? "host.exp.Exponent" : "host.exp.exponent";
      const options = { env: this.env, timeoutMs: 15_000 };
      let version = "";
      try {
        if (device.platform === "ios") {
          const path = (
            await this.command(
              effect,
              "/usr/bin/xcrun",
              ["simctl", "get_app_container", id, app, "app"],
              options,
            )
          ).trim();
          version = (
            await this.command(
              effect,
              "/usr/libexec/PlistBuddy",
              ["-c", "Print :CFBundleShortVersionString", join(path, "Info.plist")],
              options,
            )
          ).trim();
        } else {
          const result = await this.command(
            effect,
            this.androidBinary("adb"),
            ["-s", id, "shell", "dumpsys", "package", app],
            options,
          );
          version = result.match(/versionName=([\d.]+)/)?.[1] ?? "";
        }
      } catch (cause) {
        if (cause instanceof DeviceAuthorityRevokedError) throw cause;
        /* missing Expo Go is reported or prepared below */
      }
      if (version.split(".")[0] === sdkVersion.split(".")[0])
        return { app, version, installed: false };
      if (!install)
        throw new Error(
          "EXPO_GO_SETUP_REQUIRED: Expo Go is missing or incompatible. Retry preview with installExpoGo=true after authorizing this app setup.",
        );
      await assertDeviceAuthority(effect);
      const cached = await cachedExpoGo(this.baseDir, sdkVersion, device.platform, {
        env: this.env,
      });
      const result =
        device.platform === "ios"
          ? await this.command(effect, "/usr/bin/xcrun", ["simctl", "install", id, cached.app], {
              ...options,
              timeoutMs: 60_000,
            })
          : await this.command(
              effect,
              this.androidBinary("adb"),
              ["-s", id, "install", "-r", "--user", "0", cached.app],
              { ...options, timeoutMs: 120_000 },
            );
      if (device.platform === "android" && !/\bSuccess\b/.test(result))
        throw new Error(
          "EXPO_INSTALL_NOT_CONFIRMED: Check the device for an installation prompt before retrying.",
        );
      return { app, version: cached.versionName, installed: true };
    }, effect);
  }
  async openExpo(id: string, value: string, effect?: DeviceEffectContext) {
    return this.runExclusive(async () => {
      const address = expoPreviewUrl(value);
      const launchUrl = address.href.replace(/^http:/, "exp:").replace(/^https:/, "exps:");
      const device = await this.device(id);
      if (device.platform === "ios") {
        await this.command(effect, "/usr/bin/xcrun", ["simctl", "openurl", id, launchUrl], {
          env: this.env,
          timeoutMs: 30_000,
        });
      } else {
        const output = await this.command(
          effect,
          this.androidBinary("adb"),
          [
            "-s",
            id,
            "shell",
            "am",
            "start",
            "-W",
            "--user",
            "0",
            "-a",
            "android.intent.action.VIEW",
            "-d",
            quoteAndroidShell(launchUrl),
            "-p",
            "host.exp.exponent",
          ],
          { env: this.env, timeoutMs: 30_000 },
        );
        if (/Error:|Exception:/.test(output))
          throw new Error("EXPO_OPEN_FAILED: Android could not open the Expo URL.");
      }
    }, effect);
  }
  /** The hub boots Mac emulators itself and appends these arguments to its own. */
  private get hubEnv(): NodeJS.ProcessEnv {
    const env = this.env;
    const extra = env.EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS ?? "";
    // An owner's own renderer choice wins.
    if (this.platform !== "darwin" || /(^|\s)-gpu(\s|$)/.test(extra)) return env;
    return {
      ...env,
      EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS: [extra, ...GPU_RENDERING].filter(Boolean).join(" "),
    };
  }
  private async bootAndroid(
    device: DeviceSummary,
    effect?: DeviceEffectContext,
  ): Promise<DeviceSummary> {
    try {
      return await this.bootEmulator(device, GPU_RENDERING, effect);
    } catch (cause) {
      if (!(cause instanceof EmulatorExitedError)) throw cause;
      // A computer without a usable GPU still boots, with the emulator's own renderer.
      return this.bootEmulator(device, [], effect);
    }
  }
  /** A boot that fails or is revoked stops its emulator; a booted one is left running for the user. */
  private async bootEmulator(
    device: DeviceSummary,
    rendering: string[],
    effect?: DeviceEffectContext,
  ): Promise<DeviceSummary> {
    // Outside Windows the emulator outlives this Host: its own process group, and a file instead
    // of a pipe that breaks when the Host restarts.
    const detached = this.platform !== "win32";
    const logFile = join(this.stateDir, `emulator-${randomUUID()}.log`);
    if (detached) await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const logHandle = detached ? await open(logFile, "w", 0o600) : undefined;
    const child = spawn(
      this.androidBinary("emulator"),
      ["-avd", device.name, "-no-window", ...rendering],
      {
        env: this.env,
        windowsHide: true,
        shell: false,
        // The emulator prints its errors on standard output.
        ...(logHandle
          ? { detached, stdio: ["ignore", logHandle.fd, logHandle.fd] as StdioOptions }
          : { stdio: ["ignore", "pipe", "pipe"] as StdioOptions }),
      },
    );
    let failure: Error | undefined;
    let log = "";
    child.once("error", (cause) => {
      failure = cause;
    });
    // Drained for the child's whole life: an unread pipe would stall the emulator.
    for (const pipe of [child.stdout, child.stderr]) {
      pipe?.on("data", (chunk: Buffer) => {
        log = `${log}${chunk.toString()}`.slice(-4000);
      });
      (pipe as Partial<Socket> | null)?.unref?.();
    }
    child.unref();
    const failed = async (message: string) => {
      if (detached) log = (await readFile(logFile, "utf8").catch(() => "")).slice(-4000);
      return [emulatorFailure(log) ?? message, log.trim()].filter(Boolean).join("\n");
    };
    try {
      await logHandle?.close();
      const deadline = Date.now() + 180_000;
      let interval = 1000;
      while (Date.now() < deadline) {
        if (failure) throw failure;
        if (child.exitCode !== null || child.signalCode !== null)
          throw new EmulatorExitedError(
            await failed("Android emulator exited before boot completed"),
          );
        await assertDeviceAuthority(effect);
        const started = (await this.listAndroid(true)).find(
          (item) => item.name === device.name && item.booted,
        );
        if (started) {
          const completed = await this.command(
            effect,
            this.androidBinary("adb"),
            ["-s", started.id, "shell", "getprop", "sys.boot_completed"],
            { env: this.env, timeoutMs: 10_000 },
          ).catch((cause: unknown) => {
            if (cause instanceof DeviceAuthorityRevokedError) throw cause;
            // A device that is still starting drops connections; the next poll asks again.
            return "";
          });
          if (completed.trim() === "1") return started;
        }
        await new Promise((resolve) => setTimeout(resolve, interval));
        interval = Math.min(interval * 1.5, 5000);
      }
      throw new Error(
        await failed(
          "Android emulator did not finish booting in 180 seconds; refresh the device list before retrying",
        ),
      );
    } catch (cause) {
      await this.stopEmulator(child);
      throw cause;
    } finally {
      // A running emulator keeps writing to the unlinked file; its space is freed when it ends.
      if (detached) await unlink(logFile).catch(() => {});
    }
  }
  /** emulator.exe is a launcher for qemu, so the whole tree goes; cleanup never needs authority. */
  private async stopEmulator(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (child.pid && this.platform === "win32")
      await deviceCommand("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
        env: this.env,
        timeoutMs: 10_000,
      }).catch(() => {});
    await stopDeviceChild(child);
  }
  boot(id: string, effect?: DeviceEffectContext): Promise<DeviceSummary> {
    return this.runExclusive(async () => {
      const device = await this.device(id);
      await assertDeviceAuthority(effect);
      if (device.booted) return device;
      if (device.physical) throw new Error(deviceOffMessage(device, "starting"));
      this.lastCapture = undefined;
      // The hub boots Android with its own renderer choice and hides why an emulator ended.
      if (this.platform !== "darwin" && device.platform === "android")
        return this.bootAndroid(device, effect);
      const result = (await (
        await this.request(
          "/api/devices/boot",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: device.id, name: device.name, platform: device.platform }),
          },
          effect,
        )
      ).json()) as { ok: boolean; id?: string; serial?: string; error?: string };
      // The hub names an emulator process that ended by itself. It cannot boot without its
      // configured renderer, so this Host starts that device directly.
      if (
        !result.ok &&
        this.platform === "darwin" &&
        device.platform === "android" &&
        /^The emulator process for .* before coming online/s.test(result.error ?? "")
      )
        return this.bootEmulator(device, [], effect);
      if (!result.ok) throw new Error(result.error ?? "Device boot failed");
      return { ...device, id: result.serial ?? result.id ?? device.id, booted: true };
    }, effect);
  }
  /**
   * `maxEdge` asks for a viewer frame: scaled to fit, with the device size it came from so a
   * tap can still be mapped to device pixels. Without it the capture stays full resolution.
   */
  async capture(
    id: string,
    effect?: DeviceEffectContext,
    options: { maxEdge?: number } = {},
  ): Promise<DeviceFrame> {
    const maxEdge = deviceFrameMaxEdge(options.maxEdge);
    if (this.capturePending.has(id))
      throw new HostDomainRefusalError(
        "DEVICE_CAPTURE_BUSY",
        "conflict",
        true,
        "Another device capture is in progress; wait for it to finish",
      );
    let fresh: DeviceFrame | undefined;
    const pending = this.runForDevice(
      id,
      async () => {
        if (
          this.lastCapture?.id === id &&
          this.lastCapture.maxEdge === maxEdge &&
          Date.now() - this.lastCapture.time < DEVICE_STILL_MIN_GAP_MS
        )
          return this.lastCapture.frame;
        fresh = await this.captureFrame(id, effect, maxEdge);
        return fresh;
      },
      effect,
      (frame) => {
        if (frame === fresh && !this.interruptedCaptures.has(id))
          this.lastCapture = { id, maxEdge, frame, time: Date.now() };
      },
      maxEdge !== undefined,
    );
    this.capturePending.set(id, pending);
    try {
      const frame = await pending;
      return frame;
    } finally {
      if (this.capturePending.get(id) === pending) {
        this.capturePending.delete(id);
        this.interruptedCaptures.delete(id);
      }
    }
  }
  private async captureFrame(
    id: string,
    effect?: DeviceEffectContext,
    maxEdge?: number,
  ): Promise<DeviceFrame> {
    const frame = await this.captureFullFrame(id, effect, maxEdge);
    if (!maxEdge || frame.sourceWidth !== undefined || frame.mime !== "image/png") return frame;
    const pixels = await decodePng(Buffer.from(frame.base64, "base64"));
    const fitted = pixels && (await fitDevicePixels(pixels, maxEdge));
    await assertDeviceAuthority(effect);
    return fitted ? fittedFrame(fitted) : frame;
  }
  private async captureFullFrame(
    id: string,
    effect?: DeviceEffectContext,
    maxEdge?: number,
  ): Promise<DeviceFrame> {
    const device = await this.device(id, true);
    await assertDeviceAuthority(effect);
    if (!device.booted)
      throw new HostDomainRefusalError(
        "DEVICE_OFF",
        "conflict",
        false,
        deviceOffMessage(device, "viewing"),
      );
    if (this.platform === "darwin" && device.platform === "ios") {
      // Current simctl treats '-' as a filename, not standard output.
      const directory = join(this.baseDir, "devices", "captures");
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const file = join(directory, `${randomUUID()}.png`);
      const displayFile = `${file}.json`;
      try {
        let displayArgs: string[] = [];
        if (device.supportsFold) {
          await this.command(
            effect,
            "/usr/bin/xcrun",
            [
              "devicectl",
              "device",
              "info",
              "displays",
              "--device",
              device.id,
              "--json-output",
              displayFile,
            ],
            { env: this.env, timeoutMs: 5000 },
          );
          if ((await stat(displayFile)).size > 256 * 1024)
            throw new Error("DEVICE_DISPLAY_UNAVAILABLE: Display inventory exceeds 256 KiB");
          displayArgs = [
            `--display=${iosCaptureDisplay(JSON.parse(await readFile(displayFile, "utf8")))}`,
          ];
        }
        await this.command(
          effect,
          "/usr/bin/xcrun",
          ["simctl", "io", device.id, "screenshot", "--type=png", ...displayArgs, file],
          { env: this.env, timeoutMs: 20_000 },
        );
        if ((await stat(file)).size > 4 * 1024 * 1024)
          throw new Error("Device screenshot exceeds 4 MiB");
        const image = await readFile(file);
        await assertDeviceAuthority(effect);
        if (!image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
          throw new Error("DEVICE_CAPTURE_INVALID: simctl did not return a PNG screenshot.");
        return {
          mime: "image/png",
          base64: image.toString("base64"),
          capturedAt: new Date().toISOString(),
        };
      } finally {
        await unlink(file).catch(() => {});
        await unlink(displayFile).catch(() => {});
      }
    }
    const tooOld = tooOldToView(device.id, this.androidVersions.get(device.id));
    if (tooOld) throw new Error(tooOld);
    if (device.platform === "android" && maxEdge) {
      // Raw pixels skip the device's slow PNG encoder; the Host scales and encodes once.
      const raw = await this.binaryCommand(
        effect,
        this.androidBinary("adb"),
        ["-s", device.id, "exec-out", "screencap"],
        { env: this.env, timeoutMs: 20_000, maxBytes: 64 * 1024 * 1024 },
      );
      await assertDeviceAuthority(effect);
      const pixels = androidRawPixels(raw);
      const fitted = pixels && (await fitDevicePixels(pixels, maxEdge));
      await assertDeviceAuthority(effect);
      if (fitted) return fittedFrame(fitted);
    }
    if (device.platform === "android") {
      const image = await this.binaryCommand(
        effect,
        this.androidBinary("adb"),
        ["-s", device.id, "exec-out", "screencap", "-p"],
        { env: this.env, timeoutMs: 20_000 },
      );
      await assertDeviceAuthority(effect);
      if (!image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
        throw new Error("Device screenshot returned an unsupported format");
      return {
        mime: "image/png",
        base64: image.toString("base64"),
        capturedAt: new Date().toISOString(),
      };
    }
    const response = await this.request(
      `/vendor/${device.platform === "ios" ? "serve-sim" : "serve-emu"}/api/screenshot?device=${encodeURIComponent(device.id)}`,
      { method: "POST" },
      effect,
    );
    const mime = response.headers.get("content-type")?.split(";")[0];
    if (mime !== "image/png" && mime !== "image/jpeg") {
      await response.body?.cancel();
      throw new Error("Device screenshot returned an unsupported format");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Device screenshot is empty");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        await assertDeviceAuthority(effect);
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > 4 * 1024 * 1024) throw new Error("Device screenshot exceeds 4 MiB");
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    await assertDeviceAuthority(effect);
    return {
      mime,
      base64: Buffer.concat(chunks).toString("base64"),
      capturedAt: new Date().toISOString(),
    };
  }
  inspect(id: string, scope: string, effect?: DeviceEffectContext) {
    return this.runForDevice(
      id,
      async () => {
        const raw = await this.performAction(id, { type: "snapshot" }, effect);
        const nodes = inspectionNodes(raw);
        const inspectedAt = new Date().toISOString();
        const frame = await this.captureFrame(id, effect);
        const device = await this.device(id);
        const bytes = Buffer.from(frame.base64, "base64");
        const viewportCandidate =
          device.platform === "android" &&
          frame.mime === "image/png" &&
          bytes.length >= 24 &&
          bytes.toString("ascii", 12, 16) === "IHDR"
            ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
            : undefined;
        const viewport =
          viewportCandidate &&
          viewportCandidate.width > 0 &&
          viewportCandidate.height > 0 &&
          viewportCandidate.width <= 20000 &&
          viewportCandidate.height <= 20000
            ? viewportCandidate
            : undefined;
        const inspectionId = randomUUID();
        for (const [key, value] of this.inspections)
          if (value.deviceId === id || value.expiresAt <= performance.now())
            this.inspections.delete(key);
        if (this.inspections.size >= 128) throw new Error("DEVICE_INSPECTION_CAPACITY");
        this.inspections.set(inspectionId, {
          deviceId: id,
          scope,
          expiresAt: performance.now() + 30_000,
          nodes,
          fingerprint: inspectionFingerprint(raw),
        });
        return {
          deviceId: id,
          inspectionId,
          raw,
          nodes,
          inspectedAt,
          frame,
          coordinateSpace:
            device.platform === "android" ? ("pixels" as const) : ("points" as const),
          ...(viewport ? { viewport } : {}),
        };
      },
      effect,
    );
  }
  action(
    id: string,
    action: DeviceAction,
    effect?: DeviceEffectContext,
    scope?: string,
  ): Promise<string> {
    return this.runForDevice(
      id,
      async () => {
        if (this.capturePending.has(id)) this.interruptedCaptures.add(id);
        if (action.type === "pressNode" || action.type === "fill") {
          deviceActionArgs(action);
          // Refuse text this platform cannot type before the field is focused.
          if (action.type === "fill") {
            const device = await this.device(id);
            if (this.platform === "win32" && device.platform === "android")
              androidTextArgument(action.text);
          }
          const inspection = this.inspections.get(action.inspectionId);
          if (
            !inspection ||
            inspection.deviceId !== id ||
            !scope ||
            inspection.scope !== scope ||
            inspection.expiresAt <= performance.now()
          )
            throw new Error("DEVICE_INSPECTION_STALE");
          const selected = inspection.nodes.find((node) => node.id === action.nodeId);
          if (!selected || !selected.enabled || !selected.clickable)
            throw new Error("DEVICE_NODE_NOT_ACTIONABLE");
          const currentRaw = await this.performAction(id, { type: "snapshot" }, effect);
          if (inspectionFingerprint(currentRaw) !== inspection.fingerprint)
            throw new Error("DEVICE_INSPECTION_STALE");
          this.inspections.delete(action.inspectionId);
          const pressed = await this.performAction(
            id,
            {
              type: "press",
              x: Math.round(selected.bounds.x + selected.bounds.width / 2),
              y: Math.round(selected.bounds.y + selected.bounds.height / 2),
            },
            effect,
          );
          if (action.type === "pressNode") return pressed;
          // fill: the tap focused the field; the text is typed at its caret and does not clear it.
          return this.performAction(id, { type: "type", text: action.text }, effect);
        }
        if (action.type !== "snapshot" && action.type !== "waitForText")
          for (const [key, value] of this.inspections)
            if (value.deviceId === id) this.inspections.delete(key);
        if (action.type !== "rotate" && action.type !== "fold")
          return this.performAction(id, action, effect);
        try {
          return await this.performAction(id, action, effect);
        } finally {
          this.androidTouch.invalidateDisplay(id);
        }
      },
      effect,
    );
  }
  /** Map captured-frame pixels to iOS points; the frame and the screen share one orientation. */
  private async framePoints<T extends Extract<DeviceAction, { type: "press" | "swipe" }>>(
    id: string,
    action: T,
    frame: { width: number; height: number },
    effect?: DeviceEffectContext,
  ): Promise<T> {
    let screen = this.iosScreens.get(id);
    if (!screen) {
      screen = await this.iosScreenPoints(id, effect);
      if (this.iosScreens.size >= 200) this.iosScreens.clear();
      this.iosScreens.set(id, screen);
    }
    // The frame's orientation decides which screen side is the width.
    const long = Math.max(screen.width, screen.height),
      short = Math.min(screen.width, screen.height);
    const landscape = frame.width > frame.height;
    const width = landscape ? long : short;
    const height = landscape ? short : long;
    const point = (value: number, pixels: number, points: number) =>
      Math.min(Math.floor(points) - 1, Math.max(0, Math.round((value * points) / pixels)));
    const mapped = { ...action, x: point(action.x, frame.width, width) };
    mapped.y = point(action.y, frame.height, height);
    if (mapped.type === "swipe" && action.type === "swipe") {
      mapped.endX = point(action.endX, frame.width, width);
      mapped.endY = point(action.endY, frame.height, height);
    }
    return mapped;
  }
  /** A simulator's screen in points, from its device type profile (pixels over scale). */
  private async iosScreenPoints(id: string, effect?: DeviceEffectContext) {
    const unavailable = () =>
      new Error(
        "DEVICE_SCREEN_SIZE_UNAVAILABLE: Input was not sent. Xcode could not provide the simulator screen size.",
      );
    if (this.platform !== "darwin") throw unavailable();
    const options = { env: this.env, timeoutMs: 10_000 };
    const simctl = async (kind: "devices" | "devicetypes") => {
      const output = await deviceCommand(
        "/usr/bin/xcrun",
        ["simctl", "list", kind, "--json"],
        options,
      );
      await assertDeviceAuthority(effect);
      return JSON.parse(output) as unknown;
    };
    const devices = (await simctl("devices")) as {
      devices?: Record<string, { udid?: unknown; deviceTypeIdentifier?: unknown }[]>;
    };
    const type = Object.values(devices.devices ?? {})
      .flat()
      .find((device) => device?.udid === id)?.deviceTypeIdentifier;
    if (typeof type !== "string") throw unavailable();
    const types = (await simctl("devicetypes")) as {
      devicetypes?: { identifier?: unknown; bundlePath?: unknown }[];
    };
    const bundle = types.devicetypes?.find((entry) => entry?.identifier === type)?.bundlePath;
    if (typeof bundle !== "string" || !bundle.startsWith("/")) throw unavailable();
    const resources = join(bundle, "Contents", "Resources");
    const read = async (args: string[]) => {
      const output = await deviceCommand("/usr/bin/plutil", args, options).catch(() => undefined);
      await assertDeviceAuthority(effect);
      return output ? (JSON.parse(output) as unknown) : undefined;
    };
    const points = (width: unknown, height: unknown, scale: unknown) => {
      if (
        typeof width !== "number" ||
        typeof height !== "number" ||
        typeof scale !== "number" ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        !(scale >= 1 && scale <= 4 && width >= scale && height >= scale)
      )
        return undefined;
      return { width: width / scale, height: height / scale };
    };
    const profile = (await read([
      "-convert",
      "json",
      "-o",
      "-",
      join(resources, "profile.plist"),
    ])) as
      | { mainScreenWidth?: unknown; mainScreenHeight?: unknown; mainScreenScale?: unknown }
      | undefined;
    const legacy = points(
      profile?.mainScreenWidth,
      profile?.mainScreenHeight,
      profile?.mainScreenScale,
    );
    if (legacy) return legacy;

    // Newer profiles list the built-in panel alongside TV, CarPlay and resizable displays.
    const displays = await read([
      "-extract",
      "capabilities.displays",
      "json",
      "-o",
      "-",
      join(resources, "capabilities.plist"),
    ]);
    if (!Array.isArray(displays)) throw unavailable();
    const integrated = displays.filter((display) => display?.displayType === "integrated");
    const primary =
      integrated.find((display) => display.deviceName === "primary") ??
      (integrated.length === 1 ? integrated[0] : undefined);
    const screen = points(primary?.width, primary?.height, primary?.scale);
    if (!screen) throw unavailable();
    return screen;
  }
  private async performAction(
    id: string,
    action: DeviceAction,
    effect?: DeviceEffectContext,
  ): Promise<string> {
    const device = await this.device(id);
    if ((action.type === "press" || action.type === "swipe") && action.frame) {
      const { frame, ...input } = action;
      action = input;
      // Android input uses the captured pixels as is; iOS input uses screen points.
      if (device.platform === "ios" && device.booted)
        action = await this.framePoints(id, input, frame, effect);
    }
    // One adb command presses a key at once; the agent CLI needs several and has no Backspace.
    // It also reports a setting as changed on versions that ignored it.
    const directAndroid =
      device.platform === "android" &&
      (this.platform === "win32" ||
        ["home", "key", "appearance", "textSize"].includes(action.type));
    // Direct keyboard input uses adb's own key allowlist and quoted text, including a lone "-".
    let args =
      directAndroid && (action.type === "key" || action.type === "type")
        ? []
        : deviceActionArgs(action, device.platform);
    if (!device.booted)
      throw new HostDomainRefusalError(
        "DEVICE_OFF",
        "conflict",
        false,
        deviceOffMessage(device, "interacting"),
      );
    const deviceSetting =
      action.type === "appearance" || action.type === "textSize" || action.type === "permission";
    // Runtime permissions are changed only on emulators and simulators, never on someone's phone.
    if (action.type === "permission" && device.physical)
      throw new Error(
        "DEVICE_ACTION_UNSUPPORTED: Permissions can be changed only on emulators and simulators, not physical devices.",
      );
    if (action.type === "permission" && device.platform === "ios" && this.platform !== "darwin")
      throw new Error("DEVICE_ACTION_UNSUPPORTED: iOS permissions require a simulator on a Mac.");
    if (
      deviceSetting &&
      device.platform === "ios" &&
      (this.platform !== "darwin" || device.physical)
    )
      throw new Error(
        "DEVICE_ACTION_UNSUPPORTED: Appearance and text size require an iOS simulator on a Mac or an Android device.",
      );
    if (
      action.type === "fold" &&
      (this.platform !== "darwin" ||
        device.platform !== "ios" ||
        device.physical ||
        !device.supportsFold)
    )
      throw new Error("Folding requires an iPhone Duo simulator on a Mac with Xcode 27.1 or later");
    if (directAndroid) {
      await assertDeviceAuthority(effect);
      this.lastCapture = undefined;
      return androidDeviceControl(this.androidBinary("adb"), device.id, action, {
        env: this.env,
        authorize: () => assertDeviceAuthority(effect),
        track: effect?.track,
      });
    }
    if (!(await this.installed("agent"))) await this.installTools(["agent"], effect);
    await assertDeviceAuthority(effect);
    await mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const targetSelector = [
      "--platform",
      device.platform,
      device.platform === "ios" ? "--udid" : "--serial",
      device.id,
    ];
    const options = {
      cwd: this.baseDir,
      env: {
        ...this.env,
        AGENT_DEVICE_STATE_DIR: this.stateDir,
        AGENT_DEVICE_DAEMON_IDLE_TIMEOUT_MS: "10000",
        AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1",
      },
      timeoutMs: 30_000,
    };
    if (deviceSetting) {
      // Device-wide settings use the exact selector directly and keep the current app in place.
      this.lastCapture = undefined;
      const output = await this.command(
        effect,
        this.nodePath,
        [this.entry("agent"), ...args, ...targetSelector, "--json"],
        options,
      );
      this.verifyAgentResult(output);
      return output;
    }
    const session = `bycoda-${device.platform}-${device.id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    const selector = [...targetSelector, "--session", session, "--json"];
    // The private daemon exits after ten idle seconds. Never trust the local
    // session cache after that exit, and never replay a potentially sent input.
    {
      const active = JSON.parse(
        await this.command(
          effect,
          this.nodePath,
          [this.entry("agent"), "session", "list", "--json"],
          options,
        ),
      ) as {
        success?: boolean;
        data?: { sessions?: { name: string; platform: string; id: string }[] };
      };
      if (!active.success || !Array.isArray(active.data?.sessions))
        throw new Error("Could not verify device control sessions");
      const existing = active.data.sessions.find((item) => item.name === session);
      if (existing && (existing.platform !== device.platform || existing.id !== device.id))
        throw new Error("Device control session belongs to a different device");
      const remembered = this.agentTargets.get(session);
      if (action.type === "openUrl") {
        this.lastCapture = undefined;
        const output = await this.command(
          effect,
          this.nodePath,
          [this.entry("agent"), ...args, ...selector],
          { ...options, timeoutMs: 60_000 },
        );
        this.verifyAgentResult(output);
        // The link selects the foreground app itself, so the remembered app target is no longer
        // known to be in front. iOS control asks for an explicit openApp before the next action.
        this.agentTargets.delete(session);
        this.agentSessions.add(session);
        return output;
      }
      if (action.type === "openApp") {
        this.lastCapture = undefined;
        const output = await this.command(
          effect,
          this.nodePath,
          [this.entry("agent"), ...args, ...selector],
          {
            ...options,
            timeoutMs: 60_000,
          },
        );
        const result = this.verifyAgentResult(output);
        this.agentTargets.set(
          session,
          typeof result.data?.appBundleId === "string" && result.data.appBundleId
            ? result.data.appBundleId
            : args[1],
        );
        this.agentSessions.add(session);
        return output;
      }
      const homeTarget =
        device.platform === "ios" && action.type === "home" ? "com.apple.springboard" : undefined;
      // Alerts, rotation and hardware keys act on the device, not on one app. After a deep link
      // there is no remembered app, so they fall back to springboard without re-opening anything.
      const appIndependent =
        device.platform === "ios" &&
        (action.type === "alert" ||
          action.type === "rotate" ||
          (action.type === "key" && action.key !== "enter"));
      const target =
        homeTarget ?? remembered ?? (appIndependent ? "com.apple.springboard" : undefined);
      // session list does not disclose app targets in the pinned CLI. A
      // previously existing session alone cannot establish safe app ownership.
      if (device.platform === "ios" && !target)
        throw new Error("Open an app before controlling this iOS simulator.");
      if (!existing || (homeTarget && remembered !== homeTarget)) {
        const opened = await this.command(
          effect,
          this.nodePath,
          [this.entry("agent"), "open", ...(target ? [target] : []), ...selector],
          {
            ...options,
            timeoutMs: 60_000,
          },
        );
        const result = this.verifyAgentResult(opened);
        if (target && !(appIndependent && !remembered))
          this.agentTargets.set(
            session,
            typeof result.data?.appBundleId === "string" && result.data.appBundleId
              ? result.data.appBundleId
              : target,
          );
      }
      this.agentSessions.add(session);
    }
    this.lastCapture = undefined;
    if (action.type === "pressElement") {
      const snapshot = JSON.parse(
        await this.command(
          effect,
          this.nodePath,
          [this.entry("agent"), ...args, ...selector],
          options,
        ),
      );
      if (snapshot.success !== true)
        throw new Error("DEVICE_SNAPSHOT_FAILED: Could not inspect the selected app.");
      args = elementPressArgs(snapshot.data?.nodes ?? snapshot.data?.snapshot?.nodes, action.label);
    }
    const output = await this.command(
      effect,
      this.nodePath,
      [this.entry("agent"), ...args, ...selector],
      action.type === "waitForText"
        ? { ...options, timeoutMs: (action.timeoutMs ?? 30_000) + 5000 }
        : action.type === "fold"
          ? { ...options, timeoutMs: 120_000 }
          : options,
    );
    this.verifyAgentResult(output);
    return output;
  }
  private verifyAgentResult(output: string) {
    const result = JSON.parse(output) as {
      success?: boolean;
      error?: unknown;
      data?: { appBundleId?: string };
    };
    if (result.success !== true) {
      if (isInputRefusal(output)) throw new DeviceInputRefusedError();
      throw new Error(
        `Device action failed: ${JSON.stringify(result.error ?? "agent-device did not confirm success").slice(0, 2000)}`,
      );
    }
    return result;
  }
  private async shutdown(effect?: DeviceEffectContext) {
    for (const session of this.agentSessions)
      await this.command(
        effect,
        this.nodePath,
        [this.entry("agent"), "close", "--session", session, "--json"],
        { env: { ...this.env, AGENT_DEVICE_STATE_DIR: this.stateDir }, timeoutMs: 10_000 },
      )
        .then((output) => {
          this.verifyAgentResult(output);
          // Bookkeeping of a confirmed retirement may finish even when the
          // original request loses access immediately after its command settles.
          this.agentSessions.delete(session);
          this.agentTargets.delete(session);
        })
        .catch((cause: unknown) => {
          if (cause instanceof DeviceAuthorityRevokedError) throw cause;
          this.error = String(cause);
        });
    await assertDeviceAuthority(effect);
    if (this.platform !== "win32" && (await this.installed("agent")))
      await this.command(
        effect,
        this.nodePath,
        [this.entry("agent"), "daemon", "stop", "--state-dir", this.stateDir],
        { env: this.env, timeoutMs: 10_000 },
      )
        .then((output) => {
          // Preserve owned tracking if a CLI reports structured failure even
          // though its subprocess exited0; normal successful text stays valid.
          if (output.trim().startsWith("{") && JSON.parse(output).success === false)
            throw new Error("Device daemon stop did not confirm success");
          this.agentSessions.clear();
          this.agentTargets.clear();
        })
        .catch((cause: unknown) => {
          if (cause instanceof DeviceAuthorityRevokedError) throw cause;
          this.error = String(cause);
        });
    await assertDeviceAuthority(effect);
    const child = this.child;
    this.origin = undefined;
    this.touchInventory = undefined;
    this.lastCapture = undefined;
    await this.androidTouch.stop().catch((cause: unknown) => {
      this.error = String(cause);
    });
    await this.streams.stopAll();
    await this.sources.stopAll();
    if (child) await stopDeviceChild(child);
    this.child = undefined;
  }
  stop(effect?: DeviceEffectContext): Promise<DeviceHostStatus> {
    return this.runExclusive(async () => {
      await this.shutdown(effect);
      return this.status(effect);
    }, effect);
  }
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.closing = true;
    this.disposal = (async () => {
      await Promise.allSettled([
        this.serial,
        ...this.deviceSerial.values(),
        ...this.capturePending.values(),
      ]);
      this.disposed = true;
      await this.shutdown();
    })();
    return this.disposal;
  }
}

type PublicSurface<T> = Pick<T, keyof T>;
/**
 * The public surface callers use. `streams` is reduced to its public members, so a routing
 * object (the SSH device source router) can stand in for a `DeviceHost` without private state.
 */
export type DeviceHostSurface = Omit<PublicSurface<DeviceHost>, "streams" | "media"> & {
  streams: PublicSurface<DeviceStreams>;
};
