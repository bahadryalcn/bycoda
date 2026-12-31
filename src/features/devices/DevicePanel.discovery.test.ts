// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LOADING_DELAY_MS } from "../../shared/hooks/useDelayedVisible";
import { DevicePanel } from "./DevicePanel";
import type { DeviceHostStatus, DevicePanelApi } from "./types";
import {
  readToolsDraftTransfer,
  restoreToolsDraftTransfer,
} from "../host-tools/toolsDraftTransfer";

const status: DeviceHostStatus = {
  running: true,
  installed: true,
  agentInstalled: true,
  controlProtocol: 1,
  platform: "win32",
  platforms: [{ platform: "android", available: true }],
};
const first = {
  id: "first",
  name: "First phone",
  platform: "android" as const,
  version: "16",
  booted: true,
  physical: true,
};
const second = { ...first, id: "second", name: "Second phone", physical: false };
const frame = {
  mime: "image/png" as const,
  base64: "retained-second",
  capturedAt: "2026-11-13T00:00:00Z",
};
const makeApi = (): DevicePanelApi => ({
  status: vi.fn().mockResolvedValue(status),
  setup: vi.fn().mockResolvedValue(status),
  start: vi.fn().mockResolvedValue(status),
  stop: vi.fn().mockResolvedValue({ ...status, running: false }),
  list: vi.fn().mockResolvedValue({ devices: [first, second], errors: [] }),
  boot: vi.fn().mockResolvedValue(second),
  capture: vi.fn().mockResolvedValue(frame),
  action: vi.fn().mockResolvedValue("Done"),
  claimControl: vi.fn(),
});
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find(
    (element) => (element.getAttribute("aria-label") ?? element.textContent) === label,
  )!;
const click = (label: string) => act(async () => button(label).click());
const picker = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label^="Selected device:"]')!;
/** While a device shows, refresh sits in the device list the rail opens. */
const refreshDevices = async () => {
  await act(async () => picker().click());
  await click("Refresh devices");
};
function restore() {
  const scope = { cwd: "/repo", sessionId: crypto.randomUUID(), targetValue: "project" };
  restoreToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue, {
    device: {
      selected: second.id,
      app: "saved.app",
      text: "Unsent Turkish taslak 🧭",
      zoom: 1,
      annotating: true,
      annotationTool: "pin",
      annotations: {
        [second.id]: {
          frame,
          document: { marks: [] },
          undo: [],
          redo: [],
          comment: "Retained note",
        },
      },
    },
  });
  return scope;
}

it("follows the requested emulator instead of the first connected phone", async () => {
  const api = makeApi();
  const scope = { cwd: "/repo", sessionId: crypto.randomUUID(), targetValue: "project" };
  const selected = () =>
    readToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue)?.device?.selected;
  await act(async () => root.render(createElement(DevicePanel, { api, transferScope: scope })));
  expect(selected()).toBe(first.id);
  await act(async () =>
    root.render(
      createElement(DevicePanel, {
        api,
        transferScope: scope,
        deviceRequest: { id: "show", deviceId: second.id },
      }),
    ),
  );
  expect(selected()).toBe(second.id);
  expect(api.boot).not.toHaveBeenCalled();
});

it("follows an emulator whose id changes when it starts or stops outside the panel", async () => {
  const api = makeApi();
  const scope = { cwd: "/repo", sessionId: crypto.randomUUID(), targetValue: "project" };
  const retained = () =>
    readToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue)?.device;
  const stopped = { ...second, id: "Test_Phone", name: "Test_Phone", booted: false };
  const running = { ...stopped, id: "emulator-5554", booted: true };
  vi.mocked(api.list).mockResolvedValue({ devices: [stopped], errors: [] });
  restoreToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue, {
    device: {
      selected: stopped.id,
      app: "",
      text: "Unsent text",
      zoom: 1,
      annotations: {},
    },
  });
  await act(async () => root.render(createElement(DevicePanel, { api, transferScope: scope })));
  expect(retained()?.selected).toBe(stopped.id);
  vi.mocked(api.list).mockResolvedValue({ devices: [first, running], errors: [] });
  await refreshDevices();
  expect(retained()).toMatchObject({ selected: running.id, text: "Unsent text" });
  expect(picker().getAttribute("aria-label")).toContain(running.name);
  vi.mocked(api.list).mockResolvedValue({ devices: [first, stopped], errors: [] });
  await refreshDevices();
  expect(retained()).toMatchObject({ selected: stopped.id, text: "Unsent text" });
});

it("retains the restored target and frame through pending and failed status, then discovers that target", async () => {
  vi.useFakeTimers();
  const scope = restore();
  const api = makeApi();
  let reject!: (error: Error) => void;
  vi.mocked(api.status)
    .mockReturnValueOnce(
      new Promise((_, fail) => {
        reject = fail;
      }),
    )
    .mockRejectedValueOnce(new Error("Status unavailable"));
  await act(async () => root.render(createElement(DevicePanel, { api, transferScope: scope })));
  const retained = () =>
    readToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue)!.device;
  expect(retained()).toMatchObject({ selected: second.id, text: "Unsent Turkish taslak 🧭" });
  expect(retained()!.annotations[second.id].frame).toEqual(frame);
  await act(async () => reject(new Error("Status unavailable")));
  expect(retained()!.selected).toBe(second.id);
  expect(api.list).not.toHaveBeenCalled();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  await click("Try again");
  expect(retained()!.selected).toBe(second.id);
  expect(picker().getAttribute("aria-label")).toContain("Second phone");
  expect(api.claimControl).not.toHaveBeenCalled();
});

