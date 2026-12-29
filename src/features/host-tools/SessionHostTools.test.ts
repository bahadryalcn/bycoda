// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionHostTools } from "./SessionHostTools";
import { toolPreferences } from "./model/toolPreferences";
import { trackObjectUrls } from "../../shared/lib/imageBlob.test-support";
import { supplySshDeviceSources } from "../settings/model/sshDeviceSources";
import {
  deviceTouchAvailable,
  deviceViewerAvailable,
  hostFeatureRequest,
  hostToolRequest,
  listHostToolMachines,
} from "../connections/model/hostFeatureClient";
vi.mock("../connections/model/hostFeatureClient", () => ({
  deviceTouchAvailable: vi.fn().mockResolvedValue(false),
  deviceViewerAvailable: vi.fn().mockResolvedValue(false),
  deviceFrameInputAvailable: vi.fn().mockResolvedValue(false),
  hostFeatureRequest: vi.fn(),
  hostToolRequest: vi.fn(),
  listHostToolMachines: vi.fn(),
  openDeviceMedia: vi.fn().mockRejectedValue(new Error("DEVICE_MEDIA_UNSUPPORTED")),
  subscribeDeviceVideo: vi.fn().mockRejectedValue(new Error("DEVICE_STREAM_UNSUPPORTED")),
}));
vi.mock("../../shared/lib/imageBlob", async () => {
  const { readableImageBlob } = await import("../../shared/lib/imageBlob.test-support");
  return readableImageBlob;
});
vi.mock("../settings/model/sshDeviceSources", () => ({
  installSshDeviceSourceHandoff: vi.fn(),
  supplySshDeviceSources: vi.fn().mockResolvedValue(undefined),
}));
let root: Root;
let container: HTMLDivElement;

/** Let the actual optional module load before inspecting its UI or host requests. */
async function toolAct(run: () => unknown) {
  await act(async () => {
    await run();
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

const toolTabs = () => [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
/** The visible tool navigation: the selected tab names the active tool. */
const toolChooser = () =>
  container.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')!;
async function chooseTool(name: string) {
  const tab = toolTabs().find((tab) => tab.getAttribute("aria-label") === name)!;
  expect(tab).toBeDefined();
  await toolAct(() => tab.click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  trackObjectUrls();
  vi.mocked(supplySshDeviceSources).mockReset().mockResolvedValue(undefined);
  vi.mocked(listHostToolMachines)
    .mockReset()
    .mockResolvedValue([
      {
        id: "local",
        name: "Windows",
        environmentId: "local-env",
        endpoint: "http://127.0.0.1:37766",
        localHost: true,
      },
      { id: "mac", name: "MacBook", environmentId: "macbook", endpoint: "ssh://mac" },
      { id: "linux", name: "Linux server", environmentId: "linux-env", endpoint: "ssh://linux" },
    ]);
  vi.mocked(hostToolRequest)
    .mockReset()
    .mockImplementation(async (_cwd, _capability, method) =>
      method === "resources.read"
        ? { samples: [] }
        : method === "runtimeLogs.read"
          ? { streamId: "test-stream", entries: [], sources: [], cursor: 0, dropped: 0 }
          : method === "devices.status"
            ? {
                running: false,
                installed: true,
                agentInstalled: true,
                platform: "win32",
                platforms: [],
              }
            : { open: false, url: null, controlling: false },
    );
  vi.mocked(hostFeatureRequest)
    .mockReset()
    .mockImplementation(async (_cwd, _capability, method) =>
      method === "devServers.list"
        ? { status: "ok", servers: [], scannedAt: Date.now() }
        : method === "runtimeLogs.monitors.list"
          ? []
          : method === "devices.status"
            ? {
                running: false,
                installed: false,
                agentInstalled: false,
                platform: "win32",
                platforms: [],
              }
            : { open: false, url: null, controlling: false },
    );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
it("keeps machine exceptions behind Details and retries discovery in place", async () => {
  const reason = "Cannot read properties of undefined (reading 'machines')";
  vi.mocked(listHostToolMachines).mockRejectedValueOnce(new Error(reason));
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, { cwd: "/tools", sessionId: "session", title: "Tools" }),
    ),
  );
  expect(container.textContent).toContain("Could not load computers.");
  expect(container.textContent).not.toContain(reason);
  const details = container.querySelector<HTMLButtonElement>(
    'button[aria-label^="Details: Could not load computers."]',
  )!;
  await toolAct(() => details.click());
  expect(document.body.textContent).toContain(reason);
  await toolAct(() => details.click());
  await toolAct(() =>
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Retry")!
      .click(),
  );
  expect(listHostToolMachines).toHaveBeenCalledTimes(2);
  expect(container.textContent).not.toContain("Could not load computers.");
});

it("keeps common chrome compact and selects another tool without starting resource sampling", async () => {
  await toolAct(async () =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "/compact-tools",
        sessionId: "session",
        title: "Tools",
      }),
    ),
  );
  expect(container.querySelector(".host-tools-heading")).toBeNull();
  expect(container.querySelectorAll(".host-tools-topbar")).toHaveLength(1);
  expect(container.querySelector(".host-tools-topbar-device")).toBeNull();
  await chooseTool("Resource usage");
  expect(container.querySelector("[data-active-tool]")?.getAttribute("data-active-tool")).toBe(
    "resources",
  );
  expect(container.querySelectorAll(".host-tools-topbar")).toHaveLength(1);
  expect(toolChooser().textContent).toContain("Resource usage");
  expect(container.textContent).toContain("Take a sample to start the charts.");
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.some((call) => call[2] === "resources.read"),
  ).toBe(false);
});

