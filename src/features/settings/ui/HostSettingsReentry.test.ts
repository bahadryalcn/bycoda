// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserProfileSettings } from "./BrowserProfileSettings";
import { AgentDevicesRow, DeviceSourcesGroup } from "./DeviceSourcesSettings";
import { toolPreferences } from "../../host-tools/public/toolPreferences";
import { searchSettings } from "../model/settings";

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  machines: vi.fn(),
  devices: vi.fn(),
  saveDevices: vi.fn(),
  supports: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostToolRequest: mock.request,
  hostToolSupports: mock.supports,
  SSH_DEVICE_SOURCES_CAPABILITY: "devices.sources.ssh.v1",
  listHostToolMachines: mock.machines,
}));
vi.mock("../model/hostAgentDevices", () => ({
  loadHostAgentDevices: mock.devices,
  saveHostAgentDevices: mock.saveDevices,
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  mock.supports.mockResolvedValue(false);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("keeps browser profile selections visible while the local Host list refreshes", async () => {
  const setProfiles = (method: string) =>
    method === "browser.profiles.sources"
      ? Promise.resolve({ defaultBrowser: null, sources: [] })
      : Promise.resolve({
          agentAccess: true,
          claudeChrome: false,
          autoShow: true,
          recordingFps: 4,
          defaultProfileId: "test-profile",
          profiles: [{ id: "test-profile", name: "Test browser profile", agents: true }],
        });
  mock.request.mockImplementation((_, __, method) => setProfiles(method));
  await act(async () => root.render(createElement(BrowserProfileSettings)));
  expect(container.textContent).toContain("Test browser profile");
  act(() => root.render(null));
  mock.request.mockImplementation((_, __, method) =>
    method === "browser.profiles.list" ? new Promise(() => {}) : setProfiles(method),
  );
  await act(async () => root.render(createElement(BrowserProfileSettings)));
  expect(container.textContent).toContain("Test browser profile");
  expect(container.textContent).not.toContain("Loading browser profiles");
});

const scriptProfiles = (agentScripts?: boolean) => ({
  agentAccess: true,
  claudeChrome: false,
  autoShow: true,
  recordingFps: 4,
  defaultProfileId: null,
  profiles: [],
  ...(agentScripts === undefined ? {} : { agentScripts }),
});
const scriptsSwitch = () =>
  [...container.querySelectorAll<HTMLElement>('[role="switch"]')].find(
    (node) => node.getAttribute("aria-label") === "Agents can run page scripts",
  )!;

it("finds desktop profile rows and shows a failed save only beside the unchanged switch", async () => {
  mock.request.mockResolvedValue(scriptProfiles(true));
  await act(async () => root.render(createElement(BrowserProfileSettings)));
  for (const label of [
    "Default browser profile",
    "Agent browser access",
    "Allow browser downloads",
  ]) {
    const result = searchSettings(label)[0];
    expect(result?.section).toBe("tools");
    expect(
      container.querySelector(`[data-setting-id="${result?.settingId}"]`)?.textContent,
    ).toContain(label);
  }
  const row = container.querySelector('[data-setting-id="browser-downloads"]')!;
  const toggle = row.querySelector<HTMLElement>('[role="switch"]')!;
  mock.request.mockRejectedValueOnce(new Error("save failed"));
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(row.textContent).toContain("Could not save browser profile settings.");
  expect(container.textContent?.match(/Could not save browser profile settings/g)).toHaveLength(1);
  mock.request.mockResolvedValueOnce({ ...scriptProfiles(true), browserDownloads: false });
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(row.textContent).not.toContain("Could not save");
});

it("checks only restored computers and keeps a single retry for local failure", async () => {
  toolPreferences.deviceHiddenMachines.save(["restored"]);
  mock.machines.mockResolvedValue([
    { id: "restored", name: "Saved", endpoint: "https://saved.local" },
  ]);
  mock.request.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ platforms: [] });
  await act(async () => root.render(createElement(DeviceSourcesGroup)));
  expect(mock.request).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[aria-label="Test connection"]')).toBeNull();
  const retry = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Retry",
  )!;
  await act(async () => retry.click());
  expect(mock.request).toHaveBeenCalledTimes(2);
  expect(container.querySelector('[aria-label="Test connection"]')).not.toBeNull();
  await act(async () => toolPreferences.deviceHiddenMachines.save([]));
  expect(mock.request).toHaveBeenCalledTimes(3);
  expect(mock.request.mock.lastCall?.[4]).toEqual({ kind: "machine", machineId: "restored" });
  expect(container.querySelector('[aria-busy="true"]')).toBeNull();
});

