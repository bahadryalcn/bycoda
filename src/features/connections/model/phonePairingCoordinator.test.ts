import { describe, expect, it, vi } from "vitest";
import { PhonePairingCoordinator } from "./phonePairingCoordinator";
import type { PhonePairingApi, PhonePairingCreated, PhonePairingStatus } from "./phonePairingTypes";
import type { RemoteMachine } from "./protocol";
import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import type { MobileAccessMode } from "../../../integrations/mobile-lan";

const local: RemoteMachine = {
  id: "local",
  name: "This computer",
  endpoint: "http://127.0.0.1:3776",
  environmentId: "local-environment",
  localHost: true,
};
const remote: RemoteMachine = {
  id: "remote",
  name: "Remote computer",
  endpoint: "http://127.0.0.1:49000",
  environmentId: "remote-environment",
  ssh: { target: "owner@remote", remotePort: 3776 },
};
const lanKey = "ab".repeat(32);
const tailscaleKey = "cd".repeat(32);
const LAN: MobileAccessStatus = {
  state: "ready",
  mode: "lan",
  endpoint: "http://192.168.1.20:3777",
  lanKey,
};
const TAILSCALE: MobileAccessStatus = {
  state: "ready",
  mode: "tailscale",
  endpoint: "http://100.101.102.103:3778",
  lanKey: tailscaleKey,
};
const READY = { lan: LAN, tailscale: TAILSCALE };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function fixture(
  access: Record<MobileAccessMode, MobileAccessStatus> = READY,
  enabled: Record<MobileAccessMode, MobileAccessStatus> = READY,
) {
  let now = Date.now();
  /** The issuing Host's clock, which may not agree with this computer's. */
  let hostClock = 0;
  const ticket = (machine = local): PhonePairingCreated => ({
    pairingId: `pair-${machine.id}`,
    ticket: "a".repeat(43),
    expiresAt: new Date(now + hostClock + 120_000).toISOString(),
    environmentId: machine.environmentId,
  });
  const api = {
    access: vi.fn<PhonePairingApi["access"]>(async (_machine, mode = "lan") => access[mode]),
    enable: vi.fn<PhonePairingApi["enable"]>(async (_machine, mode = "lan") => enabled[mode]),
    create: vi.fn<PhonePairingApi["create"]>(async (machine) => ticket(machine)),
    status: vi.fn<PhonePairingApi["status"]>(async () => ({
      state: "pending",
    })),
    cancel: vi.fn<PhonePairingApi["cancel"]>(async () => {}),
  };
  const flow = new PhonePairingCoordinator(api, () => now);
  return {
    flow,
    api,
    ticket,
    advance: (ms: number) => {
      now += ms;
    },
    setHostClock: (ms: number) => {
      hostClock = ms;
    },
  };
}

const shownCode = (flow: PhonePairingCoordinator) => {
  const state = flow.getSnapshot();
  if (state.stage !== "qr") throw new Error(`No code is shown: ${state.stage}`);
  return state.session.code;
};