it("discovers servers only while the development servers panel is visible", async () => {
  await toolAct(async () =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "remote://machine/repo",
        sessionId: "session",
        title: "Remote project",
      }),
    ),
  );
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.some((call) => call[2] === "devServers.list"),
  ).toBe(false);
  await chooseTool("Development servers");
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "remote://machine/repo",
    "dev.servers",
    "devServers.list",
    { refresh: false },
  );
  expect(container.textContent).toContain("No servers found");
});

it("shares one named chooser and header row across all five panels", async () => {
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "/five-tools",
        sessionId: "five-tools-session",
        title: "One work surface",
      }),
    ),
  );
  for (const name of [
    "Devices",
    "bycoda browser",
    "Development servers",
    "Logs",
    "Resource usage",
  ]) {
    await chooseTool(name);
    const header = container.querySelector(".host-tools-topbar")!;
    expect(container.querySelectorAll(".host-tools-topbar")).toHaveLength(1);
    // Wide panes show the tablist, narrow panes one named selector; a container
    // query displays exactly one of them, so both are present in the DOM here.
    expect(
      header.querySelectorAll('[role="tablist"][aria-label="Conversation tool selection"]'),
    ).toHaveLength(1);
    expect(header.querySelectorAll(".host-tools-compact-selector")).toHaveLength(1);
    expect(header.querySelector(".host-tools-compact-trigger")?.textContent).toContain(name);
    expect(container.querySelectorAll(".host-tools-heading")).toHaveLength(0);
    expect(toolTabs()).toHaveLength(5);
    expect(toolChooser().textContent).toContain(name);
    expect(container.querySelectorAll('[role="tabpanel"]')).toHaveLength(1);
    const panel = container.querySelector('[role="tabpanel"]')!;
    expect(
      document.getElementById(panel.getAttribute("aria-labelledby")!)!.getAttribute("aria-label"),
    ).toBe(name);
  }
});
afterEach(async () => {
  await toolAct(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
it("retains visited tools and moves between visible tool tabs with the keyboard", async () => {
  await toolAct(async () =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "/repo",
        sessionId: "session-1",
        title: "Current conversation",
      }),
    ),
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith("/repo", "device.host", "devices.status", {});
  expect(container.textContent).not.toContain("Saved visuals");
  expect(container.textContent).not.toContain("PR tracking");
  expect(toolTabs()).toHaveLength(5);
  expect(toolChooser().getAttribute("aria-label")).toBe("Devices");
  await toolAct(() => {
    toolChooser().focus();
    toolChooser().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }));
  });
  expect(toolChooser().getAttribute("aria-label")).toBe("bycoda browser");
  expect(document.activeElement).toBe(toolChooser());
  expect(container.querySelectorAll('[role="tabpanel"]')).toHaveLength(1);
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/repo",
    "browser.sessionScopes.v1",
    "browser.status",
    {
      sessionId: "session-1",
      leaseId: undefined,
    },
  );
  await toolAct(() =>
    toolChooser().dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "End" })),
  );
  expect(toolChooser().getAttribute("aria-label")).toBe("Resource usage");
  expect(document.activeElement).toBe(toolChooser());
  expect(
    vi.mocked(hostFeatureRequest).mock.calls.some((call) => call[2] === "resources.read"),
  ).toBe(false);
});

