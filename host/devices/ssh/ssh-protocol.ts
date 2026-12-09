/**
 * Newline-delimited JSON between the local Host and the remote device runner. The remote
 * side serves a closed method map; nothing in a frame is ever a command line.
 */
export const RUNNER_PROTOCOL = 1;
/** Largest accepted line: a 4 MiB screenshot is about 5.4 MiB of base64. */
export const MAX_FRAME_BYTES = 12 * 1024 * 1024;
/** The runner stops itself after this long without any frame from the Host. */
export const RUNNER_IDLE_MS = 45_000;
export const RUNNER_PING_MS = 10_000;

export const RUNNER_METHODS = [
  "status",
  "list",
  "setup",
  "start",
  "stop",
  "preflight",
  "boot",
  "capture",
  "inspect",
  "action",
  "prepareExpo",
  "openExpo",
  "sendTouch",
  "prepareTouch",
  "releaseTouch",
  "streams.read",
] as const;
export type RunnerMethod = (typeof RUNNER_METHODS)[number];
const METHOD_SET: ReadonlySet<string> = new Set(RUNNER_METHODS);
export const isRunnerMethod = (value: unknown): value is RunnerMethod =>
  typeof value === "string" && METHOD_SET.has(value);

export type ClientFrame =
  | { t: "call"; id: number; m: RunnerMethod; a: unknown[] }
  | { t: "cancel"; id: number }
  | { t: "ping"; n: number }
  | { t: "dispose" };

export type RunnerFrame =
  | { t: "hello"; v: number; platform: string; node: string }
  | { t: "result"; id: number; v?: unknown }
  | {
      t: "error";
      id: number;
      message: string;
      code?: string;
      refusal?: { code: string; category: "conflict" | "validation"; retryable: boolean };
    }
  | { t: "event"; id: number; e: "admitted" }
  | { t: "pong"; n: number }
  | { t: "bye" };

export const encodeFrame = (frame: ClientFrame | RunnerFrame): string =>
  `${JSON.stringify(frame)}\n`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const counter = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** `undefined` for anything that is not a well-formed runner frame. */
export function parseRunnerFrame(line: string): RunnerFrame | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  switch (value.t) {
    case "hello":
      return typeof value.v === "number" &&
        typeof value.platform === "string" &&
        typeof value.node === "string"
        ? { t: "hello", v: value.v, platform: value.platform, node: value.node }
        : undefined;
    case "result":
      return counter(value.id) ? { t: "result", id: value.id, v: value.v } : undefined;
    case "error": {
      if (!counter(value.id) || typeof value.message !== "string") return undefined;
      const refusal = isRecord(value.refusal) ? value.refusal : undefined;
      return {
        t: "error",
        id: value.id,
        message: value.message.slice(0, 4000),
        ...(typeof value.code === "string" ? { code: value.code.slice(0, 80) } : {}),
        ...(refusal &&
        typeof refusal.code === "string" &&
        /^[A-Z][A-Z0-9_]{2,79}$/.test(refusal.code) &&
        (refusal.category === "conflict" || refusal.category === "validation") &&
        typeof refusal.retryable === "boolean"
          ? {
              refusal: {
                code: refusal.code,
                category: refusal.category,
                retryable: refusal.retryable,
              },
            }
          : {}),
      };
    }
    case "event":
      return counter(value.id) && value.e === "admitted"
        ? { t: "event", id: value.id, e: "admitted" }
        : undefined;
    case "pong":
      return counter(value.n) ? { t: "pong", n: value.n } : undefined;
    case "bye":
      return { t: "bye" };
    default:
      return undefined;
  }
}

/** `undefined` for anything outside the closed set of client frames. */
export function parseClientFrame(line: string): ClientFrame | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  if (value.t === "call")
    return counter(value.id) && isRunnerMethod(value.m) && Array.isArray(value.a)
      ? { t: "call", id: value.id, m: value.m, a: value.a }
      : undefined;
  if (value.t === "cancel") return counter(value.id) ? { t: "cancel", id: value.id } : undefined;
  if (value.t === "ping") return counter(value.n) ? { t: "ping", n: value.n } : undefined;
  return value.t === "dispose" ? { t: "dispose" } : undefined;
}

/**
 * Splits a byte stream into lines and decodes each line lossily, so one invalid byte or a
 * chunk that ends inside a multibyte character never ends the reader.
 */
export class LineReader {
  private parts: Buffer[] = [];
  private pending = 0;
  private overflowed = false;
  constructor(
    private readonly maxBytes: number,
    private readonly onLine: (line: string) => void,
    private readonly onOverflow: () => void,
  ) {}

  push(chunk: Buffer): void {
    let start = 0;
    while (!this.overflowed) {
      const end = chunk.indexOf(0x0a, start);
      if (end === -1) break;
      this.parts.push(chunk.subarray(start, end));
      this.pending += end - start;
      start = end + 1;
      const line = Buffer.concat(this.parts, this.pending);
      this.parts = [];
      this.pending = 0;
      if (line.length > this.maxBytes) return this.overflow();
      this.onLine(line.toString("utf8"));
    }
    if (this.overflowed) return;
    const rest = chunk.subarray(start);
    this.parts.push(rest);
    this.pending += rest.length;
    if (this.pending > this.maxBytes) this.overflow();
  }

  private overflow(): void {
    this.overflowed = true;
    this.parts = [];
    this.pending = 0;
    this.onOverflow();
  }
}
