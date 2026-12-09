import type { ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { HostRefusalErrorCode } from "../../../src/shared/model/host-contracts/schemas";
import { HostDomainRefusalError } from "../../domains/context";
import { DeviceAuthorityRevokedError } from "../device-authority";
import { stopDeviceChild } from "../device-process";
import { defaultSshSpawn, sessionCommand, type SshRunPorts } from "./ssh-bootstrap";
import {
  SshDeviceError,
  classifySpawnError,
  classifySshFailure,
  sshChildEnv,
  sshInvocationArgs,
} from "./ssh-endpoint";
import {
  LineReader,
  MAX_FRAME_BYTES,
  RUNNER_PING_MS,
  RUNNER_PROTOCOL,
  encodeFrame,
  parseRunnerFrame,
  type ClientFrame,
  type RunnerFrame,
  type RunnerMethod,
} from "./ssh-protocol";

export const SSH_SESSION_TIMING = {
  /** From spawn to the runner's hello: ssh connect, Node start and the Host's own set-up. */
  handshakeMs: 30_000,
  pingMs: RUNNER_PING_MS,
  missLimit: 3,
  /** After a dispose frame the runner gets this long before its process is stopped. */
  graceMs: 5_000,
};
const STDERR_TAIL_CHARS = 4096;

export interface SshSessionPorts extends SshRunPorts {
  /** Validated 12-digit hex digest of the installed runner. */
  hex: string;
  timing?: Partial<typeof SSH_SESSION_TIMING>;
}
export interface SshCallOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  /** The runner admitted the effect (for example, a touch reached the device queue). */
  onAdmitted?: () => void;
}
interface Pending {
  method: RunnerMethod;
  resolve(value: unknown): void;
  reject(error: Error): void;
  onAdmitted?: () => void;
  cleanup(): void;
}

function remoteError(frame: Extract<RunnerFrame, { t: "error" }>): Error {
  if (frame.refusal)
    return new HostDomainRefusalError(
      frame.refusal.code as HostRefusalErrorCode,
      frame.refusal.category,
      frame.refusal.retryable,
      frame.message,
    );
  if (frame.code === "DEVICE_AUTHORITY_REVOKED") return new DeviceAuthorityRevokedError();
  const error = new Error(frame.message);
  if (frame.code) Object.assign(error, { code: frame.code });
  return error;
}

/**
 * One ssh stdio session with the remote device runner. It never replays a call: when the
 * connection ends, every call that was already written fails with an unknown outcome.
 */
export class SshSession {
  private readonly timing: typeof SSH_SESSION_TIMING;
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, Pending>();
  private readonly timers = new Set<NodeJS.Timeout>();
  private readonly decoder = new StringDecoder("utf8");
  private stderr = "";
  private seq = 0;
  private pings = 0;
  private misses = 0;
  private received = false;
  private hello?: Extract<RunnerFrame, { t: "hello" }>;
  private ended?: SshDeviceError;
  private intentional = false;
  private resolveReady!: (session: SshSession) => void;
  private rejectReady!: (error: SshDeviceError) => void;
  /** Settles with the first hello; rejects with the classified failure otherwise. */
  readonly ready = new Promise<SshSession>((resolve, reject) => {
    this.resolveReady = resolve;
    this.rejectReady = reject;
  });
  private resolveClosed!: () => void;
  readonly closed = new Promise<void>((resolve) => {
    this.resolveClosed = resolve;
  });
  /** Called once when the session ends; `undefined` after an intentional dispose. */
  onClose?: (error: SshDeviceError | undefined) => void;

