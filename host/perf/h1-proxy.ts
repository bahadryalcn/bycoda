import { createServer, connect, type Server, type Socket } from "node:net";
import { nowMs } from "./h1-util";

export type ProxyOptions = {
  /** One-way delay added to every chunk, in each direction (RTT = 2 x this). */
  oneWayDelayMs: number;
  /** Rate cap per direction in bytes per second. */
  bytesPerSecond: number;
};

export type ProxyStats = {
  connections: number;
  bytesToHost: number;
  bytesFromHost: number;
  /** Longest a chunk waited for the rate cap (not counting the fixed delay). */
  maxBacklogMs: number;
};

/**
 * Test-only TCP forwarder on 127.0.0.1: a fixed one-way delay plus a serialization-rate cap per
 * direction, like a slow remote link. It copies bytes and never looks at them.
 */
export class DelayProxy {
  readonly stats: ProxyStats = {
    connections: 0,
    bytesToHost: 0,
    bytesFromHost: 0,
    maxBacklogMs: 0,
  };
  private readonly server: Server;
  private readonly sockets = new Set<Socket>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  port = 0;

  constructor(
    private readonly targetPort: number,
    private readonly options: ProxyOptions,
  ) {
    this.server = createServer((client) => this.accept(client));
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", resolve);
    });
    this.port = (this.server.address() as { port: number }).port;
  }

  private lane(source: Socket, destination: Socket, counter: "bytesToHost" | "bytesFromHost") {
    let freeAt = 0;
    source.on("data", (chunk: Buffer) => {
      this.stats[counter] += chunk.length;
      const now = nowMs();
      const start = Math.max(now, freeAt);
      this.stats.maxBacklogMs = Math.max(this.stats.maxBacklogMs, start - now);
      freeAt = start + (chunk.length / this.options.bytesPerSecond) * 1000;
      const release = freeAt + this.options.oneWayDelayMs - now;
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        if (!destination.destroyed) destination.write(chunk);
      }, release);
      this.timers.add(timer);
    });
    source.on("close", () => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        destination.destroy();
      }, this.options.oneWayDelayMs + 10);
      this.timers.add(timer);
    });
    source.on("error", () => destination.destroy());
  }

  private accept(client: Socket): void {
    this.stats.connections++;
    const upstream = connect({ host: "127.0.0.1", port: this.targetPort });
    this.sockets.add(client);
    this.sockets.add(upstream);
    client.setNoDelay(true);
    upstream.setNoDelay(true);
    this.lane(client, upstream, "bytesToHost");
    this.lane(upstream, client, "bytesFromHost");
    const forget = (socket: Socket) => socket.once("close", () => this.sockets.delete(socket));
    forget(client);
    forget(upstream);
  }

  async close(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}