it("keeps confirmed stopped-runtime cleanup without discarding the annotation draft", async () => {
  const scope = restore();
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValue({ ...status, running: false });
  await act(async () => root.render(createElement(DevicePanel, { api, transferScope: scope })));
  const retained = readToolsDraftTransfer(scope.cwd, scope.sessionId, scope.targetValue)!.device!;
  expect(retained.selected).toBe("");
  expect(retained.annotations[second.id].frame).toEqual(frame);
  expect(api.list).not.toHaveBeenCalled();
  expect(api.claimControl).not.toHaveBeenCalled();
});

it("shows an unknown discovery count while pending or failed, and zero only after a successful empty list", async () => {
  const api = makeApi();
  let reject!: (error: Error) => void;
  vi.mocked(api.list).mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await click("Device options");
  await click("Setup and access");
  const summary = () => document.querySelector(".device-panel-setup-summary")!.textContent;
  expect(summary()).not.toContain("0 devices found");
  expect(summary()).toContain("Devices, Unknown");
  await act(async () => reject(new Error("Discovery unavailable")));
  if (!document.querySelector(".device-panel-setup-summary")) {
    await click("Device options");
    await click("Setup and access");
  }
  expect(summary()).not.toContain("0 devices found");
  expect(summary()).toContain("Devices, Unknown");
  vi.mocked(api.list).mockResolvedValue({ devices: [], errors: [] });
  await click("Refresh devices");
  if (!document.querySelector(".device-panel-setup-summary")) {
    await click("Device options");
    await click("Setup and access");
  }
  expect(summary()).toContain("0 devices found");
});

it("uses singular copy for exactly one discovered device", async () => {
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({ devices: [second], errors: [] });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await click("Device options");
  await click("Setup and access");
  const summary = document.querySelector(".device-panel-setup-summary")!.textContent;
  expect(summary).toContain("1 device found");
  expect(summary).not.toContain("1 devices found");
});

it("keeps a transient opening discovery failure quiet and retries automatically", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.list).mockRejectedValueOnce(
    new Error("RPC_HOST_UNAVAILABLE: host connection closed"),
  );
  await act(async () => root.render(createElement(DevicePanel, { api })));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(LOADING_DELAY_MS));
  expect(
    container.querySelectorAll('[role="status"][aria-label="Loading devices…"][aria-busy="true"]'),
  ).toHaveLength(1);
  expect(container.textContent).not.toContain("Loading devices…");
  expect(container.textContent).not.toContain("The device connection is unavailable");
  await act(async () => vi.advanceTimersByTimeAsync(2000));
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(picker().getAttribute("aria-label")).toContain("First phone");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("The device connection is unavailable");
});

it.each(["partial", "transport"])(
  "quietly retries a %s failure on manual refresh",
  async (kind) => {
    vi.useFakeTimers();
    const api = makeApi();
    await act(async () => root.render(createElement(DevicePanel, { api })));
    if (kind === "partial")
      vi.mocked(api.list).mockResolvedValueOnce({
        devices: [first],
        errors: ["adb: cannot connect to daemon"],
      });
    else
      vi.mocked(api.list).mockRejectedValueOnce(
        new Error("RPC_HOST_UNAVAILABLE: host connection closed"),
      );
    await refreshDevices();
    expect(container.querySelector('[role="alert"]')).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(api.list).toHaveBeenCalledTimes(3);
    expect(picker().getAttribute("aria-label")).toContain("First phone");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  },
);

it("follows a discovery that is still running without reporting a failure", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.list).mockResolvedValue({
    devices: [first],
    errors: [
      "Optional hub device discovery is still running; refresh to include its results.",
      "Native device discovery is still running; refresh to include its results.",
    ],
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  // Slow sources can stay behind for as long as the hub's own 20 s deadline.
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("Could not load devices");
  expect(picker().getAttribute("aria-label")).toContain("First phone");
  vi.mocked(api.list).mockResolvedValue({ devices: [first, second], errors: [] });
  // The Host keeps a finished discovery for one second, so the next read must come sooner.
  await act(async () => vi.advanceTimersByTimeAsync(900));
  await act(async () => picker().click());
  expect(document.body.textContent).toContain("Second phone");
  const reads = vi.mocked(api.list).mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(10_000));
  expect(api.list).toHaveBeenCalledTimes(reads);
});

it("reports a connection that fails while a discovery is still running", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  vi.mocked(api.list)
    .mockResolvedValueOnce({
      devices: [first],
      errors: ["Native device discovery is still running; refresh to include its results."],
    })
    .mockRejectedValue(new Error("RPC_HOST_UNAVAILABLE: host connection closed"));
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => vi.advanceTimersByTimeAsync(900));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(3_000));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load devices",
  );
  expect(picker().getAttribute("aria-label")).toContain("First phone");
});

it("shows the discovery error after three seconds and clears it after a successful refresh", async () => {
  vi.useFakeTimers();
  const api = makeApi();
  const failure = new Error("RPC_HOST_UNAVAILABLE: host connection closed");
  vi.mocked(api.list).mockRejectedValueOnce(failure).mockRejectedValueOnce(failure);
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () => vi.advanceTimersByTimeAsync(2999));
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not load devices",
  );
  expect(container.textContent).toContain("The device connection is unavailable");
  await click("Refresh devices");
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("The device connection is unavailable");
});
