// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DevicePanel } from "./DevicePanel";
import { trackObjectUrls } from "../../shared/lib/imageBlob.test-support";
import {
  DEVICE_MEDIA_CONTROL_KIND,
  DEVICE_MEDIA_FLAG_KEY,
  DEVICE_MEDIA_FLAG_RESET,
  DEVICE_MEDIA_VIDEO_HEADER_BYTES,
  DEVICE_MEDIA_VIDEO_KIND,
} from "./model/deviceMediaPacket";
import { DECODE_QUEUE_LIMIT } from "./model/liveStreamRecovery";
import type { DeviceHostStatus, DevicePanelApi, DeviceStreamChunk } from "./types";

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
// SPS, PPS and one IDR slice: a complete key picture.
const keyBytes = [
  0, 0, 0, 1, 0x67, 0x42, 0xc0, 0x2a, 0, 0, 0, 1, 0x68, 0xce, 1, 0, 0, 0, 1, 0x65, 0xb8, 0,
];
const keyPicture = btoa(keyBytes.map((value) => String.fromCharCode(value)).join(""));
const chunk = (value: Partial<DeviceStreamChunk>): DeviceStreamChunk => ({
  cursor: 0,
  reset: false,
  base64: "",
  width: 100,
  height: 200,
  ...value,
});
const makeApi = (stream: DevicePanelApi["stream"]): DevicePanelApi => ({
  status: vi.fn().mockResolvedValue(status),
  setup: vi.fn().mockResolvedValue(status),
  start: vi.fn().mockResolvedValue(status),
  stop: vi.fn().mockResolvedValue({ ...status, running: false }),
  list: vi.fn().mockResolvedValue({ devices: [device], errors: [] }),
  boot: vi.fn().mockResolvedValue(device),
  capture: vi.fn().mockResolvedValue({ mime: "image/png", base64: "frame", capturedAt: "now" }),
  stream,
  action: vi.fn().mockResolvedValue("Done"),
  controlStatus: vi.fn().mockResolvedValue({ deviceId: device.id, busy: false }),
  claimControl: vi.fn().mockResolvedValue({
    deviceId: device.id,
    leaseId: "test-lease",
    expiresAt: Date.now() + 60_000,
  }),
  releaseControl: vi.fn().mockResolvedValue({ released: true }),
});

/** Minimal WebCodecs stand-in: every decoded chunk yields one picture. */
class FakeVideoDecoder {
  static configured: string[] = [];
  static configs: Array<{
    codec: string;
    optimizeForLatency?: boolean;
    hardwareAcceleration?: string;
  }> = [];
  static decoded: string[] = [];
  static instances = 0;
  static resets = 0;
  /** Decoding never catches up while true: every decoded chunk stays queued. */
  static stalled = false;
  static maxQueue = 0;
  /** The next decode fails the way a real decoder does: it reports the error and closes. */
  static failNext = false;
  static queue = 0;
  state = "unconfigured";
  get decodeQueueSize() {
    return FakeVideoDecoder.queue;
  }
  constructor(private init: { output: (frame: unknown) => void; error: (cause: Error) => void }) {
    FakeVideoDecoder.instances++;
  }
  configure(config: {
    codec: string;
    optimizeForLatency?: boolean;
    hardwareAcceleration?: string;
  }) {
    this.state = "configured";
    FakeVideoDecoder.configured.push(config.codec);
    FakeVideoDecoder.configs.push(config);
  }
  decode(value: { type: string }) {
    if (value.type === "broken" || FakeVideoDecoder.failNext) {
      FakeVideoDecoder.failNext = false;
      this.state = "closed";
      return this.init.error(new Error("decode failed"));
    }
    FakeVideoDecoder.decoded.push(value.type);
    if (FakeVideoDecoder.stalled) {
      FakeVideoDecoder.queue++;
      FakeVideoDecoder.maxQueue = Math.max(FakeVideoDecoder.maxQueue, FakeVideoDecoder.queue);
    }
    this.init.output({ displayWidth: 50, displayHeight: 100, close: () => {} });
  }
  reset() {
    this.state = "unconfigured";
    FakeVideoDecoder.resets++;
    FakeVideoDecoder.queue = 0;
  }
  close() {
    this.state = "closed";
  }
}

let container: HTMLDivElement;
let root: Root;
const button = (text: string) =>
  [...document.body.querySelectorAll("button")].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent) === text,
  )!;
