import { describe, expect, it, vi } from "vitest";
import type { DesktopPairOutcome } from "../../account";
import { startAccountDesktopPair, type AccountPairPlan } from "./accountDesktopPairing";
import type { RemoteMachine } from "./protocol";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));

const PLAN: AccountPairPlan = {
  deviceId: "target-1",
  environmentId: "env-1",
  name: "Studio PC",
};
const MACHINE = { id: "m1", name: "Studio PC", environmentId: "env-1" } as RemoteMachine;
const caPin = `sha256/${"A".repeat(43)}=`;

const ticketJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    kind: "bycoda.mobile-pairing",
    version: 1,
    endpoint: "https://192.168.1.10:3778",
    routes: [{ endpoint: "https://100.64.1.2:3778" }],
    caPin,
    environmentId: "env-1",
    name: "Studio PC",
    ticket: "T".repeat(43),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    ...over,
  });

function flow(outcome: DesktopPairOutcome, redeem = vi.fn(async (_input: unknown) => MACHINE)) {
  const cancel = vi.fn();
  return {
    redeem,
    cancel,
    start: () =>
      startAccountDesktopPair(PLAN, {
        request: async () => ({
          code: "123456",
          expiresAt: "",
          outcome: Promise.resolve(outcome),
          cancel,
        }),
        redeem,
        deviceName: "Laptop",
      }),
  };
}

describe("startAccountDesktopPair", () => {
  it("never redeems an answer that arrives after cancellation", async () => {
    let answer!: (outcome: DesktopPairOutcome) => void;
    const redeem = vi.fn(async () => MACHINE);
    const started = await startAccountDesktopPair(PLAN, {
      request: async () => ({
        code: "123456",
        expiresAt: "",
        cancel: vi.fn(),
        outcome: new Promise((resolve) => (answer = resolve)),
      }),
      redeem,
      deviceName: "Laptop",
    });
    started.cancel();
    answer({ state: "sealed", ticketJson: ticketJson() });
    await expect(started.result).resolves.toEqual({ state: "cancelled" });
    expect(redeem).not.toHaveBeenCalled();
  });
  it("redeems over the private addresses and pin the answer carries, whatever the clocks say", async () => {
    const expiresAt = new Date(Date.now() - 5 * 60_000).toISOString();
    const f = flow({ state: "sealed", ticketJson: ticketJson({ expiresAt }) });
    const started = await f.start();
    expect(started.code).toBe("123456");
    await expect(started.result).resolves.toEqual({ state: "connected", machine: MACHINE });
    expect(f.redeem).toHaveBeenCalledWith(
      {
        v: 1,
        name: "Studio PC",
        environmentId: "env-1",
        routes: [
          { url: "https://192.168.1.10:3778", kind: "lan" },
          { url: "https://100.64.1.2:3778", kind: "tailscale" },
        ],
        ticket: "T".repeat(43),
        expiresAt,
        caPin,
      },
      { deviceName: "Laptop" },
    );
  });

  it("passes a refusal through without redeeming", async () => {
    for (const state of ["denied", "expired", "cancelled"] as const) {
      const f = flow({ state });
      await expect((await f.start()).result).resolves.toEqual({ state });
      expect(f.redeem).not.toHaveBeenCalled();
    }
  });

  it("drops a ticket for another Host or an unreadable ticket before any credential is asked for", async () => {
    for (const json of [
      ticketJson({ environmentId: "env-2" }),
      "not json",
      ticketJson({ ticket: "short" }),
    ]) {
      const f = flow({ state: "sealed", ticketJson: json });
      await expect((await f.start()).result).resolves.toEqual({ state: "invalid" });
      expect(f.redeem).not.toHaveBeenCalled();
    }
  });

  it("says the other computer is outdated when its answer has only phone addresses", async () => {
    const f = flow({
      state: "sealed",
      ticketJson: ticketJson({
        endpoint: "http://192.168.1.10:3777",
        lanKey: "ab".repeat(32),
        routes: undefined,
        caPin: undefined,
      }),
    });
    await expect((await f.start()).result).resolves.toEqual({ state: "outdated" });
    expect(f.redeem).not.toHaveBeenCalled();
  });

  it("keeps the reason of a failed redemption", async () => {
    const reason = new Error("different computer");
    const f = flow(
      { state: "sealed", ticketJson: ticketJson() },
      vi.fn(async () => {
        throw reason;
      }),
    );
    await expect((await f.start()).result).resolves.toEqual({ state: "failed", reason });
  });

  it("exposes cancel", async () => {
    const f = flow({ state: "cancelled" });
    (await f.start()).cancel();
    expect(f.cancel).toHaveBeenCalled();
  });
});