it("starts device discovery before the touch capability probe finishes", async () => {
  vi.mocked(deviceTouchAvailable).mockImplementationOnce(() => new Promise(() => {}));
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) =>
    method === "devices.status"
      ? {
          running: true,
          installed: true,
          platform: "win32",
          platforms: [{ platform: "android", available: true }],
        }
      : { devices: [], errors: [] },
  );
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "/repo",
        title: "Devices",
        sessionId: "s",
        initialTab: "devices",
      }),
    ),
  );
  expect(deviceTouchAvailable).toHaveBeenCalled();
  expect(hostFeatureRequest).toHaveBeenCalledWith("/repo", "device.host", "devices.list", {});
});

it("keeps every tool on the remote project and uses the host conversation identity", async () => {
  const cwd = "remote://macbook/Users/owner/project";
  const sessionId = "host-session";
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) => {
    if (method === "resources.read") return { samples: [] };
    if (method === "devices.status")
      return {
        running: false,
        installed: true,
        agentInstalled: false,
        platform: "darwin",
        platforms: [],
      };
    return { open: false, url: null, controlling: false };
  });
  await toolAct(async () =>
    root.render(
      createElement(SessionHostTools, {
        cwd,
        sessionId,
        title: "iOS work",
        composerSessionId: "shell-session",
      }),
    ),
  );
  await chooseTool("Devices");
  await chooseTool("bycoda browser");
  await chooseTool("Resource usage");
  await toolAct(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.getAttribute("aria-label") === "Sample now")!
      .click(),
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith(cwd, "device.host", "devices.status", {});
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    cwd,
    "browser.sessionScopes.v1",
    "browser.status",
    {
      sessionId,
      leaseId: undefined,
    },
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith(cwd, "resources.diagnostics", "resources.read");
  expect(vi.mocked(hostFeatureRequest).mock.calls.every((call) => call[0] === cwd)).toBe(true);
});

it("hands off automatic device control when switching conversations in the same project", async () => {
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method, params) =>
    method === "devices.list"
      ? {
          devices: [{ id: "sim", name: "iPhone", platform: "ios", booted: true, physical: false }],
          errors: [],
        }
      : method === "devices.control.status"
        ? { deviceId: "sim", busy: false }
        : method === "devices.control.claim"
          ? {
              deviceId: "sim",
              leaseId: `lease-${String(params?.requestId)}`,
              expiresAt: Number.MAX_SAFE_INTEGER,
            }
          : method === "devices.control.release"
            ? { released: true }
            : {
                running: true,
                installed: true,
                agentInstalled: true,
                controlProtocol: 1,
                platform: "darwin",
                platforms: [],
                devices: [],
                errors: [],
              },
  );
  const render = (sessionId: string) =>
    toolAct(async () =>
      root.render(
        createElement(SessionHostTools, {
          cwd: "remote://mac/repo",
          sessionId,
          title: sessionId,
        }),
      ),
    );
  await render("first");
  await chooseTool("Devices");
  const claims = () =>
    vi.mocked(hostFeatureRequest).mock.calls.filter((call) => call[2] === "devices.control.claim");
  expect(claims()).toHaveLength(1);
  const firstRequest = claims()[0][3]?.requestId;
  await render("second");
  await chooseTool("Devices");
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "remote://mac/repo",
    "device.host",
    "devices.control.release",
    { deviceId: "sim", leaseId: `lease-${String(firstRequest)}` },
  );
  expect(claims()).toHaveLength(2);
  expect(claims()[1][3]?.requestId).not.toBe(firstRequest);
  expect(container.querySelector('[aria-label="Allow device control"]')).toBeNull();
});

const clickToolTab = chooseTool;
const machineTrigger = () =>
  container.querySelector<HTMLButtonElement>('.host-tools-machine button[aria-haspopup="dialog"]')!;
