// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DevicePanel } from "./DevicePanel";
import { setupActionReasons } from "./model/deviceProblems";
import { shownImage, trackObjectUrls } from "../../shared/lib/imageBlob.test-support";
import type { DeviceFrame, DeviceHostStatus, DevicePanelApi } from "./types";
import {
  readToolsDraftTransfer,
  restoreToolsDraftTransfer,
} from "../host-tools/toolsDraftTransfer";

vi.mock("../../shared/lib/imageBlob", async () => {
  const { readableImageBlob } = await import("../../shared/lib/imageBlob.test-support");
  return readableImageBlob;
});

let heldUrls: Set<string>;
const status: DeviceHostStatus = {
  running: true,
  installed: true,
  agentInstalled: true,
  controlProtocol: 1,
  platform: "win32",
  platforms: [{ platform: "android", available: true }],
};
const device = {
  id: "emulator",
  name: "Android emulator",
  platform: "android" as const,
  version: "16",
  booted: true,
  physical: false,
};
const makeApi = (): DevicePanelApi => {
  const held = new Set<string>();
  return {
    status: vi.fn().mockResolvedValue(status),
    setup: vi.fn().mockResolvedValue(status),
    start: vi.fn().mockResolvedValue(status),
    stop: vi.fn().mockResolvedValue({ ...status, running: false }),
    list: vi.fn().mockResolvedValue({ devices: [device], errors: [] }),
    boot: vi.fn().mockResolvedValue(device),
    capture: vi.fn().mockResolvedValue({ mime: "image/png", base64: "frame", capturedAt: "now" }),
    action: vi.fn().mockResolvedValue("Done"),
    controlStatus: vi.fn(async (deviceId) => ({ deviceId, busy: held.has(deviceId) })),
    claimControl: vi.fn(async (deviceId) => {
      held.add(deviceId);
      return { deviceId, leaseId: "test-lease", expiresAt: Number.MAX_SAFE_INTEGER };
    }),
    releaseControl: vi.fn(async (deviceId) => {
      held.delete(deviceId);
      return { released: true as const };
    }),
  };
};
let root: Root;
let container: HTMLDivElement;
it("automatically claims control for Duo fold presets and sends each under the current lease", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [{ ...device, platform: "ios", supportsFold: true }],
    errors: [],
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await openOptions();
  expect(button("Allow device control")).toBeUndefined();
  expect(api.claimControl).toHaveBeenCalledWith(device.id, expect.any(String));
  for (const [label, posture] of [
    ["Fold device", "closed"],
    ["Half-open device", "half-open"],
    ["Unfold device", "open"],
  ]) {
    await act(async () => button(label).click());
    expect(api.action).toHaveBeenLastCalledWith(
      "emulator",
      { type: "fold", posture },
      "test-lease",
    );
  }
});
it("explains a running host with no devices and offers refresh and setup", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({ devices: [], errors: [] });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  // The bar also reports "No devices" as a status, so name the stage's own message.
  const statuses = [...container.querySelectorAll('[role="status"]')].map(
    (node) => node.textContent,
  );
  expect(statuses).toContain("No devices found");
  expect(container.querySelector('[role="status"] button')).toBeNull();
  expect(button("Refresh devices")).toBeTruthy();
  expect(button("Setup and access")).toBeTruthy();
});
it("restores the device draft without dispatching input", async () => {
  const scope = { cwd: "/repo", sessionId: "device-transfer", targetValue: "project" };
  restoreToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue, {
    device: {
      selected: "emulator",
      app: "com.example.app",
      text: "unfinished text",
      zoom: 1,
      annotations: {},
    },
  });
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api, transferScope: scope })));
  await openOptions();
  expect(api.action).not.toHaveBeenCalled();
  expect(devicePicker().getAttribute("aria-label")).toContain("Android emulator");
});
it("holds transfer while a device action is in flight", async () => {
  const scope = { cwd: "/repo", sessionId: "device-pending", targetValue: "project" };
  let finish!: (value: string) => void;
  const api = makeApi();
  vi.mocked(api.action).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => root.render(createElement(DevicePanel, { api, transferScope: scope })));
  await act(async () => button("Home").click());
  expect(() => readToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue)).toThrow(
    "Wait for the current tool action",
  );
  expect(api.action).toHaveBeenCalledTimes(1);
  await act(async () => finish("Done"));
  expect(() => readToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue)).not.toThrow();
});
it("does not discover or start a runtime while its conversation is hidden", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api, active: false })));
  expect(api.status).not.toHaveBeenCalled();
  expect(api.start).not.toHaveBeenCalled();
  expect(api.list).not.toHaveBeenCalled();
  await act(async () => root.render(createElement(DevicePanel, { api, active: true })));
  expect(api.status).toHaveBeenCalledTimes(1);
  expect(api.list).toHaveBeenCalledTimes(1);
});
const button = (text: string) =>
  // Command surfaces use the shared Popover portal outside the panel container.
  [...document.body.querySelectorAll("button")].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent) === text,
  )!;
const devicePicker = () =>
  [...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].find(
    (node) => node.textContent !== "Details",
  )!;
const showDetails = async () => {
  const trigger = [...document.body.querySelectorAll("button")].find(
    (node) => node.textContent === "Details",
  );
  if (trigger) await act(async () => trigger.click());
};
const clickButton = async (name: string) => act(async () => button(name).click());
/** While a device shows, refresh sits in the device list the rail opens. */
const refreshDevices = async () => {
  await act(async () => devicePicker().click());
  await clickButton("Refresh devices");
};
const menuRow = (text: string) =>
  [...document.body.querySelectorAll<HTMLElement>("[role^=menuitem]")].find(
    (node) => node.textContent?.trim() === text,
  )!;
const checkedMenuRow = () =>
  document.body.querySelector("[role^=menuitem][aria-checked=true]")?.textContent?.trim();
const openOptions = async () => {
  if (!document.querySelector('[role="dialog"][aria-label="Device options"]'))
    await clickButton("Device options");
};
const openSetup = async () => {
  await openOptions();
  await clickButton("Setup and access");
};
const setupSummary = () => document.querySelector(".device-panel-setup-summary")?.textContent;
const appInput = () =>
  (
    [...document.querySelectorAll("label")].find(
      (label) => label.textContent === "App name or bundle ID",
    )! as HTMLLabelElement
  ).control as HTMLInputElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  heldUrls = trackObjectUrls();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("holds one image while stills replace each other and none after it closes", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  let captures = 0;
  vi.mocked(api.capture).mockImplementation(async () => ({
    mime: "image/png",
    base64: `still-${++captures}`,
    capturedAt: "now",
  }));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  for (let turn = 0; turn < 5; turn++) await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(captures).toBeGreaterThan(4);
  const image = container.querySelector("img")!;
  expect(shownImage(image)).toBe(`still-${captures}`);
  expect([...heldUrls]).toEqual([image.getAttribute("src")]);
  await clickButton("Mark device screen");
  expect(heldUrls.size).toBe(1);
  await act(async () => root.render(null));
  expect(heldUrls.size).toBe(0);
});
it("hides input dialogs with the device panel and preserves their text draft", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await clickButton("Device text input");
  expect(document.activeElement).toBe(document.querySelector("textarea"));
  await act(async () => {
    const textarea = document.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      textarea,
      "Keep this draft",
    );
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => root.render(createElement(DevicePanel, { api, active: false })));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => root.render(createElement(DevicePanel, { api, active: true })));
  expect(document.querySelector("textarea")?.value).toBe("Keep this draft");
});

it("requires a booted device for capture and prevents booting a physical device", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [{ ...device, booted: false, physical: true }],
    errors: [],
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(button("Capture").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  // A physical phone is never booted from here: no Boot/Start action, only connection help.
  expect(button("Boot")).toBeUndefined();
  expect(button("Start emulator")).toBeUndefined();
  expect(container.textContent).not.toContain("Boot the selected device");
  // The connection help sits behind its info button, not in the layout.
  expect(container.textContent).not.toContain("This phone is not available");
  expect(container.querySelector('[aria-label="How to connect"]')).not.toBeNull();
  expect(container.textContent).toContain("The phone is not ready");
  expect(button("Refresh devices")).toBeDefined();
  expect(api.boot).not.toHaveBeenCalled();
  expect(api.capture).not.toHaveBeenCalled();
});

it("shows a stopped emulator's facts and boots it only from its named Start action", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [{ ...device, booted: false }],
    errors: [],
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const facts = container.querySelector(".device-panel-device-facts")!;
  expect(facts.textContent).toBe("Android 16, Emulator, Stopped");
  // The picker marks platform and state; no facts are repeated as text beside it.
  expect(devicePicker().querySelector("svg[aria-label]")?.getAttribute("aria-label")).toBe(
    "Android, Stopped",
  );
  expect(container.querySelector(".device-panel-bar")).toBeNull();
  expect(api.boot).not.toHaveBeenCalled();
  // The button names the action; no sentence repeats it.
  expect(container.textContent).not.toContain("Start this emulator");
  await act(async () => button("Start emulator").click());
  expect(api.boot).toHaveBeenCalledWith("emulator");
});

