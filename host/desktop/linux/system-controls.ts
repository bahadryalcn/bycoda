import { posix } from "node:path";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import { beforeDispatch } from "../desktop-not-delivered";
import type { ByPilotActionResult } from "../bypilot-windows";
import {
  commandRefused,
  systemFailure,
  type ByPilotSystemInput,
  type ByPilotSystemResult,
  type ByPilotSystemStatus,
} from "../system/system-control";
import type { LinuxExec } from "./exec";

const TIMEOUT_MS = 5_000;

export type LinuxSystemPorts = {
  exec: LinuxExec;
  confirm(): Promise<void>;
  signal?: AbortSignal;
  env: NodeJS.ProcessEnv;
  readDir(path: string): Promise<{ name: string }[]>;
  readFile(path: string): Promise<Buffer>;
  monitorsCount(): Promise<number>;
};

type Command = [file: string, args: string[]];

const SINK = "@DEFAULT_AUDIO_SINK@";
const PULSE_SINK = "@DEFAULT_SINK@";

async function read(ports: LinuxSystemPorts, [file, args]: Command) {
  const { stdout } = await ports.exec(file, args, { timeoutMs: TIMEOUT_MS, signal: ports.signal });
  return stdout.toString();
}

/** The first of these tools that takes the command. A tool that is missing or refused did
 * nothing, so the next one may run; any other failure leaves the outcome unknown. */
async function change(ports: LinuxSystemPorts, commands: Command[]): Promise<boolean> {
  for (const [file, args] of commands) {
    await ports.confirm();
    try {
      await ports.exec(file, args, { timeoutMs: TIMEOUT_MS, signal: ports.signal });
      return true;
    } catch (error) {
      if (!commandRefused(error)) throw error;
    }
  }
  return false;
}

async function readAudio(
  ports: LinuxSystemPorts,
): Promise<Pick<ByPilotSystemStatus, "volumePercent" | "muted">> {
  try {
    const output = await read(ports, ["wpctl", ["get-volume", SINK]]);
    const volume = /Volume:\s*(\d+(?:\.\d+)?)/.exec(output)?.[1];
    if (volume !== undefined)
      return {
        volumePercent: Math.min(100, Math.round(Number(volume) * 100)),
        muted: output.includes("[MUTED]"),
      };
  } catch {
    // PulseAudio systems answer through pactl below.
  }
  try {
    const volume = /(\d+)%/.exec(
      await read(ports, ["pactl", ["get-sink-volume", PULSE_SINK]]),
    )?.[1];
    const mute = await read(ports, ["pactl", ["get-sink-mute", PULSE_SINK]]);
    return {
      ...(volume === undefined ? {} : { volumePercent: Math.min(100, Number(volume)) }),
      muted: /Mute:\s*yes/.test(mute),
    };
  } catch {
    return {};
  }
}

async function readBrightness(ports: LinuxSystemPorts) {
  const output = await read(ports, ["brightnessctl", ["-m", "--class=backlight"]]).catch(() => "");
  const percent = /^[^,]*,backlight,\d+,(\d+)%/m.exec(output)?.[1];
  return percent === undefined ? {} : { brightnessPercent: Math.min(100, Number(percent)) };
}

async function readBattery(ports: LinuxSystemPorts) {
  const root = "/sys/class/power_supply";
  const supplies = await ports.readDir(root).catch(() => []);
  const battery = supplies.find(({ name }) => /^BAT/i.test(name));
  if (!battery) return {};
  const file = async (name: string) =>
    (await ports.readFile(posix.join(root, battery.name, name)).catch(() => "")).toString().trim();
  const [capacity, state] = await Promise.all([file("capacity"), file("status")]);
  return {
    ...(/^\d+$/.test(capacity) ? { batteryPercent: Math.min(100, Number(capacity)) } : {}),
    ...(state ? { charging: state !== "Discharging" } : {}),
  };
}

