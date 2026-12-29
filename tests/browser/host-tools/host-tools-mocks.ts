import type {
  DeviceFrame,
  DeviceHostStatus,
  DeviceSummary,
} from "../../../src/features/devices/types";
import type { DevServer } from "../../../src/features/host-tools/devServerTypes";
import type { HostToolTarget } from "../../../src/features/connections/model/hostToolTarget";
import type { RemoteMachine } from "../../../src/features/connections/model/protocol";

let devServers: DevServer[] = [
  {
    id: "fixture-dev-server",
    name: "Demo dev server",
    managed: true,
    state: "running",
    process: {
      pid: 90001,
      startedAt: "fixture-birth",
      name: "node",
      command: "pnpm dev",
      cwd: "G:/demo/example",
    },
    endpoints: [
      { address: "127.0.0.1", port: 5173, url: "http://127.0.0.1:5173" },
      { address: "::1", port: 5173, url: "http://[::1]:5173" },
    ],
    command: "pnpm dev",
    cwd: "G:/demo/example",
    projectName: "Demo project",
    association: "managed",
    logsAvailable: true,
  },
  {
    id: "fixture-external",
    name: "External server",
    managed: false,
    state: "running",
    process: { pid: 90003, startedAt: "external-birth", name: "node" },
    endpoints: [{ address: "127.0.0.1", port: 8080, url: "http://127.0.0.1:8080" }],
    association: "uncertain",
    logsAvailable: false,
  },
];

if (new URLSearchParams(location.search).get("servers") === "many") {
  devServers.push(
    ...Array.from({ length: 24 }, (_, index): DevServer => ({
      id: `fixture-server-${index}`,
      name: `Preview server ${index + 1}`,
      managed: true,
      state: "running",
      process: { pid: 91000 + index, startedAt: `fixture-${index}`, name: "node" },
      endpoints: [
        { address: "127.0.0.1", port: 6000 + index, url: `http://127.0.0.1:${6000 + index}` },
      ],
      association: "managed",
      logsAvailable: true,
    })),
  );
}

export const fixtureControl = {
  scanFailure: false,
  scanDelayMs: 0,
  deviceCaptureFailure: false,
  deviceInputRefused: false,
  /** `?phone=waiting`: a connected phone nobody has approved yet; `approved` makes it usable. */
  phone: new URLSearchParams(location.search).get("phone"),
  deviceListFailures: Number(new URLSearchParams(location.search).get("deviceListFailures")),
  deviceControlBusy: new URLSearchParams(location.search).get("deviceState") === "busy",
  deviceAgent: new URLSearchParams(location.search).get("deviceState") === "agent",
  deviceLeaseMs:
    new URLSearchParams(location.search).get("deviceState") === "expires" ? 1500 : 60_000,
  deviceRenewDelayMs:
    new URLSearchParams(location.search).get("deviceState") === "expires" ? 2500 : 0,
  updateServer: () => {
    devServers = devServers.map((server) =>
      server.id === "fixture-server-23" ? { ...server, name: "Updated preview server" } : server,
    );
  },
};
Object.assign(window, { hostToolFixture: fixtureControl });

export const calls: {
  cwd: string;
  method: string;
  params: Record<string, unknown>;
  target?: HostToolTarget;
}[] = [];
let browser = {
  documentId: "fixture-document",
  navigationId: "fixture-navigation",
  viewport: { width: 1280, height: 720 },
  open: false,
  url: null as string | null,
  controlling: false,
  leaseId: undefined as string | undefined,
  leaseExpiresAt: undefined as number | undefined,
  runtime: { installed: true, running: false },
};
let deviceStatus: DeviceHostStatus = {
  running: fixtureControl.deviceListFailures > 0,
  installed: true,
  agentInstalled: true,
  controlProtocol: 1,
  platform: "win32",
  platforms: [
    { platform: "android", available: true },
    { platform: "ios", available: false, reason: "Xcode requires macOS" },
  ],
};
let device: DeviceSummary = {
  id: "demo-emulator",
  name: "Demo Android emulator",
  platform: "android",
  version: "16",
  booted: new URLSearchParams(location.search).has("devicesReady"),
  physical: false,
};
// Duo fixture exercises control presentation; it does not emulate native hinge behavior.
if (new URLSearchParams(location.search).has("duo")) {
  device = { ...device, name: "iPhone Duo", platform: "ios", version: "27.1", supportsFold: true };
  deviceStatus = {
    ...deviceStatus,
    platform: "darwin",
    platforms: [{ platform: "ios", available: true }],
  };
}
if (new URLSearchParams(location.search).get("deviceName") === "long") {
  device.name =
    "Development emulator with a very long accessible device name 日本語 العربية Türkçe 0123456789";
}
let deviceLease: { deviceId: string; leaseId: string; expiresAt: number } | undefined;
if (new URLSearchParams(location.search).has("noDeviceTools"))
  deviceStatus = {
    ...deviceStatus,
    installed: false,
    platforms: [
      {
        platform: "ios",
        available: false,
        reason: "iOS Simulator requires a Mac with Xcode and a simulator runtime.",
      },
      {
        platform: "android",
        available: false,
        reason: "Android tools were not found on this computer.",
      },
    ],
  };
