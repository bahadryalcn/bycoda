import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import {
  DeviceActionSchema,
  DeviceTouchSchema,
} from "../../../src/shared/model/host-contracts/native-devices";
import { HostDomainRefusalError } from "../../domains/context";
import type { DeviceEffectContext } from "../device-authority";
import { DeviceHost, type DeviceHostSurface } from "../device-host";
import {
  LineReader,
  MAX_FRAME_BYTES,
  RUNNER_IDLE_MS,
  RUNNER_PROTOCOL,
  encodeFrame,
  parseClientFrame,
  type RunnerFrame,
  type RunnerMethod,
} from "./ssh-protocol";

/** The device host surface the runner serves; no lease or preview objects cross the wire. */
export type RunnerHost = Pick<
  DeviceHostSurface,
  | "status"
  | "list"
  | "setup"
  | "start"
  | "stop"
  | "preflight"
  | "boot"
  | "capture"
  | "inspect"
  | "action"
  | "prepareExpo"
  | "openExpo"
  | "sendTouch"
  | "prepareTouch"
  | "releaseTouch"
  | "dispose"
> & { streams: Pick<DeviceHostSurface["streams"], "read"> };

interface CallContext {
  effect: DeviceEffectContext;
  signal: AbortSignal;
  admitted(): void;
}
type Handler = (host: RunnerHost, args: unknown[], context: CallContext) => Promise<unknown>;

const invalid = (name: string) => new Error(`Invalid device request: ${name}`);
const text = (value: unknown, name: string, max = 200): string => {
  if (typeof value !== "string" || value.length === 0 || value.length > max) throw invalid(name);
  return value;
};
const optionalText = (value: unknown, name: string, max = 600): string | undefined =>
  value === undefined || value === null ? undefined : text(value, name, max);
const parsed = <T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  value: unknown,
  name: string,
): T => {
  const result = schema.safeParse(value);
  if (!result.success) throw invalid(name);
  return result.data;
};

/** The closed method map: anything else is refused before it reaches a device. */
const HANDLERS: Record<RunnerMethod, Handler> = {
  status: (host, _args, { effect }) => host.status(effect),
  list: (host, _args, { effect }) => host.list(effect),
  setup: (host, args, { effect }) => {
    if (typeof args[0] !== "boolean") throw invalid("agentAccess");
    return host.setup(args[0], effect);
  },
  start: (host, _args, { effect }) => host.start(effect),
  stop: (host, _args, { effect }) => host.stop(effect),
  preflight: (host, args, { effect }) =>
    host.preflight(optionalText(args[0], "deviceId", 200), effect),
  boot: (host, args, { effect }) => host.boot(text(args[0], "deviceId"), effect),
  capture: (host, args, { effect }) => {
    const options = args[1];
    if (options !== undefined && (typeof options !== "object" || options === null))
      throw invalid("options");
    const maxEdge = (options as { maxEdge?: unknown } | undefined)?.maxEdge;
    if (maxEdge !== undefined && (typeof maxEdge !== "number" || !Number.isFinite(maxEdge)))
      throw invalid("maxEdge");
    return host.capture(text(args[0], "deviceId"), effect, {
      maxEdge: maxEdge as number | undefined,
    });
  },
  inspect: (host, args, { effect }) =>
    host.inspect(text(args[0], "deviceId"), text(args[1], "scope", 600), effect),
  action: (host, args, { effect }) =>
    host.action(
      text(args[0], "deviceId"),
      parsed(DeviceActionSchema, args[1], "action"),
      effect,
      optionalText(args[2], "scope"),
    ),
  prepareExpo: (host, args, { effect }) => {
    if (typeof args[2] !== "boolean") throw invalid("install");
    return host.prepareExpo(
      text(args[0], "deviceId"),
      text(args[1], "sdkVersion", 40),
      args[2],
      effect,
    );
  },
  openExpo: (host, args, { effect }) =>
    host.openExpo(text(args[0], "deviceId"), text(args[1], "url", 2048), effect),
  sendTouch: (host, args, { effect, admitted }) =>
    host.sendTouch(
      text(args[0], "deviceId"),
      text(args[1], "leaseId"),
      parsed(DeviceTouchSchema, args[2], "touch"),
      effect,
      admitted,
    ),
  prepareTouch: (host, args, { effect }) =>
    host.prepareTouch(text(args[0], "deviceId"), text(args[1], "leaseId"), effect),
  releaseTouch: (host, args) =>
    host.releaseTouch(text(args[0], "deviceId"), text(args[1], "leaseId")),
  "streams.read": (host, args, { effect, signal }) => {
    const cursor = args[1];
    if (cursor !== undefined && cursor !== null && typeof cursor !== "number")
      throw invalid("cursor");
    return host.streams.read(
      text(args[0], "deviceId"),
      (cursor as number | null | undefined) ?? undefined,
      effect,
      args[2] === true ? { signal } : undefined,
    );
  },
};

