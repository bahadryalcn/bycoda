// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BrowserProfileSettings } from "./BrowserProfileSettings";
import { AgentDevicesRow, DeviceSourcesGroup } from "./DeviceSourcesSettings";

const mock = vi.hoisted(() => ({ request: vi.fn(), machines: vi.fn(), devices: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostToolRequest: mock.request,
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