describe("desktop phone pairing ownership", () => {
  it("turns nothing on when it opens; one action opens both private networks and shows one code", async () => {
    const off = { state: "setup-required" } as const;
    const { flow, api } = fixture({ lan: off, tailscale: off });
    await flow.open(local);
    expect(api.enable).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
    const first = flow.showCode();
    await flow.showCode();
    await first;
    expect(api.enable.mock.calls.map(([, mode]) => mode)).toEqual(["lan", "tailscale"]);
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(shownCode(flow)).toMatchObject({
      endpoint: LAN.endpoint,
      lanKey,
      routes: [{ endpoint: TAILSCALE.endpoint, lanKey: tailscaleKey }],
    });
  });

  it("shows a home code when Tailscale is missing or an older Host cannot read it", async () => {
    const none = { state: "unavailable" } as const;
    const { flow, api } = fixture({ lan: LAN, tailscale: none }, { lan: LAN, tailscale: none });
    await flow.open(local);
    await flow.showCode();
    expect(shownCode(flow).endpoint).toBe(LAN.endpoint);
    expect(shownCode(flow).routes).toBeUndefined();
    // Turned on all the same: the Host opens Tailscale once this computer is signed in to it.
    expect(api.enable.mock.calls.map(([, mode]) => mode)).toEqual(["lan", "tailscale"]);

    const old = fixture();
    const lanOnly = async (_machine: RemoteMachine, mode?: MobileAccessMode) => {
      if (mode === "tailscale") throw new Error("Tailscale listener unsupported");
      return LAN;
    };
    old.api.access.mockImplementation(lanOnly);
    old.api.enable.mockImplementation(lanOnly);
    await old.flow.open(local);
    await old.flow.showCode();
    expect(shownCode(old.flow).endpoint).toBe(LAN.endpoint);
  });

  it("drops a stale ready LAN route and preserves its failure cause when LAN enable rejects while Tailscale succeeds", async () => {
    const { flow, api } = fixture({ lan: LAN, tailscale: TAILSCALE });
    api.enable.mockImplementation(async (_machine, mode) => {
      if (mode === "lan") throw new Error("The saved mobile port (63888) is in use.");
      return TAILSCALE;
    });
    await flow.open(local);
    await flow.showCode();
    const snapshot = flow.getSnapshot();
    expect(snapshot.stage).toBe("qr");
    if (snapshot.stage !== "qr") throw new Error("expected qr stage");
    expect(snapshot.access.lan).toMatchObject({
      mode: "lan",
      state: "unavailable",
      reason: "The saved mobile port (63888) is in use.",
    });
    expect(snapshot.access.lan?.endpoint).toBeUndefined();
    expect(shownCode(flow)).toMatchObject({
      endpoint: TAILSCALE.endpoint,
      lanKey: tailscaleKey,
    });
    expect(shownCode(flow).routes).toBeUndefined();
  });

  it("classifies unknown rejected listener errors through phonePairingError instead of storing raw English text", async () => {
    const { InvalidPhonePairingResponse, localizeMobileAccessText } =
      await import("./phonePairingContract");
    const cases: Array<[unknown, string]> = [
      [new InvalidPhonePairingResponse(), "invalid pairing response"],
      [new Error("Unknown method: mobile.access.enable"), "Update bycoda"],
      [new Error("Device management permission required"), "cannot manage devices"],
      [new Error("ECONNRESET raw socket error"), "could not be reached"],
    ];
    for (const [failure, expected] of cases) {
      const { flow, api } = fixture({ lan: LAN, tailscale: TAILSCALE });
      api.enable.mockImplementation(async (_machine, mode) => {
        if (mode === "lan") throw failure;
        return TAILSCALE;
      });
      await flow.open(local);
      await flow.showCode();
      const snapshot = flow.getSnapshot();
      expect(snapshot.stage).toBe("qr");
      if (snapshot.stage !== "qr") throw new Error("expected qr stage");
      expect(snapshot.access.lan?.reason).toBeDefined();
      expect(snapshot.access.lan?.reason).not.toContain("Invalid phone pairing response");
      expect(snapshot.access.lan?.reason).not.toContain("ECONNRESET");
      expect(localizeMobileAccessText(snapshot.access.lan!.reason!, local.name)).toContain(
        expected,
      );
    }
  });

  it("issues a Tailscale-only QR while preserving returned LAN unavailability reason", async () => {
    const lanUnavailable: MobileAccessStatus = {
      mode: "lan",
      state: "unavailable",
      reason: "The saved mobile port (63888) is in use. Free port 63888 and retry.",
    };
    const { flow } = fixture(
      { lan: { state: "setup-required" }, tailscale: TAILSCALE },
      { lan: lanUnavailable, tailscale: TAILSCALE },
    );
    await flow.open(local);
    await flow.showCode();
    const snapshot = flow.getSnapshot();
    expect(snapshot.stage).toBe("qr");
    if (snapshot.stage !== "qr") throw new Error("expected qr stage");
    expect(snapshot.access.lan).toEqual(lanUnavailable);
    expect(shownCode(flow).endpoint).toBe(TAILSCALE.endpoint);
    expect(shownCode(flow).routes).toBeUndefined();
  });

  it("issues no ticket when no network could be opened, and can retry on another address", async () => {
    const failed: MobileAccessStatus = {
      state: "unavailable",
      reason: "The port is taken.",
      addresses: ["192.168.1.20", "10.0.0.4"],
    };
    const none: MobileAccessStatus = { state: "unavailable" };
    const { flow, api } = fixture(
      { lan: { state: "setup-required" }, tailscale: none },
      { lan: failed, tailscale: none },
    );
    await flow.open(remote);
    await flow.showCode();
    expect(api.create).not.toHaveBeenCalled();
    expect(flow.getSnapshot()).toMatchObject({ stage: "access", access: { lan: failed } });

    api.enable.mockImplementation(async (_machine, mode) => (mode === "lan" ? LAN : none));
    await flow.showCode("10.0.0.4");
    expect(api.enable).toHaveBeenCalledWith(remote, "lan", "10.0.0.4");
    expect(flow.getSnapshot().stage).toBe("qr");
  });

  it("cancels a late-created ticket after close and rejects immediate duplicate creation", async () => {
    const { flow, api, ticket } = fixture();
    await flow.open(local);
    const creating = deferred<PhonePairingCreated>();
    api.create.mockReturnValueOnce(creating.promise);
    const first = flow.showCode();
    await flow.showCode();
    await vi.waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    flow.close();
    creating.resolve(ticket());
    await first;
    expect(flow.getSnapshot()).toEqual({ stage: "closed" });
    expect(api.cancel).toHaveBeenCalledWith(local, "pair-local");
  });

  it("does not let an old machine lookup overwrite a newly selected target", async () => {
    const { flow, api } = fixture();
    const lookup = deferred<MobileAccessStatus>();
    api.access.mockReturnValueOnce(lookup.promise);
    const old = flow.open(local);
    await flow.open(remote);
    lookup.resolve({ state: "unavailable" });
    await old;
    expect(flow.getSnapshot()).toEqual({ stage: "access", machine: remote, access: READY });
  });

  it("releases the old machine QR and ignores a late acceptance after selection changes", async () => {
    const { flow, api } = fixture();
    await flow.open(local);
    await flow.showCode();
    const status = deferred<PhonePairingStatus>();
    api.status.mockReturnValueOnce(status.promise);
    const checking = flow.check();
    await flow.open(remote);
    status.resolve({ state: "paired", deviceName: "Old phone" });
    await checking;
    expect(api.cancel).toHaveBeenCalledWith(local, "pair-local");
    expect(flow.getSnapshot()).toEqual({ stage: "access", machine: remote, access: READY });
    expect(JSON.stringify(flow.getSnapshot())).not.toContain("ticket");
  });

  it("expires and removes the ticket, then discovers the current address before a new code", async () => {
    const { flow, api, advance } = fixture();
    await flow.open(local);
    await flow.showCode();
    advance(120_001);
    flow.tick();
    expect(flow.getSnapshot()).toEqual({ stage: "expired", machine: local });
    expect(api.cancel).toHaveBeenCalledWith(local, "pair-local");
    const moved = "http://192.168.1.77:3777";
    const now = async (_machine: RemoteMachine, mode?: MobileAccessMode) =>
      mode === "tailscale" ? TAILSCALE : { ...LAN, endpoint: moved };
    api.access.mockImplementation(now);
    api.enable.mockImplementation(now);
    await flow.showCode();
    expect(shownCode(flow).endpoint).toBe(moved);
  });

  it.each([-300_000, 300_000])(
    "shows a code for its full two minutes when the Host's clock is off by %i ms",
    async (skew) => {
      const { flow, advance, setHostClock } = fixture();
      setHostClock(skew);
      await flow.open(remote);
      await flow.showCode();
      expect(flow.getSnapshot()).toMatchObject({ stage: "qr", remainingSeconds: 120 });
      advance(119_000);
      flow.tick();
      expect(flow.getSnapshot()).toMatchObject({ stage: "qr", remainingSeconds: 1 });
      advance(1_000);
      flow.tick();
      expect(flow.getSnapshot().stage).toBe("expired");
    },
  );

  it("keeps confirmation failures separate from success and clears secrets only after host acceptance", async () => {
    const { flow, api } = fixture();
    await flow.open(local);
    await flow.showCode();
    api.status.mockRejectedValueOnce(new Error("CLI output contains secret"));
    await flow.check();
    const waiting = flow.getSnapshot();
    expect(waiting.stage).toBe("qr");
    if (waiting.stage === "qr") expect(waiting.statusError).toBe("connection");
    api.status.mockResolvedValueOnce({ state: "paired", deviceName: "Phone" });
    await flow.check();
    expect(flow.getSnapshot()).toEqual({ stage: "paired", machine: local, deviceName: "Phone" });
    flow.close();
    expect(api.cancel).not.toHaveBeenCalled();
  });
});
