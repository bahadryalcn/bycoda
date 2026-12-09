import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
// oxlint-disable-next-line no-restricted-imports -- recordings are output videos, not Host state; the Host never reads them at startup
import { mkdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { elapsedSince, isoTimestamp, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { BROWSER_RECORDING_DIRECTORY } from "../browser/browser-recording";
import { splitStdoutLines } from "../mcp/hub/stdout-lines";
import { deviceCommand } from "./device-process";

export { DEVICES_RECORDING_CAPABILITY } from "./device-recording-tools";

const DEFAULT_MAX_SECONDS = 60;
const MAX_SECONDS_LIMIT = 180;
/** Bound for the pid line of the Android recorder and for an adb helper command. */
const START_DEADLINE_MS = 15_000;
const HELPER_DEADLINE_MS = 10_000;
/** After SIGINT / kill -INT the recorder finalizes the MP4; past this it is killed and the file may be unusable. */
const FINALIZE_DEADLINE_MS = 20_000;
const PULL_DEADLINE_MS = 120_000;
const LINE_BYTES = 64 * 1024;
const RETAIN_MS = 24 * 60 * 60 * 1000;
/** A recorder that dies this close to its limit ended because of the limit, not the device. */
const LIMIT_SLACK_MS = 2000;
const SERIAL = /^[A-Za-z0-9._:-]{1,100}$/;
const UDID = /^[0-9A-Fa-f-]{8,64}$/;
const ANDROID_TOOL_BITRATE = "6000000";

export type DeviceRecordingResult = {
  path: string;
  durationMs: number;
  bytes: number;
  mimeType: "video/mp4";
};
type RecordingState = "recording" | "finishing" | "done" | "failed";
/** Who is calling: an agent session is gated by the owner's switch and sees only its own recordings. */
export type DeviceRecordingCaller = { scope: string; agent: boolean };
export type DeviceRecordingPorts = {
  /** Host data directory; videos land in the browser recordings folder beside it. */
  dataDir: string;
  device(id: string): Promise<{ id: string; platform: "ios" | "android"; booted: boolean }>;
  platform(): NodeJS.Platform;
  adb(): string;
  env(): NodeJS.ProcessEnv;
  /** Throws while the owner's agent device switch is off. */
  assertAgentAccess(): Promise<void>;
  spawn?: typeof spawn;
  command?: typeof deviceCommand;
  now?: () => number;
  wallNow?: () => number;
  newId?: () => string;
  /** Wait for the Android recorder's pid; injected by tests. */
  startDeadlineMs?: number;
  /** Schedules the max-duration stop; injected by tests. */
  setTimer?: (action: () => void, ms: number) => ReturnType<typeof setTimeout>;
};

/** One platform's running recorder. `finish` is called once and resolves to the finished local file. */
type Recorder = {
  /** Resolves when the recorder process ended on its own or after finish. */
  exited: Promise<void>;
  finish(): Promise<string>;
};
type Receipt = { deviceId: string; start: Promise<Recording>; recordingId?: string };
type Recording = {
  id: string;
  scope: string;
  deviceId: string;
  requestId: string;
  maxSeconds: number;
  startedAt: string;
  startedMono: number;
  state: RecordingState;
  stopReason?: string;
  error?: string;
  result?: DeviceRecordingResult;
  finishedMono?: number;
  recorder?: Recorder;
  timer?: ReturnType<typeof setTimeout>;
  done?: Promise<void>;
};

const refuse = (code: string, message: string) => new Error(`${code}: ${message}`);

function boundedString(value: unknown, name: string, max: number) {
  if (typeof value !== "string" || !value || value.length > max)
    throw new Error(`${name} must be a string of 1 to ${max} characters`);
  return value;
}
function maxSecondsParam(value: unknown) {
  if (value === undefined) return DEFAULT_MAX_SECONDS;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_SECONDS_LIMIT
  )
    throw new Error(`maxSeconds must be an integer from 1 to ${MAX_SECONDS_LIMIT}`);
  return value;
}
function logFailure(error: unknown) {
  console.error("Device recording background step failed:", errorMessage(error));
}
function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Device recording failed.";
}
/** Keeps the last few lines a child printed; each line is decoded on its own, lossily. */
function diagnosticTail(child: ChildProcess) {
  const tail: string[] = [];
  const lines = splitStdoutLines(
    (line) => {
      if (!line.trim()) return;
      tail.push(line.trim().slice(0, 300));
      if (tail.length > 5) tail.shift();
    },
    () => undefined,
    LINE_BYTES,
  );
  child.stderr?.on("data", (chunk: Buffer) => lines.push(chunk));
  child.stderr?.on("end", () => lines.end());
  return () => tail.at(-1) ?? "no recorder output";
}
function exitOf(child: ChildProcess) {
  return new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("close", () => resolve());
    child.once("error", () => resolve());
  });
}
/** Resolves true when the child ended inside the wait. */
function endedWithin(exited: Promise<void>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  return Promise.race([exited.then(() => true), expired]).finally(() => clearTimeout(timer));
}