const MAX_IN_FLIGHT = 64;
const DISPOSE_DEADLINE_MS = 10_000;

export interface RunnerIo {
  input: Readable;
  output: Writable;
  host: RunnerHost;
  platform?: string;
  node?: string;
  idleMs?: number;
}

function errorFrame(id: number, error: unknown): RunnerFrame {
  const cause = error instanceof Error ? error : new Error(String(error));
  const code = (cause as { code?: unknown }).code;
  return {
    t: "error",
    id,
    message: cause.message.slice(0, 4000),
    ...(typeof code === "string" ? { code } : {}),
    ...(cause instanceof HostDomainRefusalError
      ? {
          refusal: {
            code: cause.code,
            category: cause.category,
            retryable: cause.retryable,
          },
        }
      : {}),
  };
}

/**
 * Serves one session: hello, then calls until the Host disposes, stdin ends or the Host goes
 * silent for the idle period. Resolves after the devices were released.
 */
export function serveDeviceRunner(io: RunnerIo): Promise<void> {
  return new Promise((resolve) => {
    const calls = new Map<number, AbortController>();
    let closing = false;
    let idle: NodeJS.Timeout | undefined;
    // Set once the farewell was written or the output failed; nothing is written after it.
    let finished = false;
    const write = (frame: RunnerFrame, done?: () => void) => {
      // Handlers that settle after shutdown began have no reader left; only the farewell goes out.
      if (finished || (closing && frame.t !== "bye")) {
        done?.();
        return;
      }
      const line = encodeFrame(frame);
      if (Buffer.byteLength(line, "utf8") > MAX_FRAME_BYTES) {
        if (frame.t === "result" || frame.t === "error")
          io.output.write(
            encodeFrame({
              t: "error",
              id: frame.id,
              message: "The device host reply was too large.",
            }),
          );
        done?.();
        return;
      }
      io.output.write(line, done);
    };
    // A closed pipe (the ssh client went away) must not become an unhandled error event.
    io.output.on("error", () => {
      finished = true;
      resolve();
    });
    const shutdown = () => {
      if (closing) return;
      closing = true;
      clearTimeout(idle);
      for (const controller of calls.values()) controller.abort();
      calls.clear();
      const deadline = new Promise<void>((done) => setTimeout(done, DISPOSE_DEADLINE_MS).unref());
      void Promise.race([io.host.dispose().catch(() => {}), deadline])
        .then(() =>
          write({ t: "bye" }, () => {
            finished = true;
            resolve();
          }),
        )
        .catch(() => resolve());
    };
    const arm = () => {
      clearTimeout(idle);
      idle = setTimeout(shutdown, io.idleMs ?? RUNNER_IDLE_MS);
      idle.unref?.();
    };
    const start = (id: number, method: RunnerMethod, args: unknown[]) => {
      if (calls.has(id) || calls.size >= MAX_IN_FLIGHT) {
        write(errorFrame(id, new Error("Too many device calls are running.")));
        return;
      }
      const controller = new AbortController();
      calls.set(id, controller);
      const context: CallContext = {
        effect: { authorized: () => !closing && !controller.signal.aborted },
        signal: controller.signal,
        admitted: () => {
          if (!closing && calls.has(id)) write({ t: "event", id, e: "admitted" });
        },
      };
      void Promise.resolve()
        .then(() => HANDLERS[method](io.host, args, context))
        .then(
          (value) => write({ t: "result", id, v: value ?? null }),
          (error: unknown) => write(errorFrame(id, error)),
        )
        .finally(() => calls.delete(id));
    };
    const reader = new LineReader(
      1024 * 1024,
      (line) => {
        if (closing) return;
        arm();
        const frame = parseClientFrame(line);
        if (!frame) return;
        if (frame.t === "call") start(frame.id, frame.m, frame.a);
        else if (frame.t === "cancel") calls.get(frame.id)?.abort();
        else if (frame.t === "ping") write({ t: "pong", n: frame.n });
        else shutdown();
      },
      shutdown,
    );
    io.input.on("data", (chunk: Buffer) => reader.push(chunk));
    io.input.once("end", shutdown);
    io.input.once("error", shutdown);
    arm();
    write({
      t: "hello",
      v: RUNNER_PROTOCOL,
      platform: io.platform ?? process.platform,
      node: io.node ?? process.version,
    });
  });
}

// The start script sets this variable; importing the module (tests, the Host bundle's own
// type checks) never starts a runner.
if (process.env.BYCODA_DEVICE_RUNNER === "1") {
  // stdout is the protocol channel; anything a dependency logs goes to stderr instead.
  const output = process.stdout;
  console.log = console.error;
  console.info = console.error;
  console.debug = console.error;
  const host = new DeviceHost(join(homedir(), ".bycoda", "device-host"));
  serveDeviceRunner({ input: process.stdin, output, host }).then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