const settle = () => act(async () => vi.advanceTimersByTimeAsync(300));
vi.mock("../../shared/lib/imageBlob", async () => {
  const { readableImageBlob } = await import("../../shared/lib/imageBlob.test-support");
  return readableImageBlob;
});
beforeEach(() => {
  vi.useFakeTimers();
  trackObjectUrls();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("VideoDecoder", FakeVideoDecoder);
  vi.stubGlobal(
    "EncodedVideoChunk",
    class {
      type: string;
      constructor(init: { type: string }) {
        this.type = init.type;
      }
    },
  );
  FakeVideoDecoder.configured = [];
  FakeVideoDecoder.configs = [];
  FakeVideoDecoder.decoded = [];
  FakeVideoDecoder.instances = 0;
  FakeVideoDecoder.resets = 0;
  FakeVideoDecoder.stalled = false;
  FakeVideoDecoder.maxQueue = 0;
  FakeVideoDecoder.failNext = false;
  FakeVideoDecoder.queue = 0;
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

it("follows the screen as video and stops still captures once the stream decodes", async () => {
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 22, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  const api = makeApi(stream);
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  expect(stream.mock.calls.slice(0, 2)).toEqual([
    ["emulator", undefined],
    ["emulator", 22],
  ]);
  expect(FakeVideoDecoder.configured).toEqual(["avc1.42c02a"]);
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
  const captures = vi.mocked(api.capture).mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(api.capture).toHaveBeenCalledTimes(captures);
  // Input no longer waits for a follow-up screenshot: the video shows the result.
  await act(async () => button("Home").click());
  expect(api.action).toHaveBeenCalledTimes(1);
  expect(api.capture).toHaveBeenCalledTimes(captures);
  expect(container.querySelector(".device-panel-frame-state")).toBeNull();
  // Pausing ends the video and keeps the still frame.
  await act(async () => button("Live view").click());
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
  expect(container.querySelector("img")).not.toBeNull();
});

it("verifies the control connection after a failure while video keeps streaming", async () => {
  const { subscribe, subscriptions } = pushStream();
  const api = { ...makeApi(undefined), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22, reset: true, base64: keyPicture })),
  );
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
  const captures = vi.mocked(api.capture).mock.calls.length;
  let finishCapture!: (value: Awaited<ReturnType<DevicePanelApi["capture"]>>) => void;
  vi.mocked(api.capture).mockReturnValueOnce(
    new Promise((resolve) => {
      finishCapture = resolve;
    }),
  );
  vi.mocked(api.action).mockRejectedValueOnce(
    new Error("RPC_HOST_UNAVAILABLE: host connection closed"),
  );

  await act(async () => button("Home").click());
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22 + keyBytes.length, base64: keyPicture })),
  );
  expect(FakeVideoDecoder.decoded).toHaveLength(2);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(api.capture).toHaveBeenCalledTimes(captures + 1);
  expect(api.action).toHaveBeenCalledOnce();

  await act(async () =>
    finishCapture({ mime: "image/png", base64: "fresh-frame", capturedAt: "recovered" }),
  );
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(false);
  await act(async () => button("Home").click());
  expect(api.action).toHaveBeenCalledTimes(2);
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22 + keyBytes.length * 2, base64: keyPicture })),
  );
  await advance(2000);
  expect(api.capture).toHaveBeenCalledTimes(captures + 1);
});

it("falls back to still captures when the Host cannot stream this device", async () => {
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockRejectedValue(new Error("DEVICE_STREAM_UNSUPPORTED: iOS simulators are not streamed."));
  const api = makeApi(stream);
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  expect(stream).toHaveBeenCalledTimes(1);
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
  expect(container.querySelector(".device-panel-error")).toBeNull();
  const captures = vi.mocked(api.capture).mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(vi.mocked(api.capture).mock.calls.length).toBeGreaterThan(captures);
});

it("refreshes fallback stills between slow captures without overlapping them", async () => {
  let frames = 0;
  let pending = 0;
  const api = makeApi(undefined);
  vi.mocked(api.capture).mockImplementation(async () => {
    expect(++pending).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    pending--;
    return { mime: "image/png", base64: "frame", capturedAt: String(++frames) };
  });
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await advance(2000);
  expect(frames).toBe(6);
});

it("retains the last decoded picture while video reconnects and still capture is pending", async () => {
  const { subscribe, subscriptions } = pushStream();
  const api = { ...makeApi(undefined), subscribeStream: subscribe };
  vi.mocked(api.capture).mockReturnValue(new Promise(() => {}));
  using context = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
  using encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toDataURL")
    .mockReturnValue("data:image/jpeg;base64,cGlj");
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22, reset: true, base64: keyPicture })),
  );
  expect(encode).not.toHaveBeenCalled();
  await act(async () => subscriptions[0]!.fail(transient()));
  expect(context).toHaveBeenCalledWith("2d");
  expect(encode).toHaveBeenCalledOnce();
  expect(
    container.querySelector(".device-panel-preview-control img")?.getAttribute("src"),
  ).toContain("cGlj");
  // A short reconnect stays quiet; only a longer one is reported.
  expect(container.querySelector(".device-panel-frame-state")).toBeNull();
  await advance(4000);
  expect(container.querySelector(".device-panel-frame-state")).not.toBeNull();
});

it("decodes a push GOP reset with key-frame bytes in place without unmounting video or firing still capture", async () => {
  const { subscribe, subscriptions } = pushStream();
  const api = { ...makeApi(undefined), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22, reset: true, base64: keyPicture })),
  );
  const canvasBefore = container.querySelector("canvas.device-panel-live");
  expect(canvasBefore).not.toBeNull();
  const capturesBefore = vi.mocked(api.capture).mock.calls.length;
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 64, reset: true, base64: keyPicture })),
  );
  expect(container.querySelector("canvas.device-panel-live")).toBe(canvasBefore);
  expect(container.querySelector(".device-panel-frame-state")).toBeNull();
  expect(vi.mocked(api.capture).mock.calls.length).toBe(capturesBefore);
  expect(FakeVideoDecoder.decoded).toEqual(["key", "key"]);
});

