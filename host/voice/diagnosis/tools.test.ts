import { expect, it, vi } from "vitest";
import { VoiceDiagnosis, type DiagnosisPorts, type VoiceHealth } from "./tools";
import { desktopHealth } from "./desktop";

const healthy: VoiceHealth = {
  host: "ready",
  relay: "ready",
  computerUse: "enabled",
  helper: "verified",
  accessibility: "granted",
  screenRecording: "not_required",
  presence: "unlocked",
  capture: "ready",
  accounts: "ready",
  folders: 1,
  stale: false,
  budget: { remaining: null, perWakeTokenCap: 4000, estimatedWakeTokens: 4000 },
};
function setup(change: VoiceHealth = {}) {
  const state = { ...healthy, ...change };
  const controller = new AbortController();
  const context = { signal: controller.signal, authorized: vi.fn(async () => true) };
  const inspect = vi.fn(async () => state);
  const ports: DiagnosisPorts = { inspect, repairs: {} };
  const conversation = new VoiceDiagnosis();
  const call = (action: string, input: unknown) => conversation.call(action, input, ports, context);
  return {
    call,
    context,
    state,
    ports,
    controller,
    inspect,
    diagnose: () => call("tools.diagnose", {}),
    repair: (code: string) => call("tools.repair", { code }),
  };
}

it("diagnoses in dependency order with bounded findings and no repair side effects", async () => {
  const f = setup({
    host: "busy",
    relay: "offline",
    computerUse: "disabled",
    helper: "missing",
    accessibility: "denied",
    screenRecording: "denied",
    presence: "locked",
    capture: "unavailable",
    accounts: "expired",
    folders: 0,
  });
  const restart = vi.fn();
  f.ports.repairs.restartDeadRelay = restart;
  expect(await f.diagnose()).toMatchObject({
    ready: false,
    omitted: 3,
    findings: [
      { code: "HOST_BUSY" },
      { code: "DESKTOP_RELAY_OFFLINE", next: "not_supported" },
      { code: "DESKTOP_DISABLED" },
      { code: "DESKTOP_HELPER_MISSING" },
      { code: "ACCESSIBILITY_DENIED" },
      { code: "SCREEN_RECORDING_DENIED" },
    ],
  });
  expect(await f.repair("DESKTOP_RELAY_OFFLINE")).toMatchObject({ effect: "none" });
  expect(restart).not.toHaveBeenCalled();
});

it("compares estimated wake work with both caps and reports missing checks honestly", async () => {
  const f = setup();
  expect(await f.diagnose()).toMatchObject({ ready: true });
  f.state.budget = { remaining: 3000, perWakeTokenCap: 2000, estimatedWakeTokens: 3001 };
  delete f.state.accounts;
  expect(await f.diagnose()).toMatchObject({
    ready: false,
    unchecked: ["accounts"],
    findings: [
      { code: "TOKEN_BUDGET_EXHAUSTED" },
      { code: "WAKE_CAP_LOW", fix: expect.stringContaining("Reserve per review") },
    ],
  });
});

it("reads actual desktop status without turning unknown grants or file errors into denial", () => {
  const status = {
    verified: false,
    installed: false,
    enabled: true,
    stopped: false,
    active: false,
    upstreamRef: "",
    protocol: "",
    message: "ENOENT: stat '/private/helper'",
    permissions: {
      accessibility: "not-determined",
      screenRecording: "not-required",
      source: "unavailable",
      checkedAt: "",
    } as const,
  };
  expect(desktopHealth(status, { supported: false, locked: true })).toEqual({
    helper: "missing",
    computerUse: "enabled",
    screenRecording: "not_required",
    presence: "unknown",
  });
  expect(
    desktopHealth({ ...status, message: "Desktop helper checksum mismatch.", stopped: true }),
  ).toMatchObject({ helper: "checksum", computerUse: "stopped" });
});

it.each([
  ["DESKTOP_HELPER_MISSING", "verifyBundle", { helper: "missing" }],
  ["DESKTOP_HELPER_CHANGED", "verifyBundle", { helper: "changed" }],
  ["DESKTOP_HELPER_CHECKSUM", "verifyBundle", { helper: "checksum" }],
  ["DESKTOP_HELPER_DEAD", "restartVerifiedHelper", { helper: "dead" }],
  ["DESKTOP_RELAY_OFFLINE", "restartDeadRelay", { relay: "offline" }],
  ["CONNECTION_LOST", "refreshConnection", { host: "disconnected" }],
  ["STATUS_STALE", "refreshStatus", { stale: true }],
] as const)(
  "verifies %s and reserves one attempt even under concurrent calls",
  async (code, port, change) => {
    const f = setup(change);
    const repair = vi.fn(async () => {
      Object.assign(f.state, healthy);
    });
    f.ports.repairs[port] = repair;
    expect(await f.diagnose()).toMatchObject({ findings: [{ code, next: "repair_available" }] });
    const results = await Promise.all([f.repair(code), f.repair(code)]);
    expect(results).toContainEqual(expect.objectContaining({ status: "repaired" }));
    Object.assign(f.state, change);
    expect(await f.repair(code)).toMatchObject({ status: "failed" });
    expect(repair).toHaveBeenCalledTimes(1);
  },
);

it("never accepts authority-changing input, a forged cause or revoked authority", async () => {
  const f = setup();
  const repair = vi.fn();
  f.ports.repairs.verifyBundle = repair;
  await expect(f.repair("DESKTOP_DISABLED")).rejects.toMatchObject({
    code: "VOICE_TOOL_INVALID_PARAMS",
  });
  await expect(
    f.call("tools.repair", { code: "DESKTOP_HELPER_MISSING", path: "/tmp" }),
  ).rejects.toThrow();
  await expect(f.call("tools.install", {})).rejects.toMatchObject({ code: "VOICE_TOOL_UNKNOWN" });
  expect(await f.repair("DESKTOP_HELPER_MISSING")).toMatchObject({ status: "failed" });
  f.state.helper = "missing";
  f.context.authorized.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(f.repair("DESKTOP_HELPER_MISSING")).rejects.toMatchObject({ preEffect: true });
  expect(repair).not.toHaveBeenCalled();
});

it("does not repeat a failed repair or claim success from an unchanged status", async () => {
  const f = setup({ helper: "dead", relay: "offline" });
  f.ports.repairs.restartVerifiedHelper = async () => {
    throw new Error("secret");
  };
  f.ports.repairs.restartDeadRelay = async () => {};
  await expect(f.repair("DESKTOP_HELPER_DEAD")).rejects.toMatchObject({
    preEffect: false,
    message: expect.not.stringContaining("secret"),
  });
  expect(await f.repair("DESKTOP_HELPER_DEAD")).toMatchObject({ status: "failed" });
  expect(await f.repair("DESKTOP_RELAY_OFFLINE")).toMatchObject({ status: "unconfirmed" });
});

it("interrupts a stalled inspection and never starts a repair after abort", async () => {
  const f = setup({ helper: "missing" });
  const repair = vi.fn();
  f.ports.repairs.verifyBundle = repair;
  f.inspect.mockImplementation(async () => {
    f.controller.abort();
    return f.state;
  });
  await expect(f.repair("DESKTOP_HELPER_MISSING")).rejects.toMatchObject({
    code: "REQUEST_CANCELLED",
  });
  expect(repair).not.toHaveBeenCalled();
});
