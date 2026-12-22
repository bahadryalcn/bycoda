// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserProfileSettings } from "./BrowserProfileSettings";
import { AgentDevicesRow, DeviceSourcesGroup } from "./DeviceSourcesSettings";

const mock = vi.hoisted(() => ({
  request: vi.fn(),
  machines: vi.fn(),
  devices: vi.fn(),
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
  saveHostAgentDevices: vi.fn(),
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
  expect(container.textContent).toContain(
    "Update bycoda Host on this computer to use page scripts.",
  );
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