it("shows and controls the video while the initial still capture is pending", async () => {
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 22, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  const api = makeApi(stream);
  let finishCapture!: (value: Awaited<ReturnType<DevicePanelApi["capture"]>>) => void;
  vi.mocked(api.capture).mockReturnValue(
    new Promise((resolve) => {
      finishCapture = resolve;
    }),
  );
  const encode = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL");
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
  expect(encode).not.toHaveBeenCalled();
  await act(async () => finishCapture({ mime: "image/png", base64: "frame", capturedAt: "now" }));
  const preview = container.querySelector(".device-panel-preview-control")!;
  await act(async () =>
    preview.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(api.action).toHaveBeenCalledWith(
    device.id,
    { type: "press", x: 50, y: 100 },
    "test-lease",
  );
  encode.mockRestore();
});

it("waits for a key picture after a reset and ignores a stream without WebCodecs", async () => {
  const delta = btoa(String.fromCharCode(0, 0, 0, 1, 0x41, 0x9a, 0x01));
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 7, reset: true, base64: delta }))
    .mockResolvedValueOnce(chunk({ cursor: 29, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(stream) })));
  await settle();
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
  act(() => root.unmount());
  vi.stubGlobal("VideoDecoder", undefined);
  const unused = vi.fn<NonNullable<DevicePanelApi["stream"]>>();
  root = createRoot(container);
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(unused) })));
  await settle();
  expect(unused).not.toHaveBeenCalled();
});

const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const transient = () => new Error("RPC_WS_DEADLINE: The Host did not answer in time.");

function pushStream() {
  const subscriptions: {
    chunk: (value: DeviceStreamChunk) => void;
    fail: (cause: unknown) => void;
    close: ReturnType<typeof vi.fn>;
  }[] = [];
  const subscribe = vi.fn<NonNullable<DevicePanelApi["subscribeStream"]>>(
    async (_, chunk, fail) => {
      const close = vi.fn();
      subscriptions.push({ chunk, fail, close });
      return close;
    },
  );
  return { subscribe, subscriptions };
}

it("recovers when compressed video keeps arriving but the decoder stops producing pictures", async () => {
  const { subscribe, subscriptions } = pushStream();
  const api = { ...makeApi(undefined), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22, reset: true, base64: keyPicture })),
  );
  using decode = vi.spyOn(FakeVideoDecoder.prototype, "decode").mockImplementation(() => {});
  for (let index = 1; index <= 3; index++) {
    await act(async () =>
      subscriptions[0]!.chunk(chunk({ cursor: 22 + keyBytes.length * index, base64: keyPicture })),
    );
    await advance(800);
  }
  expect(decode).toHaveBeenCalledTimes(3);
  expect(subscriptions[0]!.close).toHaveBeenCalledOnce();
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
});

it("keeps live video when a press changes nothing on the screen", async () => {
  const { subscribe, subscriptions } = pushStream();
  // The Host's answer for a screen without a newer picture: the same cursor and no data.
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockImplementation(async (_, cursor) => chunk({ cursor }));
  const api = { ...makeApi(stream), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22, reset: true, base64: keyPicture })),
  );
  const captures = vi.mocked(api.capture).mock.calls.length;
  const preview = container.querySelector(".device-panel-preview-control")!;
  for (let press = 1; press <= 5; press++) {
    await act(async () =>
      preview.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
    );
    await advance(1500);
    expect(api.action).toHaveBeenCalledTimes(press);
    expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
    expect(container.querySelector(".device-panel-frame-state")).toBeNull();
  }
  expect(subscribe).toHaveBeenCalledOnce();
  expect(api.capture).toHaveBeenCalledTimes(captures);
});

it("recovers a subscription that missed the picture after a press without repeating the input", async () => {
  const { subscribe, subscriptions } = pushStream();
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValue(chunk({ cursor: 44, base64: keyPicture }));
  const api = { ...makeApi(stream), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  const key = chunk({ cursor: 22, reset: true, base64: keyPicture });
  await act(async () => subscriptions[0]!.chunk(key));
  const preview = container.querySelector(".device-panel-preview-control")!;
  await act(async () =>
    preview.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  await advance(1100);
  expect(subscriptions[0]!.close).toHaveBeenCalledOnce();
  await act(async () => subscriptions[1]!.chunk(key));
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
  expect(api.action).toHaveBeenCalledOnce();
});

it("replaces a stuck polling read and ignores the late picture", async () => {
  let finish!: (value: DeviceStreamChunk) => void;
  const key = chunk({ cursor: 22, reset: true, base64: keyPicture });
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(key)
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(key)
    .mockReturnValue(new Promise(() => {}));
  const api = makeApi(stream);
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () => button("Home").click());
  await advance(1000);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
  await advance(4900);
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
  await advance(600);
  expect(stream.mock.calls[2]).toEqual([device.id, undefined]);
  await act(async () => finish(key));
  expect(FakeVideoDecoder.decoded).toEqual(["key", "key"]);
  expect(api.action).toHaveBeenCalledOnce();
});

it("checks a quiet subscription against the recorder before reconnecting", async () => {
  const { subscribe, subscriptions } = pushStream();
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 22 }))
    .mockResolvedValueOnce(chunk({ cursor: 44, base64: keyPicture }));
  const api = { ...makeApi(stream), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22, reset: true, base64: keyPicture })),
  );
  await advance(6100);
  expect(stream).toHaveBeenCalledWith(device.id, 22);
  expect(subscribe).toHaveBeenCalledOnce();
  await advance(6600);
  expect(subscriptions[0]!.close).toHaveBeenCalledOnce();
  await advance(600);
  expect(subscribe).toHaveBeenCalledTimes(2);
});