it("stores the agent page scripts switch on the Host when it supports the setting", async () => {
  mock.supports.mockResolvedValue(true);
  let enabled = false;
  mock.request.mockImplementation((_, __, method, params) => {
    if (method === "browser.profiles.sources")
      return Promise.resolve({ defaultBrowser: null, sources: [] });
    if (method === "browser.profiles.update" && params.action === "setAgentScripts")
      enabled = params.enabled;
    return Promise.resolve(scriptProfiles(enabled));
  });
  await act(async () => root.render(createElement(BrowserProfileSettings)));
  expect(mock.supports).toHaveBeenCalledWith("", { kind: "local" }, "browser.settings.v1");
  expect(container.textContent).toContain(
    "Scripts run only on pages opened with the isolated profile.",
  );
  expect(scriptsSwitch().getAttribute("aria-checked")).toBe("false");
  await act(async () => scriptsSwitch().click());
  expect(mock.request).toHaveBeenCalledWith(
    "",
    "browser.profiles.v1",
    "browser.profiles.update",
    { action: "setAgentScripts", enabled: true },
    { kind: "local" },
  );
  expect(scriptsSwitch().getAttribute("aria-checked")).toBe("true");
});

it("disables the agent page scripts switch with a reason on a Host without the setting", async () => {
  mock.request.mockImplementation((_, __, method) =>
    Promise.resolve(
      method === "browser.profiles.sources"
        ? { defaultBrowser: null, sources: [] }
        : scriptProfiles(),
    ),
  );
  await act(async () => root.render(createElement(BrowserProfileSettings)));
  expect(container.textContent).toContain("Update bycoda on this computer to use page scripts.");
  expect(
    scriptsSwitch().hasAttribute("disabled") ||
      scriptsSwitch().getAttribute("aria-disabled") === "true",
  ).toBe(true);
});

it("shows known device sources and access while the Host confirms them", async () => {
  mock.machines.mockResolvedValue([{ id: "mac", name: "Test Mac", endpoint: "mac.test" }]);
  mock.request.mockResolvedValue({ platforms: ["ios"] });
  mock.devices.mockResolvedValue(true);
  const render = () =>
    root.render([
      createElement(AgentDevicesRow, { key: "access", description: "" }),
      createElement(DeviceSourcesGroup, { key: "sources" }),
    ]);
  await act(async () => render());
  expect(container.textContent).toContain("Test Mac");
  act(() => root.render(null));
  mock.machines.mockReturnValue(new Promise(() => {}));
  mock.devices.mockReturnValue(new Promise(() => {}));
  await act(async () => render());
  expect(container.textContent).toContain("Test Mac");
  expect(container.textContent).not.toContain("Loading device sources");
  const toggle = container.querySelector<HTMLButtonElement>(
    '[aria-label="Agents can use devices"]',
  );
  expect(toggle?.getAttribute("aria-checked")).toBe("true");
  expect(toggle?.disabled).toBe(true);
});

it("explains initial verification and retries the failed desired toggle value on save failure", async () => {
  let resolveInitial!: (value: boolean) => void;
  mock.devices.mockReturnValue(
    new Promise<boolean>((resolve) => {
      resolveInitial = resolve;
    }),
  );
  await act(async () => root.render(createElement(AgentDevicesRow, { description: "" })));
  const toggle = () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Agents can use devices"]')!;
  expect(toggle().disabled).toBe(true);
  await vi.waitFor(() =>
    expect(container.textContent).toContain("Checking agent access to devices…"),
  );

  await act(async () => resolveInitial(false));
  expect(toggle().disabled).toBe(false);
  expect(container.textContent).not.toContain("Checking agent access to devices…");

  mock.saveDevices.mockRejectedValueOnce(new Error("RPC_WS_REMOTE: write denied"));
  await act(async () => toggle().click());
  expect(mock.saveDevices).toHaveBeenCalledExactlyOnceWith(true);
  expect(container.textContent).toContain("Could not save changes");
  expect(toggle().getAttribute("aria-checked")).toBe("false");

  mock.saveDevices.mockResolvedValueOnce(true);
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Retry",
  )!;
  expect(retry).toBeTruthy();
  await act(async () => retry.click());
  expect(mock.saveDevices).toHaveBeenNthCalledWith(2, true);
  expect(container.textContent).not.toContain("Could not save changes");
  expect(toggle().getAttribute("aria-checked")).toBe("true");
});

it("keeps technical list and probe errors behind Details instead of interpolating them into row descriptions", async () => {
  const listReason = "RPC_WS_UNAVAILABLE: ECONNREFUSED 127.0.0.1:9999";
  mock.machines.mockRejectedValueOnce(new Error(listReason));
  mock.request.mockResolvedValue({ platforms: [] });
  await act(async () => root.render(createElement(DeviceSourcesGroup)));
  expect(container.textContent).toContain("Could not load saved computers.");
  expect(container.textContent).not.toContain(listReason);
  const listDetails = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Details",
  )!;
  expect(listDetails).toBeTruthy();
  await act(async () => listDetails.click());
  expect(document.body.textContent).toContain(listReason);

  const probeReason = "RPC_WS_TIMEOUT: simctl probe exited 137";
  mock.machines.mockResolvedValueOnce([
    { id: "mac-1", name: "Studio Mac", endpoint: "https://studio.local:3778" },
  ]);
  mock.request.mockImplementation((_cwd, _cap, _method, _params, target) =>
    target.kind === "machine"
      ? Promise.reject(new Error(probeReason))
      : Promise.resolve({ platforms: [] }),
  );
  const retryList = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Retry",
  )!;
  await act(async () => retryList.click());
  expect(container.textContent).toContain("Studio Mac");
  expect(container.textContent).toContain("https://studio.local:3778");
  expect(container.textContent).toContain("Could not reach this device source.");
  expect(container.textContent).not.toContain(probeReason);
  const probeDetails = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Details",
  )!;
  expect(probeDetails).toBeTruthy();
  await act(async () => probeDetails.click());
  expect(document.body.textContent).toContain(probeReason);
});