const byHost = new WeakMap<object, DeviceRecordings>();
/** Ties the service to the Host engine so RPC and agent-tool handlers find it without new bindings. */
export function registerDeviceRecordings(owner: object, recordings: DeviceRecordings) {
  byHost.set(owner, recordings);
  // The paired-owner WebSocket port holds the engine's store, not the engine.
  const store = (owner as { store?: unknown }).store;
  if (typeof store === "object" && store !== null) byHost.set(store, recordings);
}
export function deviceRecordingsOf(owner: object) {
  const recordings = byHost.get(owner);
  if (!recordings) throw new Error("Device recording is not available on this Host.");
  return recordings;
}

/**
 * Records a booted device's screen to MP4 on this Host. The operation is passive: it never
 * takes a control lease. iOS simulators use `simctl io recordVideo` (macOS); Android runs
 * `screenrecord` on the device and stops only the process it started, never the live view's.
 */
export class DeviceRecordings {
  private readonly recordings = new Map<string, Recording>();
  /** requestId receipts: a repeat of the same request returns the same recording. */
  private readonly receipts = new Map<string, Receipt>();
  /** Devices with a recording that is starting or running. */
  private readonly busyDevices = new Set<string>();
  private readonly now: () => number;
  private readonly wallNow: () => number;
  private readonly newId: () => string;
  private closed = false;

  constructor(private readonly ports: DeviceRecordingPorts) {
    this.now = ports.now ?? monotonicNow;
    this.wallNow = ports.wallNow ?? Date.now;
    this.newId = ports.newId ?? randomUUID;
  }

  private get root() {
    return join(this.ports.dataDir, BROWSER_RECORDING_DIRECTORY);
  }

  async call(action: string, params: Record<string, unknown>, caller: DeviceRecordingCaller) {
    if (caller.agent) await this.ports.assertAgentAccess();
    if (action === "devices.recording.start") return this.start(params, caller);
    if (action === "devices.recording.stop") return this.stop(params, caller);
    if (action === "devices.recording.status") return this.status(params, caller);
    throw new Error("Unknown device recording action.");
  }

  async start(params: Record<string, unknown>, caller: DeviceRecordingCaller) {
    if (params.machineId !== undefined)
      throw refuse(
        "DEVICE_RECORDING_MACHINE",
        "Device recording runs on this Host only; machineId is not supported.",
      );
    const deviceId = boundedString(params.deviceId, "deviceId", 200);
    if (/^ssh:[0-9a-f]{16}:/.test(deviceId))
      throw refuse(
        "DEVICE_RECORDING_SOURCE_UNSUPPORTED",
        "Device recording runs on this Host only; devices on an SSH device source cannot be recorded.",
      );
    const requestId = boundedString(params.requestId, "requestId", 200);
    const maxSeconds = maxSecondsParam(params.maxSeconds);
    if (this.closed) throw refuse("DEVICE_RECORDING_CLOSED", "The Host is shutting down.");
    const key = JSON.stringify([caller.scope, requestId]);
    const receipt = this.receipts.get(key);
    if (receipt) {
      if (receipt.deviceId !== deviceId)
        throw refuse(
          "DEVICE_RECORDING_REQUEST_REUSED",
          "This requestId already started a recording on another device. Use a new requestId.",
        );
      return this.receipt(await receipt.start);
    }
    for (const recording of this.recordings.values())
      if (recording.deviceId === deviceId && this.active(recording))
        throw refuse(
          "DEVICE_RECORDING_BUSY",
          "This device is already being recorded. Stop that recording first.",
        );
    if (this.busyDevices.has(deviceId))
      throw refuse("DEVICE_RECORDING_BUSY", "A recording is already starting on this device.");
    this.busyDevices.add(deviceId);
    const start = this.begin(deviceId, requestId, maxSeconds, caller.scope);
    const entry: Receipt = { deviceId, start };
    this.receipts.set(key, entry);
    try {
      const recording = await start;
      entry.recordingId = recording.id;
      return this.receipt(recording);
    } catch (error) {
      // A refused or failed start is not a receipt: the caller may retry the same request.
      this.receipts.delete(key);
      this.busyDevices.delete(deviceId);
      throw error;
    }
  }

  async stop(params: Record<string, unknown>, caller: DeviceRecordingCaller) {
    const recording = this.lookup(params.recordingId, caller);
    await this.finish(recording, "stopped");
    if (recording.state === "failed") throw new Error(recording.error);
    return recording.result!;
  }