it("retries an established push subscription and fences callbacks from the old subscription", async () => {
  const { subscribe, subscriptions } = pushStream();
  const stream = vi.fn<NonNullable<DevicePanelApi["stream"]>>();
  const api = { ...makeApi(stream), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  const key = chunk({ cursor: 22, reset: true, base64: keyPicture });
  await act(async () =>
    subscriptions[0]!.chunk(
      chunk({
        cursor: 19,
        reset: true,
        boundary: false,
        base64: btoa(String.fromCharCode(...keyBytes.slice(0, 19))),
      }),
    ),
  );
  expect(FakeVideoDecoder.decoded).toEqual([]);
  await act(async () =>
    subscriptions[0]!.chunk(
      chunk({
        cursor: 22,
        boundary: true,
        base64: btoa(String.fromCharCode(...keyBytes.slice(19))),
      }),
    ),
  );
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
  await act(async () => subscriptions[0]!.fail(transient()));
  expect(subscriptions[0]!.close).toHaveBeenCalledOnce();
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
  await advance(600);
  expect(subscribe).toHaveBeenCalledTimes(2);
  await act(async () => subscriptions[0]!.chunk(key));
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
  await act(async () => subscriptions[1]!.chunk(key));
  expect(FakeVideoDecoder.decoded).toEqual(["key", "key"]);
  expect(stream).not.toHaveBeenCalled();
});

it("decodes one key picture delivered in a burst of network fragments", async () => {
  const { subscribe, subscriptions } = pushStream();
  const api = { ...makeApi(undefined), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () => {
    for (let i = 0; i < keyBytes.length; i += 2) {
      const part = keyBytes.slice(i, i + 2);
      subscriptions[0]!.chunk(
        chunk({
          cursor: i + part.length,
          reset: i === 0,
          boundary: i + part.length === keyBytes.length,
          base64: btoa(String.fromCharCode(...part)),
        }),
      );
    }
  });
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
  expect(subscribe).toHaveBeenCalledOnce();
});

it.each(["gap", "backlog"])("opens a fresh push subscription after a %s", async (reason) => {
  const { subscribe, subscriptions } = pushStream();
  const api = { ...makeApi(undefined), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  const key = chunk({ cursor: 22, reset: true, base64: keyPicture });
  const delta = btoa(String.fromCharCode(0, 0, 0, 1, 0x41, 0x9a, 0x01));
  await act(async () => subscriptions[0]!.chunk(key));
  await act(async () => {
    if (reason === "gap") {
      subscriptions[0]!.chunk(chunk({ cursor: 44, base64: delta }));
    } else {
      for (let index = 0; index < 20; index++) {
        subscriptions[0]!.chunk(chunk({ cursor: 22 + (index + 1) * 7, base64: delta }));
      }
    }
  });
  expect(subscriptions[0]!.close).toHaveBeenCalledOnce();
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
  await advance(0);
  expect(subscribe).toHaveBeenCalledTimes(2);
  await act(async () => subscriptions[1]!.chunk(key));
  expect(FakeVideoDecoder.decoded).toEqual(["key", "key"]);
});

it.each([
  "Unsupported host method",
  "RPC_WS_UNSUPPORTED: Host video subscriptions are unavailable.",
])("uses cursor polling when push setup fails with %s", async (message) => {
  const subscribeStream = vi
    .fn<NonNullable<DevicePanelApi["subscribeStream"]>>()
    .mockRejectedValue(new Error(message));
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 22, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  const api = { ...makeApi(stream), subscribeStream };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  expect(subscribeStream).toHaveBeenCalledOnce();
  expect(stream.mock.calls).toEqual([
    [device.id, undefined],
    [device.id, 22],
  ]);
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
});

it("does not fall back to polling if push setup is denied", async () => {
  const subscribeStream = vi
    .fn<NonNullable<DevicePanelApi["subscribeStream"]>>()
    .mockRejectedValue(new Error("Host rejected request [RPC_AUTHORIZATION]"));
  const stream = vi.fn<NonNullable<DevicePanelApi["stream"]>>();
  const api = { ...makeApi(stream), subscribeStream };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await advance(5000);
  expect(subscribeStream).toHaveBeenCalledOnce();
  expect(stream).not.toHaveBeenCalled();
});

it("cleans up a subscription whose handle arrives after unmount", async () => {
  const close = vi.fn();
  let finish!: (cleanup: () => void) => void;
  const subscribeStream = vi.fn<NonNullable<DevicePanelApi["subscribeStream"]>>(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const api = { ...makeApi(undefined), subscribeStream };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  act(() => root.unmount());
  await act(async () => finish(close));
  expect(close).toHaveBeenCalledOnce();
  root = createRoot(container);
});

it("retries a transient stream failure from a fresh key picture and returns to video", async () => {
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 22, reset: true, base64: keyPicture }))
    .mockRejectedValueOnce(transient())
    .mockResolvedValueOnce(chunk({ cursor: 44, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(stream) })));
  await settle();
  // Backing off: the frozen picture is gone, so it cannot pass as live.
  expect(stream).toHaveBeenCalledTimes(2);
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
  await advance(600);
  // The retry reads the same device from the start of the stream, not from the old cursor.
  expect(stream.mock.calls[2]).toEqual(["emulator", undefined]);
  expect(FakeVideoDecoder.decoded).toEqual(["key", "key"]);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
});