it("shows no words over a paused frame", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-28T10:00:30Z"));
  const api = makeApi();
  vi.mocked(api.capture).mockResolvedValue({
    mime: "image/png",
    base64: "frame",
    capturedAt: "2026-10-28T10:00:00Z",
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => button("Live view").click());
  expect(container.querySelector("img")).not.toBeNull();
  expect(container.querySelector(".device-panel-frame-state")).toBeNull();
});

it.each([undefined, null, 16])(
  "keeps viewing when older device metadata has an invalid version %s",
  async (version) => {
    const api = makeApi();
    vi.mocked(api.list).mockResolvedValue({
      devices: [{ ...device, version: version as unknown as string }],
      errors: [],
    });
    await act(async () => root.render(createElement(DevicePanel, { api })));
    expect(container.querySelector("img")?.src).toContain("frame");
    expect(container.querySelector(".device-panel-error")).toBeNull();
  },
);

it("offers Refresh frame, not a repeated action, when input succeeded but the screenshot failed", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.capture)
    .mockResolvedValueOnce({ mime: "image/png", base64: "frame", capturedAt: "now" })
    .mockRejectedValueOnce(new Error("Screenshot unavailable"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => button("Home").click());
  expect(container.textContent).toContain("Action completed");
  expect(container.querySelector("img")?.src).toContain("frame");
  expect(container.querySelector(".device-panel-frame-state")?.textContent).toContain("Last frame");
  expect(button("Refresh frame")).toBeDefined();
  await act(async () => button("Refresh frame").click());
  expect(api.action).toHaveBeenCalledOnce();
  expect(container.textContent).not.toContain("do not repeat the action");
});

it("retains same-target frame after capture failure and retries without blanking", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await clickButton("Live view");
  vi.mocked(api.capture).mockRejectedValueOnce(new Error("Capture failed"));
  await clickButton("Capture");
  expect(container.querySelector("img")?.src).toContain("frame");
  expect(container.querySelector(".device-panel-frame-state")?.textContent).toContain("Last frame");
  await clickButton("Capture");
  expect(container.querySelector("img")?.src).toContain("frame");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("starts the next slow live capture shortly after completion without overlapping and shows delayed frame age", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-04T12:00:00Z"));
  const capturedAt = new Date().toISOString();
  const api = makeApi();
  let finish!: (frame: DeviceFrame) => void;
  vi.mocked(api.capture).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(api.capture).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(api.capture).toHaveBeenCalledTimes(1);
  await act(async () => finish({ mime: "image/png", base64: "retained", capturedAt }));
  await act(async () => vi.advanceTimersByTimeAsync(99));
  expect(api.capture).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(api.capture).toHaveBeenCalledTimes(2);
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(api.capture).toHaveBeenCalledTimes(2);
  expect(container.querySelector("img")?.src).toContain("retained");
  const state = container.querySelector(".device-panel-frame-state")!;
  expect(state.textContent).toContain("Last frame, Refreshing");
  expect(state.textContent).not.toContain("now");
});

it("keeps input disabled and reconciles an uncertain automatic claim with the same request", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.claimControl!).mockRejectedValueOnce(new Error("RPC_WS_DEADLINE"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const request = vi.mocked(api.claimControl!).mock.calls[0][1];
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  vi.mocked(api.controlStatus!).mockResolvedValue({ deviceId: device.id, busy: true });
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(vi.mocked(api.claimControl!).mock.calls[1][1]).toBe(request);
  expect(api.action).not.toHaveBeenCalled();
});

it("keeps the device header clear after obtaining control", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(button("Allow device control")).toBeUndefined();
  expect(button("Home").disabled).toBe(false);
});

it("explains an invalid control lease and obtains a fresh lease without replaying input", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.action).mockRejectedValueOnce(new Error("DEVICE_CONTROL_LEASE_INVALID"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await clickButton("Home");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Device control expired.",
  );
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(api.claimControl).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(api.claimControl).toHaveBeenCalledTimes(2);
  expect(api.action).toHaveBeenCalledTimes(1);
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(false);
});

it("rejects unsupported Windows Android text locally and keeps the draft", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await clickButton("Device text input");
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Türkçe ıİşğ",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(input.value).toBe("Türkçe ıİşğ");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(button("Type text").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(api.action).not.toHaveBeenCalled();
});

it("keeps device text and app drafts distinct through switching and presentation transfer", async () => {
  const scope = { cwd: "/drafts", sessionId: "inputs", targetValue: "project" };
  restoreToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue, {
    device: {
      selected: device.id,
      app: "first.app",
      text: "first text",
      zoom: 1,
      annotations: {},
      inputs: {
        [device.id]: { app: "first.app", text: "first text" },
        second: { app: "second.app", text: "second text" },
      },
    },
  });
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [device, { ...device, id: "second", name: "Second" }],
    errors: [],
  });
  await act(async () => root.render(createElement(DevicePanel, { api, transferScope: scope })));
  await act(async () => devicePicker().click());
  await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="option"]')[1].click());
  expect(
    readToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue)?.device,
  ).toMatchObject({ selected: "second", app: "second.app", text: "second text" });
  await act(async () => devicePicker().click());
  await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="option"]')[0].click());
  const transferred = readToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue)!;
  expect(transferred.device).toMatchObject({
    selected: device.id,
    app: "first.app",
    text: "first text",
  });
  expect(JSON.stringify(transferred)).not.toContain("leaseId");
});

it("renews its own lease before expiry without releasing the renewed token", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.claimControl!).mockResolvedValue({
    deviceId: device.id,
    leaseId: "renewed",
    expiresAt: Date.now() + 2000,
  });
  api.renewControl = vi.fn().mockImplementation(async () => ({
    deviceId: device.id,
    leaseId: "renewed",
    expiresAt: Date.now() + 2000,
  }));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(api.renewControl).toHaveBeenCalled();
  expect(api.releaseControl).not.toHaveBeenCalled();
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(false);
  await clickButton("Home");
  expect(api.action).toHaveBeenCalledWith(device.id, { type: "home" }, "renewed");
});

it("keeps control through a dropped connection and renews again while the lease is valid", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  const lease = () => ({ deviceId: device.id, leaseId: "kept", expiresAt: Date.now() + 60_000 });
  vi.mocked(api.claimControl!).mockImplementation(async () => lease());
  api.renewControl = vi
    .fn()
    .mockRejectedValueOnce(new Error("RPC_WS_INTERRUPTED: Host connection was interrupted"))
    .mockImplementation(async () => lease());
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => vi.advanceTimersByTimeAsync(55_000));
  expect(vi.mocked(api.renewControl).mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(false);
});

it.each([
  ["behind", -300_000],
  ["ahead", 300_000],
])("times control by the lease lifetime when the Host clock is 5 minutes %s", async (_, skew) => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.claimControl!).mockResolvedValue({
    deviceId: device.id,
    leaseId: "skewed",
    expiresAt: Date.now() + skew + 60_000,
    leaseTtlMs: 60_000,
  });
  // The Host still reports the device held, so only the lease's own timer can end control.
  api.controlStatus = vi.fn(async (deviceId) => ({ deviceId, busy: true }));
  vi.mocked(api.controlStatus).mockResolvedValueOnce({ deviceId: device.id, busy: false });
  api.renewControl = vi
    .fn()
    .mockRejectedValue(new Error("RPC_WS_INTERRUPTED: Host connection was interrupted"));
  const disabled = () => button("Home").matches(':disabled, [aria-disabled="true"]');
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(api.renewControl).not.toHaveBeenCalled();
  await clickButton("Home");
  expect(api.action).toHaveBeenCalledWith(device.id, { type: "home" }, "skewed");
  await act(async () => vi.advanceTimersByTimeAsync(31_000));
  expect(api.renewControl).toHaveBeenCalled();
  expect(disabled()).toBe(false);
  await act(async () => vi.advanceTimersByTimeAsync(30_000));
  expect(disabled()).toBe(true);
});

it("reads the device list once when captures keep failing and again when they recover", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  const frame: DeviceFrame = { mime: "image/png", base64: "frame", capturedAt: "now" };
  vi.mocked(api.capture).mockRejectedValue(new Error("Boot the device before viewing"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const initial = vi.mocked(api.list).mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(120_000));
  expect(vi.mocked(api.capture).mock.calls.length).toBeGreaterThan(3);
  expect(vi.mocked(api.list).mock.calls.length).toBe(initial + 1);
  vi.mocked(api.capture).mockResolvedValue(frame);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(vi.mocked(api.list).mock.calls.length).toBe(initial + 2);
});