  constructor(ports: SshSessionPorts) {
    this.timing = { ...SSH_SESSION_TIMING, ...ports.timing };
    // The ready promise is observed by `open`; an unobserved rejection must not escape.
    this.ready.catch(() => {});
    const reader = new LineReader(
      MAX_FRAME_BYTES,
      (line) => this.line(line),
      () => this.end(new SshDeviceError("DEVICE_SSH_DISCONNECTED")),
    );
    try {
      this.child = (ports.spawn ?? defaultSshSpawn)(
        ports.sshPath,
        sshInvocationArgs(ports.endpoint, sessionCommand(ports.hex)),
        {
          env: sshChildEnv(ports.env),
          windowsHide: true,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    } catch (cause) {
      this.child = undefined as unknown as ChildProcess;
      this.end(cause instanceof SshDeviceError ? cause : classifySpawnError(cause));
      return;
    }
    this.child.stdout?.on("data", (chunk: Buffer) => {
      this.received = true;
      reader.push(chunk);
    });
    this.child.stderr?.on("data", (chunk: Buffer) => {
      this.stderr = `${this.stderr}${this.decoder.write(chunk)}`.slice(-STDERR_TAIL_CHARS);
    });
    this.child.stdin?.on("error", () => {
      // The exit event carries the reason a broken pipe happened.
    });
    this.child.once("error", (cause) => this.end(classifySpawnError(cause)));
    this.child.once("close", (code) =>
      this.end(
        this.hello
          ? new SshDeviceError("DEVICE_SSH_DISCONNECTED")
          : classifySshFailure(this.stderr, code, "bootstrap"),
      ),
    );
    this.later(() => {
      // Exit status 255 is ssh's own: a silent handshake timeout reads as an unreachable server.
      if (!this.hello) this.end(classifySshFailure(this.stderr, 255, "connect"));
    }, this.timing.handshakeMs);
  }

  /** Opens a session and waits for the runner's hello. */
  static async open(ports: SshSessionPorts): Promise<SshSession> {
    const session = new SshSession(ports);
    return session.ready;
  }

  get isOpen(): boolean {
    return this.hello !== undefined && this.ended === undefined;
  }
  get pendingCalls(): number {
    return this.pending.size;
  }
  /** Remote operating system, from the hello frame. */
  get remotePlatform(): string | undefined {
    return this.hello?.platform;
  }

  private later(action: () => void, ms: number): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      action();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  private line(line: string): void {
    if (this.ended) return;
    const frame = parseRunnerFrame(line);
    if (!this.hello) {
      // Shell profiles can print before the runner starts; only the hello frame counts.
      if (frame?.t !== "hello") return;
      if (frame.v !== RUNNER_PROTOCOL) {
        this.end(new SshDeviceError("DEVICE_SSH_BOOTSTRAP"));
        return;
      }
      this.hello = frame;
      this.startPings();
      this.resolveReady(this);
      return;
    }
    if (!frame) {
      this.end(new SshDeviceError("DEVICE_SSH_DISCONNECTED"));
      return;
    }
    if (frame.t === "result" || frame.t === "error" || frame.t === "event") {
      const entry = this.pending.get(frame.id);
      if (!entry) return;
      if (frame.t === "event") {
        entry.onAdmitted?.();
        return;
      }
      entry.cleanup();
      if (frame.t === "result") entry.resolve(frame.v);
      else entry.reject(remoteError(frame));
    }
  }

  private startPings(): void {
    const tick = () => {
      if (this.ended) return;
      this.misses = this.received ? 0 : this.misses + 1;
      this.received = false;
      if (this.misses >= this.timing.missLimit) {
        this.end(new SshDeviceError("DEVICE_SSH_DISCONNECTED"));
        return;
      }
      try {
        this.send({ t: "ping", n: ++this.pings });
      } catch {
        // The pipe closed between ticks; a timer callback must not throw.
        this.end(new SshDeviceError("DEVICE_SSH_DISCONNECTED"));
        return;
      }
      this.later(tick, this.timing.pingMs);
    };
    this.later(tick, this.timing.pingMs);
  }

  private send(frame: ClientFrame): void {
    const stdin = this.child?.stdin;
    if (!stdin || !stdin.writable) throw new SshDeviceError("DEVICE_SSH_DISCONNECTED");
    stdin.write(encodeFrame(frame));
  }

  /** Sends one call. A call is never sent again, whatever happens to the connection. */
  call<T>(method: RunnerMethod, args: unknown[], options: SshCallOptions): Promise<T> {
    if (this.ended || !this.hello)
      return Promise.reject(this.ended ?? new SshDeviceError("DEVICE_SSH_DISCONNECTED"));
    if (options.signal?.aborted) return Promise.reject(options.signal.reason);
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        try {
          this.send({ t: "cancel", id });
        } catch {
          // The connection is already gone; the end handler fails the call.
        }
      };
      const onAbort = () => {
        if (!this.pending.delete(id)) return;
        entry.cleanup();
        cancel();
        reject(options.signal?.reason);
      };
      const timer = this.later(() => {
        if (!this.pending.delete(id)) return;
        entry.cleanup();
        cancel();
        reject(
          new Error(
            `DEVICE_REMOTE_TIMEOUT: The device host did not answer ${method} in time; the last action may not have run.`,
          ),
        );
      }, options.timeoutMs);
      const entry: Pending = {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        onAdmitted: options.onAdmitted,
        cleanup: () => {
          this.pending.delete(id);
          clearTimeout(timer);
          this.timers.delete(timer);
          options.signal?.removeEventListener("abort", onAbort);
        },
      };
      this.pending.set(id, entry);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      try {
        this.send({ t: "call", id, m: method, a: args });
      } catch (cause) {
        entry.cleanup();
        reject(cause as Error);
      }
    });
  }

  /** First end wins: fails every call that was written and releases the process. */
  private end(error: SshDeviceError): void {
    if (this.ended) return;
    this.ended = error;
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    this.rejectReady(error);
    for (const entry of this.pending.values()) {
      entry.cleanup();
      entry.reject(error);
    }
    this.pending.clear();
    const child = this.child;
    if (child) {
      child.stdout?.destroy();
      child.stderr?.destroy();
      void stopDeviceChild(child).catch(() => {});
    }
    this.resolveClosed();
    this.onClose?.(this.intentional ? undefined : error);
  }

  /** `dispose` frame, a short grace for the runner to stop its devices, then the process. */
  async dispose(): Promise<void> {
    if (this.ended) return;
    this.intentional = true;
    try {
      this.send({ t: "dispose" });
      this.child?.stdin?.end();
    } catch {
      // Already disconnected.
    }
    await Promise.race([
      this.closed,
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.timing.graceMs);
        void this.closed.then(() => clearTimeout(timer)).catch(() => clearTimeout(timer));
      }),
    ]);
    this.end(new SshDeviceError("DEVICE_SSH_DISCONNECTED"));
    await this.closed;
  }
}