async function status(ports: LinuxSystemPorts): Promise<ByPilotSystemStatus> {
  const [audio, brightness, battery, monitorsCount] = await Promise.all([
    readAudio(ports),
    readBrightness(ports),
    readBattery(ports),
    ports.monitorsCount().catch(() => undefined),
  ]);
  const total = totalmem();
  const free = Math.min(total, freemem());
  return {
    ...audio,
    ...brightness,
    ...battery,
    ...(monitorsCount === undefined ? {} : { monitorsCount }),
    memoryTotalBytes: total,
    memoryAvailableBytes: free,
    memoryUsedPercent: Math.round(((total - free) / total) * 1000) / 10,
    cpuLoadPercent: Math.min(
      100,
      Math.round((loadavg()[0] / Math.max(1, cpus().length)) * 1000) / 10,
    ),
  };
}

/** `input` is already validated by `validateSystemInput`. */
export async function linuxSystemAction(
  input: ByPilotSystemInput,
  ports: LinuxSystemPorts,
): Promise<ByPilotSystemResult> {
  const { action } = input;
  if (action === "status")
    return {
      ok: true,
      verified: true,
      delivery: "delivered_verified",
      system: await status(ports),
    };

  const commands: Command[] | undefined =
    action === "set-volume"
      ? [
          ["wpctl", ["set-volume", SINK, `${input.level}%`]],
          ["pactl", ["set-sink-volume", PULSE_SINK, `${input.level}%`]],
        ]
      : action === "set-mute"
        ? [
            ["wpctl", ["set-mute", SINK, input.muted ? "1" : "0"]],
            ["pactl", ["set-sink-mute", PULSE_SINK, input.muted ? "1" : "0"]],
          ]
        : action === "set-brightness"
          ? [["brightnessctl", ["--class=backlight", "set", `${input.level}%`]]]
          : action === "lock"
            ? [
                [
                  "loginctl",
                  ["lock-session", ...(ports.env.XDG_SESSION_ID ? [ports.env.XDG_SESSION_ID] : [])],
                ],
              ]
            : undefined;
  if (!commands)
    return systemFailure("unsupported_action", `System ${action} is not available on Linux.`);
  await beforeDispatch(() => ports.signal?.throwIfAborted());
  if (!(await change(ports, commands)))
    return systemFailure(
      "unsupported_action",
      `System ${action} needs ${commands.map(([file]) => file).join(" or ")} on this computer.`,
    );

  const after =
    action === "set-volume" || action === "set-mute"
      ? await readAudio(ports)
      : action === "set-brightness"
        ? await readBrightness(ports)
        : {};
  const verified =
    action === "set-volume"
      ? "volumePercent" in after && Math.abs(after.volumePercent! - input.level!) <= 1
      : action === "set-mute"
        ? "muted" in after && after.muted === input.muted
        : action === "set-brightness"
          ? "brightnessPercent" in after && Math.abs(after.brightnessPercent! - input.level!) <= 1
          : false;
  return {
    ok: true,
    verified,
    delivery: verified ? "delivered_verified" : "delivered_unverified",
    ...(action === "lock" ? {} : { system: after }),
  };
}

const MEDIA_COMMANDS: Record<string, Command[]> = {
  volume_up: [
    ["wpctl", ["set-volume", "-l", "1.0", SINK, "5%+"]],
    ["pactl", ["set-sink-volume", PULSE_SINK, "+5%"]],
  ],
  volume_down: [
    ["wpctl", ["set-volume", SINK, "5%-"]],
    ["pactl", ["set-sink-volume", PULSE_SINK, "-5%"]],
  ],
  volume_mute: [
    ["wpctl", ["set-mute", SINK, "toggle"]],
    ["pactl", ["set-sink-mute", PULSE_SINK, "toggle"]],
  ],
  media_play_pause: [["playerctl", ["play-pause"]]],
  media_next: [["playerctl", ["next"]]],
  media_prev: [["playerctl", ["previous"]]],
  media_stop: [["playerctl", ["stop"]]],
};

export const isMediaKey = (key: string) => Object.hasOwn(MEDIA_COMMANDS, key);

export async function pressMediaKey(
  key: string,
  ports: LinuxSystemPorts,
): Promise<ByPilotActionResult> {
  const commands = MEDIA_COMMANDS[key];
  if (await change(ports, commands))
    return { ok: true, verified: false, delivery: "delivered_unverified" };
  return systemFailure(
    "unsupported_key",
    `This key needs ${commands.map(([file]) => file).join(" or ")} and something to control.`,
  );
}
