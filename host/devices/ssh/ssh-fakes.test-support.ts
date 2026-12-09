import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { vi } from "vitest";
import { serveDeviceRunner, type RunnerHost } from "./device-runner-entry";
import type { SshSpawn } from "./ssh-bootstrap";
import type { SshDeviceEndpoint } from "./ssh-endpoint";

export const ENDPOINT: SshDeviceEndpoint = {
  host: "mac.example.test",
  user: "dev",
  port: 2222,
  identityFile: "/home/dev/.ssh/id_ed25519",
};

/** A stand-in for the ssh client process: streams the test controls and a scripted exit. */
export class FakeSshChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly pid = 4242;
  /** Every line the Host wrote to the remote side, parsed when it is JSON. */
  readonly written: string[] = [];
  private pending = "";
  private readonly chunks: Buffer[] = [];
  /** Settles when the Host closed its end of the remote's standard input. */
  readonly inputEnded: Promise<void>;

  constructor() {
    super();
    this.inputEnded = new Promise((resolve) => this.stdin.once("end", () => resolve()));
    this.stdin.on("data", (chunk: Buffer) => {
      this.chunks.push(chunk);
      this.pending += chunk.toString("utf8");
      let end = this.pending.indexOf("\n");
      while (end !== -1) {
        this.written.push(this.pending.slice(0, end));
        this.pending = this.pending.slice(end + 1);
        end = this.pending.indexOf("\n");
      }
    });
  }

  /** Everything the Host wrote to the remote's standard input so far. */
  input(): Buffer {
    return Buffer.concat(this.chunks);
  }

  /** Frames the Host wrote after the session started. */
  frames(): Record<string, unknown>[] {
    return this.written.flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  }

  /** The ssh process ends, optionally after printing to stderr. */
  finish(code: number | null, stderr?: string, signal: NodeJS.Signals | null = null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    if (stderr) this.stderr.write(stderr);
    this.exitCode = code;
    this.signalCode = signal;
    this.stdin.destroy();
    this.stdout.end();
    this.stderr.end();
    this.emit("exit", code, signal);
    setImmediate(() => this.emit("close", code, signal));
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    this.finish(null, undefined, signal);
    return true;
  }
}

export const asChild = (child: FakeSshChild) => child as unknown as ChildProcess;

export interface SpawnCall {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  child: FakeSshChild;
  /** The remote command: the last argument. */
  command: string;
}

/** A spawner whose children are produced by `script`; calls are recorded in order. */
export function fakeSpawn(script: (call: SpawnCall) => void) {
  const calls: SpawnCall[] = [];
  const spawn: SshSpawn = (file, args, options) => {
    const child = new FakeSshChild();
    const call: SpawnCall = { file, args, env: options.env, child, command: args.at(-1) ?? "" };
    calls.push(call);
    // The consumer attaches its listeners synchronously after spawn returns.
    setImmediate(() => script(call));
    return asChild(child);
  };
  return { spawn, calls };
}

export interface FakeRemoteOptions {
  /** `missing` models a server without Node 22.12 or npm. */
  node?: "ok" | "missing";
  /** The runner is already installed (the marker exists). */
  present?: boolean;
  /** The finalize step finds a different digest. */
  digestMismatch?: boolean;
  /** Fail any run whose remote command matches. */
  failures?: { command: RegExp; code: number; stderr: string; times?: number }[];
  /** Lines the login shell prints before the runner starts. */
  noise?: string[];
  /** The device host served by the runner. */
  host?: RunnerHost;
  /** Runner idle period; short values test stdin silence. */
  idleMs?: number;
  /** Replaces the whole runner: the session child is handed to the test. */
  rawSession?: (child: FakeSshChild) => void;
}

/**
 * A remote server speaking the three bootstrap commands and, for the session, the real
 * device runner over the child's streams. Probe results follow the documented JSON line.
 */