const toolMachines: RemoteMachine[] = [
  {
    id: "fixture-local",
    name: "This computer (local sync)",
    localHost: true,
    endpoint: "http://127.0.0.1:3776",
    environmentId: "fixture-local-env",
  },
  {
    id: "fixture-mac",
    name: "Fixture MacBook",
    endpoint: "http://127.0.0.1:3777",
    environmentId: "fixture-mac-env",
  },
];
if (new URLSearchParams(location.search).has("agentWatching")) {
  deviceStatus.running = true;
  browser.open = true;
  browser.url = "https://example.test/agent";
}
const machineBrowsers = new Map([
  ["fixture-local", browser],
  ["fixture-mac", { ...browser }],
]);
const machineDevices = new Map([
  ["fixture-local", { status: deviceStatus, device }],
  [
    "fixture-mac",
    {
      status: {
        ...deviceStatus,
        platform: "darwin",
        platforms: [
          { platform: "ios" as const, available: true },
          { platform: "android" as const, available: false },
        ],
      },
      device: {
        ...device,
        id: "demo-simulator",
        name: "Demo iOS simulator",
        platform: "ios" as const,
      },
    },
  ],
]);
/** `?native=agent`: an agent holds the page the desktop shows natively, until taken over. */
let agentHolds = new URLSearchParams(location.search).get("native") === "agent";

export async function listHostToolMachines() {
  return toolMachines;
}

export async function hostToolSupports(
  _cwd: string,
  _target: HostToolTarget,
  _capability: string,
): Promise<boolean> {
  return false;
}

export async function deviceViewerAvailable() {
  return new URLSearchParams(location.search).has("liveDeviceViewer");
}

export async function deviceTouchAvailable() {
  return new URLSearchParams(location.search).has("liveDeviceTouch");
}

export async function deviceFrameInputAvailable() {
  return new URLSearchParams(location.search).has("liveDeviceFrameInput");
}

export async function subscribeDeviceVideo() {
  throw new Error("DEVICE_STREAM_UNSUPPORTED: Fixture devices have no live stream.");
}

export async function featureHost(cwd: string, capability: string) {
  if (!cwd.startsWith("remote://fixture-mac-env/") || capability !== "browser.shared")
    throw new Error("Unexpected fixture Host or capability");
  return { machine: toolMachines[1], projectId: "fixture-project" };
}

export async function hostToolRequest<T>(
  cwd: string,
  capability: string,
  method: string,
  params: Record<string, unknown> = {},
  target: HostToolTarget = { kind: "project" },
): Promise<T> {
  return hostFeatureRequest<T>(cwd, capability, method, params, target);
}
let monitors: { id: string; url: string; sourceId: string }[] = [];

