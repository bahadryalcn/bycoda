import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const request = vi.hoisted(() => vi.fn(async () => ({ lease: "local" })));
vi.mock("../../connections/model/hostFeatureClient", () => ({ hostToolRequest: request }));
import { localVoiceBackend } from "./localVoiceClient";

it("sends the explicit language separately from the legacy recognition hint", async () => {
  await localVoiceBackend.transcribe("lease", "audio", "en");
  await localVoiceBackend.transcribe("lease", "audio", "en", "tr");
  await localVoiceBackend.endpoint("lease", "audio", "en", "tr");
  expect(request.mock.calls.map((call: unknown[]) => call[3])).toEqual([
    { lease: "lease", audio: "audio", language: "en" },
    { lease: "lease", audio: "audio", language: "en", languageLock: "tr" },
    { lease: "lease", audio: "audio", language: "en", endpoint: true, languageLock: "tr" },
  ]);
});

describe("local voice heartbeat", () => {
  const overload = new Error("[RPC_WS_OVERLOAD] Host busy");

  beforeEach(() => {
    vi.useFakeTimers();
    request.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces overlapping heartbeats and retries only the same lease", async () => {
    request.mockRejectedValueOnce(overload);
    const heartbeat = localVoiceBackend.keepAlive("active");
    const settled = heartbeat.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(localVoiceBackend.keepAlive("active")).toBe(heartbeat);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    expect(await settled).toEqual({ lease: "local" });
    expect(request).toHaveBeenCalledTimes(2);
    const args = [
      "",
      "voice.local.v1",
      "voice.local.keepAlive",
      { lease: "active" },
      { kind: "local" },
    ];
    expect(request).toHaveBeenNthCalledWith(1, ...args);
    expect(request).toHaveBeenNthCalledWith(2, ...args);
  });

  it("stops retrying when the lease is released", async () => {
    request.mockRejectedValueOnce(overload);
    const heartbeat = localVoiceBackend.keepAlive("closed");
    const rejected = expect(heartbeat).rejects.toBe(overload);
    await vi.advanceTimersByTimeAsync(0);
    await localVoiceBackend.release("closed");
    await vi.runAllTimersAsync();
    await rejected;
    expect(request).toHaveBeenCalledTimes(2);
    expect(request).toHaveBeenLastCalledWith(
      "",
      "voice.local.v1",
      "voice.local.release",
      { lease: "closed" },
      { kind: "local" },
    );
  });

  it("surfaces persistent overload after one retry", async () => {
    request.mockRejectedValueOnce(overload).mockRejectedValueOnce(overload);
    const rejected = expect(localVoiceBackend.keepAlive("busy")).rejects.toBe(overload);
    await vi.runAllTimersAsync();
    await rejected;
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("surfaces a permanent failure immediately", async () => {
    const expired = new Error("Voice connection expired");
    request.mockRejectedValueOnce(expired);
    await expect(localVoiceBackend.keepAlive("expired")).rejects.toBe(expired);
    expect(request).toHaveBeenCalledTimes(1);
  });
});

it("keeps microphone processing on the local machine instead of following remote project navigation", async () => {
  await localVoiceBackend.start();
  expect(request).toHaveBeenCalledWith(
    "",
    "voice.local.v1",
    "voice.local.start",
    {},
    { kind: "local" },
  );
  await localVoiceBackend.start({ natural: true }, true);
  expect(request).toHaveBeenLastCalledWith(
    "",
    "voice.local.v1",
    "voice.local.start",
    { config: { natural: true }, recognitionOnly: true },
    { kind: "local" },
  );
});

it("requires setup support and targets only this computer for install and progress", async () => {
  await localVoiceBackend.setup({ natural: false });
  await localVoiceBackend.setupStatus();
  expect(request).toHaveBeenCalledWith(
    "",
    "voice.local.setup.v1",
    "voice.local.setup",
    { config: { natural: false } },
    { kind: "local" },
  );
  expect(request).toHaveBeenCalledWith(
    "",
    "voice.local.setup.v1",
    "voice.local.setupStatus",
    {},
    { kind: "local" },
  );
});

it("keeps cloud voice keys on this computer's Host and only reads their status", async () => {
  await localVoiceBackend.cloudStatus();
  expect(request).toHaveBeenLastCalledWith(
    "",
    "voice.cloud.v1",
    "voice.cloud.status",
    {},
    { kind: "local" },
  );
  await localVoiceBackend.setCloudKey("elevenlabs", null);
  expect(request).toHaveBeenLastCalledWith(
    "",
    "voice.cloud.v1",
    "voice.cloud.setKey",
    { provider: "elevenlabs", key: null },
    { kind: "local" },
  );
});
