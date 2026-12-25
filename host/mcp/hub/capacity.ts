import { logMcpIssue, type McpChild } from "./child";
import type { HubOptions } from "./hub";

export const MAX_HUB_CHILDREN = 48;
/** Longest a start waits for a process slot at capacity before failing. */
export const CAPACITY_WAIT_MS = 5_000;
/** A child still handshaking after this long may be evicted to free a slot. Shorter than the
 * wait, so a stuck start can free a slot within one wait. */
export const STARTUP_GRACE_MS = 4_000;
const PRUNE_IDLE_MS = 60 * 60_000;

type SlotTicket = { wake: () => void; closed: boolean };

/** Process slots for the Hub's children: eviction at the cap, the wait queue and idle pruning. */
export class HubCapacity {
  readonly maxChildren: number;
  private closed = false;
  /** Children that hold a slot before their process exists (between reserve and spawn). */
  private readonly claimed = new Set<McpChild>();
  /** Starts waiting for a slot, oldest first; only the head may take a freed slot. */
  private readonly slotQueue: SlotTicket[] = [];

  constructor(
    /** The Hub's children by launch key; pruning drops idle entries from it. */
    private readonly children: Map<string, McpChild>,
    private readonly options: Pick<HubOptions, "maxChildren" | "capacityWaitMs" | "startupGraceMs">,
    private readonly now: () => number,
  ) {
    this.maxChildren = options.maxChildren ?? MAX_HUB_CHILDREN;
  }

  /** Keeps at most `maxChildren` processes (a claimed, not yet spawned one counts). At the cap
   * it waits, oldest start first, for a slot: a child that finishes its work or exits, or one
   * that has been handshaking past the grace period, frees one. Fails after `capacityWaitMs`;
   * `signal` (the caller gave up) and `close()` end the wait without taking a slot. */
  async reserve(starting: McpChild, signal: AbortSignal): Promise<{ release(): void }> {
    // A start that reaches here after shutdown is refused like the ones already waiting.
    const ticket: SlotTicket = { wake: () => undefined, closed: this.closed };
    this.slotQueue.push(ticket);
    const waitMs = this.options.capacityWaitMs ?? CAPACITY_WAIT_MS;
    const limit = Date.now() + waitMs;
    try {
      for (;;) {
        if (ticket.closed) throw new Error("MCP hub is shutting down.");
        if (signal.aborted)
          throw signal.reason instanceof Error
            ? signal.reason
            : new Error("MCP request cancelled.");
        const head = this.slotQueue[0] === ticket;
        if (head && this.claim(starting))
          return {
            release: () => {
              this.claimed.delete(starting);
              this.wake();
            },
          };
        const left = limit - Date.now();
        if (left <= 0) {
          logMcpIssue("warn", starting.name, "capacity", "MCP server start refused at capacity.", {
            scope: starting.scopeKind,
            durationMs: waitMs,
          });
          throw new Error("MCP hub is at capacity; retry shortly.");
        }
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
          };
          // The head also wakes when the earliest starting child reaches the end of its grace.
          const graceLeft = head ? this.nextGraceMs() : undefined;
          const timer = setTimeout(done, Math.max(25, Math.min(left, graceLeft ?? left)));
          signal.addEventListener("abort", done, { once: true });
          ticket.wake = done;
        });
      }
    } finally {
      this.slotQueue.splice(this.slotQueue.indexOf(ticket), 1);
      // The next waiter may now be the head.
      this.wake();
    }
  }

  /** Takes a slot for `starting`, stopping one idle (or stalled starting) child if the cap is full. */
  private claim(starting: McpChild): boolean {
    const held = [...this.children.values()].filter(
      (child) => child !== starting && (child.proc || this.claimed.has(child)),
    );
    if (held.length < this.maxChildren) {
      this.claimed.add(starting);
      return true;
    }
    const grace = this.options.startupGraceMs ?? STARTUP_GRACE_MS;
    // Idle children go first (shared, then least recent); a stalled starting one is the last resort.
    const victim = held
      .filter((child) => child.canEvict(grace))
      .sort(
        (a, b) =>
          Number(a.starting) - Number(b.starting) ||
          Number(a.scopeKey !== "shared") - Number(b.scopeKey !== "shared") ||
          a.lastUsed - b.lastUsed,
      )[0];
    if (!victim) return false;
    victim.stop();
    this.claimed.add(starting);
    return true;
  }

  private nextGraceMs(): number | undefined {
    const grace = this.options.startupGraceMs ?? STARTUP_GRACE_MS;
    let next: number | undefined;
    for (const child of this.children.values()) {
      const left = child.startupLeftMs(grace);
      if (left !== undefined && (next === undefined || left < next)) next = left;
    }
    return next;
  }

  /** Lets every waiting start look for a slot again. */
  wake(): void {
    for (const ticket of Array.from(this.slotQueue)) ticket.wake();
  }

  prune(): void {
    const cutoff = this.now() - PRUNE_IDLE_MS;
    for (const [key, child] of this.children)
      if (!child.proc && child.lastUsed < cutoff) this.children.delete(key);
  }

  /** Waiters must not spawn after shutdown. */
  close(): void {
    this.closed = true;
    for (const ticket of this.slotQueue) ticket.closed = true;
  }
}