it("slows down after the quick retries and keeps still captures meanwhile", async () => {
  const stream = vi.fn<NonNullable<DevicePanelApi["stream"]>>().mockRejectedValue(transient());
  const api = makeApi(stream);
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await advance(3600);
  expect(stream).toHaveBeenCalledTimes(4);
  expect(stream.mock.calls.every(([, cursor]) => cursor === undefined)).toBe(true);
  await advance(10_000);
  expect(stream).toHaveBeenCalledTimes(4);
  await advance(6000);
  expect(stream).toHaveBeenCalledTimes(5);
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
  const captures = vi.mocked(api.capture).mock.calls.length;
  await advance(2000);
  expect(vi.mocked(api.capture).mock.calls.length).toBeGreaterThan(captures);
});

it.each([
  "DEVICE_AUTHORITY_REVOKED: Device access changed.",
  "Host rejected request [RPC_AUTHORIZATION]",
  "Boot the device before viewing",
])("does not retry a failure no retry can fix: %s", async (message) => {
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockRejectedValue(new Error(message));
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(stream) })));
  await settle();
  await advance(5000);
  expect(stream).toHaveBeenCalledTimes(1);
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
});

it("replaces a decoder that reported an error and decodes again from a key picture", async () => {
  FakeVideoDecoder.failNext = true;
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 22, reset: true, base64: keyPicture }))
    .mockResolvedValueOnce(chunk({ cursor: 44, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(stream) })));
  await settle();
  expect(FakeVideoDecoder.decoded).toEqual([]);
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();
  await advance(600);
  expect(stream.mock.calls[1]).toEqual(["emulator", undefined]);
  expect(FakeVideoDecoder.instances).toBe(2);
  expect(FakeVideoDecoder.configured).toEqual(["avc1.42c02a", "avc1.42c02a"]);
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
});

it("drops a decode backlog and resumes at the next key picture instead of lagging behind", async () => {
  FakeVideoDecoder.stalled = true;
  const delta = [0, 0, 0, 1, 0x41, 0x9a, 0x01];
  const burst = btoa(
    [...keyBytes, ...Array.from({ length: 20 }, () => delta).flat()]
      .map((value) => String.fromCharCode(value))
      .join(""),
  );
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 500, reset: true, base64: burst }))
    .mockResolvedValueOnce(chunk({ cursor: 600, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(stream) })));
  await settle();
  await advance(600);
  // The queue stalls at the limit, its backlog is discarded, and the rest of the burst's
  // deltas are skipped: nothing is decoded on top of a broken reference chain.
  expect(FakeVideoDecoder.decoded).toEqual(["key", ...Array(8).fill("delta"), "key"]);
  expect(FakeVideoDecoder.maxQueue).toBeLessThanOrEqual(DECODE_QUEUE_LIMIT + 1);
  expect(FakeVideoDecoder.configured).toEqual(["avc1.42c02a", "avc1.42c02a"]);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
});

const part = (from: number, to?: number) => btoa(String.fromCharCode(...keyBytes.slice(from, to)));

it("reopens push at once from a key picture when a boundary cut a picture short", async () => {
  const { subscribe, subscriptions } = pushStream();
  const api = { ...makeApi(undefined), subscribeStream: subscribe };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () =>
    subscriptions[0]!.chunk(
      chunk({ cursor: 20, reset: true, boundary: true, base64: part(0, 20) }),
    ),
  );
  await act(async () =>
    subscriptions[0]!.chunk(chunk({ cursor: 22, boundary: true, base64: part(20) })),
  );
  expect(subscriptions[0]!.close).toHaveBeenCalledOnce();
  await advance(0);
  expect(subscribe).toHaveBeenCalledTimes(2);
  await act(async () =>
    subscriptions[1]!.chunk(chunk({ cursor: 22, reset: true, base64: keyPicture })),
  );
  expect(FakeVideoDecoder.decoded).toEqual(["key", "key"]);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
});

it("polls from a fresh cursor when a short chunk cut a picture short", async () => {
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 20, reset: true, base64: part(0, 20) }))
    .mockResolvedValueOnce(chunk({ cursor: 22, base64: part(20) }))
    .mockResolvedValueOnce(chunk({ cursor: 22, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(stream) })));
  await settle();
  expect(stream.mock.calls.slice(0, 4)).toEqual([
    [device.id, undefined],
    [device.id, 20],
    [device.id, undefined],
    [device.id, 22],
  ]);
  expect(FakeVideoDecoder.decoded).toEqual(["key", "key"]);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
});

