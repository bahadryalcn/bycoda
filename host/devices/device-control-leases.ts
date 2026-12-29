import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { LeaseHolder } from "../../src/shared/model/host-contracts/native-devices";
import { leaseHolderFromOwner } from "./lease-holder";

type Lease = {
  owner: string;
  id: string;
  expiresAt: number;
  deadline: number;
  authorized: () => Promise<boolean>;
  inFlight: number;
  onIdle?: () => void;
  signal?: AbortSignal;
  unlisten?: () => void;
  /** Aborted when this lease no longer gives control: released, taken over, revoked or expired. */
  over: AbortController;
};
type Receipt = {
  owner: string;
  deviceId: string;
  leaseId: string;
  lease: Lease;
  payload: string;
  result: Promise<unknown>;
};

/** Host-local ownership. Tokens are never accepted as proof without the captured owner. */
export class DeviceControlLeases {
  private readonly leases = new Map<string, Lease>();
  private readonly receipts = new Map<string, Receipt>();
  private readonly claims = new Map<string, { deviceId: string; lease: Lease }>();
  constructor(
    private readonly now = () => performance.now(),
    private readonly durationMs = 600_000,
    private readonly wallNow = () => Date.now(),
  ) {}

  private retire(lease: Lease, includeReceipts = true) {
    if (lease.inFlight) return;
    lease.unlisten?.();
    lease.over.abort();
    for (const [key, receipt] of this.claims) if (receipt.lease === lease) this.claims.delete(key);
    if (includeReceipts)
      for (const [key, receipt] of this.receipts)
        if (receipt.leaseId === lease.id) this.receipts.delete(key);
  }

  private retireRevoked(deviceId: string, lease: Lease) {
    if (lease.inFlight || this.leases.get(deviceId) !== lease) return;
    for (const [id, current] of this.leases) if (current === lease) this.leases.delete(id);
    this.retire(lease, false);
  }

  private async live(deviceId: string): Promise<Lease | undefined> {
    const lease = this.leases.get(deviceId);
    if (!lease) return undefined;
    let authorized = false;
    try {
      authorized = await lease.authorized();
    } catch {
      /* fail closed */
    }
    if (lease.signal?.aborted || !authorized || lease.deadline <= this.now()) {
      // An expired or revoked owner cannot issue input, but its accepted effect
      // must finish before a different owner can acquire the physical device.
      if (lease.inFlight) return lease;
      this.retireRevoked(deviceId, lease);
      return undefined;
    }
    return this.leases.get(deviceId) === lease ? lease : undefined;
  }

  /** `leaseTtlMs` is what remains on the Host clock; clients must not compare `expiresAt` with theirs. */
  private grant(deviceId: string, lease: Lease) {
    return {
      deviceId,
      leaseId: lease.id,
      expiresAt: lease.expiresAt,
      leaseTtlMs: Math.max(0, Math.floor(lease.deadline - this.now())),
    };
  }

  async status(deviceId: string) {
    const lease = await this.live(deviceId);
    return lease
      ? { deviceId, busy: true, heldBy: leaseHolderFromOwner(lease.owner) }
      : { deviceId, busy: false };
  }

  /** Holder of every device with a live lease; devices nobody holds are absent. */
  async holders(): Promise<Map<string, LeaseHolder>> {
    const held = new Map<string, LeaseHolder>();
    for (const deviceId of this.leases.keys()) {
      const lease = await this.live(deviceId);
      if (lease) held.set(deviceId, leaseHolderFromOwner(lease.owner));
    }
    return held;
  }

