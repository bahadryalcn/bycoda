import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import * as childProcesses from "node:child_process";
import { DeviceHost } from "./device-host";
import { DeviceAuthorityRevokedError } from "./device-authority";
import * as deviceProcesses from "./device-process";
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
const avd = {
  id: "Pixel",
  name: "Pixel",
  platform: "android",
  booted: false,
  physical: false,
};
const tempDirs: string[] = [];
function windowsHost(platform: "win32" | "darwin" = "win32") {
  const sdk = mkdtempSync(join(tmpdir(), "bycoda-win-boot-sdk-"));
  tempDirs.push(sdk);
  mkdirSync(join(sdk, "platform-tools"), { recursive: true });
  const suffix = platform === "win32" ? ".exe" : "";
  writeFileSync(join(sdk, "platform-tools", `adb${suffix}`), "");
  mkdirSync(join(sdk, "emulator"), { recursive: true });
  writeFileSync(join(sdk, "emulator", `emulator${suffix}`), "");
  const host = new DeviceHost(join(sdk, "host"), {
    env: { ANDROID_HOME: sdk },
    platform,
  });
  vi.spyOn(host as unknown as { device: () => Promise<unknown> }, "device").mockResolvedValue(avd);
  return host;
}
function emulatorProcess() {
  const child = Object.assign(new EventEmitter(), {
    pid: 4242,
    exitCode: null as number | null,
    signalCode: null,
    stderr: new PassThrough(),
    stdout: new PassThrough(),
    unref: vi.fn(),
    kill: vi.fn(() => {
      queueMicrotask(() => child.emit("close", null));
      return true;
    }),
  });
  vi.mocked(childProcesses.spawn).mockImplementationOnce(() => child as never);
  return child;
}
describe("Windows Android boot", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
  });
  it("polls only adb, resolves the AVD name once and backs off between polls", async () => {
    vi.useFakeTimers();
    emulatorProcess();
    const calls: string[][] = [];
    let polls = 0;
    vi.spyOn(deviceProcesses, "deviceCommand").mockImplementation(async (_exe, args) => {
      calls.push(args);
      if (args[0] === "devices") {
        polls += 1;
        return `List of devices attached\n${polls > 1 ? "emulator-5554\tdevice\n" : ""}`;
      }
      if (args[0] === "-s" && args[2] === "emu") return "Pixel\nOK\n";
      if (args.includes("getprop")) return polls < 4 ? "0" : "1";
      throw new Error(`unexpected ${args.join(" ")}`);
    });
    const booted = windowsHost().boot("Pixel");
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(booted).resolves.toMatchObject({ id: "emulator-5554", booted: true });
    expect(calls.some((args) => args[0] === "-list-avds")).toBe(false);
    expect(calls.filter((args) => args[2] === "emu")).toHaveLength(1);
    expect(polls).toBe(4);
  });
  it("renders on the GPU and boots once more without it when that emulator exits", async () => {
    vi.useFakeTimers();
    vi.mocked(childProcesses.spawn).mockClear();
    const first = emulatorProcess();
    emulatorProcess();
    vi.spyOn(deviceProcesses, "deviceCommand").mockImplementation(async (_exe, args) => {
      if (args[0] === "devices")
        return `List of devices attached\n${first.exitCode === null ? "" : "emulator-5554\tdevice\n"}`;
      if (args[2] === "emu") return "Pixel\nOK\n";
      return "1";
    });
    const booted = windowsHost().boot("Pixel");
    await vi.advanceTimersByTimeAsync(500);
    first.exitCode = 1;
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(booted).resolves.toMatchObject({ id: "emulator-5554", booted: true });
    expect(vi.mocked(childProcesses.spawn).mock.calls.map(([, args]) => args)).toEqual([
      ["-avd", "Pixel", "-no-window", "-gpu", "host"],
      ["-avd", "Pixel", "-no-window"],
    ]);
  });
  it("reports an emulator that exits with both renderers, without a third attempt", async () => {
    vi.useFakeTimers();
    vi.mocked(childProcesses.spawn).mockClear();
    const [first, second] = [emulatorProcess(), emulatorProcess()];
    vi.spyOn(deviceProcesses, "deviceCommand").mockResolvedValue("List of devices attached\n");
    const assertion = expect(windowsHost().boot("Pixel")).rejects.toThrow(
      /^DEVICE_EMULATOR_NO_VIRTUALIZATION: .*no hypervisor/s,
    );
    await vi.advanceTimersByTimeAsync(500);
    first.exitCode = 1;
    second.stdout.write("PANIC: no hypervisor");
    await vi.advanceTimersByTimeAsync(700);
    second.exitCode = 1;
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(childProcesses.spawn).toHaveBeenCalledTimes(2);
  });
  it("boots a Mac emulator itself after the hub's GPU emulator exited", async () => {
    vi.useFakeTimers();
    vi.mocked(childProcesses.spawn).mockClear();
    emulatorProcess();
    vi.spyOn(deviceProcesses, "deviceCommand").mockImplementation(async (_exe, args) => {
      if (args[0] === "devices") return "List of devices attached\nemulator-5554\tdevice\n";
      return args[2] === "emu" ? "Pixel\nOK\n" : "1";
    });
    const host = windowsHost("darwin");
    const request = vi.spyOn(host as unknown as { request: () => Promise<Response> }, "request");
    request.mockResolvedValueOnce(
      Response.json({
        ok: false,
        error: 'The emulator process for "Pixel" exited with code 1 before coming online.',
      }),
    );
    const booted = host.boot("Pixel");
    await vi.advanceTimersByTimeAsync(5000);
    await expect(booted).resolves.toMatchObject({ id: "emulator-5554", booted: true });
    expect(vi.mocked(childProcesses.spawn).mock.calls[0].slice(1)).toMatchObject([
      ["-avd", "Pixel", "-no-window"],
      { detached: true, stdio: ["ignore", expect.any(Number), expect.any(Number)] },
    ]);
    // Any other hub failure is reported as it is.
    request.mockResolvedValueOnce(Response.json({ ok: false, error: "Unknown AVD" }));
    await expect(host.boot("Pixel")).rejects.toThrow("Unknown AVD");
    expect(childProcesses.spawn).toHaveBeenCalledTimes(1);
  });
  it("stops the emulator and reports its stderr when boot times out", async () => {
    vi.useFakeTimers();
    const child = emulatorProcess();
    const calls: string[][] = [];
    vi.spyOn(deviceProcesses, "deviceCommand").mockImplementation(async (_exe, args) => {
      calls.push(args);
      return "List of devices attached\n";
    });
    child.stderr.write("Waiting for the display");
    const booted = windowsHost().boot("Pixel");
    const assertion = expect(booted).rejects.toThrow(/180 seconds.*Waiting for the display/s);
    await vi.advanceTimersByTimeAsync(200_000);
    await assertion;
    expect(calls).toContainEqual(["/pid", "4242", "/T", "/F"]);
    expect(child.kill).toHaveBeenCalled();
  });
  it("stops the emulator when device authority is revoked mid-boot", async () => {
    vi.useFakeTimers();
    const child = emulatorProcess();
    const calls: string[][] = [];
    vi.spyOn(deviceProcesses, "deviceCommand").mockImplementation(async (_exe, args) => {
      calls.push(args);
      return "List of devices attached\n";
    });
    let authorized = true;
    const booted = windowsHost().boot("Pixel", { authorized: () => authorized });
    const assertion = expect(booted).rejects.toBeInstanceOf(DeviceAuthorityRevokedError);
    await vi.advanceTimersByTimeAsync(2000);
    authorized = false;
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(calls).toContainEqual(["/pid", "4242", "/T", "/F"]);
    expect(child.kill).toHaveBeenCalled();
  });
});