  status(params: Record<string, unknown>, caller: DeviceRecordingCaller) {
    let recording: Recording | undefined;
    if (params.recordingId !== undefined) recording = this.lookup(params.recordingId, caller);
    else
      for (const candidate of this.recordings.values())
        if (candidate.scope === caller.scope) recording = candidate;
    if (!recording) return { recording: null };
    const elapsedMs = Math.round(
      recording.finishedMono !== undefined
        ? recording.finishedMono - recording.startedMono
        : elapsedSince(recording.startedMono, this.now()),
    );
    return {
      recordingId: recording.id,
      deviceId: recording.deviceId,
      state: recording.state,
      startedAt: recording.startedAt,
      elapsedMs,
      ...(recording.stopReason ? { stopReason: recording.stopReason } : {}),
      ...(recording.state === "failed" ? { error: recording.error } : {}),
      ...(recording.result ? { result: recording.result } : {}),
    };
  }

  /** Host shutdown: every running recording is finished and its file kept. */
  async dispose() {
    this.closed = true;
    // A start still in flight is not in `recordings` yet; let it settle so it is stopped too.
    await Promise.allSettled(
      [...this.receipts.values()].filter((entry) => !entry.recordingId).map((entry) => entry.start),
    );
    await Promise.allSettled(
      [...this.recordings.values()]
        .filter((recording) => this.active(recording))
        .map((recording) => this.finish(recording, "host-shutdown")),
    );
  }

  private active(recording: Recording) {
    return recording.state === "recording" || recording.state === "finishing";
  }

  private receipt(recording: Recording) {
    return {
      recordingId: recording.id,
      deviceId: recording.deviceId,
      startedAt: recording.startedAt,
      maxSeconds: recording.maxSeconds,
      state: recording.state,
    };
  }

  private lookup(value: unknown, caller: DeviceRecordingCaller) {
    const recording = typeof value === "string" ? this.recordings.get(value) : undefined;
    if (!recording || recording.scope !== caller.scope)
      throw new Error("Unknown device recording for this caller.");
    return recording;
  }

  private prune() {
    for (const [id, recording] of this.recordings)
      if (
        recording.finishedMono !== undefined &&
        elapsedSince(recording.finishedMono, this.now()) > RETAIN_MS
      )
        this.recordings.delete(id);
    for (const [key, receipt] of this.receipts)
      if (receipt.recordingId && !this.recordings.has(receipt.recordingId))
        this.receipts.delete(key);
  }

  private async begin(deviceId: string, requestId: string, maxSeconds: number, scope: string) {
    this.prune();
    const device = await this.ports.device(deviceId);
    if (!device.booted)
      throw refuse("DEVICE_OFF", "Boot the device before recording it with devices.boot.");
    const id = this.newId();
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const file = join(this.root, `device-${id}.mp4`);
    const recorder =
      device.platform === "ios"
        ? await this.startIos(device.id, file)
        : await this.startAndroid(device.id, id, file, maxSeconds);
    const recording: Recording = {
      id,
      scope,
      deviceId,
      requestId,
      maxSeconds,
      startedAt: isoTimestamp(this.wallNow()) ?? "",
      startedMono: this.now(),
      state: "recording",
      recorder,
    };
    this.recordings.set(id, recording);
    const schedule: NonNullable<DeviceRecordingPorts["setTimer"]> =
      this.ports.setTimer ?? ((action, ms) => setTimeout(action, ms));
    recording.timer = schedule(() => {
      this.finish(recording, "max-duration").catch(logFailure);
    }, maxSeconds * 1000);
    // The recorder ending before stop means the device went away (or the limit ran out).
    recorder.exited
      .then(() => {
        if (recording.state !== "recording") return;
        const limit =
          elapsedSince(recording.startedMono, this.now()) >= maxSeconds * 1000 - LIMIT_SLACK_MS;
        return this.finish(recording, limit ? "max-duration" : "device-lost");
      })
      .catch(logFailure);
    return recording;
  }

  private finish(recording: Recording, reason: string) {
    recording.done ??= this.finalize(recording, reason);
    return recording.done;
  }

  private async finalize(recording: Recording, reason: string) {
    clearTimeout(recording.timer);
    recording.state = "finishing";
    recording.stopReason = reason;
    try {
      const path = await recording.recorder!.finish();
      const bytes = (await stat(path)).size;
      if (bytes <= 0) throw new Error("The recorder produced an empty video.");
      recording.finishedMono = this.now();
      recording.result = {
        path,
        durationMs: Math.min(
          Math.round(recording.finishedMono - recording.startedMono),
          recording.maxSeconds * 1000,
        ),
        bytes,
        mimeType: "video/mp4",
      };
      recording.state = "done";
    } catch (error) {
      recording.finishedMono = this.now();
      recording.state = "failed";
      recording.error = `Device recording failed: ${errorMessage(error)}`;
    } finally {
      this.busyDevices.delete(recording.deviceId);
      recording.recorder = undefined;
    }
  }

