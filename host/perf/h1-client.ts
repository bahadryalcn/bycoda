import { WebSocket } from "ws";
import { applyStreamSync, type HostSession, type SessionSync } from "../../src/features/connections/model/protocol";
import {
  createStreamDeltaState,
  expandStreamDelta,
  rememberStreamDelta,
  rememberStreamSnapshot,
  type StreamDeltaState,
} from "../../src/features/connections/model/sessionStreamDelta";
import { HOST_SCHEMA_VERSION, WS_SUBPROTOCOL, WS_WIRE_VERSION } from "../../src/shared/model/host-contracts";
import { H1Error, nowMs } from "./h1-util";

export type SubTarget =
  | { kind: "environment" }
  | { kind: "project"; projectId: string; delta?: true }
  | { kind: "session"; sessionId: string; tail?: true }
  | { kind: "delegationMessages"; sessionId: string };

/** What a streaming driver emitted: cumulative assistant characters and when each delta left. */
export type Expect = { offsets: number[]; times: number[]; toolBlocks: number };

export type Sub = {
  id: string;
  target: SubTarget;
  /** Latest applied value: a HostSession for session targets, otherwise the raw payload. */
  known: unknown;
  snapshots: number;
  deltas: number;
  resyncs: number;
  applyErrors: number;
  lastError?: string;
  /** What this tail stream's earlier events established (compact deltas rebuild from it). */
  tail?: StreamDeltaState;
  bytes: number;
  frames: number;
  firstSnapshotMs?: number;
  openedAt: number;
  /** Latencies (ms) from emission of a delta to the client holding its text. */
  latencies: number[];
  expect?: Expect;
  nextExpected: number;
  baseBlockCount: number;
  baseLastId?: string;
  listeners: Array<() => void>;
};

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };

export type ClientStats = {
  bytesIn: number;
  bytesOut: number;
  frames: number;
  /** Wall time spent inside this client's own message handling (a CPU proxy of harness cost). */
  handlerMs: number;
};

/** The real WebSocket protocol of the desktop client: hello, open, apply, ack, resync. */
export class H1Client {
  readonly subs = new Map<string, Sub>();
  readonly stats: ClientStats = { bytesIn: 0, bytesOut: 0, frames: 0, handlerMs: 0 };
  private socket?: WebSocket;
  private sequence = 0;
  private readonly pending = new Map<string, Pending>();
  private opened = 0;
  generation = 0;
  connectedAt = 0;

  constructor(
    private readonly options: {
      wsBase: string;
      httpBase: string;
      token: string;
      environmentId: string;
      clientId: string;
    },
  ) {}

  async connect(): Promise<void> {
    const generation = ++this.generation;
    const socket = new WebSocket(`${this.options.wsBase}/ws`, WS_SUBPROTOCOL, {
      headers: { Authorization: `Bearer ${this.options.token}` },
      perMessageDeflate: false,
    });
    this.socket = socket;
    socket.on("message", (data: Buffer) => {
      const start = nowMs();
      this.stats.bytesIn += data.length;
      this.stats.frames++;
      try {
        this.onMessage(data, generation);
      } finally {
        this.stats.handlerMs += nowMs() - start;
      }
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      for (const [id, pending] of this.pending) {
        pending.reject(new Error("socket closed"));
        this.pending.delete(id);
      }
    });
    socket.on("error", () => undefined);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    const hello = await this.request("connection.hello", {
      environmentId: this.options.environmentId,
      clientId: this.options.clientId,
      clientKind: "desktop",
      supportedWireVersions: [WS_WIRE_VERSION],
      supportedSchemaVersions: [HOST_SCHEMA_VERSION],
    });
    if (hello.error) throw new H1Error(`hello refused: ${JSON.stringify(hello.error)}`);
    this.connectedAt = nowMs();
  }

  get open(): boolean {
    return this.socket?.readyState === WebSocket.OPEN;
  }