it("does not read again once viewing ends during a retry backoff", async () => {
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockRejectedValueOnce(transient())
    .mockReturnValue(new Promise(() => {}));
  await act(async () => root.render(createElement(DevicePanel, { api: makeApi(stream) })));
  await settle();
  expect(stream).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
  await advance(5000);
  expect(stream).toHaveBeenCalledTimes(1);
  root = createRoot(container);
});

const deltaBytes = [0, 0, 0, 1, 0x41, 0x9a, 0x01];

function binaryVideoPacket(options: {
  key?: boolean;
  reset?: boolean;
  videoWidth?: number;
  videoHeight?: number;
  displayWidth?: number;
  displayHeight?: number;
  ptsMicros?: bigint;
  payload?: number[];
}): Uint8Array {
  const payload = options.payload ?? (options.key ? keyBytes : deltaBytes);
  const bytes = new Uint8Array(DEVICE_MEDIA_VIDEO_HEADER_BYTES + payload.length);
  const view = new DataView(bytes.buffer);
  const flags =
    (options.key ? DEVICE_MEDIA_FLAG_KEY : 0) | (options.reset ? DEVICE_MEDIA_FLAG_RESET : 0);
  view.setUint8(0, DEVICE_MEDIA_VIDEO_KIND);
  view.setUint8(1, flags);
  view.setUint16(2, options.videoWidth ?? 50, false);
  view.setUint16(4, options.videoHeight ?? 100, false);
  view.setUint16(6, options.displayWidth ?? 100, false);
  view.setUint16(8, options.displayHeight ?? 200, false);
  view.setBigUint64(10, options.ptsMicros ?? 1000n, false);
  bytes.set(payload, DEVICE_MEDIA_VIDEO_HEADER_BYTES);
  return bytes;
}

function binaryControlPacket(message: unknown): Uint8Array {
  const encoded = new TextEncoder().encode(JSON.stringify(message));
  const bytes = new Uint8Array(1 + encoded.length);
  bytes[0] = DEVICE_MEDIA_CONTROL_KIND;
  bytes.set(encoded, 1);
  return bytes;
}

function mediaSocket() {
  const sessions: Array<{
    deviceId: string;
    packet: (bytes: Uint8Array) => void;
    closeFromHost: () => void;
    sent: unknown[];
    send: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }> = [];
  const openMedia = vi.fn<NonNullable<DevicePanelApi["openMedia"]>>(
    async (deviceId, onPacket, onClose) => {
      const sent: unknown[] = [];
      const send = vi.fn(async (message: string) => {
        sent.push(JSON.parse(message));
      });
      const close = vi.fn();
      sessions.push({
        deviceId,
        packet: onPacket,
        closeFromHost: onClose,
        sent,
        send,
        close,
      });
      return { send, close };
    },
  );
  return { openMedia, sessions };
}

it("decodes binary media packets directly with hardware-preferred WebCodecs and paints newest frame on rAF", async () => {
  const { openMedia, sessions } = mediaSocket();
  const drawImage = vi.fn();
  using _context = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
  const api = { ...makeApi(undefined), openMedia };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  expect(sessions).toHaveLength(1);

  await act(async () => {
    sessions[0]!.packet(binaryVideoPacket({ key: true, ptsMicros: 1_000n }));
  });
  expect(FakeVideoDecoder.configs).toEqual([
    { codec: "avc1.42c02a", optimizeForLatency: true, hardwareAcceleration: "prefer-hardware" },
  ]);
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
  // First picture paints on mount; multiple later pictures before one animation frame coalesce
  // to a single canvas draw with no React re-render per picture.
  await act(async () => vi.advanceTimersByTimeAsync(20));
  drawImage.mockClear();
  await act(async () => {
    sessions[0]!.packet(binaryVideoPacket({ key: false, ptsMicros: 17_000n }));
    sessions[0]!.packet(binaryVideoPacket({ key: false, ptsMicros: 33_000n }));
    sessions[0]!.packet(binaryVideoPacket({ key: false, ptsMicros: 50_000n }));
  });
  expect(FakeVideoDecoder.decoded).toEqual(["key", "delta", "delta", "delta"]);
  expect(drawImage).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(20));
  expect(drawImage).toHaveBeenCalledTimes(1);
});

it("drops decoder backlog when falling behind and asks the Host for a key picture", async () => {
  FakeVideoDecoder.stalled = true;
  const { openMedia, sessions } = mediaSocket();
  const api = { ...makeApi(undefined), openMedia };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();

  await act(async () => {
    sessions[0]!.packet(binaryVideoPacket({ key: true, ptsMicros: 1_000n }));
    for (let i = 1; i <= DECODE_QUEUE_LIMIT + 3; i++) {
      sessions[0]!.packet(binaryVideoPacket({ key: false, ptsMicros: BigInt(i * 16_000) }));
    }
  });
  expect(FakeVideoDecoder.resets).toBe(1);
  expect(FakeVideoDecoder.decoded).toEqual(["key", ...Array(DECODE_QUEUE_LIMIT).fill("delta")]);
  expect(sessions[0]!.sent.filter((msg: any) => msg.type === "keyframe")).toEqual([
    { type: "keyframe" },
  ]);

  FakeVideoDecoder.stalled = false;
  await act(async () => {
    sessions[0]!.packet(binaryVideoPacket({ key: true, ptsMicros: 500_000n }));
  });
  expect(FakeVideoDecoder.decoded.at(-1)).toBe("key");
  expect(FakeVideoDecoder.configured).toEqual(["avc1.42c02a", "avc1.42c02a"]);
});