  async claim(
    deviceId: string,
    owner: string,
    requestId: string,
    authorized: () => Promise<boolean>,
    signal?: AbortSignal,
    admit: () => Promise<boolean> = authorized,
    takeOverFrom?: LeaseHolder,
  ) {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(requestId))
      throw new Error("Invalid device request identity");
    if (signal?.aborted || !(await authorized())) throw new Error("DEVICE_AUTHORITY_REVOKED");
    const key = JSON.stringify([owner, requestId]);
    const receipt = this.claims.get(key);
    if (receipt) {
      if (receipt.deviceId !== deviceId) throw new Error("DEVICE_REQUEST_CONFLICT");
      await this.assert(deviceId, owner, receipt.lease.id);
      return this.grant(deviceId, receipt.lease);
    }
    const existing = await this.live(deviceId);
    if (
      existing &&
      (!owner.startsWith("paired:") ||
        !takeOverFrom ||
        takeOverFrom.kind === "controller" ||
        !isDeepStrictEqual(leaseHolderFromOwner(existing.owner), takeOverFrom))
    )
      throw new Error("DEVICE_CONTROL_BUSY");
    // Keep the first user gesture behind a short, already admitted agent action.
    // Never queue multiple controllers or deliver a tap long after the screen changed.
    if (existing?.inFlight) {
      if (existing.onIdle) throw new Error("DEVICE_CONTROL_BUSY");
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          existing.onIdle = undefined;
          resolve();
        };
        const timer = setTimeout(finish, 500);
        existing.onIdle = finish;
      });
    }
    if (signal?.aborted || !(await admit()) || signal?.aborted)
      throw new Error("DEVICE_AUTHORITY_REVOKED");
    // Recheck after async authorization: a competing claim may have won.
    const current = this.leases.get(deviceId);
    if (current && (current !== existing || current.inFlight))
      throw new Error("DEVICE_CONTROL_BUSY");
    if (this.claims.size >= 4096) throw new Error("DEVICE_RECEIPT_CAPACITY");
    // Revoke the agent and all boot aliases atomically before granting manual control.
    if (current) this.retireRevoked(deviceId, current);
    const lease: Lease = {
      owner,
      id: randomUUID(),
      expiresAt: this.wallNow() + this.durationMs,
      deadline: this.now() + this.durationMs,
      authorized: async () => !signal?.aborted && (await authorized()) && !signal?.aborted,
      inFlight: 0,
      signal,
      over: new AbortController(),
    };
    this.leases.set(deviceId, lease);
    this.claims.set(key, { deviceId, lease });
    if (signal) {
      const revoke = () => this.retireRevoked(deviceId, lease);
      signal.addEventListener("abort", revoke, { once: true });
      lease.unlisten = () => signal.removeEventListener("abort", revoke);
    }
    return this.grant(deviceId, lease);
  }

  async assert(deviceId: string, owner: string, leaseId: string) {
    const lease = await this.live(deviceId);
    if (
      !lease ||
      lease.owner !== owner ||
      lease.id !== leaseId ||
      lease.deadline <= this.now() ||
      !(await lease.authorized().catch(() => false)) ||
      this.leases.get(deviceId) !== lease ||
      lease.deadline <= this.now()
    )
      throw new Error("DEVICE_CONTROL_LEASE_INVALID");
  }

  /** Ends with this exact lease, so live input can lift its pointer without polling. */
  async ended(deviceId: string, owner: string, leaseId: string): Promise<AbortSignal> {
    await this.assert(deviceId, owner, leaseId);
    const lease = this.leases.get(deviceId);
    if (!lease || lease.owner !== owner || lease.id !== leaseId)
      throw new Error("DEVICE_CONTROL_LEASE_INVALID");
    return lease.over.signal;
  }

  async release(deviceId: string, owner: string, leaseId: string, beforeRelease?: () => void) {
    await this.assert(deviceId, owner, leaseId);
    const current = this.leases.get(deviceId);
    if (!current || current.owner !== owner || current.id !== leaseId)
      throw new Error("DEVICE_CONTROL_LEASE_INVALID");
    if (current.inFlight) throw new Error("DEVICE_CONTROL_BUSY");
    beforeRelease?.();
    for (const [id, lease] of this.leases) if (lease === current) this.leases.delete(id);
    this.retire(current, !current.signal);
    return { released: true };
  }

  async renew(deviceId: string, owner: string, leaseId: string) {
    await this.assert(deviceId, owner, leaseId);
    const lease = this.leases.get(deviceId);
    if (!lease || lease.owner !== owner || lease.id !== leaseId || lease.deadline <= this.now())
      throw new Error("DEVICE_CONTROL_LEASE_INVALID");
    lease.deadline = this.now() + this.durationMs;
    lease.expiresAt = this.wallNow() + this.durationMs;
    return this.grant(deviceId, lease);
  }

  /** Bind a boot result only after the selected-device boot operation proves it. */
  async bindBootTarget(deviceId: string, targetId: string, owner: string, leaseId: string) {
    await this.assert(deviceId, owner, leaseId);
    if (!targetId || targetId.length > 200) throw new Error("Invalid device ID");
    const target = await this.live(targetId);
    const lease = this.leases.get(deviceId);
    if (!lease || lease.owner !== owner || lease.id !== leaseId || lease.deadline <= this.now())
      throw new Error("DEVICE_CONTROL_LEASE_INVALID");
    if (target && target !== lease) throw new Error("DEVICE_CONTROL_BUSY");
    const current = this.leases.get(targetId);
    if (current && current !== lease) throw new Error("DEVICE_CONTROL_BUSY");
    this.leases.set(targetId, lease);
  }

  private settle(deviceId: string, lease: Lease) {
    lease.inFlight--;
    if (!lease.inFlight) lease.onIdle?.();
    if (lease.signal?.aborted) this.retireRevoked(deviceId, lease);
  }

  /** A real-time input event has one attempt and holds the lease until its write settles. */
  async touch<T>(deviceId: string, owner: string, leaseId: string, write: () => Promise<T>) {
    await this.assert(deviceId, owner, leaseId);
    const lease = this.leases.get(deviceId);
    if (!lease || lease.owner !== owner || lease.id !== leaseId || lease.deadline <= this.now())
      throw new Error("DEVICE_CONTROL_LEASE_INVALID");
    if (lease.inFlight) throw new Error("DEVICE_CONTROL_BUSY");
    lease.inFlight++;
    try {
      return await write();
    } finally {
      this.settle(deviceId, lease);
    }
  }

  async execute<T>(
    deviceId: string,
    owner: string,
    leaseId: string,
    requestId: string,
    payload: unknown,
    operation: (track: <U>(work: Promise<U>) => Promise<U>) => Promise<T>,
    onReplay?: () => void,
  ): Promise<T> {
    if (!/^[A-Za-z0-9_-]{1,200}$/.test(requestId))
      throw new Error("Invalid device request identity");
    const key = JSON.stringify([owner, requestId]);
    const encoded = JSON.stringify(payload);
    const prior = async () => {
      const existing = this.receipts.get(key);
      if (!existing) return undefined;
      if (
        existing.deviceId !== deviceId ||
        existing.leaseId !== leaseId ||
        existing.payload !== encoded
      )
        throw new Error("DEVICE_REQUEST_CONFLICT");
      if (!(await existing.lease.authorized().catch(() => false)))
        throw new Error("DEVICE_AUTHORITY_REVOKED");
      return existing;
    };
    const existing = await prior();
    if (existing) {
      onReplay?.();
      return existing.result as Promise<T>;
    }
    await this.assert(deviceId, owner, leaseId);
    const raced = await prior();
    if (raced) {
      onReplay?.();
      return raced.result as Promise<T>;
    }
    for (const [receiptKey, receipt] of this.receipts)
      if (
        !receipt.lease.inFlight &&
        this.leases.get(receipt.deviceId) !== receipt.lease &&
        this.now() >= receipt.lease.deadline + 600_000
      )
        this.receipts.delete(receiptKey);
    if (this.receipts.size >= 4096) throw new Error("DEVICE_RECEIPT_CAPACITY");
    const lease = this.leases.get(deviceId);
    if (!lease || lease.owner !== owner || lease.id !== leaseId || lease.deadline <= this.now())
      throw new Error("DEVICE_CONTROL_LEASE_INVALID");
    if (lease.inFlight) throw new Error("DEVICE_CONTROL_BUSY");
    lease.inFlight++;
    const track = <U>(work: Promise<U>): Promise<U> => {
      lease.inFlight++;
      const settle = () => this.settle(deviceId, lease);
      void work.then(settle, settle);
      return work;
    };
    const result = Promise.resolve()
      .then(() => operation(track))
      .finally(() => this.settle(deviceId, lease));
    this.receipts.set(key, { owner, deviceId, leaseId, lease, payload: encoded, result });
    return result;
  }
}