const openMachineOptions = async () => {
  if (machineTrigger().getAttribute("aria-expanded") !== "true") {
    await toolAct(() => machineTrigger().click());
  }
};
const chooseMachine = async (value: string) => {
  await openMachineOptions();
  const labels: Record<string, string> = {
    local: "This computer",
    "machine:linux": "Linux server",
    "machine:mac": "MacBook",
  };
  const label = labels[value];
  await toolAct(() =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((option) =>
        value === "project"
          ? option.textContent?.includes("Project computer")
          : option.textContent === label,
      )!
      .click(),
  );
};

it.each(["project", "local", "machine:local"])(
  "shows one local machine with the %s target selected",
  async (initialMachine) => {
    const onViewChange = vi.fn();
    await toolAct(() =>
      root.render(
        createElement(SessionHostTools, {
          cwd: "/local/project",
          sessionId: "session",
          title: "Local project",
          initialTab: "browser",
          initialMachine,
          onViewChange,
        }),
      ),
    );
    await openMachineOptions();
    const options = [
      ...document.querySelectorAll('[role="listbox"][aria-label="Tool computer"] [role="option"]'),
    ];
    const localOptions = options.filter((option) => option.textContent?.includes("This computer"));
    expect(localOptions).toHaveLength(1);
    expect(localOptions[0]?.getAttribute("aria-selected")).toBe("true");
    expect(options.find((option) => option.textContent === "MacBook")).toBeDefined();
    expect(onViewChange).toHaveBeenLastCalledWith({ tab: "browser", machine: initialMachine });
  },
);

it("shows one selected computer when a remote project resolves to this desktop's environment", async () => {
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "remote://local-env/project",
        sessionId: "session",
        title: "Local environment",
        initialTab: "devices",
        initialMachine: "local",
      }),
    ),
  );
  await openMachineOptions();
  const options = [
    ...document.querySelectorAll('[role="listbox"][aria-label="Tool computer"] [role="option"]'),
  ];
  expect(options).toHaveLength(3);
  expect(
    options
      .filter((option) => option.getAttribute("aria-selected") === "true")
      .map((option) => option.textContent),
  ).toEqual(["This computer"]);
});

it("switches Devices from a local project to the paired Mac from Setup and access", async () => {
  const cwd = "/local/project";
  vi.mocked(hostToolRequest).mockResolvedValue({
    running: false,
    installed: true,
    agentInstalled: false,
    platform: "darwin",
    platforms: [{ platform: "ios", available: true }],
  });
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, { cwd, sessionId: "session", title: "Local project" }),
    ),
  );
  await clickToolTab("Devices");
  const openSetup = () =>
    toolAct(() =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Setup and access")!
        .click(),
    );
  const setup = () => document.querySelector('[role="dialog"][aria-label="Setup and access"]')!;
  await openSetup();
  await toolAct(() =>
    setup()
      .querySelector<HTMLButtonElement>(
        'button[aria-haspopup="dialog"][aria-label*="Tool computer"]',
      )!
      .click(),
  );
  await toolAct(() =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((option) => option.textContent === "MacBook")!
      .click(),
  );
  expect(hostToolRequest).toHaveBeenCalledExactlyOnceWith(
    cwd,
    "device.host",
    "devices.status",
    {},
    { kind: "machine", machineId: "mac" },
  );
  await openSetup();
  expect(setup().textContent).toContain("MacBook");
  expect(setup().textContent).toContain("SDK detected");
  expect(hostToolRequest).toHaveBeenCalledTimes(1);
});

it("keeps a restored explicit project machine selected on the single owner row", async () => {
  const cwd = "remote://macbook/repo";
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, {
        cwd,
        sessionId: "session",
        title: "Remote project",
        initialTab: "devices",
        initialMachine: "machine:mac",
      }),
    ),
  );
  await openMachineOptions();
  const ownerOptions = [
    ...document.querySelectorAll('[role="listbox"][aria-label="Tool computer"] [role="option"]'),
  ].filter((option) => option.textContent?.includes("MacBook"));
  expect(ownerOptions).toHaveLength(1);
  expect(ownerOptions[0]?.textContent).toContain("Project computer");
  expect(ownerOptions[0]?.getAttribute("aria-selected")).toBe("true");
  expect(hostToolRequest).toHaveBeenCalledWith(
    cwd,
    "device.host",
    "devices.status",
    {},
    {
      kind: "machine",
      machineId: "mac",
    },
  );
  await chooseMachine("local");
  await chooseMachine("project");
  expect(hostFeatureRequest).toHaveBeenCalledWith(cwd, "device.host", "devices.status", {});
});