it("restarts the decoder cleanly on reset flag and skips non-key packets until a key picture arrives", async () => {
  const { openMedia, sessions } = mediaSocket();
  const api = { ...makeApi(undefined), openMedia };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();

  await act(async () => {
    sessions[0]!.packet(binaryVideoPacket({ key: true, ptsMicros: 1_000n }));
  });
  const canvasBefore = container.querySelector("canvas.device-panel-live");
  expect(canvasBefore).not.toBeNull();

  // Reset on a non-key packet drops decoder state and waits for a key picture.
  await act(async () => {
    sessions[0]!.packet(binaryVideoPacket({ key: false, reset: true, ptsMicros: 2_000n }));
    sessions[0]!.packet(binaryVideoPacket({ key: false, ptsMicros: 3_000n }));
  });
  expect(FakeVideoDecoder.resets).toBe(1);
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);

  // Reset carrying a key picture reconfigures and decodes in place without unmounting the canvas.
  await act(async () => {
    sessions[0]!.packet(binaryVideoPacket({ key: true, reset: true, ptsMicros: 4_000n }));
  });
  expect(FakeVideoDecoder.resets).toBe(2);
  expect(FakeVideoDecoder.decoded).toEqual(["key", "key"]);
  expect(container.querySelector("canvas.device-panel-live")).toBe(canvasBefore);
});

it("closes binary media while hidden and reconnects when visible again", async () => {
  const { openMedia, sessions } = mediaSocket();
  const api = { ...makeApi(undefined), openMedia };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () => {
    sessions[0]!.packet(binaryVideoPacket({ key: true, ptsMicros: 1_000n }));
  });
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();

  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(sessions[0]!.close).toHaveBeenCalledTimes(1);
  expect(container.querySelector("canvas.device-panel-live")).toBeNull();

  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await settle();
  expect(sessions).toHaveLength(2);
  await act(async () => {
    sessions[1]!.packet(binaryVideoPacket({ key: true, ptsMicros: 2_000n }));
  });
  expect(container.querySelector("canvas.device-panel-live")).not.toBeNull();
});

it("falls back to legacy devices.stream when binary media is unsupported", async () => {
  const openMedia = vi
    .fn<NonNullable<DevicePanelApi["openMedia"]>>()
    .mockRejectedValue(new Error("DEVICE_MEDIA_UNSUPPORTED: Binary device media is unavailable."));
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 22, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  const api = { ...makeApi(stream), openMedia };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  expect(openMedia).toHaveBeenCalledOnce();
  expect(stream).toHaveBeenCalledWith(device.id, undefined);
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
});

it("uses the Host's fallback video when a device has no live session", async () => {
  const { openMedia, sessions } = mediaSocket();
  const stream = vi
    .fn<NonNullable<DevicePanelApi["stream"]>>()
    .mockResolvedValueOnce(chunk({ cursor: 22, reset: true, base64: keyPicture }))
    .mockReturnValue(new Promise(() => {}));
  const api = { ...makeApi(stream), openMedia };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () => {
    sessions[0]!.packet(
      binaryControlPacket({ type: "ended", code: "DEVICE_STREAM_UNSUPPORTED", retry: false }),
    );
  });
  await settle();
  expect(openMedia).toHaveBeenCalledOnce();
  expect(stream).toHaveBeenCalledWith(device.id, undefined);
  expect(FakeVideoDecoder.decoded).toEqual(["key"]);
});

