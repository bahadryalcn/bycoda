// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DeviceHostStatus, DevicePanelApi } from "./types";

const saveFileCopy = vi.hoisted(() =>
  vi.fn(async (_input: { name: string; data: string }) => true),
);
vi.mock("../../platform/tauri/fs", () => ({ saveFileCopy }));

const { DevicePanel } = await import("./DevicePanel");

const status: DeviceHostStatus = {
  running: true,
  installed: true,
  agentInstalled: true,
  controlProtocol: 1,
  platform: "darwin",
  platforms: [
    { platform: "android", available: true },
    { platform: "ios", available: true },
  ],
};
const android = {
  id: "emulator",
  name: "Pixel 8",
  platform: "android" as const,
  version: "16",
  booted: true,
  physical: false,
};
const makeApi = (devices = [android]): DevicePanelApi => ({
  status: vi.fn().mockResolvedValue(status),
  setup: vi.fn().mockResolvedValue(status),
  start: vi.fn().mockResolvedValue(status),
  stop: vi.fn().mockResolvedValue({ ...status, running: false }),
  list: vi.fn().mockResolvedValue({ devices, errors: [] }),
  boot: vi.fn().mockResolvedValue(devices[0]),
  capture: vi.fn().mockResolvedValue({
    mime: "image/png",
    base64: "frame",
    capturedAt: "2026-11-28T10:20:30.000Z",
  }),
  action: vi.fn().mockResolvedValue("Done"),
  controlStatus: vi.fn(async (deviceId: string) => ({ deviceId, busy: false })),
  claimControl: vi.fn(async (deviceId: string) => ({
    deviceId,
    leaseId: "test-lease",
    expiresAt: Number.MAX_SAFE_INTEGER,
  })),
  releaseControl: vi.fn(async () => ({ released: true as const })),
});

let root: Root;
let container: HTMLDivElement;
const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent) === text,
  );
const click = (text: string) => act(async () => button(text)!.click());
const menuRow = (text: string) =>
  [...document.body.querySelectorAll<HTMLElement>("[role^=menuitem]")].find(
    (node) => node.textContent?.trim() === text,
  )!;
const checkedRow = () =>
  document.body.querySelector("[role^=menuitem][aria-checked=true]")?.textContent?.trim();
const render = (api: DevicePanelApi) =>
  act(async () => root.render(createElement(DevicePanel, { api })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  saveFileCopy.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("sends Android back and recents keys under the current lease", async () => {
  const api = makeApi();
  await render(api);
  await click("Back");
  expect(api.action).toHaveBeenLastCalledWith(
    "emulator",
    { type: "key", key: "back" },
    "test-lease",
  );
  await click("Recent apps");
  expect(api.action).toHaveBeenLastCalledWith(
    "emulator",
    { type: "key", key: "appSwitcher" },
    "test-lease",
  );
});

it("hides Android-only navigation on iOS but keeps rotate and device settings", async () => {
  await render(makeApi([{ ...android, id: "sim", platform: "ios" as never }]));
  expect(button("Back")).toBeUndefined();
  expect(button("Recent apps")).toBeUndefined();
  expect(button("Rotate device")).toBeTruthy();
  expect(button("Device appearance")).toBeTruthy();
  expect(button("Device text size")).toBeTruthy();
});

it("applies rotate, appearance and text size from rail menus and checks the applied choice", async () => {
  const api = makeApi();
  await render(api);
  await click("Rotate device");
  expect(checkedRow()).toBeUndefined();
  await act(async () => menuRow("Landscape").click());
  expect(api.action).toHaveBeenLastCalledWith(
    "emulator",
    { type: "rotate", orientation: "landscape" },
    "test-lease",
  );
  await click("Rotate device");
  expect(checkedRow()).toBe("Landscape");
  await act(async () => menuRow("Landscape").click());

  await click("Device appearance");
  await act(async () => menuRow("Dark").click());
  expect(api.action).toHaveBeenLastCalledWith(
    "emulator",
    { type: "appearance", mode: "dark" },
    "test-lease",
  );

  await click("Device text size");
  await act(async () => menuRow("Extra large").click());
  expect(api.action).toHaveBeenLastCalledWith(
    "emulator",
    { type: "textSize", size: "extraLarge" },
    "test-lease",
  );
  await click("Device text size");
  expect(checkedRow()).toBe("Extra large");
});

it("does not check a setting the device rejected", async () => {
  const api = makeApi();
  vi.mocked(api.action).mockRejectedValue(new Error("Unsupported device action"));
  await render(api);
  await click("Device appearance");
  await act(async () => menuRow("Light").click());
  await click("Device appearance");
  expect(checkedRow()).toBeUndefined();
});

it("saves the current frame as a PNG through the native save dialog", async () => {
  await render(makeApi());
  await click("Save screenshot");
  expect(saveFileCopy).toHaveBeenCalledWith({
    name: "Pixel-8-2026-11-28-10-20-30.png",
    data: "frame",
  });
  expect(container.textContent).toContain("Screenshot saved.");
});

it("persists the device frame and fill toggles and leaves fill mode on Escape", async () => {
  await render(makeApi());
  expect(container.querySelector("[data-device-frame]")).toBeNull();
  await click("Device frame");
  expect(container.querySelector("[data-device-frame]")).not.toBeNull();
  expect(localStorage.getItem("bycoda.toolPreferences.deviceFrame.v1")).toBe("true");

  expect(container.querySelector(".device-panel-bar")).not.toBeNull();
  await click("Fill panel");
  expect(button("Fill panel")!.getAttribute("aria-pressed")).toBe("true");
  expect(container.querySelector(".device-panel-bar")).toBeNull();
  expect(localStorage.getItem("bycoda.toolPreferences.deviceFillPanel.v1")).toBe("true");
  await act(async () =>
    button("Fill panel")!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  expect(container.querySelector(".device-panel-bar")).not.toBeNull();
  expect(localStorage.getItem("bycoda.toolPreferences.deviceFillPanel.v1")).toBe("false");
});

it("groups coordinate input and action output under Advanced without a second inspect entry", async () => {
  await render(makeApi());
  await click("Home");
  await click("Device options");
  const dialog = document.querySelector('[role="dialog"][aria-label="Device options"]')!;
  expect(dialog.textContent).not.toContain("Accessibility snapshot");
  expect(dialog.textContent).not.toContain("%");
  const advanced = dialog.querySelector('[role="group"]')!;
  expect(advanced.textContent).toContain("Advanced");
  expect(advanced.textContent).toContain("Press by coordinates");
  expect(advanced.textContent).toContain("Last action output");
});