it("offers local and saved machines only for host tools while keeping conversation tools on their owner", async () => {
  const cwd = "remote://macbook/Users/owner/project";
  await toolAct(async () =>
    root.render(createElement(SessionHostTools, { cwd, sessionId: "session", title: "iOS task" })),
  );
  expect(listHostToolMachines).toHaveBeenCalledOnce();
  await clickToolTab("Devices");
  await openMachineOptions();
  const ownerOptions = [
    ...document.querySelectorAll('[role="listbox"][aria-label="Tool computer"] [role="option"]'),
  ].filter((option) => option.textContent?.includes("MacBook"));
  expect(ownerOptions).toHaveLength(1);
  expect(ownerOptions[0]?.textContent).toContain("Project computer");
  expect(ownerOptions[0]?.getAttribute("aria-selected")).toBe("true");
  expect(
    document.querySelector('[role="listbox"][aria-label="Tool computer"]')?.textContent,
  ).toContain("This computer");
  expect(
    document.querySelector('[role="listbox"][aria-label="Tool computer"]')?.textContent,
  ).toContain("Linux server");
  await chooseMachine("local");
  expect(hostToolRequest).toHaveBeenCalledWith(
    cwd,
    "device.host",
    "devices.status",
    {},
    { kind: "local" },
  );
  expect(machineTrigger().getAttribute("aria-label")).toContain("This computer");
  // The selected host reports an installed runtime without a detected SDK, so there is nothing to start.
  expect(container.textContent).toContain("Android tools are missing");
  const actions = [...container.querySelectorAll("button")].map((button) => button.textContent);
  expect(actions).toEqual(expect.arrayContaining(["Get Android tools", "Check again"]));
  expect(actions).not.toContain("Connect devices");
  expect(hostToolRequest).not.toHaveBeenCalledWith(
    cwd,
    "device.host",
    "devices.start",
    {},
    { kind: "local" },
  );
  await toolAct(() =>
    [...container.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Setup and access")!
      .click(),
  );
  expect(document.querySelector(".device-panel-setup-host")?.textContent).toContain(
    "This computer",
  );
  expect(document.querySelector(".device-panel-setup-summary")?.textContent).toContain(
    "Device service stopped",
  );
  await clickToolTab("Resource usage");
  await toolAct(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.getAttribute("aria-label") === "Sample now")!
      .click(),
  );
  expect(hostToolRequest).toHaveBeenCalledWith(
    cwd,
    "resources.diagnostics",
    "resources.read",
    {},
    { kind: "local" },
  );
  await chooseMachine("machine:linux");
  await clickToolTab("bycoda browser");
  // The browser panel loads on first open and asks for status from its effect; a slow runner
  // reaches this line before that request.
  await vi.waitFor(
    () =>
      expect(hostToolRequest).toHaveBeenCalledWith(
        cwd,
        "browser.ownerPresentationScopes.v1",
        "browser.status",
        { leaseId: undefined, sessionId: "session", ownerPresentationScope: expect.any(String) },
        { kind: "machine", machineId: "linux" },
      ),
    { timeout: 10_000, interval: 25 },
  );
  expect(
    document.querySelector('[role="dialog"][aria-label="Browser controls and setup"]'),
  ).toBeNull();
  const annotate = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Select element and add to composer"]',
  )!;
  expect(annotate.getAttribute("aria-disabled")).toBe("true");
  await toolAct(() => annotate.click());
  expect(
    vi
      .mocked(hostToolRequest)
      .mock.calls.some(([, , method]) => method === "browser.annotate.start"),
  ).toBe(false);
  await clickToolTab("Development servers");
  expect(container.querySelector(".host-tools-machine")).toBeNull();
});