  request(method: string, params: unknown): Promise<{ result?: any; error?: any }> {
    const id = `${this.options.clientId}-${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const socket = this.socket;
      if (!socket || socket.readyState !== WebSocket.OPEN) {
        reject(new Error("socket not open"));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new H1Error(`${method} got no reply in 60 s`));
      }, 60_000);
      this.pending.set(id, {
        resolve: (value) => (clearTimeout(timer), resolve(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
      const text = JSON.stringify({ jsonrpc: "2.0", id, method, params });
      this.stats.bytesOut += Buffer.byteLength(text);
      socket.send(text);
    });
  }

  /** Abruptly drops the connection, like a network failure. */
  drop(): void {
    this.socket?.terminate();
  }

  close(): void {
    this.socket?.terminate();
    this.socket = undefined;
  }

  async subscribe(target: SubTarget, expect?: Expect): Promise<Sub> {
    const sub: Sub = {
      id: `${this.options.clientId}-sub-${++this.opened}`,
      target,
      known: undefined,
      snapshots: 0,
      deltas: 0,
      resyncs: 0,
      applyErrors: 0,
      bytes: 0,
      frames: 0,
      openedAt: nowMs(),
      latencies: [],
      expect,
      nextExpected: 0,
      baseBlockCount: 0,
      listeners: [],
    };
    this.subs.set(sub.id, sub);
    await this.open_(sub);
    return sub;
  }

  private async open_(sub: Sub, cursor?: unknown): Promise<void> {
    const reply = await this.request("subscriptions.open", {
      subscriptionId: sub.id,
      target: sub.target,
      ...(cursor ? { cursor } : {}),
    });
    if (reply.error) throw new H1Error(`subscribe refused: ${JSON.stringify(reply.error)}`);
  }

  /** Opens every retained subscription again on a fresh connection, without cursors. */
  async reconnect(): Promise<void> {
    await this.connect();
    for (const sub of this.subs.values()) {
      sub.openedAt = nowMs();
      sub.firstSnapshotMs = undefined;
      sub.snapshots = 0;
      await this.open_(sub);
    }
  }

  async whenApplied(sub: Sub, ready: (sub: Sub) => boolean, timeoutMs: number): Promise<number> {
    const start = nowMs();
    if (ready(sub)) return 0;
    return await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        sub.listeners = sub.listeners.filter((entry) => entry !== check);
        reject(new H1Error(`timed out waiting on ${sub.id} (${sub.target.kind}); snapshots ${sub.snapshots}, deltas ${sub.deltas}, resyncs ${sub.resyncs}, apply errors ${sub.applyErrors} (${sub.lastError ?? "none"})`));
      }, timeoutMs);
      const check = () => {
        if (!ready(sub)) return;
        clearTimeout(timer);
        sub.listeners = sub.listeners.filter((entry) => entry !== check);
        resolve(nowMs() - start);
      };
      sub.listeners.push(check);
    });
  }

  private onMessage(data: Buffer, generation: number): void {
    const text = data.toString("utf8");
    const message = JSON.parse(text) as any;
    if (message.method === "subscription.event") {
      const params = message.params;
      const sub = this.subs.get(params.subscriptionId);
      if (process.env.H1_DEBUG)
        process.stderr.write(`[h1:debug] ${params.subscriptionId} ${sub?.target.kind} ${params.kind} ${data.length} bytes data.kind=${params.data?.kind}\n`);
      if (!sub) return;
      sub.bytes += data.length;
      sub.frames++;
      this.apply(sub, params, generation).catch((error) => {
        sub.applyErrors++;
        sub.lastError = (error as Error).message;
      });
      return;
    }
    if (message.id !== undefined && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id)!;
      this.pending.delete(message.id);
      pending.resolve(message);
    }
  }

  private async apply(sub: Sub, params: any, generation: number): Promise<void> {
    const kind = params.kind as string;
    if (kind === "closed" || kind === "resync-required") {
      sub.resyncs++;
      sub.known = undefined;
      if (generation === this.generation && this.open) await this.open_(sub).catch(() => undefined);
      return;
    }
    let data = params.data;
    if (data && typeof data === "object" && data.kind === "bulk") data = await this.fetchBulk(data);
    try {
      if (sub.target.kind === "session") {
        if (kind === "snapshot") {
          sub.known = data as HostSession;
          const blocks = (sub.known as HostSession).session.blocks;
          sub.tail = createStreamDeltaState();
          rememberStreamSnapshot(sub.tail, blocks);
          if (sub.baseLastId === undefined) {
            sub.baseBlockCount = blocks.length;
            sub.baseLastId = blocks.at(-1)?.id;
          }
        } else {
          if (!sub.tail) throw new Error("delta before snapshot");
          const delta = expandStreamDelta(data, sub.tail) as SessionSync;
          if (delta.kind === "delta") rememberStreamDelta(sub.tail, delta.blockIds, delta.blocks as never);
          sub.known = applyStreamSync(sub.known as HostSession | undefined, delta);
        }
      } else sub.known = data;
      if (kind === "snapshot") {
        sub.snapshots++;
        sub.firstSnapshotMs ??= nowMs() - sub.openedAt;
      } else sub.deltas++;
    } catch (error) {
      // Like the desktop client: a delta that does not apply is dropped and the stream is read again.
      sub.applyErrors++;
      sub.lastError = (error as Error).message;
      sub.known = undefined;
      if (generation === this.generation && this.open) await this.open_(sub).catch(() => undefined);
      return;
    }
    this.recordLatency(sub);
    for (const listener of sub.listeners) listener();
    if (generation === this.generation && this.open)
      void this.request("subscriptions.ack", { subscriptionId: sub.id, cursor: params.cursor }).catch(
        () => undefined,
      );
  }

  /** Cumulative assistant characters of blocks created after the first snapshot. */
  assistantChars(sub: Sub): number {
    const session = (sub.known as HostSession | undefined)?.session;
    if (!session) return 0;
    let chars = 0;
    const blocks = session.blocks;
    const start = sub.baseLastId === undefined ? 0 : blocks.findLastIndex((b) => b.id === sub.baseLastId) + 1;
    for (let i = start; i < blocks.length; i++) if (blocks[i]!.role === "assistant") chars += blocks[i]!.text.length;
    return chars;
  }

  private recordLatency(sub: Sub): void {
    const expect = sub.expect;
    if (!expect || sub.target.kind !== "session") return;
    const chars = this.assistantChars(sub);
    const now = nowMs();
    while (sub.nextExpected < expect.offsets.length && expect.offsets[sub.nextExpected]! <= chars) {
      sub.latencies.push(now - expect.times[sub.nextExpected]!);
      sub.nextExpected++;
    }
  }

  private async fetchBulk(descriptor: { transferId: string; totalBytes: number; chunkBytes: number }): Promise<unknown> {
    const parts: Buffer[] = [];
    for (let offset = 0; offset < descriptor.totalBytes; offset += descriptor.chunkBytes) {
      const response = await fetch(`${this.options.httpBase}/ws-bulk/${descriptor.transferId}?offset=${offset}`, {
        headers: { Authorization: `Bearer ${this.options.token}` },
      });
      if (!response.ok) throw new H1Error(`bulk transfer refused: ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      this.stats.bytesIn += bytes.length;
      parts.push(bytes);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  }
}