function frame(): DeviceFrame {
  const canvas = document.createElement("canvas");
  canvas.width = 360;
  canvas.height = 640;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#f3f6fb";
  ctx.fillRect(0, 0, 360, 640);
  ctx.fillStyle = "#20314a";
  ctx.fillRect(0, 0, 360, 60);
  ctx.fillStyle = "#fff";
  ctx.font = "18px sans-serif";
  ctx.fillText("Demo workspace", 24, 38);
  ctx.fillStyle = "#20314a";
  ctx.font = "24px sans-serif";
  ctx.fillText("Device preview", 24, 115);
  ctx.font = "16px sans-serif";
  ctx.fillText("Fixture data", 24, 150);
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = "#dce4ef";
    ctx.fillRect(24, 190 + i * 100, 312, 76);
  }
  return {
    mime: "image/png",
    base64: canvas.toDataURL("image/png").split(",")[1],
    capturedAt: new Date().toISOString(),
  };
}
function browserFrame(state = browser, title = "Example website") {
  const { width, height } = state.viewport;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#f4f7fb"/><rect width="100%" height="72" fill="#20314a"/><text x="44" y="46" fill="white" font-size="26" font-family="sans-serif">${title}</text><text x="44" y="155" fill="#20314a" font-size="38" font-family="sans-serif">Shared browser preview</text><rect x="44" y="200" width="560" height="190" rx="12" fill="#dce4ef"/><rect x="628" y="200" width="560" height="190" rx="12" fill="#dce4ef"/></svg>`;
  return { ...state, mimeType: "image/svg+xml", data: btoa(svg), width, height };
}
export async function hostFeatureRequest<T>(
  cwd: string,
  _capability: string,
  method: string,
  params: Record<string, unknown> = {},
  target: HostToolTarget = { kind: "project" },
): Promise<T> {
  const machineId =
    target.kind === "machine"
      ? target.machineId
      : target.kind === "project" && cwd.startsWith("remote://fixture-mac-env/")
        ? "fixture-mac"
        : "fixture-local";
  calls.push({ cwd, method, params, ...(target.kind === "project" ? {} : { target }) });
  await new Promise((resolve) => setTimeout(resolve, 35));
  const browserKey = `${machineId}:${String(params.sessionId ?? params.ownerPresentationScope ?? "legacy")}`;
  let browser = machineBrowsers.get(browserKey) ?? { ...machineBrowsers.get(machineId)! };
  let { status: deviceStatus, device } = machineDevices.get(machineId)!;
  let result: unknown;
  switch (method) {
    case "desktop.request": {
      // `?desktop=ready|working|stopped` opens Computer use in a configured state; default stays Off.
      const desktop = new URLSearchParams(location.search).get("desktop");
      // `&desktop-full` adds Full access on a Host whose only driver is agent-desktop.
      const full = new URLSearchParams(location.search).has("desktop-full");
      const on = desktop === "ready" || desktop === "working";
      result = {
        configuration: {
          enabled: on,
          binaryPath: on ? "C:/verified/helper.exe" : "",
          binarySha256: on ? "a".repeat(64) : "",
          allowedApps: on ? ["Notes", "File Explorer"] : [],
          allowPhysicalInput: full,
          permissionMode: full ? "full" : "ask",
          allowAllApps: false,
          driver: "agent-desktop",
          version: on ? 1 : 0,
        },
        status: {
          installed: on,
          verified: on,
          enabled: on,
          stopped: desktop === "stopped",
          active: desktop === "working",
          ...(full
            ? {
                capabilities: {
                  driver: "agent-desktop",
                  ready: on,
                  physicalInputEnabled: true,
                  byPilot: true,
                  providers: { "agent-desktop": on },
                  physicalOnlyActions: [],
                  unsupportedActions: [],
                },
              }
            : {}),
          ...(desktop === "working" ? { currentAction: { app: "Notes", action: "type" } } : {}),
          upstreamRef: "pinned",
          protocol: "2.5",
        },
      };
      break;
    }
    case "desktop.helper.request": {
      const desktop = new URLSearchParams(location.search).get("desktop");
      result =
        desktop === "ready" || desktop === "working"
          ? {
              phase: "ready",
              helper: {
                binaryPath: "C:/verified/helper.exe",
                binarySha256: "a".repeat(64),
                sourceRef: "pinned",
                protocol: "2.5",
                version: "1.0.2",
                manifestPath: "C:/verified/manifest.json",
              },
            }
          : desktop === "preparing"
            ? { phase: "preparing", stage: "building" }
            : { phase: "missing" };
      break;
    }
    case "runtimeLogs.read": {
      const label = machineId === "fixture-local" ? "Demo" : "MacBook";
      const sources = [
        { id: `${machineId}-browser`, kind: "browser", label: `${label} browser`, available: true },
        {
          id: `${machineId}-server`,
          kind: "server",
          label: `${label} dev server`,
          available: true,
        },
        {
          id: `${machineId}-external`,
          kind: "server",
          label: "External API server",
          available: false,
          reason: "Output is unavailable for a process started outside bycoda.",
        },
      ];
      const entries = [
        {
          id: `${machineId}-1`,
          cursor: 1,
          timestamp: 1791806400000,
          sourceId: sources[1].id,
          source: "server",
          level: "info",
          message: `${label} development server ready on port 5173`,
        },
        {
          id: `${machineId}-2`,
          cursor: 2,
          timestamp: 1791806400100,
          sourceId: sources[0].id,
          source: "browser",
          level: "info",
          message: "Workspace loaded",
          details: { project: "example", items: 8 },
        },
        {
          id: `${machineId}-3`,
          cursor: 3,
          timestamp: 1791806400200,
          sourceId: sources[0].id,
          source: "browser",
          level: "error",
          message: "Failed to fetch project activity",
          stack:
            "Error: Failed to fetch project activity\n    at loadActivity (src/features/activity.ts:42:7)",
          location: { file: "http://localhost:5173/src/features/activity.ts", line: 42, column: 7 },
        },
        {
          id: `${machineId}-4`,
          cursor: 4,
          timestamp: 1791806400250,
          sourceId: sources[0].id,
          source: "browser",
          level: "error",
          message: "Failed to fetch project activity",
          stack:
            "Error: Failed to fetch project activity\n    at loadActivity (src/features/activity.ts:42:7)",
          location: { file: "http://localhost:5173/src/features/activity.ts", line: 42, column: 7 },
        },
        {
          id: `${machineId}-5`,
          cursor: 5,
          timestamp: 1791806400300,
          sourceId: sources[1].id,
          source: "server",
          level: "warn",
          message: "Activity request timed out after 3000ms",
          details: { route: "/api/activity", status: 504 },
        },
      ];
      if (new URLSearchParams(location.search).has("log-levels")) {
        for (const [index, message, level] of [
          [6, "GET /dashboard 200 in 12ms", "info"],
          [7, "✓ Ready in 120ms", "info"],
          [8, "[debug] Route cache warmed", "debug"],
          [9, "POST /api 500 in 3ms", "info"],
        ] as const) {
          entries.push({
            id: `${machineId}-${index}`,
            cursor: index,
            timestamp: 1791806400000 + index * 100,
            sourceId: sources[1].id,
            source: "server",
            level,
            message,
          });
        }
      }
      result = {
        entries: entries.filter((entry) => entry.cursor > Number(params.after ?? 0)),
        sources,
        cursor: entries.at(-1)?.cursor ?? 5,
        dropped: 0,
      };
      break;
    }
    case "runtimeLogs.sources":
      result = [];
      break;
    case "runtimeLogs.monitors.start": {
      const monitor = {
        id: "fixture-monitor",
        url: String(params.url),
        sourceId: "fixture-monitor-source",
      };
      monitors = [...monitors, monitor];
      result = monitor;
      break;
    }
    case "runtimeLogs.monitors.list":
      result = monitors;
      break;
    case "runtimeLogs.monitors.stop":
      monitors = monitors.filter((monitor) => monitor.id !== params.id);
      result = { stopped: true };
      break;
    case "devServers.list":
      if (fixtureControl.scanDelayMs)
        await new Promise((resolve) => setTimeout(resolve, fixtureControl.scanDelayMs));
      if (fixtureControl.scanFailure) throw new Error("Fixture scan temporarily unavailable");
      result = { status: "ok", servers: devServers, scannedAt: Date.now() };
      break;
    case "devServers.details": {
      const server = devServers.find((value) => value.id === params.id);
      result = {
        server,
        descendants: server?.managed
          ? [{ pid: 90002, parentPid: 90001, startedAt: "child-birth", name: "node" }]
          : [],
        affectedPorts: server?.managed ? [5173, 5174] : [8080],
      };
      break;
    }
    case "devServers.logs":
      result = {
        available: params.id === "fixture-dev-server",
        output: params.id === "fixture-dev-server" ? "Development server ready\n" : "",
      };
      break;
    case "devServers.stop":
      result = { state: "running", requiresForce: true, affectedPorts: [5173, 5174] };
      break;
    case "devServers.kill":
      devServers = devServers.map((server) =>
        server.id === params.id ? { ...server, state: "stopped", endpoints: [] } : server,
      );
      result = { state: "stopped", requiresForce: false, affectedPorts: [5173, 5174] };
      break;
    case "devServers.openExternal":
      result = { url: "http://127.0.0.1:5173" };
      break;
    case "devices.status":
      if (new URLSearchParams(location.search).has("slowDeviceStatus"))
        await new Promise((resolve) => setTimeout(resolve, 2500));
      // `?deviceStatus=last-error` shows the Host's last failure in the setup sheet.
      result =
        new URLSearchParams(location.search).get("deviceStatus") === "last-error"
          ? {
              ...deviceStatus,
              lastError:
                "adb: failed to check server version: cannot connect to daemon at tcp:5037: Connection refused (os error 10061)",
            }
          : deviceStatus;
      break;
    case "devices.setup":
      deviceStatus = {
        ...deviceStatus,
        installed: true,
        agentInstalled: params.agentAccess === true,
      };
      result = deviceStatus;
      break;
    case "devices.start":
      deviceStatus = { ...deviceStatus, running: true };
      result = deviceStatus;
      break;
    case "devices.stop":
      deviceStatus = { ...deviceStatus, running: false };
      result = deviceStatus;
      break;
    case "devices.list":
      if (fixtureControl.deviceListFailures > 0) {
        fixtureControl.deviceListFailures -= 1;
        throw new Error("RPC_HOST_UNAVAILABLE: Fixture device connection closed");
      }
      if (fixtureControl.phone) {
        const approved = fixtureControl.phone === "approved";
        device = { ...device, id: "PHONE", name: "PHONE", physical: true, booted: approved };
        result = {
          devices: [device],
          errors: approved
            ? []
            : ["DEVICE_UNAUTHORIZED: PHONE: The phone is waiting for approval."],
        };
        break;
      }
      result = {
        devices: new URLSearchParams(location.search).has("devicesReady")
          ? [device, { ...device, id: "second-emulator", name: "Second Android emulator" }]
          : [device],
        errors: [],
      };
      break;
    case "devices.boot":
      device = { ...device, booted: true };
      result = device;
      break;
    case "devices.capture":
      if (fixtureControl.deviceCaptureFailure) throw new Error("Fixture capture unavailable");
      result = frame();
      break;
    case "devices.stream":
      // The fixture has no H.264 source; the panel falls back to screenshots.
      throw new Error("DEVICE_STREAM_UNSUPPORTED: Fixture devices have no live stream.");
    case "devices.control.status":
      result = {
        deviceId: params.deviceId,
        ...(fixtureControl.deviceAgent && { heldBy: { kind: "session", sessionId: "work" } }),
        busy:
          fixtureControl.deviceAgent ||
          fixtureControl.deviceControlBusy ||
          (deviceLease?.deviceId === params.deviceId && deviceLease.expiresAt > Date.now()),
      };
      break;
    case "devices.control.claim":
      if (fixtureControl.deviceAgent) {
        const holder = params.takeOverFrom as { kind: string; sessionId: string } | undefined;
        if (holder?.kind !== "session" || holder.sessionId !== "work")
          throw new Error("DEVICE_CONTROL_BUSY");
        fixtureControl.deviceAgent = false;
      }
      if (fixtureControl.deviceControlBusy)
        throw new Error("Device control held by another controller");
      deviceLease = {
        deviceId: String(params.deviceId),
        leaseId: `fixture-device-lease-${calls.length}`,
        expiresAt: Date.now() + fixtureControl.deviceLeaseMs,
      };
      result = deviceLease;
      break;
    case "devices.control.renew":
      if (fixtureControl.deviceRenewDelayMs)
        await new Promise((resolve) => setTimeout(resolve, fixtureControl.deviceRenewDelayMs));
      if (!deviceLease || deviceLease.expiresAt <= Date.now())
        throw new Error("Device control lease expired");
      deviceLease = { ...deviceLease, expiresAt: Date.now() + fixtureControl.deviceLeaseMs };
      result = deviceLease;
      break;
    case "devices.control.release":
      if (deviceLease?.leaseId === params.leaseId) deviceLease = undefined;
      result = { released: true };
      break;
    case "devices.touch":
      if (deviceLease?.leaseId !== params.leaseId || deviceLease?.deviceId !== params.deviceId)
        throw new Error("DEVICE_CONTROL_LEASE_INVALID");
      result = { accepted: true };
      break;
    case "devices.inspect":
      result = {
        deviceId: params.deviceId,
        inspectionId: "fixture-inspection",
        inspectedAt: new Date().toISOString(),
        raw: "Fixture native accessibility snapshot",
        frame: frame(),
        coordinateSpace: "pixels",
        viewport: { width: 360, height: 640 },
        nodes: [
          {
            id: "fixture-title",
            label: "Device preview",
            role: "TextView",
            bounds: { x: 24, y: 85, width: 312, height: 75 },
            enabled: true,
            clickable: false,
          },
          {
            id: "fixture-open",
            label: "Open workspace",
            role: "LinearLayout",
            bounds: { x: 24, y: 190, width: 312, height: 76 },
            enabled: true,
            clickable: true,
          },
          {
            id: "fixture-open-label",
            label: "Open workspace",
            role: "TextView",
            bounds: { x: 30, y: 205, width: 300, height: 30 },
            enabled: true,
            clickable: false,
          },
        ],
      };
      break;
    case "devices.action":
      if (
        !deviceLease ||
        deviceLease.leaseId !== params.leaseId ||
        deviceLease.expiresAt <= Date.now()
      )
        throw new Error("Device control lease expired");
      if (fixtureControl.deviceInputRefused)
        throw new Error("DEVICE_INPUT_NOT_ALLOWED: The phone refused input from this computer.");
      result = "Device action completed";
      break;
    case "browser.claim":
      if (params.takeover) {
        agentHolds = false;
        browser = { ...browser, open: true, url: browser.url ?? "https://example.test/" };
      }
      browser = {
        ...browser,
        controlling: true,
        leaseId: "fixture-lease",
        leaseExpiresAt: Date.now() + 30_000,
      };
      result = browser;
      break;
    case "browser.release":
      browser = { ...browser, controlling: false, leaseId: undefined };
      result = browser;
      break;
    case "browser.open":
      browser = { ...browser, open: true, url: String(params.url) };
      result = browser;
      break;
    case "browser.resize":
      if (!browser.controlling || params.leaseId !== browser.leaseId)
        throw new Error("Claim browser control before changing it");
      browser = {
        ...browser,
        viewport: { width: Number(params.width), height: Number(params.height) },
        documentId: `fixture-resize-${calls.length}`,
        navigationId: `fixture-resize-${calls.length}`,
      };
      result = browser;
      break;
    case "browser.close":
      browser = { ...browser, open: false, url: null, controlling: false, leaseId: undefined };
      result = browser;
      break;
    case "browser.frame":
      result = browserFrame(
        browser,
        cwd.startsWith("remote://fixture-mac-env/") && machineId === "fixture-mac"
          ? "Remote project Host fixture"
          : undefined,
      );
      break;
    case "browser.status":
      result = agentHolds
        ? {
            ...browser,
            open: true,
            url: browser.url ?? "https://example.test/",
            controlling: false,
            leaseId: undefined,
            heldBy: { kind: "session", sessionId: "fixture-agent" },
          }
        : browser;
      break;
    case "browser.input":
      result = browser;
      break;
    case "resources.read":
      result = {
        samples: [
          {
            at: Date.now(),
            host: {
              totalMemoryBytes: 16 * 1024 ** 3,
              freeMemoryBytes: 8 * 1024 ** 3,
              logicalCpus: 8,
              loadAverage: null,
            },
            process: {
              pid: 42,
              rssBytes: 140 * 1024 ** 2,
              heapUsedBytes: 48 * 1024 ** 2,
              cpuPercent:
                calls.filter((call) => call.method === "resources.read").length > 1 ? 2.4 : null,
              uptimeSeconds: 60,
            },
          },
        ],
      };
      break;
    case "tasks.list":
      result = [{ id: "demo-task", title: "Example task" }];
      break;
    default:
      throw new Error("Unexpected fixture request: " + method);
  }
  machineBrowsers.set(browserKey, browser);
  machineDevices.set(machineId, { status: deviceStatus, device });
  return result as T;
}
export async function openBrowserFrameStream(): Promise<never> {
  throw new Error("Native media is unavailable in this fixture");
}

export async function embeddedBrowserScope() {
  return { machineId: "fixture-machine", environmentId: "fixture-environment" };
}

export async function openDeviceMedia(): Promise<never> {
  throw new Error("DEVICE_MEDIA_UNSUPPORTED");
}