it("clears machine selection on a conversation switch and retains a removed explicit machine without fallback", async () => {
  const render = (sessionId: string) =>
    toolAct(async () =>
      root.render(
        createElement(SessionHostTools, {
          cwd: "remote://macbook/repo",
          sessionId,
          title: sessionId,
        }),
      ),
    );
  await render("first");
  await clickToolTab("Devices");
  await chooseMachine("machine:linux");
  vi.mocked(listHostToolMachines).mockResolvedValue([]);
  await openMachineOptions();
  await toolAct(async () =>
    [...document.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Refresh computers")!
      .click(),
  );
  expect(machineTrigger().getAttribute("aria-label")).toContain(
    "Selected computer unavailable, linux",
  );
  expect(container.textContent).toContain("Selected computer unavailable");
  await render("second");
  await clickToolTab("Devices");
  expect(machineTrigger().getAttribute("aria-label")).toContain("macbook");
  expect(hostFeatureRequest).toHaveBeenLastCalledWith(
    "remote://macbook/repo",
    "device.host",
    "devices.status",
    {},
  );
});

it("clears the device screen and control and discovers devices on another machine", async () => {
  vi.mocked(deviceViewerAvailable).mockResolvedValueOnce(true);
  const response = async (
    _cwd: string,
    _capability: string,
    method: string,
    _params?: unknown,
    target?: { kind: string },
  ) => {
    if (method === "devices.list")
      return {
        devices: [
          {
            id: "sim",
            name: "iPhone",
            platform: "ios",
            version: "27",
            booted: true,
            physical: false,
          },
        ],
        errors: [],
      };
    if (method === "devices.capture")
      return {
        mime: "image/png",
        base64: target?.kind === "local" ? "new-host-frame" : "old-host-frame",
        capturedAt: "now",
      };
    if (method === "devices.control.status") return { deviceId: "sim", busy: false };
    if (method === "devices.control.claim")
      return {
        deviceId: "sim",
        leaseId: target?.kind === "local" ? "local-lease" : "project-lease",
        expiresAt: Number.MAX_SAFE_INTEGER,
      };
    if (method === "devices.control.release") return { released: true };
    return {
      running: true,
      installed: true,
      agentInstalled: true,
      controlProtocol: 1,
      platform: "darwin",
      platforms: [],
    };
  };
  vi.mocked(hostFeatureRequest).mockImplementation(response);
  vi.mocked(hostToolRequest).mockImplementation(response);
  await toolAct(async () =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "remote://macbook/repo",
        sessionId: "session",
        title: "iOS work",
      }),
    ),
  );
  await clickToolTab("Devices");
  expect(
    container.querySelector('button[aria-label^="Selected device:"]')?.getAttribute("aria-label"),
  ).toContain("iPhone");
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "remote://macbook/repo",
    "device.host",
    "devices.capture",
    { deviceId: "sim", maxEdge: 1280 },
  );
  await toolAct(async () =>
    [...container.querySelectorAll("button")]
      .find((button) => button.getAttribute("aria-label") === "Capture")!
      .click(),
  );
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "remote://macbook/repo",
    "device.host",
    "devices.capture",
    { deviceId: "sim" },
  );
  expect(container.querySelector("img")).not.toBeNull();
  await chooseMachine("local");
  expect(container.querySelector("img")?.getAttribute("src")).not.toContain("old-host-frame");
  expect(
    container.querySelector('button[aria-label^="Selected device:"]')?.getAttribute("aria-label"),
  ).toContain("iPhone");
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "remote://macbook/repo",
    "device.host",
    "devices.control.release",
    { deviceId: "sim", leaseId: "project-lease" },
  );
  expect(hostToolRequest).toHaveBeenCalledWith(
    "remote://macbook/repo",
    "device.host",
    "devices.control.claim",
    expect.objectContaining({ deviceId: "sim" }),
    { kind: "local" },
  );
  expect(hostToolRequest).toHaveBeenCalledWith(
    "remote://macbook/repo",
    "device.host",
    "devices.status",
    {},
    { kind: "local" },
  );
});