it("uses native inspection node identity and invalidates it after input", async () => {
  const api = makeApi();
  api.inspect = vi.fn().mockResolvedValue({
    deviceId: device.id,
    inspectionId: "native-tree",
    raw: "native accessibility tree",
    frame: { mime: "image/png", base64: "frame", capturedAt: "now" },
    inspectedAt: "now",
    coordinateSpace: "pixels",
    viewport: { width: 100, height: 200 },
    nodes: [
      {
        id: "native-node",
        label: "Continue",
        role: "Button",
        bounds: { x: 10, y: 20, width: 30, height: 40 },
        enabled: true,
        clickable: true,
      },
    ],
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const previousImage = container.querySelector<HTMLImageElement>("img")!;
  await clickButton("Inspect device screen");
  const image = container.querySelector<HTMLImageElement>("img")!;
  expect(image).not.toBe(previousImage);
  Object.defineProperty(image, "naturalWidth", { value: 100, configurable: true });
  Object.defineProperty(image, "naturalHeight", { value: 200, configurable: true });
  image.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 100,
    bottom: 200,
    width: 100,
    height: 200,
    toJSON: () => ({}),
  });
  await act(async () => image.dispatchEvent(new Event("load", { bubbles: true })));
  await act(async () =>
    image.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 20, clientY: 30, bubbles: true }),
    ),
  );
  expect(container.querySelector(".device-panel-node-layer rect")?.getAttribute("x")).toBe("10");
  await act(async () =>
    image.dispatchEvent(
      new PointerEvent("pointerdown", { button: 0, clientX: 20, clientY: 30, bubbles: true }),
    ),
  );
  await act(async () =>
    image.dispatchEvent(
      new PointerEvent("pointerup", { button: 0, clientX: 20, clientY: 30, bubbles: true }),
    ),
  );
  expect(api.action).not.toHaveBeenCalled();
  const nodeButton = [...document.querySelectorAll<HTMLButtonElement>("button")].find((value) =>
    value.textContent?.startsWith("Continue"),
  )!;
  expect(nodeButton.getAttribute("aria-pressed")).toBe("true");
  await clickButton("Press selected node");
  expect(api.action).toHaveBeenCalledWith(
    device.id,
    { type: "pressNode", inspectionId: "native-tree", nodeId: "native-node" },
    "test-lease",
  );
  expect(button("Press selected node")).toBeUndefined();
});

it("clears inspection selection before a failed refresh", async () => {
  const api = makeApi();
  api.inspect = vi
    .fn()
    .mockResolvedValueOnce({
      deviceId: device.id,
      inspectionId: "old-tree",
      raw: "tree",
      frame: { mime: "image/png", base64: "frame", capturedAt: "now" },
      inspectedAt: "now",
      coordinateSpace: "points",
      nodes: [
        {
          id: "node",
          label: "Native button",
          role: "Button",
          bounds: { x: 0, y: 0, width: 10, height: 10 },
          enabled: true,
          clickable: true,
        },
      ],
    })
    .mockRejectedValueOnce(new Error("Inspection failed"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await clickButton("Inspect device screen");
  const node = [...document.querySelectorAll<HTMLButtonElement>("button")].find((value) =>
    value.textContent?.startsWith("Native button"),
  )!;
  await act(async () => node.click());
  expect(button("Press selected node")).toBeDefined();
  await clickButton("Refresh inspection");
  expect(button("Press selected node")).toBeUndefined();
  expect(container.querySelector("img")?.src).toContain("frame");
  expect(api.action).not.toHaveBeenCalled();
  await showDetails();
  expect(document.body.textContent).toContain("Inspection failed");
});

it("requires explicit connection for an installed runtime before following a phone", async () => {
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValue({ ...status, running: false });
  vi.mocked(api.list).mockResolvedValue({
    devices: [device, { ...device, id: "phone", name: "Galaxy S24", physical: true }],
    errors: [],
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(api.start).not.toHaveBeenCalled();
  expect(api.list).not.toHaveBeenCalled();
  expect(api.capture).not.toHaveBeenCalled();
  expect(api.claimControl).not.toHaveBeenCalled();
  await act(async () => button("Connect devices").click());
  expect(api.start).toHaveBeenCalledOnce();
  expect(api.list).toHaveBeenCalledOnce();
  expect(devicePicker().getAttribute("aria-label")).toContain("Galaxy S24");
  expect(api.setup).not.toHaveBeenCalled();
  expect(api.capture).toHaveBeenCalledWith("phone");
  expect(api.action).not.toHaveBeenCalled();
  expect(api.claimControl).toHaveBeenCalledWith("phone", expect.any(String));
  expect(document.querySelector(".device-panel-setup")).toBeNull();
  expect(button("Device options").getAttribute("aria-expanded")).toBe("false");
});

it("requires explicit setup when the runtime is not installed", async () => {
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValue({ ...status, running: false, installed: false });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(api.start).not.toHaveBeenCalled();
  expect(api.setup).not.toHaveBeenCalled();
  expect(api.list).not.toHaveBeenCalled();
  await act(async () => button("Set up and connect").click());
  expect(api.setup).toHaveBeenCalledWith(false);
  expect(api.start).toHaveBeenCalledOnce();
  expect(devicePicker().getAttribute("aria-label")).toContain(device.name);
});

it("keeps discovery retry available when the running host finds no devices", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValueOnce({ devices: [], errors: [] });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(button("Refresh devices").disabled).toBe(false);
  await act(async () => button("Refresh devices").click());
  expect(devicePicker().getAttribute("aria-label")).toContain(device.name);
});

it("reports the host state as unknown until discovery itself succeeds", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await openSetup();
  expect(setupSummary()).toContain("Device service running");
  vi.mocked(api.list).mockRejectedValueOnce(new Error("Discovery refresh failed"));
  await refreshDevices();
  expect(setupSummary()).toContain("Device service status unknown");
  await clickButton("Capture");
  expect(setupSummary()).toContain("Device service status unknown");
  await refreshDevices();
  expect(setupSummary()).toContain("Device service running");
});

it("clears the last running runtime observation when a status refresh fails", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await openSetup();
  vi.mocked(api.status).mockRejectedValueOnce(new Error("Status refresh failed"));
  await clickButton("Refresh status");
  expect(document.body.textContent).not.toContain("Device service running");
  expect(api.start).not.toHaveBeenCalled();
});

it("shows capture progress in its button and identifies capture failure without discovery advice", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  let reject!: (error: Error) => void;
  vi.mocked(api.capture).mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  const captureButton = button("Capture");
  act(() => captureButton.focus());
  await act(async () => {
    captureButton.click();
    captureButton.click();
  });
  expect(api.capture).toHaveBeenCalledTimes(2); // initial live frame plus one explicit capture
  expect(captureButton.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(captureButton);
  expect(devicePicker().hasAttribute("aria-busy")).toBe(false);
  await act(async () => reject(new Error("Device screenshot exceeds 4 MiB")));
  await showDetails();
  expect(document.body.textContent).toContain("Device screenshot exceeds 4 MiB");
  expect(container.textContent).not.toContain("Could not load devices");
  expect(container.textContent).not.toContain("Reconnect the device");
  expect(captureButton.hasAttribute("aria-busy")).toBe(false);
  await act(async () => captureButton.click());
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("recovers live view after one failed background capture without showing an error", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.capture).mockRejectedValueOnce(new Error("Host unavailable"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("The device connection is unavailable");
  const live = container.querySelector<HTMLButtonElement>(
    '[aria-pressed][aria-label="Live view"]',
  )!;
  expect(live.getAttribute("aria-pressed")).toBe("true");
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(api.capture).toHaveBeenCalledTimes(2);
  expect(container.querySelector("img")?.src).toContain("frame");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(live.getAttribute("aria-pressed")).toBe("true");
});

it("does not clear a failed device action when live capture succeeds", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.action).mockRejectedValueOnce(new Error("Home action failed"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => button("Home").click());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(vi.mocked(api.capture).mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(api.action).toHaveBeenCalledOnce();
  await showDetails();
  expect(document.body.textContent).toContain("Home action failed");
});

it("adds the selected device to a draft only on request and blocks duplicate attachment", async () => {
  const api = makeApi();
  let finish!: () => void;
  const onAddDevice = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  await act(async () => root.render(createElement(DevicePanel, { api, onAddDevice })));
  expect(onAddDevice).not.toHaveBeenCalled();
  await openOptions();
  await act(async () => {
    button("Add device to conversation").click();
    button("Add device to conversation").click();
  });
  expect(onAddDevice).toHaveBeenCalledOnce();
  expect(onAddDevice).toHaveBeenCalledWith(device);
  expect(button("Add device to conversation").getAttribute("aria-busy")).toBe("true");
  expect(button("Add device to conversation").getAttribute("aria-disabled")).toBe("true");
  expect(button("Add device to conversation").disabled).toBe(false);
  await act(async () => finish());
  expect(container.textContent).toContain("Device added to draft.");
  expect(api.capture).toHaveBeenCalledWith(device.id);
  expect(api.action).not.toHaveBeenCalled();
});

it("replaces a disconnected selection and clears a stale discovery error on refresh", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.list)
    .mockResolvedValueOnce({ devices: [device], errors: ["temporary discovery warning"] })
    .mockResolvedValueOnce({ devices: [device], errors: ["temporary discovery warning"] })
    .mockResolvedValueOnce({
      devices: [{ ...device, id: "new-phone", name: "Connected phone", physical: true }],
      errors: [],
    });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  await showDetails();
  expect(document.body.textContent).toContain("temporary discovery warning");
  await refreshDevices();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(devicePicker().getAttribute("aria-label")).toContain("Connected phone");
  expect(api.capture).toHaveBeenLastCalledWith("new-phone");
});

it("waits for a live capture before stopping and never installs its late frame", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  let finish!: (value: DeviceFrame) => void;
  vi.mocked(api.capture).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(api.capture).toHaveBeenCalledTimes(1);
  await openSetup();
  await act(async () => button("Stop device service").click());
  expect(api.stop).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(3000));
  expect(api.capture).toHaveBeenCalledTimes(1);
  await act(async () => finish({ mime: "image/png", base64: "old-frame", capturedAt: "now" }));
  expect(api.stop).toHaveBeenCalledTimes(1);
  expect(container.querySelector("img:not([data-scene])")).toBeNull();
});

