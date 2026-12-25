type Result = Record<string, any>;
type Send = (
  method: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
  callerSignal?: AbortSignal,
  onSend?: () => void,
) => Promise<Result>;

export type McpHttpConnection = { send: Send; close: () => Promise<void> };

type Entry = {
  connection: McpHttpConnection;
  active: number;
  lifetime: NodeJS.Timeout;
  idle?: NodeJS.Timeout;
};

const MAX_SESSIONS = 32;
const IDLE_MS = 2 * 60_000;
const LIFETIME_MS = 15 * 60_000;

/** A lease carries the caller's own deadline. Retired sessions close after their last lease. */
export class McpHttpSessions {
  private readonly entries = new Map<string, Entry>();

  acquire(
    key: string,
    connect: () => McpHttpConnection,
    signal: AbortSignal,
    callerSignal?: AbortSignal,
  ) {
    let entry = this.entries.get(key);
    if (!entry) {
      if (this.entries.size >= MAX_SESSIONS) {
        const idle = [...this.entries].find(([, candidate]) => candidate.active === 0);
        if (!idle) throw new Error("MCP HTTP connection capacity reached.");
        this.retire(...idle);
      }
      const connection = connect();
      const lifetime = setTimeout(() => this.retire(key, entry!), LIFETIME_MS).unref();
      entry = { connection, active: 0, lifetime };
      this.entries.set(key, entry);
    }
    clearTimeout(entry.idle);
    entry.active++;
    const leased = entry;
    const send = async (method: string, params: Record<string, unknown>, onSend?: () => void) => {
      try {
        return await leased.connection.send(method, params, signal, callerSignal, onSend);
      } catch (error) {
        this.retire(key, leased);
        throw error;
      }
    };
    let released = false;
    return Object.assign(send, {
      close: async () => {
        if (released) return;
        released = true;
        if (--leased.active > 0) return;
        if (this.entries.get(key) !== leased) {
          await leased.connection.close();
        } else {
          leased.idle = setTimeout(() => this.retire(key, leased), IDLE_MS).unref();
        }
      },
    });
  }

  clear(): void {
    for (const [key, entry] of this.entries) this.retire(key, entry);
  }

  private retire(key: string, entry: Entry): void {
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    clearTimeout(entry.idle);
    clearTimeout(entry.lifetime);
    if (entry.active === 0) void entry.connection.close().catch(() => undefined);
  }
}