it("reports a load failure with Retry on AgentDevicesRow instead of a save error", async () => {
  mock.devices.mockRejectedValue(new Error("Host offline"));
  await act(async () => root.render(createElement(AgentDevicesRow, { description: "" })));
  expect(container.textContent).toContain("Could not check agent access to devices.");
  expect(container.textContent).not.toContain("Could not save changes");
  mock.devices.mockResolvedValue(true);
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Retry",
  )!;
  expect(retry).toBeTruthy();
  await act(async () => retry.click());
  expect(container.textContent).not.toContain("Could not check agent access to devices.");
  expect(
    container
      .querySelector<HTMLButtonElement>('[aria-label="Agents can use devices"]')
      ?.getAttribute("aria-checked"),
  ).toBe("true");
});

it("keeps Remove enabled on imported browser profiles even when agent access is off", async () => {
  mock.request.mockImplementation((_, __, method) =>
    Promise.resolve(
      method === "browser.profiles.sources"
        ? { defaultBrowser: null, sources: [] }
        : {
            agentAccess: false,
            claudeChrome: false,
            autoShow: true,
            recordingFps: 4,
            defaultProfileId: null,
            profiles: [{ id: "work", name: "Work profile", agents: true }],
          },
    ),
  );
  await act(async () => root.render(createElement(BrowserProfileSettings)));
  const toggle = container.querySelector<HTMLButtonElement>(
    '[aria-label="Allow agents to use Work profile"]',
  );
  const remove = container.querySelector<HTMLButtonElement>(
    '[aria-label="Remove profile Work profile"]',
  );
  expect(toggle?.disabled).toBe(true);
  expect(remove?.disabled).toBe(false);
});

it("enters loading on source Retry and ignores a stale failure finishing after a newer success", async () => {
  mock.machines.mockResolvedValue([
    { id: "mac-race", name: "Race Mac", endpoint: "https://race.local:3778" },
  ]);
  let resolveRetry!: (value: { platforms: unknown[] }) => void;
  let rejectStale!: (reason: unknown) => void;
  let resolveFresh!: (value: { platforms: unknown[] }) => void;
  let macAttempt = 0;
  mock.request.mockImplementation((_cwd, _cap, _method, _params, target) => {
    if (target.kind !== "machine") return Promise.resolve({ platforms: [] });
    macAttempt += 1;
    if (macAttempt === 1) return Promise.reject(new Error("initial probe failed"));
    if (macAttempt === 2) {
      return new Promise((resolve) => {
        resolveRetry = resolve;
      });
    }
    if (macAttempt === 3) {
      return new Promise((_resolve, reject) => {
        rejectStale = reject;
      });
    }
    return new Promise((resolve) => {
      resolveFresh = resolve;
    });
  });

  await act(async () => root.render(createElement(DeviceSourcesGroup)));
  expect(container.textContent).toContain("Could not reach this device source.");

  // Clicking Retry on a cached error enters loading immediately.
  const retry = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === "Retry",
  )!;
  expect(retry).toBeTruthy();
  await act(async () => retry.click());
  expect(macAttempt).toBe(2);
  expect(container.textContent).not.toContain("Could not reach this device source.");
  expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();

  await act(async () =>
    resolveRetry({
      platforms: [{ platform: "ios", available: false }],
    }),
  );
  expect(container.querySelector('[aria-label="iOS Simulator unavailable"]')).not.toBeNull();

  // Re-entering starts a silent background refresh (attempt 3) while the row stays interactive.
  await act(async () => root.render(null));
  await act(async () => root.render(createElement(DeviceSourcesGroup)));
  expect(macAttempt).toBe(3);

  // User triggers Test connection (attempt 4) before attempt 3 finishes.
  const actionsButton = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Actions for Race Mac"]',
  )!;
  expect(actionsButton).toBeTruthy();
  await act(async () => actionsButton.click());
  const testItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (node) => node.textContent?.includes("Test connection"),
  )!;
  expect(testItem).toBeTruthy();
  await act(async () => testItem.click());
  expect(macAttempt).toBe(4);

  // Newer request (attempt 4) succeeds first; older failure (attempt 3) arriving late is ignored.
  await act(async () =>
    resolveFresh({
      platforms: [{ platform: "ios", available: true }],
    }),
  );
  expect(container.textContent).not.toContain("Could not reach this device source.");
  expect(container.querySelector('[aria-label="iOS Simulator available"]')).not.toBeNull();

  await act(async () => rejectStale(new Error("stale failure")));
  expect(container.textContent).not.toContain("Could not reach this device source.");
  expect(container.querySelector('[aria-label="iOS Simulator available"]')).not.toBeNull();
});