it("retains successful action output when the follow-up screenshot fails", async () => {
  const api = makeApi();
  vi.mocked(api.action).mockResolvedValue("Action result");
  vi.mocked(api.capture).mockRejectedValue(new Error("Screenshot unavailable"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => button("Home").click());
  await openOptions();
  await clickButton("Last action output");
  expect(document.querySelector(".device-panel-output")?.textContent).toBe("Action result");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Action completed");
  expect(api.action).toHaveBeenCalledOnce();
});

it("does not request an old host's screenshot after an action finishes in a different scope", async () => {
  const api = makeApi();
  let finish!: (value: string) => void;
  vi.mocked(api.action).mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => button("Home").click());
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi() })));
  await act(async () => finish("Old host result"));
  expect(api.capture).toHaveBeenCalledTimes(1);
  expect(container.querySelector("pre")).toBeNull();
});

it("loads devices from an already-running host and offers status retry", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  let finish!: (value: DeviceHostStatus) => void;
  vi.mocked(api.status)
    .mockRejectedValueOnce(new Error("Host unavailable"))
    .mockRejectedValueOnce(new Error("Host unavailable"))
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load devices",
  );
  const retry = button("Try again");
  retry.focus();
  await act(async () => retry.click());
  expect(button("Try again")).toBe(retry);
  expect(retry.getAttribute("aria-busy")).toBe("true");
  expect(document.activeElement).toBe(retry);
  await act(async () => retry.click());
  expect(api.status).toHaveBeenCalledTimes(3);
  await act(async () => finish(status));
  expect(api.list).toHaveBeenCalledOnce();
  expect(devicePicker().getAttribute("aria-label")).toContain("Android emulator");
});

it("ignores capture completion from a previous host and blocks device switching during capture", async () => {
  const api = makeApi();
  let resolve!: (frame: DeviceFrame) => void;
  vi.mocked(api.capture).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  act(() => button("Capture").click());
  expect(devicePicker().disabled).toBe(true);
  const next = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api: next })));
  await act(async () =>
    resolve({ mime: "image/png", base64: "previous-host-frame", capturedAt: "now" }),
  );
  expect(container.querySelector("img")?.src).toContain("frame");
  expect(devicePicker().getAttribute("aria-label")).toContain(device.name);
  expect(devicePicker().disabled).toBe(false);
});

it("does not let an old host's stalled capture block the new host", async () => {
  const api = makeApi();
  vi.mocked(api.capture).mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => button("Capture").click());
  const next = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api: next })));
  await act(async () => button("Capture").click());
  expect(next.capture).toHaveBeenCalledWith(device.id);
  expect(container.querySelector("img")?.src).toContain("frame");
});

it("refreshes support and setup state without restarting the device host", async () => {
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValueOnce({ ...status, agentInstalled: false });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(container.textContent).toContain("Set up device control");
  await openSetup();
  await act(async () => button("Refresh status").click());
  expect(container.textContent).not.toContain("Set up device control");
  expect(api.status).toHaveBeenCalledTimes(2);
  expect(api.start).not.toHaveBeenCalled();
});

it("opens only an explicitly chosen iOS app and captures its screen after the action", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({ devices: [{ ...device, platform: "ios" }], errors: [] });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(button("Open app")).toBeUndefined();
  await clickButton("Choose app to open");
  expect(document.body.textContent).toContain("Open the app before interacting with it.");
  expect(button("Open app").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(api.action).not.toHaveBeenCalled();
  vi.mocked(api.capture).mockClear();
  const input = appInput();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "  com.example.target  ",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Open app").click());
  expect(api.action).toHaveBeenCalledWith(
    device.id,
    {
      type: "openApp",
      app: "com.example.target",
    },
    "test-lease",
  );
  expect(api.capture).toHaveBeenCalledWith(device.id);
  expect(vi.mocked(api.action).mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(api.capture).mock.invocationCallOrder[0],
  );
  expect(container.querySelector("img")?.src).toContain("frame");
  await act(async () => button("Home").click());
  expect(input.value).toBe("com.apple.springboard");
  expect(api.action).toHaveBeenLastCalledWith(device.id, { type: "home" }, "test-lease");
});

it("clears the app target when selecting another device or changing the host", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [device, { ...device, id: "second" }],
    errors: [],
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const selectDevice = async (id: string) => {
    await act(async () => devicePicker().click());
    const options = document.body.querySelectorAll<HTMLButtonElement>('[role="option"]');
    await act(async () => options[id === "second" ? 1 : 0].click());
  };
  const target = appInput;
  const enterApp = () =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        target(),
        "My App",
      );
      target().dispatchEvent(new Event("input", { bubbles: true }));
    });
  await selectDevice(device.id);
  await clickButton("Choose app to open");
  await enterApp();
  await selectDevice("second");
  expect(api.releaseControl).toHaveBeenCalledWith(device.id, "test-lease");
  expect(api.claimControl).toHaveBeenLastCalledWith("second", expect.any(String));
  await clickButton("Choose app to open");
  expect(target().value).toBe("");
  expect(button("Open app").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  await enterApp();
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi() })));
  await selectDevice(device.id);
  await clickButton("Choose app to open");
  expect(target().value).toBe("");
  expect(api.action).not.toHaveBeenCalled();
});

it("keeps platform-specific control help available without filling the device panel", async () => {
  const renderDevice = async (hostPlatform: string, devicePlatform: "android" | "ios") => {
    const api = makeApi();
    vi.mocked(api.status).mockResolvedValue({ ...status, platform: hostPlatform });
    vi.mocked(api.list).mockResolvedValue({
      devices: [{ ...device, platform: devicePlatform }],
      errors: [],
    });
    await act(async () => root.render(createElement(DevicePanel, { api })));
    return api;
  };
  const api = await renderDevice("win32", "android");
  expect(container.textContent).not.toContain("Android text input supports");
  expect(container.textContent).not.toContain("Android text input supports");
  // Each hint sits in the popover of the control it explains, not in the options menu.
  await openOptions();
  expect(button("Help")).toBeUndefined();
  await clickButton("Device text input");
  expect(document.body.textContent).toContain(
    "Android text input from Windows supports printable ASCII characters only.",
  );
  await clickButton("Choose app to open");
  expect(document.body.textContent).toContain("Android: enter Settings or an app package ID.");
  expect(button("Open app").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(api.action).not.toHaveBeenCalled();
  for (const [hostPlatform, devicePlatform] of [
    ["darwin", "android"],
    ["win32", "ios"],
  ] as const) {
    await renderDevice(hostPlatform, devicePlatform);
    await openOptions();
    expect(container.textContent).not.toContain("For Android, enter Settings");
    expect(container.textContent).not.toContain("Android text input supports");
  }
});

it("retires the old device capture error after selecting a healthy device", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [device, { ...device, id: "healthy", name: "Healthy phone" }],
    errors: [],
  });
  vi.mocked(api.capture).mockImplementation(async (id) => {
    if (id === device.id) throw new Error("Old device capture failed");
    return { mime: "image/png", base64: "healthy", capturedAt: "now" };
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => vi.advanceTimersByTimeAsync(2999));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Device screen unavailable",
  );
  await act(async () => devicePicker().click());
  const options = document.body.querySelectorAll<HTMLButtonElement>('[role="option"]');
  await act(async () => options[1].click());
  expect(api.capture).toHaveBeenCalledWith("healthy");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).not.toContain("Old device capture failed");
});

