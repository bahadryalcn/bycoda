import { describe, expect, it } from "vitest";
import { DeviceControlLeases } from "./device-control-leases";

describe("device control leases", () => {
  it("reports the remaining lifetime on claim, replayed claim and renew", async () => {
    let now = 0;
    let wall = 1_000_000;
    const leases = new DeviceControlLeases(
      () => now,
      100,
      () => wall,
    );
    const allow = async () => true;
    const claim = await leases.claim("a", "one", "claim", allow);
    expect(claim).toMatchObject({ expiresAt: 1_000_100, leaseTtlMs: 100 });
    now = 40.5;
    wall = 0;
    expect(await leases.claim("a", "one", "claim", allow)).toMatchObject({
      expiresAt: 1_000_100,
      leaseTtlMs: 59,
    });
    expect(await leases.renew("a", "one", claim.leaseId)).toMatchObject({
      expiresAt: 100,
      leaseTtlMs: 100,
    });
  });

  it("lets a paired user take over only the observed idle agent and invalidates its input", async () => {
    const leases = new DeviceControlLeases();
    const allow = async () => true;
    const agent = "conversation:token:work";
    const heldBy = { kind: "session", sessionId: "work" } as const;
    const first = await leases.claim("a", agent, "start", allow);
    const take = (sessionId = "work") =>
      leases.claim("a", "paired:user", "manual", allow, undefined, allow, { ...heldBy, sessionId });
    await expect(take("other")).rejects.toThrow("DEVICE_CONTROL_BUSY");
    const order: string[] = [];
    let pending!: ReturnType<typeof take>;
    await leases.execute("a", agent, first.leaseId, "input", {}, async () => {
      pending = take().then((lease) => {
        order.push("manual");
        return lease;
      });
      await new Promise((resolve) => setImmediate(resolve));
      order.push("agent finished");
    });
    const next = await pending;
    expect(order).toEqual(["agent finished", "manual"]);
    await expect(leases.assert("a", agent, first.leaseId)).rejects.toThrow(
      "DEVICE_CONTROL_LEASE_INVALID",
    );
    await leases.assert("a", "paired:user", next.leaseId);
    await expect(
      leases.claim("a", "paired:other", "other", allow, undefined, allow, heldBy),
    ).rejects.toThrow("DEVICE_CONTROL_BUSY");
  });
  it("signals the end of a lease on release, takeover and revocation, not after a renewal", async () => {
    const leases = new DeviceControlLeases();
    const allow = async () => true;
    const claimed = async (owner: string, requestId: string, signal?: AbortSignal) => {
      const { leaseId } = await leases.claim("a", owner, requestId, allow, signal);
      return { leaseId, ended: await leases.ended("a", owner, leaseId) };
    };
    const one = await claimed("paired:one", "1");
    await expect(leases.ended("a", "paired:two", one.leaseId)).rejects.toThrow(
      "DEVICE_CONTROL_LEASE_INVALID",
    );
    await leases.renew("a", "paired:one", one.leaseId);
    expect(one.ended.aborted).toBe(false);
    await leases.release("a", "paired:one", one.leaseId);
    expect(one.ended.aborted).toBe(true);

    const agent = await claimed("conversation:token:work", "2");
    await leases.claim("a", "paired:one", "3", allow, undefined, allow, {
      kind: "session",
      sessionId: "work",
    });
    expect(agent.ended.aborted).toBe(true);

    const access = new AbortController();
    const other = await leases.claim("b", "paired:one", "4", allow, access.signal);
    const ended = await leases.ended("b", "paired:one", other.leaseId);
    access.abort();
    expect(ended.aborted).toBe(true);
  });
  it("isolates owners and devices, expires and checks revocation", async () => {
    let now = 0;
    let authorized = true;
    const leases = new DeviceControlLeases(() => now, 100);
    const claim = await leases.claim("a", "one", "claim1", async () => authorized);
    expect(claim.leaseId).toBeTruthy();
    await expect(leases.claim("a", "two", "claim2", async () => true)).rejects.toThrow(
      "DEVICE_CONTROL_BUSY",
    );
    await expect(leases.claim("a", "one", "claim3", async () => true)).rejects.toThrow(
      "DEVICE_CONTROL_BUSY",
    );
    expect(await leases.claim("a", "one", "claim1", async () => true)).toEqual(claim);
    expect(await leases.status("a")).toEqual({
      deviceId: "a",
      busy: true,
      heldBy: { kind: "controller" },
    });
    await expect(leases.assert("b", "one", claim.leaseId!)).rejects.toThrow(
      "DEVICE_CONTROL_LEASE_INVALID",
    );
    await expect(leases.assert("a", "two", claim.leaseId!)).rejects.toThrow(
      "DEVICE_CONTROL_LEASE_INVALID",
    );
    now = 100;
    await expect(leases.assert("a", "one", claim.leaseId!)).rejects.toThrow(
      "DEVICE_CONTROL_LEASE_INVALID",
    );
    const next = await leases.claim("a", "one", "claim4", async () => authorized);
    authorized = false;
    await expect(leases.assert("a", "one", next.leaseId!)).rejects.toThrow(
      "DEVICE_CONTROL_LEASE_INVALID",
    );
  });

  it("retains uncertain result and rejects changed retries", async () => {
    const leases = new DeviceControlLeases();
    const claim = await leases.claim("a", "one", "claim1", async () => true);
    let calls = 0;
    let replays = 0;
    const send = () =>
      leases.execute(
        "a",
        "one",
        claim.leaseId!,
        "request",
        { x: 1 },
        async () => {
          calls++;
          throw new Error("unknown outcome");
        },
        () => {
          replays++;
        },
      );
    await expect(send()).rejects.toThrow("unknown outcome");
    await expect(send()).rejects.toThrow("unknown outcome");
    expect(calls).toBe(1);
    expect(replays).toBe(1);
    await expect(
      leases.execute("a", "one", claim.leaseId!, "request", { x: 2 }, async () => {}),
    ).rejects.toThrow("DEVICE_REQUEST_CONFLICT");
    expect(await leases.release("a", "one", claim.leaseId!)).toEqual({ released: true });
  });

  it("does not transfer an expired lease while an admitted effect is pending", async () => {
    let now = 0;
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const leases = new DeviceControlLeases(() => now, 100);
    const claim = await leases.claim("a", "one", "claim1", async () => true);
    const result = leases.execute("a", "one", claim.leaseId!, "request", {}, () => pending);
    await new Promise((resolve) => setTimeout(resolve, 0));
    now = 100;
    await expect(leases.claim("a", "two", "claim2", async () => true)).rejects.toThrow(
      "DEVICE_CONTROL_BUSY",
    );
    finish();
    await result;
    expect((await leases.claim("a", "two", "claim2", async () => true)).leaseId).toBeTruthy();
  });

  it("holds physical work after observer failure and releases when it settles", async () => {
    let finish!: () => void;
    const physical = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const leases = new DeviceControlLeases();
    const claim = await leases.claim("a", "one", "claim1", async () => true);
    await expect(
      leases.execute("a", "one", claim.leaseId, "request", {}, async (track) => {
        track(physical);
        throw new Error("observer timeout");
      }),
    ).rejects.toThrow("observer timeout");
    await expect(leases.release("a", "one", claim.leaseId)).rejects.toThrow("DEVICE_CONTROL_BUSY");
    finish();
    await physical;
    expect(await leases.release("a", "one", claim.leaseId)).toEqual({ released: true });
  });

  it("retires settled receipts after release without exhausting admission", async () => {
    const leases = new DeviceControlLeases();
    for (let index = 0; index < 4100; index++) {
      const claim = await leases.claim("a", "one", `claim${index}`, async () => true);
      await leases.execute("a", "one", claim.leaseId, `request${index}`, {}, async () => "done");
      await leases.release("a", "one", claim.leaseId);
    }
    expect(await leases.status("a")).toEqual({ deviceId: "a", busy: false });
  });

  it("returns the same receipt after lease expiry without issuing another effect", async () => {
    let now = 0,
      calls = 0;
    const leases = new DeviceControlLeases(() => now, 100);
    const claim = await leases.claim("a", "one", "claim", async () => true);
    const run = () =>
      leases.execute("a", "one", claim.leaseId, "request", { type: "press" }, async () => ++calls);
    expect(await run()).toBe(1);
    now = 100;
    await leases.status("a");
    expect(await run()).toBe(1);
    expect(calls).toBe(1);
    await expect(
      leases.execute("a", "one", claim.leaseId, "new", {}, async () => {}),
    ).rejects.toThrow("DEVICE_CONTROL_LEASE_INVALID");
  });

  it("fences the proven boot target while holding the original device lease", async () => {
    const leases = new DeviceControlLeases();
    const first = await leases.claim("avd", "one", "first", async () => true);
    const other = await leases.claim("emulator-5554", "two", "other", async () => true);
    await expect(
      leases.bindBootTarget("avd", "emulator-5554", "one", first.leaseId),
    ).rejects.toThrow("DEVICE_CONTROL_BUSY");
    await leases.release("emulator-5554", "two", other.leaseId);
    await leases.bindBootTarget("avd", "emulator-5554", "one", first.leaseId);
    await expect(leases.claim("emulator-5554", "two", "new", async () => true)).rejects.toThrow(
      "DEVICE_CONTROL_BUSY",
    );
    await leases.release("avd", "one", first.leaseId);
    expect(
      (await leases.claim("emulator-5554", "two", "new", async () => true)).leaseId,
    ).toBeTruthy();
  });
});