export function fakeRemote(options: FakeRemoteOptions = {}) {
  const uploads: Buffer[] = [];
  const scripts: string[] = [];
  const sessions: FakeSshChild[] = [];
  const failures = (options.failures ?? []).map((failure) => ({ ...failure }));
  const remote = fakeSpawn((call) => {
    const { child, command } = call;
    const failure = failures.find(
      (entry) => entry.command.test(command) && (entry.times === undefined || entry.times > 0),
    );
    if (failure) {
      if (failure.times !== undefined) failure.times--;
      child.finish(failure.code, failure.stderr);
      return;
    }
    if (command === "sh -s") {
      void child.inputEnded
        .then(() => {
          const script = child.input().toString("utf8");
          scripts.push(script);
          child.stdout.write("Last login: Tue Dec  9 10:00:00 on ttys001\n");
          if (script.includes("\nS=")) {
            child.stdout.write(options.digestMismatch ? '{"error":"digest"}\n' : '{"ok":true}\n');
          } else if (options.node === "missing") {
            child.stdout.write('{"error":"node"}\n');
          } else {
            child.stdout.write(
              `${JSON.stringify({
                node: "/opt/homebrew/bin/node",
                version: "22.12.0",
                platform: "darwin",
                arch: "arm64",
                present: options.present === true,
              })}\n`,
            );
          }
          child.finish(0);
        })
        .catch(() => {});
      return;
    }
    if (command.startsWith("cat > .bycoda/device-host/upload-")) {
      void child.inputEnded
        .then(() => {
          uploads.push(child.input());
          child.finish(0);
        })
        .catch(() => {});
      return;
    }
    if (command.startsWith("exec sh .bycoda/device-host/start-")) {
      sessions.push(child);
      if (options.rawSession) {
        options.rawSession(child);
        return;
      }
      for (const line of options.noise ?? []) child.stdout.write(`${line}\n`);
      // The runner reads what the Host writes and answers on stdout, like the real process.
      void serveDeviceRunner({
        input: child.stdin,
        output: child.stdout,
        host: options.host ?? fakeRunnerHost(),
        platform: "darwin",
        node: "v22.12.0",
        idleMs: options.idleMs,
      })
        .then(() => child.finish(0))
        .catch(() => {});
      return;
    }
    child.finish(2, "unexpected remote command");
  });
  return { ...remote, uploads, scripts, sessions };
}

const status = {
  running: true,
  installed: true,
  agentInstalled: true,
  platform: "darwin",
  platforms: [
    { platform: "ios" as const, available: true },
    { platform: "android" as const, available: false },
  ],
};
export const REMOTE_DEVICE = {
  id: "emulator-5554",
  name: "Pixel",
  platform: "android" as const,
  version: "15",
  booted: true,
  physical: false,
};

/** A device host double with recordable calls; every method resolves a plain value. */
export function fakeRunnerHost(overrides: Partial<Record<string, unknown>> = {}) {
  const host = {
    status: vi.fn(async () => status),
    list: vi.fn(async () => ({ devices: [REMOTE_DEVICE], errors: [] as string[] })),
    setup: vi.fn(async () => status),
    start: vi.fn(async () => status),
    stop: vi.fn(async () => ({ ...status, running: false })),
    preflight: vi.fn(async (deviceId?: string) => ({
      status,
      devices: [REMOTE_DEVICE],
      errors: [] as string[],
      device: deviceId ? REMOTE_DEVICE : undefined,
      checks: { sdk: true, device: true, tools: true, agentControl: true },
    })),
    boot: vi.fn(async () => REMOTE_DEVICE),
    capture: vi.fn(async () => ({
      mime: "image/png" as const,
      base64: "AAAA",
      capturedAt: "2026-12-09T10:00:00.000Z",
    })),
    inspect: vi.fn(async (id: string) => ({ deviceId: id, inspectionId: "i1", nodes: [] })),
    action: vi.fn(async () => "ok"),
    prepareExpo: vi.fn(async () => ({ app: "host.exp.exponent" })),
    openExpo: vi.fn(async () => undefined),
    sendTouch: vi.fn(async () => undefined),
    prepareTouch: vi.fn(async () => undefined),
    releaseTouch: vi.fn(async () => undefined),
    dispose: vi.fn(async () => undefined),
    streams: {
      read: vi.fn(async () => ({ cursor: 1, reset: true, base64: "", width: 1, height: 1 })),
    },
    ...overrides,
  };
  return host as typeof host & RunnerHost;
}