it("preserves a new discovery warning when refresh replaces a device with an old capture error", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.capture).mockRejectedValue(new Error("Old capture failed"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  vi.mocked(api.list).mockResolvedValue({
    devices: [{ ...device, id: "replacement", booted: false }],
    errors: ["Discovery incomplete"],
  });
  await refreshDevices();
  await act(async () => vi.advanceTimersByTimeAsync(2999));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  await showDetails();
  expect(document.body.textContent).toContain("Discovery incomplete");
  expect(container.textContent).not.toContain("Old capture failed");
});

it("adds the visible device frame to the conversation for review without controlling the device", async () => {
  const api = makeApi();
  const onAddImage = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(createElement(DevicePanel, { api, onAddImage })));
  await clickButton("Add screenshot to chat for review");
  expect(onAddImage).toHaveBeenCalledExactlyOnceWith(
    device,
    expect.objectContaining({ base64: "frame", capturedAt: "now" }),
    "",
    undefined,
    "review",
  );
  expect(api.action).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Image added to draft.");
  await clickButton("Mark device screen");
  await clickButton("Annotation note");
  const input = document.querySelector<HTMLTextAreaElement>("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Check the title",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await clickButton("Add screenshot to chat for review");
  expect(onAddImage).toHaveBeenLastCalledWith(
    device,
    expect.objectContaining({ base64: "frame" }),
    "Check the title",
    undefined,
    "review",
  );
});

it("freezes the source frame while marking and never turns annotation gestures into device input", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const originalFrame = shownImage(container.querySelector("img"));
  let finishCapture!: (frame: DeviceFrame) => void;
  vi.mocked(api.capture).mockReturnValueOnce(
    new Promise((resolve) => {
      finishCapture = resolve;
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(api.capture).toHaveBeenCalledTimes(2);
  await clickButton("Mark device screen");
  await act(async () =>
    finishCapture({ mime: "image/png", base64: "later-live-frame", capturedAt: "later" }),
  );
  expect(container.querySelector(".device-panel-frame-state")).toBeNull();
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(button("Capture").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(button("Device text input").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  await clickButton("Add numbered pin");
  const canvas = container.querySelector<SVGSVGElement>(".image-annotation-canvas-layer")!;
  await act(async () =>
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(container.querySelector(".image-annotation-canvas-pin text")?.textContent).toBe("1");
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(api.capture).toHaveBeenCalledTimes(2);
  expect(shownImage(container.querySelector("img"))).toBe(originalFrame);
  expect(api.action).not.toHaveBeenCalled();
  await clickButton("Undo annotation");
  expect(container.querySelector(".image-annotation-canvas-pin")).toBeNull();
  await clickButton("Redo annotation");
  expect(container.querySelector(".image-annotation-canvas-pin text")?.textContent).toBe("1");
  await clickButton("Finish marking");
  expect(container.querySelector(".image-annotation-canvas-layer")).toBeNull();
  expect(button("Live view").getAttribute("aria-pressed")).toBe("false");
  expect(api.action).not.toHaveBeenCalled();
});

it("retains each device's frozen annotation and note when switching away and returning", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [device, { ...device, id: "second", name: "Second device" }],
    errors: [],
  });
  let frameNumber = 0;
  vi.mocked(api.capture).mockImplementation(async (id) => ({
    mime: "image/png",
    base64: `${id}-frame-${++frameNumber}`,
    capturedAt: `frame-${frameNumber}`,
  }));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const selectDevice = async (index: number) => {
    await act(async () => devicePicker().click());
    const options = document.querySelectorAll<HTMLButtonElement>('[role="option"]');
    await act(async () => options[index].click());
  };
  const annotationNote = () => document.querySelector<HTMLTextAreaElement>("textarea")!;
  const enterNote = async (text: string) =>
    act(async () => {
      const input = annotationNote();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        input,
        text,
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await clickButton("Mark device screen");
  const firstFrame = shownImage(container.querySelector("img"));
  await clickButton("Add numbered pin");
  await act(async () =>
    container
      .querySelector<SVGSVGElement>(".image-annotation-canvas-layer")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await clickButton("Annotation note");
  await enterNote("Keep this first-device note");
  await selectDevice(1);
  await clickButton("Mark device screen");
  expect(container.querySelector(".image-annotation-canvas-pin")).toBeNull();
  await clickButton("Annotation note");
  expect(annotationNote().value).toBe("");
  await enterNote("Second-device note");
  await selectDevice(0);
  await clickButton("Mark device screen");
  expect(shownImage(container.querySelector("img"))).toBe(firstFrame);
  expect(container.querySelector(".image-annotation-canvas-pin text")?.textContent).toBe("1");
  await clickButton("Annotation note");
  expect(annotationNote().value).toBe("Keep this first-device note");
  expect(api.action).not.toHaveBeenCalled();
});

it("maps tap and swipe from an automatically controlled screen to source pixels", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const image = container.querySelector("img")!;
  const preview = image.closest("button")!;
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 400 },
    naturalHeight: { configurable: true, value: 800 },
  });
  await act(async () => image.dispatchEvent(new Event("load")));
  Object.defineProperty(preview, "setPointerCapture", { configurable: true, value: vi.fn() });
  vi.spyOn(preview, "getBoundingClientRect").mockReturnValue({
    x: 10,
    y: 20,
    left: 10,
    top: 20,
    right: 210,
    bottom: 420,
    width: 200,
    height: 400,
    toJSON: () => ({}),
  });
  const pointer = async (type: string, x: number, y: number) =>
    act(async () =>
      image.dispatchEvent(
        new PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: y, bubbles: true }),
      ),
    );
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 60, 120);
  expect(api.action).toHaveBeenLastCalledWith(
    device.id,
    { type: "press", x: 100, y: 200 },
    "test-lease",
  );
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 160, 320);
  expect(api.action).toHaveBeenLastCalledWith(
    device.id,
    {
      type: "swipe",
      x: 100,
      y: 200,
      endX: 300,
      endY: 600,
    },
    "test-lease",
  );
  await pointer("pointerdown", 60, 120);
  await pointer("pointercancel", 60, 120);
  await pointer("pointerup", 160, 320);
  expect(api.action).toHaveBeenCalledTimes(2);
});

it("taps an iOS screen with its frame size only when the Host maps frames to points", async () => {
  const render = async (frameInput: boolean, failure?: Error) => {
    const api = makeApi();
    if (failure) vi.mocked(api.action).mockRejectedValueOnce(failure);
    vi.mocked(api.list).mockResolvedValue({
      devices: [{ ...device, platform: "ios" }],
      errors: [],
    });
    api.frameInputAvailable = vi.fn().mockResolvedValue(frameInput);
    await act(async () => root.render(createElement(DevicePanel, { api })));
    const image = container.querySelector("img")!;
    const preview = image.closest("button")!;
    Object.defineProperties(image, {
      naturalWidth: { configurable: true, value: 400 },
      naturalHeight: { configurable: true, value: 800 },
    });
    await act(async () => image.dispatchEvent(new Event("load")));
    Object.defineProperty(preview, "setPointerCapture", { configurable: true, value: vi.fn() });
    vi.spyOn(preview, "getBoundingClientRect").mockReturnValue({
      x: 10,
      y: 20,
      left: 10,
      top: 20,
      right: 210,
      bottom: 420,
      width: 200,
      height: 400,
      toJSON: () => ({}),
    });
    for (const type of ["pointerdown", "pointerup"])
      await act(async () =>
        image.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            button: 0,
            clientX: 60,
            clientY: 120,
            bubbles: true,
          }),
        ),
      );
    return api;
  };
  const older = await render(false);
  expect(older.action).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  root = createRoot(container);
  const current = await render(true);
  expect(current.action).toHaveBeenLastCalledWith(
    device.id,
    { type: "press", x: 100, y: 200, frame: { width: 400, height: 800 } },
    "test-lease",
  );
  await act(async () => root.unmount());
  root = createRoot(container);
  const rejected = await render(
    true,
    new Error(
      "RPC_WS_REMOTE: DEVICE_SCREEN_SIZE_UNAVAILABLE: Input was not sent. Xcode could not provide the simulator screen size. The operation outcome is unknown; refresh state before retrying.",
    ),
  );
  await showDetails();
  expect(rejected.action).toHaveBeenCalledTimes(1);
  expect(document.body.textContent).toContain("Input was not sent.");
  expect(document.body.textContent).not.toContain("outcome is unknown");
});