  private async startIos(udid: string, file: string): Promise<Recorder> {
    if (this.ports.platform() !== "darwin")
      throw refuse(
        "DEVICE_RECORDING_UNSUPPORTED",
        "iOS simulator recording needs a Mac with Xcode on this Host.",
      );
    if (!UDID.test(udid)) throw new Error("Invalid simulator identifier.");
    const child = (this.ports.spawn ?? spawn)(
      "/usr/bin/xcrun",
      ["simctl", "io", udid, "recordVideo", "--codec=h264", "--force", file],
      {
        env: this.ports.env(),
        windowsHide: true,
        shell: false,
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    const lastLine = diagnosticTail(child);
    const exited = exitOf(child);
    child.once("error", () => undefined); // surfaced through the exit and the missing file
    return {
      exited,
      finish: async () => {
        // SIGINT to this child only: simctl finalizes the MP4 on interrupt.
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGINT");
        if (!(await endedWithin(exited, FINALIZE_DEADLINE_MS))) {
          child.kill("SIGKILL");
          throw new Error(
            "The simulator recorder did not finish in time; the video may be damaged.",
          );
        }
        if (
          !(await stat(file).then(
            (info) => info.size > 0,
            () => false,
          ))
        )
          throw new Error(`The simulator recorder wrote no video (${lastLine()}).`);
        return file;
      },
    };
  }

  private async startAndroid(
    serial: string,
    id: string,
    file: string,
    maxSeconds: number,
  ): Promise<Recorder> {
    if (!SERIAL.test(serial)) throw new Error("Invalid Android device serial.");
    const adb = this.ports.adb();
    const env = this.ports.env();
    const run = this.ports.command ?? deviceCommand;
    const remote = `/data/local/tmp/bycoda-rec-${id}.mp4`;
    // `exec` keeps the shell's pid for screenrecord, so the echoed pid is the recorder itself.
    const child = (this.ports.spawn ?? spawn)(
      adb,
      [
        "-s",
        serial,
        "shell",
        `echo $$; exec screenrecord --bit-rate ${ANDROID_TOOL_BITRATE} --time-limit ${maxSeconds} ${remote}`,
      ],
      { env, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] },
    );
    const lastLine = diagnosticTail(child);
    const exited = exitOf(child);
    child.once("error", () => undefined);
    let hasExited = false;
    exited
      .then(() => {
        hasExited = true;
      })
      .catch(logFailure);
    const cleanRemote = () =>
      run(adb, ["-s", serial, "shell", "rm", "-f", remote], {
        env,
        timeoutMs: HELPER_DEADLINE_MS,
      }).catch(() => undefined);
    // Interrupt only the process this recording started; the live view has its own.
    const interrupt = (target: string) =>
      run(adb, ["-s", serial, "shell", "kill", "-INT", target], {
        env,
        timeoutMs: HELPER_DEADLINE_MS,
      }).catch(() => undefined);
    let startFailed = false;
    const pid = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("The Android recorder did not report its process id.")),
        this.ports.startDeadlineMs ?? START_DEADLINE_MS,
      );
      const lines = splitStdoutLines(
        (line) => {
          const text = line.trim();
          if (!text) return;
          const numeric = /^\d{1,10}$/.test(text);
          // A pid that arrives after the start gave up still belongs to our recorder: stop it.
          if (startFailed) {
            if (numeric) void interrupt(text).then(cleanRemote).catch(logFailure);
            return;
          }
          clearTimeout(timer);
          if (numeric) resolve(text);
          else reject(new Error(`The Android recorder did not start (${text.slice(0, 200)}).`));
        },
        () => undefined,
        LINE_BYTES,
      );
      child.stdout?.on("data", (chunk: Buffer) => lines.push(chunk));
      exited
        .then(() => {
          clearTimeout(timer);
          reject(new Error(`The Android recorder exited at start (${lastLine()}).`));
        })
        .catch(logFailure);
    }).catch(async (error: unknown) => {
      startFailed = true;
      child.kill();
      await cleanRemote();
      throw error;
    });
    return {
      exited,
      finish: async () => {
        try {
          // A recorder that already exited has no process left; its pid may belong to another.
          if (!hasExited) await interrupt(pid);
          if (!(await endedWithin(exited, FINALIZE_DEADLINE_MS))) {
            child.kill();
            // An unfinished MP4 has no moov atom; never hand it out as a finished video.
            throw new Error(
              "The Android recorder did not finish in time; the video may be damaged.",
            );
          }
          await run(adb, ["-s", serial, "pull", remote, file], {
            env,
            timeoutMs: PULL_DEADLINE_MS,
          });
          return file;
        } catch (error) {
          await rm(file, { force: true }).catch(() => undefined);
          throw error;
        } finally {
          await cleanRemote();
        }
      },
    };
  }
}
