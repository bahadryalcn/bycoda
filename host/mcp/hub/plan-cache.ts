import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import type { CallResult } from "./tool-results";

const MAX_CACHE_ENTRIES = 16;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const MAX_PENDING_ENTRIES = 64;
const MAX_PENDING_BYTES = 32 * 1024 * 1024;
const PENDING_TTL_MS = 2_000;

// Record the measured size without sending it to the model or serializing each
// structured page a second time for progress updates.
export const structuredPageBytes = new WeakMap<CallResult, number>();

// Only exact, live receipt objects can retrieve entries. Never retain a session
// or expose the larger payload on the normal MCP response.
export class PlanCache {
  constructor(protected maxEntryBytes = 512 * 1024) {}
  private entries: {
    bytes: number;
    refs: WeakRef<CallResult>[];
    key: string;
    payload: WeakMap<CallResult, string>;
  }[] = [];

  private matches(
    entry: { refs: WeakRef<CallResult>[]; key: string },
    results: CallResult[],
    key: string,
  ) {
    return (
      entry.key === key &&
      entry.refs.length === results.length &&
      entry.refs.every((ref, i) => ref.deref() === results[i])
    );
  }

  private pruneDead() {
    this.entries = this.entries.filter((entry) =>
      entry.refs.every((ref) => ref.deref() !== undefined),
    );
  }

  get(results: CallResult[], key = "") {
    if (!results.length) return undefined;
    return this.entries.find((entry) => this.matches(entry, results, key))?.payload.get(results[0]);
  }

  put(results: CallResult[], json: string, key = "") {
    this.putMeasured(results, json, Buffer.byteLength(json), key);
  }

  protected putMeasured(results: CallResult[], json: string, bytes: number, key = "") {
    if (!results.length || bytes > this.maxEntryBytes) return;
    this.pruneDead();
    const existing = this.entries.findIndex((entry) => this.matches(entry, results, key));
    if (existing !== -1) this.entries.splice(existing, 1);
    this.entries.unshift({
      bytes,
      refs: results.map((r) => new WeakRef(r)),
      key,
      payload: new WeakMap([[results[0], json]]),
    });
    while (this.entries.length > MAX_CACHE_ENTRIES) this.entries.pop();
    let used = this.entries.reduce((sum, entry) => sum + entry.bytes, 0);
    while (used > MAX_CACHE_BYTES && this.entries.length > 0) used -= this.entries.pop()!.bytes;
  }
}

type PendingSlot = {
  ref: WeakRef<CallResult>;
  bytes: number;
  createdAt: number;
  active: boolean;
  claimedThrough?: number;
};

// Keep newly delivered pages alive across async event-loop turns until their
// consumer(s) can take them, independently of receipt cache eviction. Ownership
// stays weak to the exact CallResult. A claimed page can still reach reads
// already waiting on that receipt, even across asynchronous authorization checks.
class PageCache extends PlanCache {
  private readSequence = 0;
  private activeReads = 0;

  beginRead() {
    this.activeReads++;
    return ++this.readSequence;
  }

  endRead() {
    this.activeReads--;
    if (!this.activeReads) {
      for (let i = this.pendingOrder.length - 1; i >= 0; i--) {
        const slot = this.pendingOrder[i];
        if (slot.claimedThrough !== undefined) this.removeSlot(slot);
      }
    }
  }

  private pendingPayloads = new WeakMap<CallResult, { json: string; slot: PendingSlot }>();
  private pendingOrder: PendingSlot[] = [];
  private pendingBytes = 0;
  private sweepTimer: ReturnType<typeof setTimeout> | undefined;

  private removeSlot(slot: PendingSlot) {
    if (!slot.active) return;
    slot.active = false;
    this.pendingBytes -= slot.bytes;
    const target = slot.ref.deref();
    if (target && this.pendingPayloads.get(target)?.slot === slot) {
      this.pendingPayloads.delete(target);
    }
    const index = this.pendingOrder.indexOf(slot);
    if (index !== -1) this.pendingOrder.splice(index, 1);
    if (this.pendingOrder.length === 0 && this.sweepTimer) {
      clearTimeout(this.sweepTimer);
      this.sweepTimer = undefined;
    }
  }

  private prunePending(now: number) {
    for (let i = this.pendingOrder.length - 1; i >= 0; i--) {
      const slot = this.pendingOrder[i];
      if (slot.ref.deref() === undefined || elapsedSince(slot.createdAt, now) >= PENDING_TTL_MS) {
        this.removeSlot(slot);
      }
    }
  }

  private armSweep() {
    if (this.sweepTimer || this.pendingOrder.length === 0) return;
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = undefined;
      this.prunePending(monotonicNow());
      this.armSweep();
    }, PENDING_TTL_MS);
    this.sweepTimer.unref?.();
  }

  override put(results: CallResult[], json: string) {
    if (!results.length) return;
    const size = Buffer.byteLength(json);
    if (size > MAX_PAGE_BYTES) return;
    this.putMeasured(results, json, size);
    const first = results[0];
    const now = monotonicNow();
    this.prunePending(now);
    const previous = this.pendingPayloads.get(first);
    if (previous) this.removeSlot(previous.slot);
    while (
      this.pendingOrder.length > 0 &&
      (this.pendingOrder.length >= MAX_PENDING_ENTRIES ||
        this.pendingBytes + size > MAX_PENDING_BYTES)
    ) {
      const claimed = this.pendingOrder.find((slot) => slot.claimedThrough !== undefined);
      this.removeSlot(claimed ?? this.pendingOrder[0]);
    }
    if (this.pendingBytes + size > MAX_PENDING_BYTES) return;
    const slot: PendingSlot = {
      ref: new WeakRef(first),
      bytes: size,
      createdAt: now,
      active: true,
    };
    this.pendingBytes += size;
    this.pendingOrder.push(slot);
    this.pendingPayloads.set(first, { json, slot });
    this.armSweep();
  }

  take(result: CallResult, readId?: number) {
    const entry = this.pendingPayloads.get(result);
    if (entry && entry.slot.active) {
      if (elapsedSince(entry.slot.createdAt) >= PENDING_TTL_MS) {
        this.removeSlot(entry.slot);
      } else if (
        entry.slot.claimedThrough === undefined ||
        (readId !== undefined && readId <= entry.slot.claimedThrough)
      ) {
        entry.slot.claimedThrough ??= this.readSequence;
        return entry.json;
      }
    }
    return super.get([result]);
  }
}
export const planInputs = new PageCache(MAX_PAGE_BYTES);