it("keeps the screen live while a tap is sent and sends following taps in order", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  const finishes: ((value: string) => void)[] = [];
  vi.mocked(api.action).mockImplementation(
    () => new Promise<string>((resolve) => finishes.push(resolve)),
  );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const image = container.querySelector("img")!;
  const preview = image.closest("button")!;
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 400 },
    naturalHeight: { configurable: true, value: 800 },
  });
  await act(async () => image.dispatchEvent(new Event("load")));
  Object.defineProperty(preview, "setPointerCapture", { configurable: true, value: vi.fn() });
  vi.spyOn(preview, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 200,
    bottom: 400,
    width: 200,
    height: 400,
    toJSON: () => ({}),
  });
  const tap = async (x: number, y: number) => {
    for (const type of ["pointerdown", "pointerup"])
      await act(async () =>
        image.dispatchEvent(
          new PointerEvent(type, {
            pointerId: 1,
            button: 0,
            clientX: x,
            clientY: y,
            bubbles: true,
          }),
        ),
      );
  };
  await tap(10, 10);
  expect(container.querySelector(".device-panel")!.getAttribute("aria-busy")).toBe("false");
  expect(image.classList.contains("host-frame-interactive")).toBe(true);
  expect(container.querySelector('[role="progressbar"]')).toBeNull();
  await tap(50, 50);
  expect(api.action).toHaveBeenCalledTimes(1);
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(api.capture).toHaveBeenCalledTimes(1);
  await act(async () => finishes[0]!("Done"));
  expect(api.action).toHaveBeenCalledTimes(2);
  expect(api.action).toHaveBeenLastCalledWith(
    device.id,
    { type: "press", x: 100, y: 100 },
    "test-lease",
  );
  await act(async () => finishes[1]!("Done"));
  // Once the queue drains, refresh without waiting for the next idle poll.
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(api.capture).toHaveBeenCalledTimes(2);
});

it("returns from annotation to pointer control without revoking the already enabled permission", async () => {
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await clickButton("Mark device screen");
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  await clickButton("Finish marking");
  expect(container.querySelector(".image-annotation-canvas-layer")).toBeNull();
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(false);
  await clickButton("Home");
  expect(api.action).toHaveBeenCalledWith(device.id, { type: "home" }, "test-lease");
  expect(api.releaseControl).not.toHaveBeenCalled();
});

it("restores a scoped annotation after remount without sharing its image, note or control permission with another scope", async () => {
  const draftScope = `annotation-remount-${crypto.randomUUID()}`;
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(), draftScope })));
  await clickButton("Mark device screen");
  const frozenFrame = shownImage(container.querySelector("img"));
  await clickButton("Add numbered pin");
  await act(async () =>
    container
      .querySelector<SVGSVGElement>(".image-annotation-canvas-layer")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await clickButton("Annotation note");
  await act(async () => {
    const note = document.querySelector<HTMLTextAreaElement>("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      note,
      "Keep through tool switches",
    );
    note.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => root.render(null));
  const restored = makeApi();
  vi.mocked(restored.capture).mockResolvedValue({
    mime: "image/png",
    base64: "fresh-after-remount",
    capturedAt: "later",
  });
  await act(async () => root.render(createElement(DevicePanel, { api: restored, draftScope })));
  expect(container.querySelector("img")!.getAttribute("src")).toContain("fresh-after-remount");
  await clickButton("Mark device screen");
  expect(shownImage(container.querySelector("img"))).toBe(frozenFrame);
  expect(container.querySelector(".image-annotation-canvas-pin text")?.textContent).toBe("1");
  expect(button("Undo annotation").disabled).toBe(false);
  await clickButton("Annotation note");
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe(
    "Keep through tool switches",
  );
  await act(async () => root.render(null));
  await act(async () =>
    root.render(
      createElement(DevicePanel, { api: makeApi(), draftScope: `${draftScope}-other-machine` }),
    ),
  );
  await clickButton("Mark device screen");
  expect(container.querySelector(".image-annotation-canvas-pin")).toBeNull();
  expect(button("Undo annotation").disabled).toBe(true);
  await clickButton("Annotation note");
  expect(document.querySelector<HTMLTextAreaElement>("textarea")!.value).toBe("");
  expect(restored.action).not.toHaveBeenCalled();
});

it("blocks screen gestures on a stale frame after another local action", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  const onAddDevice = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(createElement(DevicePanel, { api, onAddDevice })));
  const image = container.querySelector("img")!;
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 400 },
    naturalHeight: { configurable: true, value: 800 },
  });
  await act(async () => image.dispatchEvent(new Event("load", { bubbles: true })));
  vi.mocked(api.capture).mockRejectedValueOnce(new Error("Capture failed"));
  await clickButton("Capture");
  await openOptions();
  await clickButton("Add device to conversation");
  await act(async () =>
    image.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })),
  );
  expect(api.action).not.toHaveBeenCalled();
});

it("holds the unavailable-host control gate through a local draft action until a fresh capture succeeds", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  const onAddDevice = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(createElement(DevicePanel, { api, onAddDevice })));
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(false);
  vi.mocked(api.capture).mockRejectedValueOnce(
    new Error("RPC_HOST_UNAVAILABLE: host connection closed"),
  );
  await clickButton("Capture");
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(button("Device text input").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  await openOptions();
  await clickButton("Add device to conversation");
  expect(onAddDevice).toHaveBeenCalledOnce();
  expect(api.capture).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("Device added to draft.");
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(button("Device text input").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  let finishCapture!: (frame: DeviceFrame) => void;
  vi.mocked(api.capture).mockReturnValueOnce(
    new Promise((resolve) => {
      finishCapture = resolve;
    }),
  );
  await clickButton("Capture");
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  await act(async () =>
    finishCapture({
      mime: "image/png",
      base64: "verified-reconnected-frame",
      capturedAt: "reconnected",
    }),
  );
  expect(container.querySelector("img")!.getAttribute("src")).toContain(
    "verified-reconnected-frame",
  );
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(false);
  expect(button("Device text input").matches(':disabled, [aria-disabled="true"]')).toBe(false);
  expect(api.action).not.toHaveBeenCalled();
});

it("uses device defaults without booting or sending input", async () => {
  localStorage.setItem("bycoda.toolPreferences.deviceAutoLive.v1", "false");
  localStorage.setItem("bycoda.toolPreferences.devicePreviewScale.v1", "2");
  const api = makeApi();
  try {
    await act(async () => root.render(createElement(DevicePanel, { api })));
    const live = container.querySelector<HTMLButtonElement>(
      '[aria-pressed][aria-label="Live view"]',
    );
    expect(live?.getAttribute("aria-pressed")).toBe("false");
    expect(api.capture).not.toHaveBeenCalled();
    expect(api.start).not.toHaveBeenCalled();
    expect(api.claimControl).toHaveBeenCalledOnce();
    await clickButton("Zoom");
    expect(checkedMenuRow()).toBe("200%");
  } finally {
    localStorage.removeItem("bycoda.toolPreferences.deviceAutoLive.v1");
    localStorage.removeItem("bycoda.toolPreferences.devicePreviewScale.v1");
  }
});

it("keeps mounted live and zoom choices when settings change and another device is selected", async () => {
  const liveKey = "bycoda.toolPreferences.deviceAutoLive.v1";
  const scaleKey = "bycoda.toolPreferences.devicePreviewScale.v1";
  localStorage.setItem(liveKey, "false");
  localStorage.setItem(scaleKey, "2");
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [device, { ...device, id: "second" }],
    errors: [],
  });
  try {
    await act(async () => root.render(createElement(DevicePanel, { api })));
    localStorage.setItem(liveKey, "true");
    localStorage.setItem(scaleKey, "3");
    await clickButton("Zoom");
    await act(async () => menuRow("300%").click());
    await act(async () => devicePicker().click());
    const options = document.body.querySelectorAll<HTMLButtonElement>('[role="option"]');
    await act(async () => options[1].click());
    expect(
      container
        .querySelector('[aria-pressed][aria-label="Live view"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    await clickButton("Zoom");
    expect(checkedMenuRow()).toBe("300%");
    expect(api.claimControl).toHaveBeenLastCalledWith("second", expect.any(String));
  } finally {
    localStorage.removeItem(liveKey);
    localStorage.removeItem(scaleKey);
  }
});