it("streams live socket touch on iOS during a drag, merges moves per frame, enforces second-pointer rule and cancels on lost capture", async () => {
  const { openMedia, sessions } = mediaSocket();
  const iosDevice = { ...device, id: "ios-sim", name: "iPhone 16", platform: "ios" as const };
  const api = {
    ...makeApi(undefined),
    status: vi.fn().mockResolvedValue({
      ...status,
      platform: "darwin",
      platforms: [{ platform: "ios", available: true }],
    }),
    list: vi.fn().mockResolvedValue({ devices: [iosDevice], errors: [] }),
    claimControl: vi.fn().mockResolvedValue({
      deviceId: iosDevice.id,
      leaseId: "ios-lease",
      expiresAt: Date.now() + 60_000,
    }),
    controlStatus: vi.fn().mockResolvedValue({ deviceId: iosDevice.id, busy: false }),
    openMedia,
  };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();

  await act(async () => {
    sessions[0]!.packet(binaryControlPacket({ type: "input", ready: true }));
    sessions[0]!.packet(
      binaryVideoPacket({
        key: true,
        videoWidth: 390,
        videoHeight: 844,
        displayWidth: 390,
        displayHeight: 844,
        ptsMicros: 1_000n,
      }),
    );
  });

  const preview = container.querySelector<HTMLButtonElement>(".device-panel-preview-control")!;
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
  const touches = () => sessions[0]!.sent.filter((msg: any) => msg.type === "touch");

  // Pointer down sends lease + down immediately without waiting for pointerup.
  await act(async () => {
    preview.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 300,
        bubbles: true,
      }),
    );
  });
  expect(sessions[0]!.sent).toContainEqual({ type: "lease", leaseId: "ios-lease" });
  expect(touches()).toEqual([{ type: "touch", seq: 1, phase: "down", x: 0.5, y: 0.75 }]);

  // A second pointer never disturbs the active touch.
  await act(async () => {
    preview.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 2,
        button: 0,
        clientX: 20,
        clientY: 20,
        bubbles: true,
      }),
    );
    preview.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 2, clientX: 40, clientY: 40, bubbles: true }),
    );
  });
  expect(touches()).toHaveLength(1);

  // Multiple moves in one frame merge to the newest position and arrive BEFORE pointer up.
  await act(async () => {
    preview.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 1, clientX: 100, clientY: 240, bubbles: true }),
    );
    preview.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 1, clientX: 100, clientY: 160, bubbles: true }),
    );
    await vi.advanceTimersByTimeAsync(20);
  });
  expect(touches()).toEqual([
    { type: "touch", seq: 1, phase: "down", x: 0.5, y: 0.75 },
    { type: "touch", seq: 2, phase: "move", x: 0.5, y: 0.4 },
  ]);

  await act(async () => {
    preview.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 100,
        bubbles: true,
      }),
    );
  });
  expect(touches()).toEqual([
    { type: "touch", seq: 1, phase: "down", x: 0.5, y: 0.75 },
    { type: "touch", seq: 2, phase: "move", x: 0.5, y: 0.4 },
    { type: "touch", seq: 3, phase: "up", x: 0.5, y: 0.25 },
  ]);
  expect(api.action).not.toHaveBeenCalled();

  // Lost pointer capture cancels an active drag cleanly.
  await act(async () => {
    preview.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 3,
        button: 0,
        clientX: 50,
        clientY: 200,
        bubbles: true,
      }),
    );
    preview.dispatchEvent(new PointerEvent("lostpointercapture", { pointerId: 3, bubbles: true }));
  });
  expect(touches().slice(-2)).toEqual([
    { type: "touch", seq: 4, phase: "down", x: 0.25, y: 0.5 },
    { type: "touch", seq: 5, phase: "cancel", x: 0.25, y: 0.5 },
  ]);
  expect(api.action).not.toHaveBeenCalled();
});

it("aborts an active socket drag on socket loss without replaying as press or swipe", async () => {
  const { openMedia, sessions } = mediaSocket();
  const api = { ...makeApi(undefined), openMedia };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () => {
    sessions[0]!.packet(binaryControlPacket({ type: "input", ready: true }));
    sessions[0]!.packet(binaryVideoPacket({ key: true, ptsMicros: 1_000n }));
  });

  const preview = container.querySelector<HTMLButtonElement>(".device-panel-preview-control")!;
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

  await act(async () => {
    preview.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 300,
        bubbles: true,
      }),
    );
    preview.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 1, clientX: 100, clientY: 200, bubbles: true }),
    );
  });
  const sentBeforeDrop = sessions[0]!.sent.length;

  // Socket drops mid-drag before the move animation frame fires.
  await act(async () => {
    sessions[0]!.closeFromHost();
    await vi.advanceTimersByTimeAsync(20);
    preview.dispatchEvent(
      new PointerEvent("pointermove", { pointerId: 1, clientX: 100, clientY: 120, bubbles: true }),
    );
    preview.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 80,
        bubbles: true,
      }),
    );
  });
  expect(sessions[0]!.sent).toHaveLength(sentBeforeDrop);
  expect(api.action).not.toHaveBeenCalled();

  // Stream reconnects after backoff.
  await advance(600);
  expect(sessions).toHaveLength(2);
});

it("handles inputFailed by clearing an invalid control lease without replaying the touch", async () => {
  const { openMedia, sessions } = mediaSocket();
  const api = { ...makeApi(undefined), openMedia };
  await act(async () => root.render(createElement(DevicePanel, { api })));
  await settle();
  await act(async () => {
    sessions[0]!.packet(binaryControlPacket({ type: "input", ready: true }));
    sessions[0]!.packet(binaryVideoPacket({ key: true, ptsMicros: 1_000n }));
  });

  const preview = container.querySelector<HTMLButtonElement>(".device-panel-preview-control")!;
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

  await act(async () => {
    preview.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 200,
        bubbles: true,
      }),
    );
    sessions[0]!.packet(
      binaryControlPacket({
        type: "inputFailed",
        seq: 1,
        code: "DEVICE_CONTROL_LEASE_INVALID",
      }),
    );
  });
  expect(button("Home").matches(':disabled, [aria-disabled="true"]')).toBe(true);
  expect(api.action).not.toHaveBeenCalled();
});
