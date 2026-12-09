import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BROWSER_RECORDING_DIRECTORY } from "../browser/browser-recording";
import {
  DeviceRecordings,
  type DeviceRecordingCaller,
  type DeviceRecordingPorts,
} from "./device-recording";
import { DEVICE_RECORDING_TOOLS, describeDeviceRecordingTool } from "./device-recording-tools";

class FakeChild extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: string | null = null;
  signals: string[] = [];
  /** Signals that make the fake recorder finalize its file and exit. */
  constructor(private readonly onSignal?: (child: FakeChild) => void) {
    super();
  }
  kill(signal: string = "SIGTERM") {
    this.signals.push(signal);
    this.onSignal?.(this);
    return true;
  }
  end(code = 0) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.stdout.end();
    this.stderr.end();
    this.emit("close", code);
  }
}

const caller: DeviceRecordingCaller = { scope: "session-1", agent: true };
const ANDROID = "emulator-5554";
const IOS = "A1B2C3D4-0000-4000-8000-000000000001";

describe("DeviceRecordings", () => {
  let dir: string;
  let children: FakeChild[];
  let spawned: { command: string; args: string[] }[];
  let commands: { command: string; args: string[] }[];
  let accessOn: boolean;
  let platform: NodeJS.Platform;
  let ids = 0;

  const spawnFake = ((command: string, args: string[]) => {
    spawned.push({ command, args });
    const isAndroid = args[0] === "-s";
    const child = new FakeChild((self) => {
      // simctl and screenrecord finalize their file when interrupted, then exit.
      if (self.signals.at(-1) === "SIGINT") setTimeout(() => self.end(0), 0);
    });
    if (isAndroid) setTimeout(() => child.stdout.write("4242\n"), 0);
    children.push(child);
    if (!isAndroid) writeFileSync(args[args.length - 1]!, "mp4-bytes");
    return child;
  }) as unknown as NonNullable<DeviceRecordingPorts["spawn"]>;

  const commandFake = vi.fn(async (command: string, args: string[]) => {
    commands.push({ command, args });
    if (args.includes("kill")) {
      const target = children.at(-1);
      setTimeout(() => target?.end(0), 0);
    }
    if (args.includes("pull")) await writeFile(args[args.length - 1]!, "mp4-bytes");
    return "";
  }) as unknown as NonNullable<DeviceRecordingPorts["command"]>;

  const make = (overrides: Partial<DeviceRecordingPorts> = {}) =>
    new DeviceRecordings({
      dataDir: dir,
      device: async (id) => ({
        id,
        platform: id === IOS ? "ios" : "android",
        booted: true,
      }),
      platform: () => platform,
      adb: () => "adb",
      env: () => ({}),
      assertAgentAccess: async () => {
        if (!accessOn) throw new Error("DEVICES_AGENT_ACCESS_OFF: switched off");
      },
      spawn: spawnFake,
      command: commandFake,
      newId: () => `rec${++ids}`,
      ...overrides,
    });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "device-recording-"));
    children = [];
    spawned = [];
    commands = [];
    accessOn = true;
    platform = "darwin";
    ids = 0;
    vi.mocked(commandFake).mockClear();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await rm(dir, { recursive: true, force: true });
  });

  it("records an Android device and stops only its own recorder by pid", async () => {
    const recordings = make();
    const started = await recordings.call(
      "devices.recording.start",
      { deviceId: ANDROID, requestId: "r1", maxSeconds: 30 },
      caller,
    );
    expect(started).toMatchObject({ recordingId: "rec1", deviceId: ANDROID, maxSeconds: 30 });
    expect(spawned[0]!.command).toBe("adb");
    expect(spawned[0]!.args.slice(0, 3)).toEqual(["-s", ANDROID, "shell"]);
    expect(spawned[0]!.args[3]).toContain("exec screenrecord");
    expect(spawned[0]!.args[3]).toContain("--time-limit 30");
    expect(spawned[0]!.args[3]).toContain("/data/local/tmp/bycoda-rec-rec1.mp4");

    const result = (await recordings.call(
      "devices.recording.stop",
      { recordingId: "rec1" },
      caller,
    )) as { path: string; durationMs: number; bytes: number };
    expect(result.path).toBe(join(dir, BROWSER_RECORDING_DIRECTORY, "device-rec1.mp4"));
    expect(result.bytes).toBe("mp4-bytes".length);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    const killed = commands.find((entry) => entry.args.includes("kill"))!;
    expect(killed.args).toEqual(["-s", ANDROID, "shell", "kill", "-INT", "4242"]);
    // The live view's own screenrecord is never matched by name.
    for (const entry of [...commands, ...spawned])
      expect(entry.args.join(" ")).not.toMatch(/pkill|killall/);
    expect(commands.map((entry) => entry.args)).toContainEqual([
      "-s",
      ANDROID,
      "pull",
      "/data/local/tmp/bycoda-rec-rec1.mp4",
      result.path,
    ]);
    expect(commands.map((entry) => entry.args)).toContainEqual([
      "-s",
      ANDROID,
      "shell",
      "rm",
      "-f",
      "/data/local/tmp/bycoda-rec-rec1.mp4",
    ]);
    // A second stop returns the finished result again.
    await expect(
      recordings.call("devices.recording.stop", { recordingId: "rec1" }, caller),
    ).resolves.toEqual(result);
    expect(recordings.status({ recordingId: "rec1" }, caller)).toMatchObject({
      state: "done",
      stopReason: "stopped",
    });
  });

  it("records an iOS simulator with simctl and interrupts only that child", async () => {
    const recordings = make();
    await recordings.call("devices.recording.start", { deviceId: IOS, requestId: "r1" }, caller);
    expect(spawned[0]).toMatchObject({
      command: "/usr/bin/xcrun",
      args: [
        "simctl",
        "io",
        IOS,
        "recordVideo",
        "--codec=h264",
        "--force",
        join(dir, BROWSER_RECORDING_DIRECTORY, "device-rec1.mp4"),
      ],
    });
    const result = await recordings.call("devices.recording.stop", { recordingId: "rec1" }, caller);
    expect(children[0]!.signals).toEqual(["SIGINT"]);
    expect(result).toMatchObject({ bytes: "mp4-bytes".length });
  });

  it("refuses iOS recording away from macOS", async () => {
    platform = "win32";
    await expect(
      make().call("devices.recording.start", { deviceId: IOS, requestId: "r1" }, caller),
    ).rejects.toThrow("DEVICE_RECORDING_UNSUPPORTED");
    expect(spawned).toHaveLength(0);
  });

  it("returns the same recording for a repeated requestId", async () => {
    const recordings = make();
    const [first, second] = await Promise.all([
      recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "same" }, caller),
      recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "same" }, caller),
    ]);
    const third = await recordings.call(
      "devices.recording.start",
      { deviceId: ANDROID, requestId: "same" },
      caller,
    );
    expect(second).toEqual(first);
    expect(third).toMatchObject({ recordingId: "rec1" });
    expect(spawned).toHaveLength(1);
    await expect(
      recordings.call("devices.recording.start", { deviceId: IOS, requestId: "same" }, caller),
    ).rejects.toThrow("DEVICE_RECORDING_REQUEST_REUSED");
    await recordings.dispose();
  });

  it("refuses a second recording on the same device and frees it after stop", async () => {
    const recordings = make();
    await recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller);
    await expect(
      recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "b" }, caller),
    ).rejects.toThrow("DEVICE_RECORDING_BUSY");
    await recordings.call("devices.recording.stop", { recordingId: "rec1" }, caller);
    await expect(
      recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "b" }, caller),
    ).resolves.toMatchObject({ recordingId: "rec2" });
    await recordings.dispose();
  });

  it("refuses machineId and bad parameters before touching a device", async () => {
    const recordings = make();
    await expect(
      recordings.call(
        "devices.recording.start",
        { deviceId: ANDROID, requestId: "a", machineId: "other" },
        caller,
      ),
    ).rejects.toThrow("DEVICE_RECORDING_MACHINE");
    for (const maxSeconds of [0, 181, 1.5, "30"])
      await expect(
        recordings.call(
          "devices.recording.start",
          { deviceId: ANDROID, requestId: "a", maxSeconds },
          caller,
        ),
      ).rejects.toThrow("maxSeconds must be an integer from 1 to 180");
    await expect(
      recordings.call("devices.recording.start", { requestId: "a" }, caller),
    ).rejects.toThrow("deviceId");
    expect(spawned).toHaveLength(0);
  });

  it("refuses an unbooted device and an unsafe serial", async () => {
    await expect(
      make({ device: async (id) => ({ id, platform: "android", booted: false }) }).call(
        "devices.recording.start",
        { deviceId: ANDROID, requestId: "a" },
        caller,
      ),
    ).rejects.toThrow("DEVICE_OFF");
    await expect(
      make({ device: async () => ({ id: "x; reboot", platform: "android", booted: true }) }).call(
        "devices.recording.start",
        { deviceId: "x; reboot", requestId: "a" },
        caller,
      ),
    ).rejects.toThrow("Invalid Android device serial");
    expect(spawned).toHaveLength(0);
  });

  it("stops at maxSeconds", async () => {
    let clock = 0;
    const fire: (() => void)[] = [];
    const recordings = make({
      now: () => clock,
      setTimer: (action) => {
        fire.push(action);
        return 0 as unknown as ReturnType<typeof setTimeout>;
      },
    });
    await recordings.call(
      "devices.recording.start",
      { deviceId: ANDROID, requestId: "a", maxSeconds: 2 },
      caller,
    );
    clock = 2000;
    fire[0]!();
    await vi.waitFor(() =>
      expect(recordings.status({ recordingId: "rec1" }, caller)).toMatchObject({
        state: "done",
        stopReason: "max-duration",
        result: { durationMs: 2000 },
      }),
    );
  });

  it("does not signal a pid once the recorder has exited", async () => {
    const recordings = make();
    await recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller);
    children[0]!.end(0);
    await vi.waitFor(() =>
      expect(recordings.status({ recordingId: "rec1" }, caller)).toMatchObject({
        state: expect.stringMatching(/done|failed/),
      }),
    );
    expect(commands.some((entry) => entry.args.includes("kill"))).toBe(false);
  });

  it("stops a recorder whose pid arrives after the start gave up", async () => {
    let late: FakeChild | undefined;
    const recordings = make({
      startDeadlineMs: 5,
      spawn: ((command: string, args: string[]) => {
        spawned.push({ command, args });
        late = new FakeChild();
        children.push(late);
        return late;
      }) as unknown as NonNullable<DeviceRecordingPorts["spawn"]>,
    });
    await expect(
      recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller),
    ).rejects.toThrow("did not report its process id");
    const remote = "/data/local/tmp/bycoda-rec-rec1.mp4";
    expect(commands.map((entry) => entry.args)).toContainEqual([
      "-s",
      ANDROID,
      "shell",
      "rm",
      "-f",
      remote,
    ]);
    late!.stdout.write("777\n");
    await vi.waitFor(() =>
      expect(commands.map((entry) => entry.args)).toContainEqual([
        "-s",
        ANDROID,
        "shell",
        "kill",
        "-INT",
        "777",
      ]),
    );
  });

  it("fails instead of returning an unfinished Android video when the recorder never exits", async () => {
    const pulled: string[][] = [];
    const recordings = make({
      spawn: ((command: string, args: string[]) => {
        spawned.push({ command, args });
        const child = new FakeChild();
        setTimeout(() => child.stdout.write("4242\n"), 0);
        children.push(child);
        return child;
      }) as unknown as NonNullable<DeviceRecordingPorts["spawn"]>,
      command: (async (_command: string, args: string[]) => {
        if (args.includes("pull")) pulled.push(args);
        return "";
      }) as unknown as NonNullable<DeviceRecordingPorts["command"]>,
    });
    await recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller);
    vi.useFakeTimers();
    const stopped = recordings.call("devices.recording.stop", { recordingId: "rec1" }, caller);
    const failure = expect(stopped).rejects.toThrow("did not finish in time");
    await vi.advanceTimersByTimeAsync(20_001);
    await failure;
    expect(pulled).toEqual([]);
    expect(recordings.status({ recordingId: "rec1" }, caller)).toMatchObject({ state: "failed" });
  });

  it("stops a start that is still in flight when the Host shuts down", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const recordings = make({
      device: async (id) => {
        await gate;
        return { id, platform: "android", booted: true };
      },
    });
    const starting = recordings.start({ deviceId: ANDROID, requestId: "slow" }, caller);
    const disposing = recordings.dispose();
    release();
    await starting.catch(() => undefined);
    await disposing;
    expect(recordings.status({ recordingId: "rec1" }, caller)).toMatchObject({
      state: "done",
      stopReason: "host-shutdown",
    });
    expect(commands.some((entry) => entry.args.includes("kill"))).toBe(true);
  });

  it("refuses SSH device sources", async () => {
    await expect(
      make().call(
        "devices.recording.start",
        { deviceId: "ssh:0123456789abcdef:emulator-5554", requestId: "a" },
        caller,
      ),
    ).rejects.toThrow("DEVICE_RECORDING_SOURCE_UNSUPPORTED");
  });

  it("finishes a recording whose device went away", async () => {
    const recordings = make();
    await recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller);
    children[0]!.end(1);
    await vi.waitFor(() =>
      expect(recordings.status({ recordingId: "rec1" }, caller)).toMatchObject({
        stopReason: "device-lost",
        state: expect.stringMatching(/done|failed/),
      }),
    );
  });

  it("finishes running recordings at Host shutdown and refuses new ones", async () => {
    const recordings = make();
    await recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller);
    await recordings.dispose();
    expect(recordings.status({ recordingId: "rec1" }, caller)).toMatchObject({
      state: "done",
      stopReason: "host-shutdown",
    });
    await expect(
      recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "b" }, caller),
    ).rejects.toThrow("DEVICE_RECORDING_CLOSED");
  });

  it("stops agent calls while the owner switch is off, but not owner calls", async () => {
    accessOn = false;
    const recordings = make();
    for (const action of [
      "devices.recording.start",
      "devices.recording.stop",
      "devices.recording.status",
    ])
      await expect(
        recordings.call(action, { deviceId: ANDROID, requestId: "a", recordingId: "x" }, caller),
      ).rejects.toThrow("DEVICES_AGENT_ACCESS_OFF");
    expect(spawned).toHaveLength(0);
    await expect(
      recordings.call(
        "devices.recording.start",
        { deviceId: ANDROID, requestId: "a" },
        { scope: "owner", agent: false },
      ),
    ).resolves.toMatchObject({ recordingId: "rec1" });
    await recordings.dispose();
  });

  it("keeps recordings private to their caller scope", async () => {
    const recordings = make();
    await recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller);
    const other = { scope: "session-2", agent: true };
    await expect(
      recordings.call("devices.recording.stop", { recordingId: "rec1" }, other),
    ).rejects.toThrow("Unknown device recording");
    expect(recordings.status({}, other)).toEqual({ recording: null });
    await recordings.dispose();
  });

  it("allows a retry of the same requestId after a failed start", async () => {
    const recordings = make({
      device: vi
        .fn()
        .mockRejectedValueOnce(new Error("DEVICE_UNAVAILABLE: gone"))
        .mockResolvedValue({ id: ANDROID, platform: "android", booted: true }),
    });
    await expect(
      recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller),
    ).rejects.toThrow("DEVICE_UNAVAILABLE");
    await expect(
      recordings.call("devices.recording.start", { deviceId: ANDROID, requestId: "a" }, caller),
    ).resolves.toMatchObject({ recordingId: "rec1" });
    await recordings.dispose();
  });
});

describe("device recording tool schemas", () => {
  it("describes every tool and forbids unknown keys and machineId", () => {
    for (const [action, schema] of Object.entries(DEVICE_RECORDING_TOOLS)) {
      expect(describeDeviceRecordingTool(action)).toBeTruthy();
      expect(schema.additionalProperties).toBe(false);
      expect(Object.keys(schema.properties)).not.toContain("machineId");
    }
    expect(DEVICE_RECORDING_TOOLS["devices.recording.start"].required).toEqual([
      "deviceId",
      "requestId",
    ]);
    expect(DEVICE_RECORDING_TOOLS["devices.recording.start"].properties.maxSeconds).toMatchObject({
      minimum: 1,
      maximum: 180,
    });
  });
});