it("keeps the mounted live default when a stopped device boots", async () => {
  const key = "bycoda.toolPreferences.deviceAutoLive.v1";
  localStorage.setItem(key, "false");
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({ devices: [{ ...device, booted: false }], errors: [] });
  try {
    await act(async () => root.render(createElement(DevicePanel, { api })));
    localStorage.setItem(key, "true");
    await act(async () => button("Start emulator").click());
    expect(
      container
        .querySelector('[aria-pressed][aria-label="Live view"]')
        ?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(api.capture).not.toHaveBeenCalled();
  } finally {
    localStorage.removeItem(key);
  }
});

it("sends the first drag directly while an agent holds control and keeps it through handoff", async () => {
  const api = makeApi();
  api.touch = vi.fn().mockResolvedValue(undefined);
  vi.mocked(api.status).mockResolvedValue(touchStatus);
  const heldBy = { kind: "session", sessionId: "work" } as const;
  vi.mocked(api.controlStatus!).mockResolvedValue({ deviceId: device.id, busy: true, heldBy });
  const { pointer } = await mountTouchPreview(api);
  expect(api.claimControl).not.toHaveBeenCalled();
  expect(button("Take over")).toBeUndefined();
  await pointer("pointerdown", 110, 220);
  expect(api.claimControl).toHaveBeenCalledWith(device.id, expect.any(String), heldBy);
  await pointer("pointermove", 110, 200);
  await pointer("pointerup", 110, 180);
  expect(vi.mocked(api.touch).mock.calls.map(([, touch]) => touch.phase)).toEqual([
    "down",
    "move",
    "up",
  ]);
  expect(api.action).not.toHaveBeenCalled();
  await act(async () => button("Home").click());
  expect(api.action).toHaveBeenCalledWith(device.id, { type: "home" }, "test-lease");
});

it("waits for competing control and claims when ownership becomes available", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.controlStatus!).mockResolvedValue({ deviceId: device.id, busy: true });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(container.textContent).toContain("Device control held by another controller");
  expect(button("Take over")).toBeUndefined();
  expect(api.claimControl).not.toHaveBeenCalled();
  vi.mocked(api.controlStatus!).mockResolvedValue({ deviceId: device.id, busy: false });
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(api.claimControl).toHaveBeenCalledOnce();
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(false);
});

it("releases a claim that arrives after the Devices panel is hidden", async () => {
  const api = makeApi();
  let resolveClaim!: (
    lease: Awaited<ReturnType<NonNullable<DevicePanelApi["claimControl"]>>>,
  ) => void;
  vi.mocked(api.claimControl!).mockReturnValueOnce(
    new Promise((resolve) => {
      resolveClaim = resolve;
    }),
  );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => root.render(createElement(DevicePanel, { api, active: false })));
  await act(async () =>
    resolveClaim({ deviceId: device.id, leaseId: "late", expiresAt: Date.now() + 60000 }),
  );
  expect(api.releaseControl).toHaveBeenCalledWith(device.id, "late");
  expect(api.action).not.toHaveBeenCalled();
});

it("keeps device control through transient control-status failures and drops it after consecutive ones", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const controlEnabled = () => !button("Home").matches(':disabled, [aria-disabled="true"]');
  const poll = () => act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(controlEnabled()).toBe(true);
  vi.mocked(api.controlStatus!).mockRejectedValue(new Error("transient"));
  await poll();
  await poll();
  expect(controlEnabled()).toBe(true);
  // A successful read resets the failure run.
  vi.mocked(api.controlStatus!).mockResolvedValue({ deviceId: device.id, busy: true });
  await poll();
  vi.mocked(api.controlStatus!).mockRejectedValue(new Error("transient"));
  await poll();
  await poll();
  expect(controlEnabled()).toBe(true);
  await poll();
  expect(controlEnabled()).toBe(false);
});

const touchStatus: DeviceHostStatus = { ...status, touchProtocol: 1 };
const settle = () => act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
// The preview is 200x400 at (10, 20); its source is 400x800.
const mountTouchPreview = async (api: DevicePanelApi) => {
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const image = container.querySelector("img")!;
  const preview = image.closest("button")!;
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 400 },
    naturalHeight: { configurable: true, value: 800 },
  });
  await act(async () => image.dispatchEvent(new Event("load")));
  Object.defineProperty(preview, "setPointerCapture", { configurable: true, value: vi.fn() });
  vi.spyOn(preview, "getBoundingClientRect").mockReturnValue({
    x: 10,
    y: 20,
    left: 10,
    top: 20,
    right: 210,
    bottom: 420,
    width: 200,
    height: 400,
    toJSON: () => ({}),
  });
  const pointer = async (type: string, x: number, y: number) =>
    act(async () =>
      image.dispatchEvent(
        new PointerEvent(type, { pointerId: 1, button: 0, clientX: x, clientY: y, bubbles: true }),
      ),
    );
  return { image, pointer };
};
it("refreshes after a tap without paying the fallback capture gap twice", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  const { pointer } = await mountTouchPreview(api);
  await act(async () => vi.advanceTimersByTimeAsync(180));
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 60, 120);
  await act(async () => vi.advanceTimersByTimeAsync(16));
  expect(api.capture).toHaveBeenCalledTimes(2);
});

it("lets taps and typing pass a slow preview and discards the pre-input frame", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  const { pointer, image } = await mountTouchPreview(api);
  let finish!: (frame: DeviceFrame) => void;
  vi.mocked(api.capture).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(api.capture).toHaveBeenCalledTimes(2);
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 60, 120);
  await act(async () =>
    image
      .closest("button")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "5", bubbles: true })),
  );
  expect(vi.mocked(api.action).mock.calls.map((call) => call[1])).toEqual([
    { type: "press", x: 100, y: 200 },
    { type: "type", text: "5" },
  ]);
  await act(async () => finish({ mime: "image/png", base64: "outdated", capturedAt: "before" }));
  expect(image.getAttribute("src")).not.toContain("outdated");
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(api.capture).toHaveBeenCalledTimes(3);
});

it("maps a scaled preview to full device pixels without shrinking explicit captures", async () => {
  const api = makeApi();
  api.capturePreview = vi.fn().mockResolvedValue({
    mime: "image/png",
    base64: "preview",
    capturedAt: "now",
    sourceWidth: 1200,
    sourceHeight: 2400,
  });
  const { pointer } = await mountTouchPreview(api);
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 60, 120);
  expect(api.action).toHaveBeenCalledWith(
    device.id,
    { type: "press", x: 300, y: 600 },
    "test-lease",
  );
  expect(api.capture).not.toHaveBeenCalled();
  await clickButton("Capture");
  expect(api.capture).toHaveBeenCalledWith(device.id);
});

it("sends a live touch before the outstanding preview returns and ignores its late failure", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValue(touchStatus);
  api.touch = vi.fn().mockResolvedValue(undefined);
  const { pointer } = await mountTouchPreview(api);
  let fail!: (error: Error) => void;
  vi.mocked(api.capture).mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  await act(async () => vi.advanceTimersByTimeAsync(350));
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 60, 120);
  expect(vi.mocked(api.touch).mock.calls.map(([, touch]) => touch.phase)).toEqual(["down", "up"]);
  await act(async () => fail(new Error("old capture failed")));
  expect(container.querySelector("[data-device-interactive]")).not.toBeNull();
});

it("keeps typing on a paused preview while the previous input's still is pending", async () => {
  const api = makeApi();
  const { pointer, image } = await mountTouchPreview(api);
  await clickButton("Live view");
  let finish!: (frame: DeviceFrame) => void;
  vi.mocked(api.capture).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 60, 120);
  await act(async () =>
    image
      .closest("button")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "7", bubbles: true })),
  );
  expect(api.action).toHaveBeenLastCalledWith(device.id, { type: "type", text: "7" }, "test-lease");
  expect(api.capture).toHaveBeenCalledTimes(2);
  await act(async () => finish({ mime: "image/png", base64: "outdated", capturedAt: "before" }));
  expect(image.getAttribute("src")).not.toContain("outdated");
  expect(api.capture).toHaveBeenCalledTimes(3);
});

it("keeps focus after a tap and sends typed digits, spaces and editing keys in order", async () => {
  const api = makeApi();
  const { pointer, image } = await mountTouchPreview(api);
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 60, 120);
  const preview = image.closest("button")!;
  expect(document.activeElement).toBe(preview);
  const key = (key: string, ctrlKey = false) =>
    preview.dispatchEvent(
      new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }),
    );
  await act(async () => {
    for (const digit of "123 45") expect(key(digit)).toBe(false);
    expect(key("Backspace")).toBe(false);
    expect(key("Enter")).toBe(false);
    expect(key("a", true)).toBe(true);
    expect(key("Tab")).toBe(true);
  });
  expect(vi.mocked(api.action).mock.calls.map((call) => call[1])).toEqual([
    { type: "press", x: 100, y: 200 },
    { type: "type", text: "123 45" },
    { type: "key", key: "backspace" },
    { type: "key", key: "enter" },
  ]);
});

it("sends Enter while typing on an iOS screen and never taps for an editing key", async () => {
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValue({ ...status, platform: "darwin" });
  vi.mocked(api.list).mockResolvedValue({ devices: [{ ...device, platform: "ios" }], errors: [] });
  api.frameInputAvailable = vi.fn().mockResolvedValue(true);
  const { image } = await mountTouchPreview(api);
  const preview = image.closest("button")!;
  await act(async () => {
    for (const key of ["a", "Backspace", "Enter"])
      preview.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  expect(vi.mocked(api.action).mock.calls.map((call) => call[1])).toEqual([
    { type: "type", text: "a" },
    { type: "key", key: "enter" },
  ]);
});

const makeTouchApi = () => {
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValue(touchStatus);
  const answers: Array<{ resolve: () => void; reject: (cause: unknown) => void }> = [];
  api.touch = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        answers.push({ resolve, reject });
      }),
  );
  const answer = async (index: number) => {
    answers[index]!.resolve();
    await settle();
  };
  const phases = () => vi.mocked(api.touch!).mock.calls.map(([, touch]) => touch.phase);
  return { api, answers, answer, phases };
};

