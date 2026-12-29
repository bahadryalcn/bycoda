import { describe, expect, it, vi } from "vitest";
import { deviceActionArgs, DeviceHost, elementPressArgs } from "./device-host";
import * as deviceProcesses from "./device-process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as childProcesses from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
describe("device boundaries", () => {
  it("opens cold Windows preview frames from one online serial check without waiting for AVD names", async () => {
    const host = new DeviceHost(tmpdir(), { platform: "win32" });
    const request = vi.fn(async () => Response.json({}));
    const binaryCommand = vi.fn(async () => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    Object.assign(host, {
      origin: "http://127.0.0.1:12345",
      request,
      binaryCommand,
      findAndroidBinary: (tool: string) => tool,
    });
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_, args) => {
        if (args[0] === "devices")
          return "List of devices attached\nemulator-5554 device\nphone device\n";
        throw new Error("AVD catalog unavailable");
      });
    try {
      const frames = await Promise.all([host.capture("emulator-5554"), host.capture("phone")]);
      expect(frames.map((frame) => frame.mime)).toEqual(["image/png", "image/png"]);
      expect(command.mock.calls.map(([, args]) => args)).toEqual([["devices", "-l"]]);
      expect(request).not.toHaveBeenCalled();
      await expect(host.capture("removed")).rejects.toThrow();
      expect(binaryCommand).toHaveBeenCalledTimes(2);
    } finally {
      command.mockRestore();
    }
  });
  it("starts Android touches without waiting for hub discovery or the AVD catalog", async () => {
    const host = new DeviceHost(tmpdir(), { platform: "win32", env: { ANDROID_HOME: tmpdir() } });
    const send = vi.fn(async () => {});
    const hub = vi.fn(async () => {
      await delay(250);
      return Response.json({ emulators: [] });
    });
    Object.assign(host, {
      origin: "http://127.0.0.1:12345",
      request: hub,
      androidBinary: () => "adb",
      findAndroidBinary: () => "emulator",
      androidTouch: { send },
    });
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_, args) => {
        if (args[0] === "devices") return "List of devices attached\nphone\tdevice\n";
        if (args[0] === "-list-avds") await delay(80);
        return "";
      });
    try {
      const down = (id: string) =>
        host.sendTouch(id, "lease", { phase: "down", x: 0.5, y: 0.5 }, { authorized: () => true });
      await down("phone");
      expect(send).toHaveBeenCalledOnce();
      expect(hub).not.toHaveBeenCalled();
      expect(command.mock.calls.map(([, args]) => args)).toEqual([["devices", "-l"]]);
      await expect(down("offline")).rejects.toThrow();
      expect(send).toHaveBeenCalledOnce();
    } finally {
      command.mockRestore();
    }
  });
  it("refreshes the active Duo panel for each capture", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-duo-capture-"));
    const host = new DeviceHost(directory, { platform: "darwin", env: {} });
    const internal = host as unknown as {
      device: () => Promise<unknown>;
      captureFrame: (id: string) => Promise<{ base64: string }>;
    };
    const device = vi.spyOn(internal, "device").mockResolvedValue({
      id: "duo",
      booted: true,
      platform: "ios",
      physical: false,
      supportsFold: true,
    });
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    let litPanel = "LCD";
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_exe, args) => {
        if (args[0] === "devicectl") {
          expect(args).toContain("duo");
          await writeFile(
            args.at(-1)!,
            JSON.stringify({
              result: {
                displays: ["LCD", "LCD-1"].map((name) => ({
                  name,
                  type: { integrated: {} },
                  backlightState: name === litPanel ? "activeOn" : "off",
                })),
              },
            }),
          );
        } else {
          expect(args).toContain(`--display=${litPanel}`);
          await writeFile(args.at(-1)!, png);
        }
        return "";
      });
    try {
      expect((await internal.captureFrame("duo")).base64).toBe(png.toString("base64"));
      litPanel = "LCD-1";
      expect((await internal.captureFrame("duo")).base64).toBe(png.toString("base64"));
      expect(command).toHaveBeenCalledTimes(4);
    } finally {
      command.mockRestore();
      device.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it.each([
    { platform: "ios" as const, physical: true, supportsFold: true },
    { platform: "ios" as const, physical: false, supportsFold: undefined },
    { platform: "android" as const, physical: false, supportsFold: true },
  ])(
    "rejects folding unsupported target $platform/$physical/$supportsFold before commands",
    async (target) => {
      const host = new DeviceHost("/unused-fold-test", { platform: "darwin", env: {} });
      const internal = host as unknown as { device: (id: string) => Promise<unknown> };
      const device = vi
        .spyOn(internal, "device")
        .mockResolvedValue({ id: "target", booted: true, ...target });
      const command = vi.spyOn(deviceProcesses, "deviceCommand");
      try {
        await expect(host.action("target", { type: "fold", posture: "closed" })).rejects.toThrow(
          "Folding requires an iPhone Duo simulator",
        );
        expect(command).not.toHaveBeenCalled();
      } finally {
        device.mockRestore();
        command.mockRestore();
      }
    },
  );
  it("detects a renamed Duo by simulator type, never by its display name", async () => {
    const host = new DeviceHost("/unused-fold-test", { platform: "darwin", env: {} });
    const command = vi.spyOn(deviceProcesses, "deviceCommand").mockResolvedValue(
      JSON.stringify({
        devices: {
          "com.apple.CoreSimulator.SimRuntime.iOS-27-1": [
            {
              udid: "duo",
              name: "Renamed",
              state: "Booted",
              deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo",
            },
            {
              udid: "ordinary",
              name: "iPhone Duo",
              state: "Booted",
              deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
            },
          ],
        },
      }),
    );
    try {
      const devices = await (
        host as unknown as { listIos: () => Promise<{ id: string; supportsFold?: boolean }[]> }
      ).listIos();
      expect(devices[0]).toMatchObject({ id: "duo", supportsFold: true });
      expect(devices[1].supportsFold).toBeUndefined();
    } finally {
      command.mockRestore();
    }
  });
  it("captures iOS through an owned native screenshot file without a healthy hub", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-native-capture-"));
    const host = new DeviceHost(directory, { platform: "darwin", env: {} });
    const list = vi.spyOn(host, "list").mockResolvedValue({
      devices: [
        {
          id: "sim",
          name: "iPhone",
          platform: "ios",
          version: "27",
          booted: true,
          physical: false,
        },
      ],
      errors: ["Hub stopped"],
    });
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_exe, args) => {
        expect(args.slice(0, 5)).toEqual(["simctl", "io", "sim", "screenshot", "--type=png"]);
        expect(args[5]).toContain(join(directory, "devices", "captures"));
        await writeFile(args[5], png);
        return "Wrote screenshot";
      });
    try {
      expect((await host.capture("sim")).base64).toBe(png.toString("base64"));
      expect(command).toHaveBeenCalledOnce();
      expect(deviceActionArgs({ type: "waitForText", text: "Ready", timeoutMs: 5000 })).toEqual([
        "wait",
        "text",
        "Ready",
        "5000",
      ]);
    } finally {
      command.mockRestore();
      list.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("uses native alert coordinates and refuses ambiguous or hidden label matches", () => {
    const button = {
      type: "Button",
      label: "Aç",
      enabled: true,
      hittable: true,
      rect: { x: 205, y: 450, width: 140, height: 48 },
    };
    expect(elementPressArgs([button], "Aç")).toEqual(["press", "275", "474"]);
    expect(() => elementPressArgs([button, button], "Aç")).toThrow("DEVICE_ELEMENT_AMBIGUOUS");
    expect(() => elementPressArgs([{ ...button, hittable: false }], "Aç")).toThrow(
      "DEVICE_ELEMENT_NOT_FOUND",
    );
    expect(() =>
      deviceActionArgs({ type: "waitForText", text: "Ready", timeoutMs: 120001 }),
    ).toThrow("Invalid");
  });
  it("runs Windows Android control directly through adb without installing agent-device", async () => {
    const sdk = await mkdtemp(join(tmpdir(), "bycoda-win-android-sdk-"));
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb.exe"), "");
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: { ANDROID_HOME: sdk },
      platform: "win32",
    });
    const list = vi.spyOn(host, "list").mockResolvedValue({
      devices: [
        {
          id: "emulator-5554",
          name: "Pixel",
          platform: "android",
          version: "Android",
          booted: true,
          physical: false,
        },
      ],
      errors: [],
    });
    const installed = vi
      .spyOn(host as unknown as { installed: () => Promise<boolean> }, "installed")
      .mockResolvedValue(false);
    const command = vi.spyOn(deviceProcesses, "deviceCommand").mockResolvedValue("");
    const install = vi.spyOn(
      host as unknown as { installTools: () => Promise<void> },
      "installTools",
    );
    try {
      await expect(host.action("emulator-5554", { type: "home" })).resolves.toContain(
        '"success":true',
      );
      expect(command.mock.calls[0][0]).toMatch(/platform-tools[\\/]adb\.exe$/);
      expect(command.mock.calls[0][1]).toEqual([
        "-s",
        "emulator-5554",
        "shell",
        "input",
        "keyevent",
        "KEYCODE_HOME",
      ]);
      expect(install).not.toHaveBeenCalled();
      expect(installed).not.toHaveBeenCalled();
      expect(command).toHaveBeenCalledTimes(1);
      await host.dispose();
      expect(command).toHaveBeenCalledTimes(1);
    } finally {
      command.mockRestore();
      install.mockRestore();
      installed.mockRestore();
      list.mockRestore();
      await rm(sdk, { recursive: true, force: true });
    }
  });
  it("presses Android keys through one adb command on a Mac and refuses Backspace for iOS", async () => {
    const sdk = await mkdtemp(join(tmpdir(), "bycoda-mac-android-sdk-"));
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb"), "");
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: { ANDROID_HOME: sdk },
      platform: "darwin",
    });
    const target = { name: "Device", version: "1", booted: true, physical: false };
    const list = vi.spyOn(host, "list").mockResolvedValue({
      devices: [
        { ...target, id: "emulator-5554", platform: "android" },
        { ...target, id: "simulator", platform: "ios" },
      ],
      errors: [],
    });
    const command = vi.spyOn(deviceProcesses, "deviceCommand").mockResolvedValue("");
    try {
      await host.action("emulator-5554", { type: "key", key: "backspace" });
      expect(command).toHaveBeenCalledTimes(1);
      expect(command.mock.calls[0][1]).toEqual(
        expect.arrayContaining(["emulator-5554", "keyevent", "KEYCODE_DEL"]),
      );
      await host.action("emulator-5554", { type: "home" });
      expect(command).toHaveBeenCalledTimes(2);
      expect(command.mock.calls[1][1]).toEqual(
        expect.arrayContaining(["emulator-5554", "keyevent", "KEYCODE_HOME"]),
      );
      await expect(host.action("simulator", { type: "key", key: "backspace" })).rejects.toThrow(
        "Unsupported device key",
      );
      expect(command).toHaveBeenCalledTimes(2);
    } finally {
      command.mockRestore();
      list.mockRestore();
      await rm(sdk, { recursive: true, force: true });
    }
  });
  it("starts Windows hubs with Android-only discovery and preserves both platforms on Mac", async () => {
    for (const platform of ["win32", "darwin"] as const) {
      const host = new DeviceHost("/nonexistent-bycoda-device-cache", { env: {}, platform });
      const status = vi.spyOn(host, "status").mockResolvedValue({
        running: false,
        installed: true,
        agentInstalled: false,
        platform,
        platforms: [],
      });
      const installed = vi
        .spyOn(host as unknown as { installed: () => Promise<boolean> }, "installed")
        .mockResolvedValue(true);
      const child = new EventEmitter() as childProcesses.ChildProcess;
      Object.assign(child, {
        exitCode: null,
        signalCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: vi.fn(() => {
          child.emit("close", 0);
          return true;
        }),
      });
      const spawn = vi.spyOn(childProcesses, "spawn").mockReturnValue(child);
      const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({}));
      const command = vi.spyOn(deviceProcesses, "deviceCommand").mockResolvedValue("{}");
      try {
        await host.start();
        const args = spawn.mock.calls[0][1] as string[];
        if (platform === "win32") expect(args.slice(-2)).toEqual(["--platform", "android"]);
        else expect(args).not.toContain("--platform");
        expect(spawn.mock.calls[0][2]).toMatchObject({ windowsHide: true, shell: false });
        // The hub boots Mac emulators itself, so the renderer choice travels with its environment.
        expect(spawn.mock.calls[0][2].env?.EXPO_DEVICE_HUB_EMULATOR_EXTRA_ARGS).toBe(
          platform === "darwin" ? "-gpu host" : undefined,
        );
        await host.dispose();
      } finally {
        command.mockRestore();
        fetch.mockRestore();
        spawn.mockRestore();
        installed.mockRestore();
        status.mockRestore();
      }
    }
  });
  it("waits for a hub whose first device discovery answers after 1.5 seconds", async () => {
    // expo-device-hub 0.26.1 answered its first GET /api/devices in 1.6-2.5 s on Windows.
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: {},
      platform: "win32",
    });
    const installed = vi
      .spyOn(host as unknown as { installed: () => Promise<boolean> }, "installed")
      .mockResolvedValue(true);
    const child = new EventEmitter() as childProcesses.ChildProcess;
    const kill = vi.fn(() => {
      child.emit("close", 0);
      return true;
    });
    Object.assign(child, {
      exitCode: null,
      signalCode: null,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill,
    });
    const spawn = vi.spyOn(childProcesses, "spawn").mockReturnValue(child);
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({}))
      .mockImplementationOnce((_url, init) =>
        delay(1700, Response.json({}), { signal: init?.signal ?? undefined }),
      );
    try {
      expect((await host.start()).running).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      await host.dispose();
      fetch.mockRestore();
      spawn.mockRestore();
      installed.mockRestore();
    }
  });
  it("opens a device-bound agent session before input commands", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-agent-session-test-"));
    const host = new DeviceHost(directory, { env: {}, platform: "linux" });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: true,
      platform: "darwin",
      platforms: [],
    });
    const installed = vi
      .spyOn(host as unknown as { installed: () => Promise<boolean> }, "installed")
      .mockResolvedValue(true);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({
        simulators: [
          { id: "simulator-id", name: "iPhone", platform: "ios", booted: true, physical: false },
        ],
      }),
    );
    let opened = false;
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_exe, args) => {
        if (args[1] === "session") return '{"success":true,"data":{"sessions":[]}}';
        expect(args).toContain("--udid");
        expect(args).toContain("simulator-id");
        if (args[1] === "open") {
          expect(args[2]).toBe("com.apple.springboard");
          opened = true;
        } else if (!opened) throw new Error("SESSION_NOT_FOUND");
        return '{"success":true}';
      });
    try {
      await expect(host.action("simulator-id", { type: "home" })).resolves.toContain(
        '"success":true',
      );
      // An idle daemon can lose its session while the host still remembers it.
      await expect(host.action("simulator-id", { type: "home" })).resolves.toContain(
        '"success":true',
      );
      expect(command.mock.calls.map((call) => call[1][1])).toEqual([
        "session",
        "open",
        "home",
        "session",
        "open",
        "home",
      ]);
      command.mockImplementation(async (_exe, args) =>
        args[1] === "session"
          ? '{"success":true,"data":{"sessions":[]}}'
          : args[1] === "open"
            ? '{"success":true}'
            : '{"success":false,"error":{"message":"XCTest failed"}}',
      );
      await expect(host.action("simulator-id", { type: "home" })).rejects.toThrow("XCTest failed");
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      installed.mockRestore();
      status.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("captures a simulator through the pinned hub POST-only screenshot endpoint", async () => {
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", { env: {}, platform: "linux" });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: false,
      platform: "darwin",
      platforms: [],
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (String(url).endsWith("/api/devices"))
        return Response.json({
          simulators: [
            {
              id: "simulator-id",
              name: "iPhone",
              platform: "ios",
              version: "27",
              booted: true,
              physical: false,
            },
          ],
        });
      // expo-device-hub 0.12.0 serve-sim returns 405 for GET screenshots.
      if (init?.method !== "POST") return new Response("method not allowed", { status: 405 });
      return new Response(new Uint8Array([137, 80, 78, 71]), {
        headers: { "Content-Type": "image/png" },
      });
    });
    try {
      const frame = await host.capture("simulator-id");
      expect(frame.mime).toBe("image/png");
      expect(Buffer.from(frame.base64, "base64")).toEqual(Buffer.from([137, 80, 78, 71]));
    } finally {
      fetch.mockRestore();
      status.mockRestore();
    }
  });
  it("lists unused iOS simulators omitted by the hub", async () => {
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: {},
      platform: "darwin",
    });
    // A Mac runner may have a real Android SDK, whose commands would get the simulator answer below.
    vi.spyOn(
      host as unknown as { canDiscoverAndroidSdk: boolean },
      "canDiscoverAndroidSdk",
      "get",
    ).mockReturnValue(false);
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: false,
      platform: "darwin",
      platforms: [],
    });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ simulators: [], errors: [] }));
    const command = vi.spyOn(deviceProcesses, "deviceCommand").mockResolvedValue(
      JSON.stringify({
        devices: {
          "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
            { udid: "unused", name: "New iPhone", state: "Shutdown", isAvailable: true },
          ],
          "com.apple.CoreSimulator.SimRuntime.tvOS-27-0": [
            { udid: "tv", name: "Apple TV", state: "Shutdown", isAvailable: true },
          ],
        },
      }),
    );
    try {
      await expect(host.list()).resolves.toEqual({
        devices: [
          {
            id: "unused",
            name: "New iPhone",
            platform: "ios",
            version: "iOS 27.0",
            booted: false,
            physical: false,
          },
        ],
        errors: [],
      });
      expect(command).toHaveBeenCalledWith(
        "/usr/bin/xcrun",
        ["simctl", "list", "devices", "available", "--json"],
        expect.objectContaining({ timeoutMs: 10_000 }),
      );
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      status.mockRestore();
    }
  });
  it("keeps slow native results visible while resolving selected devices authoritatively", async () => {
    const sdk = await mkdtemp(join(tmpdir(), "bycoda-mac-slow-sdk-"));
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb"), "");
    vi.useFakeTimers();
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: { ANDROID_HOME: sdk },
      platform: "darwin",
    });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: false,
      platform: "darwin",
      platforms: [{ platform: "ios", available: true }],
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({}));
    let finishNative!: (value: string) => void;
    let native = new Promise<string>((resolve) => {
      finishNative = resolve;
    });
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_exe, args) =>
        args[0] === "simctl" ? native : "List of devices attached\nphone\tdevice model:Galaxy\n",
      );
    const simulator = JSON.stringify({
      devices: {
        "com.apple.CoreSimulator.SimRuntime.iOS-27-0": [
          { udid: "sim", name: "iPhone", state: "Booted", isAvailable: true },
        ],
      },
    });
    try {
      const listed = host.list();
      await vi.advanceTimersByTimeAsync(100);
      expect((await listed).devices.map((device) => device.id)).toEqual(["phone"]);
      let settled = false;
      const selected = host.preflight("sim").then((result) => {
        settled = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toBe(false);
      finishNative(simulator);
      expect((await selected).device).toMatchObject({ id: "sim", booted: true });
      expect((await host.preflight("missing")).checks.device).toBe(false);
      // The Devices UI polls after cache expiry. Fast ADB must not hide iOS
      // indefinitely when native discovery completes between those polls.
      for (let refresh = 0; refresh < 2; refresh++) {
        await vi.advanceTimersByTimeAsync(1_001);
        native = new Promise<string>((resolve) => {
          finishNative = resolve;
        });
        const refreshing = host.list();
        await vi.advanceTimersByTimeAsync(100);
        const inventory = await refreshing;
        expect(inventory.devices.map((device) => device.id)).toEqual(["sim", "phone"]);
        expect(inventory.errors).toContain(
          "Native device discovery is still running; refresh to include its results.",
        );
        finishNative(simulator);
        await vi.advanceTimersByTimeAsync(0);
      }
      // A known native target does not depend on a slow optional hub refresh.
      await vi.advanceTimersByTimeAsync(1_001);
      let finishHub!: (response: Response) => void;
      fetch.mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          finishHub = resolve;
        }),
      );
      settled = false;
      const nativeOnly = host.preflight("sim").then((result) => {
        settled = true;
        return result;
      });
      await vi.advanceTimersByTimeAsync(200);
      expect(settled).toBe(true);
      expect((await nativeOnly).checks.device).toBe(true);
      finishHub(Response.json({}));
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(1_001);
      native = new Promise<string>((resolve) => {
        finishNative = resolve;
      });
      settled = false;
      const removed = host.action("sim", { type: "snapshot" }).then(
        () => "unexpected action",
        (error: Error) => {
          settled = true;
          return error.message;
        },
      );
      await vi.advanceTimersByTimeAsync(100);
      expect(settled).toBe(false);
      finishNative(JSON.stringify({ devices: {} }));
      expect(await removed).toContain("Device is no longer available");
      expect((await host.list()).devices.map((device) => device.id)).toEqual(["phone"]);
      expect((await host.preflight("sim")).checks.device).toBe(false);
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      status.mockRestore();
      vi.useRealTimers();
      await rm(sdk, { recursive: true, force: true });
    }
  });
  it("reconciles a fast hub target with authoritative native absence before selection", async () => {
    vi.useFakeTimers();
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: {},
      platform: "darwin",
    });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: false,
      platform: "darwin",
      platforms: [{ platform: "ios", available: true }],
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        simulators: [{ id: "sim", name: "iPhone", platform: "ios", booted: true, physical: false }],
      }),
    );
    let finishNative!: (value: string) => void;
    const command = vi.spyOn(deviceProcesses, "deviceCommand").mockReturnValue(
      new Promise<string>((resolve) => {
        finishNative = resolve;
      }),
    );
    const installed = vi
      .spyOn(host as unknown as { installed: () => Promise<boolean> }, "installed")
      .mockResolvedValue(false);
    try {
      let preflightSettled = false;
      let actionSettled = false;
      const selected = host.preflight("sim").then((result) => {
        preflightSettled = true;
        return result;
      });
      const action = host.action("sim", { type: "snapshot" }).catch((error: Error) => {
        actionSettled = true;
        return error.message;
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(preflightSettled).toBe(false);
      expect(actionSettled).toBe(false);
      finishNative(JSON.stringify({ devices: {} }));
      expect((await selected).checks.device).toBe(false);
      expect(await action).toContain("Device is no longer available");
      expect(installed).not.toHaveBeenCalled();
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      status.mockRestore();
      installed.mockRestore();
      vi.useRealTimers();
    }
  });
  it("discovers Windows AVDs through native executables without avdmanager.bat", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-windows-sdk-test-"));
    await mkdir(join(directory, "platform-tools"), { recursive: true });
    await writeFile(join(directory, "platform-tools", "adb.exe"), "");
    await mkdir(join(directory, "emulator"));
    await writeFile(join(directory, "emulator", "emulator.exe"), "");
    const host = new DeviceHost(directory, {
      env: { ANDROID_HOME: directory, PATH: "original" },
      platform: "win32",
    });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: false,
      platform: "win32",
      platforms: [],
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        emulators: [],
        errors: [{ message: "[android-utils] Failed to run avdmanager" }],
      }),
    );
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (exe, args, options) => {
        expect(options?.env?.PATH).toContain(join(directory, "platform-tools"));
        expect(exe).not.toContain("avdmanager");
        if (args[0] === "devices")
          return "List of devices attached\nemulator-5554\tdevice\nphone-serial\tdevice product:galaxy model:SM_S928B device:e3q\n";
        if (args[0] === "-list-avds") return "New_AVD\nRunning_AVD\n";
        return "Running_AVD\nOK\n";
      });
    try {
      const result = await host.list();
      expect(result.errors).toEqual([]);
      expect(result.devices).toEqual([
        {
          id: "New_AVD",
          name: "New_AVD",
          platform: "android",
          version: "Android",
          booted: false,
          physical: false,
        },
        {
          id: "emulator-5554",
          name: "Running_AVD",
          platform: "android",
          version: "Android",
          booted: true,
          physical: false,
        },
        {
          id: "phone-serial",
          name: "SM S928B",
          platform: "android",
          version: "Android",
          booted: true,
          physical: true,
        },
      ]);
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      status.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("reports only the adb failure, not the hub avdmanager error, when Windows discovery fails", async () => {
    const sdk = await mkdtemp(join(tmpdir(), "bycoda-win-fail-sdk-"));
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb.exe"), "");
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: { ANDROID_HOME: sdk, PATH: "original" },
      platform: "win32",
    });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: false,
      platform: "win32",
      platforms: [],
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        emulators: [],
        errors: [{ message: "[android-utils] Failed to run `avdmanager list avd`" }],
      }),
    );
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockRejectedValue(new Error("adb was not found"));
    try {
      const result = await host.list();
      expect(result.devices).toEqual([]);
      expect(result.errors).toEqual(["Error: adb was not found"]);
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      status.mockRestore();
      await rm(sdk, { recursive: true, force: true });
    }
  });
  it("discovers connected Windows phones despite a hub 503 and captures directly through adb", async () => {
    const sdk = await mkdtemp(join(tmpdir(), "bycoda-win-phone-sdk-"));
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb.exe"), "");
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: { ANDROID_HOME: sdk },
      platform: "win32",
    });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: false,
      platform: "win32",
      platforms: [],
    });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("unavailable", { status: 503 }));
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockResolvedValue("List of devices attached\nphone-serial\tdevice model:Galaxy_S24\n");
    const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 255, 0, 128]);
    const binary = vi.spyOn(deviceProcesses, "deviceBinaryCommand").mockResolvedValue(image);
    try {
      const listed = await host.list();
      expect(listed.errors).toEqual([]);
      expect(listed.devices).toEqual([
        expect.objectContaining({
          id: "phone-serial",
          name: "Galaxy S24",
          booted: true,
          physical: true,
        }),
      ]);
      expect(command).toHaveBeenCalledWith(
        expect.stringMatching(/adb\.exe$/),
        ["devices", "-l"],
        expect.anything(),
      );
      const frame = await host.capture("phone-serial");
      expect(frame.mime).toBe("image/png");
      expect(Buffer.from(frame.base64, "base64")).toEqual(image);
      expect(binary).toHaveBeenCalledWith(
        expect.stringMatching(/adb\.exe$/),
        ["-s", "phone-serial", "exec-out", "screencap", "-p"],
        expect.objectContaining({ timeoutMs: 20_000 }),
      );
      expect(fetch.mock.calls.every(([url]) => String(url).endsWith("/api/devices"))).toBe(true);
      binary.mockResolvedValue(Buffer.from("SDK diagnostic text"));
      Object.assign(host, { lastCapture: undefined });
      await expect(host.capture("phone-serial")).rejects.toThrow("unsupported format");
    } finally {
      binary.mockRestore();
      command.mockRestore();
      fetch.mockRestore();
      status.mockRestore();
      await rm(sdk, { recursive: true, force: true });
    }
  });
  it("captures a viewer frame from raw adb pixels, scaled with its device size", async () => {
    const sdk = await mkdtemp(join(tmpdir(), "bycoda-win-raw-sdk-"));
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb.exe"), "");
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
      env: { ANDROID_HOME: sdk },
      platform: "win32",
    });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: false,
      platform: "win32",
      platforms: [],
    });
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("unavailable", { status: 503 }));
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockResolvedValue("List of devices attached\nemulator-5554\tdevice model:Tablet\n");
    const raw = Buffer.alloc(16 + 2560 * 1600 * 4, 0x80);
    raw.writeUInt32LE(2560, 0);
    raw.writeUInt32LE(1600, 4);
    raw.writeUInt32LE(1, 8);
    const binary = vi.spyOn(deviceProcesses, "deviceBinaryCommand").mockResolvedValue(raw);
    try {
      const frame = await host.capture("emulator-5554", undefined, { maxEdge: 1080 });
      expect(binary).toHaveBeenCalledWith(
        expect.stringMatching(/adb\.exe$/),
        ["-s", "emulator-5554", "exec-out", "screencap"],
        expect.objectContaining({ timeoutMs: 20_000 }),
      );
      expect(frame).toMatchObject({ mime: "image/png", sourceWidth: 2560, sourceHeight: 1600 });
      const png = Buffer.from(frame.base64, "base64");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 675]);
      // Agents and older phones keep the full-resolution PNG.
      await expect(host.capture("emulator-5554", undefined, { maxEdge: 100 })).rejects.toThrow(
        "Invalid frame size",
      );
    } finally {
      binary.mockRestore();
      command.mockRestore();
      fetch.mockRestore();
      status.mockRestore();
      await rm(sdk, { recursive: true, force: true });
    }
  });
  it("refreshes the frame immediately after a device action", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-device-frame-test-"));
    const host = new DeviceHost(directory, { env: {}, platform: "linux" });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: true,
      platform: "linux",
      platforms: [],
    });
    const installed = vi
      .spyOn(host as unknown as { installed: () => Promise<boolean> }, "installed")
      .mockResolvedValue(true);
    let captures = 0;
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
      String(url).endsWith("/api/devices")
        ? Response.json({
            simulators: [
              { id: "sim", name: "iPhone", platform: "ios", booted: true, physical: false },
            ],
          })
        : new Response(new Uint8Array([++captures]), {
            headers: { "Content-Type": "image/png" },
          }),
    );
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_exe, args) =>
        args[1] === "session" ? '{"success":true,"data":{"sessions":[]}}' : '{"success":true}',
      );
    try {
      const before = await host.capture("sim");
      await host.action("sim", { type: "home" });
      const after = await host.capture("sim");
      expect(after.base64).not.toBe(before.base64);
      expect(captures).toBe(2);
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      installed.mockRestore();
      status.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("does not claim iOS support from xcrun alone", async () => {
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockRejectedValue(new Error("unable to find utility simctl"));
    try {
      const host = new DeviceHost("/nonexistent-bycoda-device-cache", {
        env: {},
        platform: "darwin",
      });
      expect(
        (await host.status()).platforms.find((platform) => platform.platform === "ios")?.available,
      ).toBe(false);
    } finally {
      command.mockRestore();
    }
  });
  it("creates only known action argument arrays", () => {
    expect(deviceActionArgs({ type: "openApp", app: "  Settings  " })).toEqual([
      "open",
      "Settings",
    ]);
    expect(deviceActionArgs({ type: "openApp", app: "com.apple.springboard" })).toEqual([
      "open",
      "com.apple.springboard",
    ]);
    for (const app of ["", "-config", "Settings\n", "a\0b", "a".repeat(257)])
      expect(() => deviceActionArgs({ type: "openApp", app })).toThrow("Invalid device app target");
    expect(deviceActionArgs({ type: "press", x: 10, y: 20 })).toEqual(["press", "10", "20"]);
    expect(deviceActionArgs({ type: "type", text: "hello; whoami" })).toEqual([
      "type",
      "hello; whoami",
    ]);
    expect(() => deviceActionArgs({ type: "press", x: -1, y: 20 })).toThrow();
    expect(() => deviceActionArgs({ type: "type", text: "--config=/private" })).toThrow();
    expect(() => deviceActionArgs({ type: "shell", text: "exec" } as never)).toThrow("Unsupported");
  });
  it("does not start or install on status and reports unsupported SDKs", async () => {
    const host = new DeviceHost("/nonexistent-bycoda-device-cache", { platform: "linux", env: {} });
    const status = await host.status();
    expect(status.running).toBe(false);
    expect(status.installed).toBe(false);
    expect(status.platforms.every((platform) => !platform.available)).toBe(true);
    await expect(host.setup(false)).rejects.toThrow("SDK");
    await expect(host.capture("arbitrary")).rejects.toThrow("stopped");
    await host.dispose();
    await expect(host.start()).rejects.toThrow("disposed");
  });
  it("opens an explicit app once and remembers its resolved bundle for daemon reconnect", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-device-target-test-"));
    const host = new DeviceHost(directory, { env: {}, platform: "linux" });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: true,
      platform: "linux",
      platforms: [],
    });
    const installed = vi
      .spyOn(host as unknown as { installed: () => Promise<boolean> }, "installed")
      .mockResolvedValue(true);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({
        simulators: [{ id: "sim", name: "iPhone", platform: "ios", booted: true, physical: false }],
      }),
    );
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_exe, args) => {
        if (args[1] === "session") return '{"success":true,"data":{"sessions":[]}}';
        if (args[1] === "open")
          return '{"success":true,"data":{"appBundleId":"com.apple.Preferences"}}';
        return '{"success":true}';
      });
    try {
      await expect(host.action("sim", { type: "press", x: 1, y: 2 })).rejects.toThrow(
        "Open an app before controlling this iOS simulator.",
      );
      expect(command.mock.calls.map((call) => call[1][1])).toEqual(["session"]);
      command.mockClear();
      await host.action("sim", { type: "openApp", app: "Settings" });
      expect(command.mock.calls.map((call) => call[1][1])).toEqual(["session", "open"]);
      expect(command.mock.calls[1][1][2]).toBe("Settings");
      command.mockClear();
      await host.action("sim", { type: "type", text: "hello" });
      expect(command.mock.calls.map((call) => call[1][1])).toEqual(["session", "open", "type"]);
      expect(command.mock.calls[1][1][2]).toBe("com.apple.Preferences");
      expect(command.mock.calls[2][1][2]).toBe("hello");
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      installed.mockRestore();
      status.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("does not infer an iOS app target from an existing device session or failed open", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-device-target-failure-"));
    const host = new DeviceHost(directory, { env: {}, platform: "linux" });
    Object.assign(host, { origin: "http://127.0.0.1:12345" });
    const status = vi.spyOn(host, "status").mockResolvedValue({
      running: true,
      installed: true,
      agentInstalled: true,
      platform: "linux",
      platforms: [],
    });
    const installed = vi
      .spyOn(host as unknown as { installed: () => Promise<boolean> }, "installed")
      .mockResolvedValue(true);
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Response.json({
        simulators: [{ id: "sim", name: "iPhone", platform: "ios", booted: true, physical: false }],
      }),
    );
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_exe, args) =>
        args[1] === "session"
          ? '{"success":true,"data":{"sessions":[{"name":"bycoda-ios-sim","platform":"ios","id":"sim"}]}}'
          : '{"success":false,"error":"app unavailable"}',
      );
    try {
      await expect(host.action("sim", { type: "snapshot" })).rejects.toThrow(
        "Open an app before controlling",
      );
      await expect(host.action("sim", { type: "openApp", app: "Missing" })).rejects.toThrow(
        "app unavailable",
      );
      await expect(host.action("sim", { type: "type", text: "hello" })).rejects.toThrow(
        "Open an app before controlling",
      );
      expect(command.mock.calls.map((call) => call[1][1])).toEqual([
        "session",
        "session",
        "open",
        "session",
      ]);
    } finally {
      command.mockRestore();
      fetch.mockRestore();
      installed.mockRestore();
      status.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("resolves bundled npm from this.baseDir/runtime before global host runtime", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-device-runtime-npm-"));
    const sdk = join(directory, "sdk");
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb.exe"), "");
    const bundledNpm = join(directory, "runtime", "node_modules", "npm", "bin", "npm-cli.js");
    await mkdir(join(directory, "runtime", "node_modules", "npm", "bin"), { recursive: true });
    await writeFile(bundledNpm, "");
    const host = new DeviceHost(directory, {
      platform: "win32",
      nodePath: join(directory, "isolated-node", "node.exe"),
      env: { ANDROID_HOME: sdk, PATH: "" },
    });
    const command = vi
      .spyOn(deviceProcesses, "deviceCommand")
      .mockImplementation(async (_exe, args, options) => {
        if (args[0] === bundledNpm && options?.cwd) {
          const entry = join(
            options.cwd,
            "node_modules",
            "expo-device-hub",
            "dist",
            "server",
            "cli.mjs",
          );
          await mkdir(join(options.cwd, "node_modules", "expo-device-hub", "dist", "server"), {
            recursive: true,
          });
          await writeFile(entry, "");
        }
        return "";
      });
    try {
      await host.setup(false);
      expect(command).toHaveBeenCalledWith(
        join(directory, "isolated-node", "node.exe"),
        [bundledNpm, "install", "--no-audit", "--no-fund", "--omit=dev"],
        expect.anything(),
      );
    } finally {
      command.mockRestore();
      await rm(directory, { recursive: true, force: true });
    }
  });
  it("auto-detects ~/Android/Sdk on Linux when ANDROID_HOME and ANDROID_SDK_ROOT are unset", async () => {
    const fakeHome = await mkdtemp(join(tmpdir(), "bycoda-linux-home-"));
    const sdk = join(fakeHome, "Android", "Sdk");
    await mkdir(join(sdk, "platform-tools"), { recursive: true });
    await writeFile(join(sdk, "platform-tools", "adb"), "");
    const host = new DeviceHost(fakeHome, {
      platform: "linux",
      env: { HOME: fakeHome, PATH: "" },
    });
    try {
      const resolvedEnv = (host as unknown as { env: NodeJS.ProcessEnv }).env;
      expect(resolvedEnv.ANDROID_HOME).toBe(sdk);
      const adb = (
        host as unknown as { androidBinary: (tool: "adb" | "emulator") => string }
      ).androidBinary("adb");
      expect(adb).toBe(join(sdk, "platform-tools", "adb"));
    } finally {
      await rm(fakeHome, { recursive: true, force: true });
    }
  });
  it("falls back to PATH for Android binaries and throws a clear error when missing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "bycoda-android-bin-"));
    const binDir = join(directory, "path-bin");
    await mkdir(binDir, { recursive: true });
    const pathAdb = join(binDir, "adb");
    await writeFile(pathAdb, "");
    const hostWithPath = new DeviceHost(directory, {
      platform: "linux",
      env: { HOME: directory, PATH: binDir },
    });
    const hostMissing = new DeviceHost(directory, {
      platform: "linux",
      env: { HOME: directory, ANDROID_HOME: join(directory, "empty-sdk"), PATH: "" },
    });
    try {
      const binaryOf = (h: DeviceHost, tool: "adb" | "emulator") =>
        (h as unknown as { androidBinary: (t: "adb" | "emulator") => string }).androidBinary(tool);
      expect(binaryOf(hostWithPath, "adb")).toBe(pathAdb);
      expect(() => binaryOf(hostWithPath, "emulator")).toThrow(
        /Android SDK tool 'emulator' was not found/,
      );
      expect(() => binaryOf(hostMissing, "adb")).toThrow(
        /Android SDK tool 'adb' was not found.*platform-tools/,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
