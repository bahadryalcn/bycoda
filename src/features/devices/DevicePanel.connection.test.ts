// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DevicePanel } from "./DevicePanel";
import type { DeviceHostStatus, DevicePanelApi } from "./types";

vi.mock("../../shared/lib/imageBlob", async () => {
  const { readableImageBlob } = await import("../../shared/lib/imageBlob.test-support");
  return readableImageBlob;
});

const UNSENT = "Machine is unreachable right now: a connection attempt is in progress.";
const UNKNOWN =
  "RPC_WS_INTERRUPTED: Host connection ended before the result was known. The operation outcome is unknown; refresh state before retrying.";
const WAITING = "Waiting for the connection to this computer";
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
const makeApi = (): DevicePanelApi => ({
  status: vi.fn().mockResolvedValue(status),
  setup: vi.fn().mockResolvedValue(status),
  start: vi.fn().mockResolvedValue(status),
  stop: vi.fn().mockResolvedValue({ ...status, running: false }),
  list: vi.fn().mockResolvedValue({ devices: [device], errors: [] }),
  boot: vi.fn().mockResolvedValue(device),
  capture: vi.fn().mockResolvedValue({ mime: "image/png", base64: "frame", capturedAt: "now" }),
  action: vi.fn().mockResolvedValue("Done"),
  controlStatus: vi.fn(async (deviceId) => ({ deviceId, busy: false })),
  claimControl: vi.fn(async (deviceId) => ({
    deviceId,
    leaseId: "test-lease",
    expiresAt: Number.MAX_SAFE_INTEGER,
  })),
  releaseControl: vi.fn(async () => ({ released: true as const })),
});

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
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
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const render = async (api: DevicePanelApi) => {
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await advance(0);
};
const pressHome = () =>
  act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Home"]')!.click());
const homeCalls = (api: DevicePanelApi) =>
  vi.mocked(api.action).mock.calls.filter(([, command]) => command.type === "home").length;

it("rides out a short connection loss without showing an error", async () => {
  const api = makeApi();
  await render(api);
  vi.mocked(api.action).mockRejectedValueOnce(UNSENT);
  await pressHome();
  expect(container.textContent).not.toContain(WAITING);
  await advance(1_000);
  expect(homeCalls(api)).toBe(2);
  expect(container.textContent).not.toContain(WAITING);
});

it("removes the connection error by itself when the Host answers again", async () => {
  const api = makeApi();
  await render(api);
  vi.mocked(api.action).mockRejectedValueOnce(UNKNOWN);
  await pressHome();
  expect(container.textContent).toContain(WAITING);
  // The first check still finds the connection down, so the error stays.
  vi.mocked(api.capture).mockRejectedValue(UNSENT);
  await advance(3_500);
  expect(container.textContent).toContain(WAITING);
  vi.mocked(api.capture).mockResolvedValue({
    mime: "image/png",
    base64: "back",
    capturedAt: "later",
  });
  await advance(12_000);
  expect(container.textContent).not.toContain(WAITING);
  // Its outcome is unknown: the input itself is never repeated.
  expect(homeCalls(api)).toBe(1);
});

it("keeps an error that is not about the connection", async () => {
  const api = makeApi();
  await render(api);
  vi.mocked(api.action).mockRejectedValueOnce(new Error("Host rejected request: No such app"));
  await pressHome();
  await advance(10_000);
  expect(container.textContent).toContain("Device action failed");
});

it("says how to allow input when the phone refuses it", async () => {
  const api = makeApi();
  await render(api);
  vi.mocked(api.action).mockRejectedValueOnce(
    "RPC_WS_REMOTE: DEVICE_INPUT_NOT_ALLOWED: The phone refused input from this computer.",
  );
  await pressHome();
  const alert = container.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("The phone blocks control from this computer");
  expect(alert.textContent).toContain("USB debugging (Security settings)");
  expect(alert.textContent).not.toContain("INPUT_NOT_ALLOWED");
});

const mountPreview = async (api: DevicePanelApi) => {
  await render(api);
  const image = container.querySelector("img")!;
  const preview = image.closest("button")!;
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 400 },
    naturalHeight: { configurable: true, value: 800 },
  });
  await act(async () => image.dispatchEvent(new Event("load")));
  Object.defineProperty(preview, "setPointerCapture", { configurable: true, value: vi.fn() });
  vi.spyOn(preview, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 200, 400));
  const pointer = (type: string, at: number) =>
    act(async () =>
      image.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 1,
          button: 0,
          clientX: at,
          clientY: at,
          bubbles: true,
        }),
      ),
    );
  const tap = async (at: number) => {
    await pointer("pointerdown", at);
    await pointer("pointerup", at);
  };
  return { pointer, tap };
};
const pressedAt = (api: DevicePanelApi) =>
  vi.mocked(api.action).mock.calls.map(([, command]) => command.type === "press" && command.x);

it("delivers taps made during a short connection loss in order", async () => {
  const api = makeApi();
  const { tap } = await mountPreview(api);
  vi.mocked(api.action).mockRejectedValueOnce(UNSENT);
  await tap(10);
  await tap(50);
  expect(pressedAt(api)).toEqual([20]);
  await advance(300);
  expect(pressedAt(api)).toEqual([20, 20, 100]);
});

it("starts a live touch late but never resumes one that lost its connection", async () => {
  const api = makeApi();
  vi.mocked(api.status).mockResolvedValue({ ...status, touchProtocol: 1 });
  api.touch = vi.fn().mockResolvedValue(undefined).mockRejectedValueOnce(UNSENT);
  const phases = () => vi.mocked(api.touch!).mock.calls.map(([, touch]) => touch.phase);
  const { pointer, tap } = await mountPreview(api);
  await tap(10);
  await advance(300);
  expect(phases()).toEqual(["down", "down", "up"]);
  vi.mocked(api.touch).mockClear();
  await pointer("pointerdown", 10);
  vi.mocked(api.touch).mockRejectedValueOnce(UNSENT);
  await pointer("pointermove", 60);
  await advance(2_000);
  expect(phases()).toEqual(["down", "move", "cancel"]);
});

it("drops input queued behind one that could not be delivered", async () => {
  const api = makeApi();
  const { tap } = await mountPreview(api);
  vi.mocked(api.action).mockRejectedValue(UNSENT);
  await tap(10);
  await tap(50);
  await advance(3_100);
  expect(pressedAt(api).length).toBeGreaterThan(1);
  expect(new Set(pressedAt(api))).toEqual(new Set([20]));
  // The next tap, made after the error, is delivered normally.
  vi.mocked(api.action).mockResolvedValue("Done");
  await tap(100);
  expect(api.action).toHaveBeenLastCalledWith(
    device.id,
    { type: "press", x: 200, y: 200 },
    "test-lease",
  );
});