it("follows the pointer as one live touch with normalized, coalesced, ordered requests", async () => {
  const { api, answer, phases } = makeTouchApi();
  const { pointer } = await mountTouchPreview(api);
  await pointer("pointerdown", 60, 120);
  await settle();
  expect(api.touch).toHaveBeenLastCalledWith(
    device.id,
    { phase: "down", x: 0.25, y: 0.25 },
    "test-lease",
  );
  await pointer("pointermove", 110, 220);
  await pointer("pointermove", 160, 320);
  expect(phases()).toEqual(["down"]);
  await answer(0);
  expect(api.touch).toHaveBeenLastCalledWith(
    device.id,
    { phase: "move", x: 0.75, y: 0.75 },
    "test-lease",
  );
  // Past the edge clamps to the screen; the pending move is replaced by the final position.
  await pointer("pointermove", 100, 120);
  await pointer("pointerup", 900, 420);
  await answer(1);
  expect(phases()).toEqual(["down", "move", "up"]);
  expect(api.touch).toHaveBeenLastCalledWith(device.id, { phase: "up", x: 1, y: 1 }, "test-lease");
  await answer(2);
  expect(api.action).not.toHaveBeenCalled();
});

it("holds a stationary touch without needing any pointer move", async () => {
  const { api, answer, phases } = makeTouchApi();
  const { pointer } = await mountTouchPreview(api);
  await pointer("pointerdown", 60, 120);
  await answer(0);
  await settle();
  expect(phases()).toEqual(["down"]);
  await pointer("pointerup", 60, 120);
  expect(phases()).toEqual(["down", "up"]);
});

it.each([
  ["a Host without the touch protocol", { ...status }, true],
  ["an API without touch", touchStatus, false],
])("keeps press and swipe for %s", async (_name, hostStatus, withTouch) => {
  const { api } = makeTouchApi();
  vi.mocked(api.status).mockResolvedValue(hostStatus);
  if (!withTouch) delete api.touch;
  const { pointer } = await mountTouchPreview(api);
  await pointer("pointerdown", 60, 120);
  await pointer("pointerup", 60, 120);
  await settle();
  expect(api.action).toHaveBeenLastCalledWith(
    device.id,
    { type: "press", x: 100, y: 200 },
    "test-lease",
  );
  if (withTouch) expect(api.touch).not.toHaveBeenCalled();
});

it("cancels a live touch on lost capture and never replays it as a gesture", async () => {
  const { api, answer, phases } = makeTouchApi();
  const { pointer, image } = await mountTouchPreview(api);
  await pointer("pointerdown", 60, 120);
  await answer(0);
  await act(async () =>
    image.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 1, bubbles: true })),
  );
  await pointer("pointerup", 60, 120);
  await settle();
  expect(phases()).toEqual(["down", "cancel"]);
  await answer(1);
  expect(api.action).not.toHaveBeenCalled();
});

it("does not replay a live touch as a gesture after an uncertain down", async () => {
  const { api, answers, phases } = makeTouchApi();
  const { pointer } = await mountTouchPreview(api);
  await pointer("pointerdown", 60, 120);
  await settle();
  await pointer("pointerup", 60, 120);
  answers[0]!.reject(new Error("RPC_WS_DEADLINE"));
  await settle();
  expect(phases()).toEqual(["down", "cancel"]);
  answers[1]!.resolve();
  await settle();
  expect(api.action).not.toHaveBeenCalled();
  expect(api.touch).toHaveBeenCalledTimes(2);
});

it("cancels on hide and releases control only after the touch has ended", async () => {
  const { api, answer, phases } = makeTouchApi();
  const { pointer } = await mountTouchPreview(api);
  await pointer("pointerdown", 60, 120);
  await settle();
  await act(async () => root.render(createElement(DevicePanel, { api, active: false })));
  await settle();
  expect(api.releaseControl).not.toHaveBeenCalled();
  await answer(0);
  expect(phases()).toEqual(["down", "cancel"]);
  expect(api.releaseControl).not.toHaveBeenCalled();
  await answer(1);
  expect(api.releaseControl).toHaveBeenCalledWith(device.id, "test-lease");
  expect(vi.mocked(api.touch!).mock.invocationCallOrder[1]!).toBeLessThan(
    vi.mocked(api.releaseControl!).mock.invocationCallOrder[0]!,
  );
});

it("sends nothing when the gesture is cancelled before its turn", async () => {
  const { api, phases } = makeTouchApi();
  let finishAction!: (value: string) => void;
  vi.mocked(api.action).mockReturnValue(
    new Promise<string>((resolve) => {
      finishAction = resolve;
    }),
  );
  const { pointer, image } = await mountTouchPreview(api);
  // A keyboard press is already on its way, so the touch waits behind it.
  await act(async () =>
    image
      .closest("button")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await settle();
  expect(api.action).toHaveBeenCalledTimes(1);
  await pointer("pointerdown", 60, 120);
  await settle();
  expect(phases()).toEqual([]);
  await pointer("pointercancel", 60, 120);
  await act(async () => finishAction("Done"));
  await settle();
  expect(phases()).toEqual([]);
});

it("focuses the requested emulator instead of defaulting to a connected physical phone", async () => {
  const phone = {
    id: "R3CX207HKKD",
    name: "SM S928B",
    platform: "android" as const,
    version: "Android",
    booted: true,
    physical: true,
  };
  const emulator = {
    id: "emulator-5554",
    name: "Bycoda_Mobile_Lab",
    platform: "android" as const,
    version: "Android",
    booted: true,
    physical: false,
  };
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({ devices: [phone, emulator], errors: [] });
  await act(async () =>
    root.render(
      createElement(DevicePanel, {
        api,
        deviceRequest: { id: "open-1", deviceId: "emulator-5554" },
      }),
    ),
  );
  await settle();
  expect(api.capture).toHaveBeenCalledWith("emulator-5554");
  expect(api.capture).not.toHaveBeenCalledWith("R3CX207HKKD");
});

it("switches an already-open panel from a physical phone to a newly booted requested emulator", async () => {
  const phone = {
    id: "R3CX207HKKD",
    name: "SM S928B",
    platform: "android" as const,
    version: "Android",
    booted: true,
    physical: true,
  };
  const stoppedEmulator = {
    id: "Bycoda_Mobile_Lab",
    name: "Bycoda_Mobile_Lab",
    platform: "android" as const,
    version: "Android",
    booted: false,
    physical: false,
  };
  const bootedEmulator = {
    id: "emulator-5554",
    name: "Bycoda_Mobile_Lab",
    platform: "android" as const,
    version: "Android",
    booted: true,
    physical: false,
  };
  const api = makeApi();
  vi.mocked(api.list)
    .mockResolvedValueOnce({ devices: [phone, stoppedEmulator], errors: [] })
    .mockResolvedValueOnce({ devices: [phone, bootedEmulator], errors: [] });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  expect(api.capture).toHaveBeenCalledWith("R3CX207HKKD");
  vi.mocked(api.capture).mockClear();
  await act(async () =>
    root.render(
      createElement(DevicePanel, {
        api,
        deviceRequest: { id: "open-2", deviceId: "emulator-5554" },
      }),
    ),
  );
  await settle();
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(api.capture).toHaveBeenCalledWith("emulator-5554");
});

// A button with a loading label carries both texts, so match the start. The focused button
// shows the reason in its open hint instead of `aria-description`.
const disabledReason = (name: string) => {
  const node = [...document.body.querySelectorAll("button")].find((value) =>
    (value.getAttribute("aria-label") ?? value.textContent)?.startsWith(name),
  )!;
  return (
    node.getAttribute("aria-description") ??
    document.getElementById(node.getAttribute("aria-describedby") ?? "")?.textContent
  );
};
const busyReason = "Wait for the current device operation to finish";

it("says on each setup button what the computer lacks", async () => {
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValue({
    ...status,
    running: false,
    installed: false,
    platforms: [{ platform: "android", available: false }],
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await clickButton("Setup and access");
  expect(disabledReason("Set up device tools")).toBe(
    "No Android or iOS tools were found on that computer.",
  );
  expect(disabledReason("Start device service")).toBe("Install the device tools first.");
});

it("says a setup button waits while another device action runs", async () => {
  const api = makeApi();
  vi.mocked(api.action).mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => button("Home").click());
  await openSetup();
  for (const name of ["Refresh status", "Update setup", "Stop device service"])
    expect(disabledReason(name)).toBe(busyReason);
});

it("names a start or stop that the device service state already covers", () => {
  expect(setupActionReasons({ installed: true, running: true }, true).start).toBe(
    "The device service is already running.",
  );
  expect(setupActionReasons({ installed: true, running: false }, true).stop).toBe(
    "The device service is not running.",
  );
});
