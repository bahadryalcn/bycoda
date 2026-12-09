import { expect, it } from "vitest";
import { exportWireSchema } from "./index";
import { getHostRpcMethod, hostRpcHasEffect, nativeDesktopMethod } from "./index";
import {
  AGENT_DEVICE_VERSION,
  DEVICE_ACTIONS_V2_CAPABILITY,
  DEVICE_HUB_VERSION,
  DEVICE_STREAM_MAX_CHUNK_BYTES,
  DeviceFrameSchema,
  DeviceActionSchema,
  NATIVE_DEVICE_METHODS,
  NATIVE_DEVICES_RPC_SCHEMAS,
  nativeDeviceReadOnly,
} from "./native-devices";

it("declares paired-device methods with bounded waits and no private alias", () => {
  expect(NATIVE_DEVICE_METHODS).toHaveLength(19);
  expect(NATIVE_DEVICE_METHODS).toContain("devices.touch");
  for (const method of NATIVE_DEVICE_METHODS) {
    const definition = getHostRpcMethod(method)!;
    expect(definition.scope).toBe("device");
    expect(definition.requiredCapability).toBe(
      method === "devices.touch"
        ? "devices.touch.v1"
        : method.startsWith("devices.recording.")
          ? "devices.recording.v1"
          : "transport.ws.devices.v1",
    );
    expect(definition.cancellation).toBe(nativeDeviceReadOnly(method) ? "query" : "wait-only");
    expect(hostRpcHasEffect(method, definition.kind)).toBe(!nativeDeviceReadOnly(method));
    expect(nativeDesktopMethod(method)).toBe(false);
    expect(getHostRpcMethod("native." + method)).toBeUndefined();
    expect(exportWireSchema(NATIVE_DEVICES_RPC_SCHEMAS[method].params)).toBeTruthy();
    expect(exportWireSchema(NATIVE_DEVICES_RPC_SCHEMAS[method].result)).toBeTruthy();
  }
  expect(getHostRpcMethod("devices.start")!.responseTimeoutMs).toBe(60000);
  expect(getHostRpcMethod("devices.boot")!.responseTimeoutMs).toBe(240000);
  expect(getHostRpcMethod("devices.action")!.responseTimeoutMs).toBe(180000);
  expect(getHostRpcMethod("devices.capture")!.retry).toBe("never");
  expect(getHostRpcMethod("devices.stream")!.retry).toBe("never");
  expect(getHostRpcMethod("devices.stream")!.kind).toBe(getHostRpcMethod("devices.capture")!.kind);
});
it("exposes device recording over the socket without changing the list or status payloads", () => {
  const start = NATIVE_DEVICES_RPC_SCHEMAS["devices.recording.start"].params;
  expect(start.safeParse({ deviceId: "phone", requestId: "r", maxSeconds: 30 }).success).toBe(true);
  expect(start.safeParse({ deviceId: "phone", requestId: "r", maxSeconds: 181 }).success).toBe(
    false,
  );
  expect(start.safeParse({ deviceId: "phone" }).success).toBe(false);
  expect(start.safeParse({ deviceId: "phone", requestId: "r", machineId: "m" }).success).toBe(
    false,
  );
  const status = NATIVE_DEVICES_RPC_SCHEMAS["devices.recording.status"];
  expect(status.params.safeParse({}).success).toBe(true);
  expect(status.result.safeParse({ recording: null }).success).toBe(true);
  expect(nativeDeviceReadOnly("devices.recording.status")).toBe(true);
  expect(nativeDeviceReadOnly("devices.recording.start")).toBe(false);
  expect(getHostRpcMethod("devices.recording.start")!.responseTimeoutMs).toBe(120000);
  expect(getHostRpcMethod("devices.recording.stop")!.responseTimeoutMs).toBe(150000);
});
it("accepts only a device, an optional project and a non-negative cursor for the live stream", () => {
  const { params, result } = NATIVE_DEVICES_RPC_SCHEMAS["devices.stream"];
  expect(params.safeParse({ deviceId: "phone" }).success).toBe(true);
  expect(params.safeParse({ projectId: "p", deviceId: "phone", cursor: 0 }).success).toBe(true);
  for (const cursor of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, "7"])
    expect(params.safeParse({ deviceId: "phone", cursor }).success).toBe(false);
  expect(params.safeParse({ cursor: 1 }).success).toBe(false);
  expect(params.safeParse({ deviceId: "phone", leaseId: "forged" }).success).toBe(false);
  const chunk = { cursor: 9, reset: true, base64: "", width: 1280, height: 2856 };
  expect(result.safeParse(chunk).success).toBe(true);
  expect(result.safeParse({ ...chunk, mime: "video/h264" }).success).toBe(false);
  expect(result.safeParse({ ...chunk, width: -1 }).success).toBe(false);
  expect(DEVICE_STREAM_MAX_CHUNK_BYTES).toBe(1024 * 1024);
});
it("keeps finite request variants and full four-MiB owner images", () => {
  expect(
    DeviceFrameSchema.safeParse({
      mime: "image/png",
      capturedAt: "now",
      base64: "a".repeat(Math.ceil((4 * 1024 * 1024) / 3) * 4),
    }).success,
  ).toBe(true);
  expect(DeviceActionSchema.safeParse({ type: "press", x: -1, y: 1 }).success).toBe(false);
  expect(
    DeviceActionSchema.safeParse({ type: "waitForText", text: "Ready", timeoutMs: 120001 }).success,
  ).toBe(false);
  expect(DeviceActionSchema.safeParse({ type: "shell", command: "id" }).success).toBe(false);
  expect(
    NATIVE_DEVICES_RPC_SCHEMAS["devices.capture"].params.safeParse({
      deviceId: "phone",
      owner: "forged",
    }).success,
  ).toBe(false);
  expect(
    NATIVE_DEVICES_RPC_SCHEMAS["devices.preview"].params.safeParse({
      requestId: "id",
      deviceId: "phone",
      url: "exp://localhost:8081",
      previewOwner: "e".repeat(200) + ":" + "s".repeat(200),
    }).success,
  ).toBe(true);
});

it("accepts the v2 device actions strictly and pins the verified tool releases", () => {
  expect(DEVICE_ACTIONS_V2_CAPABILITY).toBe("devices.actions.v2");
  expect(AGENT_DEVICE_VERSION).toBe("0.21.41");
  expect(DEVICE_HUB_VERSION).toBe("0.26.1");
  for (const action of [
    { type: "openUrl", url: "myapp://home" },
    { type: "alert", decision: "accept" },
    { type: "permission", app: "com.example.app", permission: "camera", grant: true },
    { type: "longPress", x: 1, y: 2, durationMs: 100 },
    { type: "scroll", direction: "down", amount: 0.1 },
    { type: "fill", inspectionId: "i", nodeId: "0", text: "x" },
  ])
    expect(DeviceActionSchema.safeParse(action).success).toBe(true);
  for (const action of [
    { type: "openUrl", url: "" },
    { type: "openUrl", url: "myapp://home", extra: true },
    { type: "alert", decision: "maybe" },
    { type: "permission", app: "com.example.app", permission: "sms", grant: true },
    { type: "longPress", x: 1, y: 2, durationMs: 99 },
    { type: "scroll", direction: "down", amount: 1.5 },
    { type: "fill", inspectionId: "i", nodeId: "0" },
  ])
    expect(DeviceActionSchema.safeParse(action).success).toBe(false);
});