it("moves an explicit Browser request to the project Host and navigates it once", async () => {
  const cwd = "remote://macbook/Users/owner/project";
  const props = {
    cwd,
    sessionId: "host-session",
    title: "Remote",
    initialTab: "devices" as const,
    initialMachine: "machine:linux",
  };
  vi.mocked(hostFeatureRequest).mockImplementation(async (_cwd, _capability, method) =>
    method === "devServers.list"
      ? { status: "ok", servers: [], scannedAt: Date.now() }
      : {
          open: method !== "browser.status",
          url: "http://localhost:3000/a?b=1#c",
          controlling: method !== "browser.status",
          leaseId: method !== "browser.status" ? "lease" : undefined,
          leaseExpiresAt: Date.now() + 30_000,
        },
  );
  await toolAct(async () => root.render(createElement(SessionHostTools, props)));
  const viewRequest = {
    id: "session-host-tools-navigation",
    tab: "browser" as const,
    machine: "project",
    url: "http://localhost:3000/a?b=1#c",
  };
  await toolAct(async () =>
    root.render(createElement(SessionHostTools, { ...props, viewRequest })),
  );
  await toolAct(async () =>
    root.render(createElement(SessionHostTools, { ...props, viewRequest: { ...viewRequest } })),
  );
  const opens = vi
    .mocked(hostFeatureRequest)
    .mock.calls.filter((call) => call[2] === "browser.open");
  expect(opens).toEqual([
    [
      cwd,
      "browser.sessionScopes.v1",
      "browser.open",
      expect.objectContaining({ url: viewRequest.url }),
    ],
  ]);
  expect(
    vi.mocked(hostToolRequest).mock.calls.some((call) => String(call[2]).startsWith("browser.")),
  ).toBe(false);
});

it("follows Settings: Use devices removes the Devices tab and removed sources leave its picker", async () => {
  localStorage.clear();
  toolPreferences.devicesEnabled.save(false);
  toolPreferences.deviceHiddenMachines.save(["mac"]);
  try {
    await toolAct(async () =>
      root.render(
        createElement(SessionHostTools, { cwd: "/devices-off", sessionId: "s", title: "Off" }),
      ),
    );
    expect(toolTabs().map((tab) => tab.getAttribute("aria-label"))).not.toContain("Devices");
    expect(toolChooser().textContent).toContain("bycoda browser");
    expect(
      [...vi.mocked(hostFeatureRequest).mock.calls, ...vi.mocked(hostToolRequest).mock.calls].some(
        (call) => String(call[2]).startsWith("devices."),
      ),
    ).toBe(false);

    await toolAct(() => toolPreferences.devicesEnabled.save(true));
    await clickToolTab("Devices");
    await openMachineOptions();
    const options = document.querySelector('[role="listbox"][aria-label="Tool computer"]');
    expect(options?.textContent).toContain("Linux server");
    expect(options?.textContent).not.toContain("MacBook");
  } finally {
    localStorage.clear();
  }
});

const sshSource = {
  id: "ssh:0123456789abcdef",
  serverId: "server-1",
  name: "Build Mac",
  state: "connected" as const,
  platforms: { ios: true, android: false },
};
const machineOptionTexts = () =>
  [
    ...document.querySelectorAll('[role="listbox"][aria-label="Tool computer"] [role="option"]'),
  ].map((option) => option.textContent);

it("offers saved SSH device sources in the Devices machine selector with their badge", async () => {
  vi.mocked(supplySshDeviceSources).mockResolvedValue({
    sources: [sshSource],
    problems: {},
    servers: [],
  });
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "/local/project",
        sessionId: "session",
        title: "Local project",
        initialTab: "devices",
      }),
    ),
  );
  await openMachineOptions();
  expect(machineOptionTexts().some((text) => text?.includes("Build Mac"))).toBe(true);
  expect(machineOptionTexts().find((text) => text?.includes("Build Mac"))).toContain("SSH devices");
});

it("routes the selected SSH source's device calls to this computer's Host with its source ID", async () => {
  vi.mocked(supplySshDeviceSources).mockResolvedValue({
    sources: [sshSource],
    problems: {},
    servers: [],
  });
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "/local/project",
        sessionId: "session",
        title: "Local project",
        initialTab: "devices",
        initialMachine: `deviceSource:${sshSource.id}`,
      }),
    ),
  );
  expect(hostToolRequest).toHaveBeenCalledWith(
    "/local/project",
    "device.host",
    "devices.status",
    {},
    {
      kind: "deviceSource",
      sourceId: sshSource.id,
    },
  );
});

it("offers no SSH device sources on a Host without the capability", async () => {
  vi.mocked(supplySshDeviceSources).mockResolvedValue(undefined);
  await toolAct(() =>
    root.render(
      createElement(SessionHostTools, {
        cwd: "/local/project",
        sessionId: "session",
        title: "Local project",
        initialTab: "devices",
      }),
    ),
  );
  await openMachineOptions();
  expect(machineOptionTexts().some((text) => text?.includes("SSH devices"))).toBe(false);
});
