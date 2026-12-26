import { describe, expect, it, vi } from "vitest";
import { bytesToBase64Url, sealPairTicket } from "../../../integrations/account-pair-crypto";
import { nearbyAad, nearbyCode, nearbyCommitment } from "../../../integrations/nearby-pair";
import { NearbyUnsupported, startNearbyPair, type NearbyCall } from "./nearbyPairing";
import type { RemoteMachine } from "./protocol";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("./connections", () => ({ remoteRequest: vi.fn(), refreshRemoteMachines: vi.fn() }));
vi.mock("./remoteHealth", () => ({ notifyRemoteRecovered: vi.fn() }));

const caPin = `sha256/${"A".repeat(43)}=`;
const value = (byte: number) => bytesToBase64Url(new Uint8Array(32).fill(byte));
const host = { id: value(1), nonce: value(2), environmentId: "env-1", caPin, expiresAt: "" };
const studio = { id: "m1", name: "Studio", environmentId: "env-1" } as RemoteMachine;
const lan = "https://192.168.1.22:3778";
const tailscale = "https://100.64.0.12:3778";
const ok = (result: unknown) => ({ status: 200, body: { result } });

/** The other computer: it seals an answer once `answer` says so. */
function otherComputer(answer: () => "pending" | "denied" | "sealed", environmentId = "env-1") {
  const sent: { route: string; action: string; body: any; caPin?: string }[] = [];
  const call: NearbyCall = async (route, action, body, pin) => {
    sent.push({ route, action, body, ...(pin ? { caPin: pin } : {}) });
    if (action === "start") return ok(host);
    if (action !== "status") return ok({ state: "pending" });
    const state = answer();
    if (state !== "sealed") return ok({ state });
    const revealed = sent.find((entry) => entry.action === "reveal")!.body;
    const ticket = JSON.stringify({
      kind: "bycoda.mobile-pairing",
      version: 1,
      endpoint: lan,
      routes: [],
      environmentId,
      name: "Studio",
      ticket: "t".repeat(43),
      expiresAt: "2099-01-01T00:00:00Z",
      caPin,
    });
    const aad = nearbyAad(host.id, host.environmentId);
    return ok({ state, ...(await sealPairTicket(ticket, revealed.publicKey, aad)) });
  };
  return { call, sent };
}
const start = (call: NearbyCall, routes = [lan], redeem = vi.fn(async () => studio)) =>
  startNearbyPair(
    { name: "Studio", routes, environmentId: "env-1" },
    { deviceName: "Laptop", platform: "windows", redeem, call, pollMs: 1 },
  );

describe("asking a computer on the network", () => {
  it("commits before the key is shown, pins everything after the first message and pairs", async () => {
    const states = ["pending", "sealed"] as const;
    let read = 0;
    const { call, sent } = otherComputer(() => states[read++] ?? "sealed");
    const redeem = vi.fn(async () => studio);
    const flow = await start(call, [lan], redeem);
    const [first, second] = sent;
    expect(first).toMatchObject({ action: "start", body: { name: "Laptop", platform: "windows" } });
    expect(first).not.toHaveProperty("caPin");
    expect(JSON.stringify(first!.body)).not.toContain(second!.body.publicKey);
    expect(nearbyCommitment(second!.body.publicKey, second!.body.nonce)).toBe(
      first!.body.commitment,
    );
    expect(flow.code).toBe(nearbyCode(host, second!.body));
    expect(await flow.result).toEqual({ state: "connected", machine: studio });
    expect(sent.slice(1).every((entry) => entry.caPin === caPin)).toBe(true);
    expect(redeem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ environmentId: "env-1", caPin }),
      { deviceName: "Laptop" },
    );
  });

  it("shows another code when somebody in the middle uses their own certificate", () => {
    const mine = { publicKey: value(3), nonce: value(4) };
    const swapped = { ...host, caPin: `sha256/${"B".repeat(42)}A=` };
    expect(nearbyCode(swapped, mine)).not.toBe(nearbyCode(host, mine));
  });

  it("does not use an answer that names another computer", async () => {
    const redeem = vi.fn(async () => studio);
    const flow = await start(otherComputer(() => "sealed", "env-2").call, [lan], redeem);
    expect(await flow.result).toEqual({ state: "invalid" });
    expect(redeem).not.toHaveBeenCalled();
  });

  it("tries the next address, and tells an old version from a computer that is away", async () => {
    const { call, sent } = otherComputer(() => "denied");
    const away: NearbyCall = async (route, ...rest) => {
      if (route === lan) throw "Could not reach this computer";
      return call(route, ...rest);
    };
    const flow = await start(away, [lan, tailscale]);
    expect(await flow.result).toEqual({ state: "denied" });
    expect(sent.every((entry) => entry.route === tailscale)).toBe(true);
    await expect(start(away)).rejects.toBe("Could not reach this computer");
    await expect(
      start(async () => ({ status: 403, body: { error: "Unsupported" } })),
    ).rejects.toBeInstanceOf(NearbyUnsupported);
  });

  it("survives a lost read and tells the other computer when it is cancelled", async () => {
    let reads = 0;
    const { call, sent } = otherComputer(() => {
      if (++reads === 1) throw new Error("Wi-Fi roamed");
      return "pending";
    });
    const flow = await start(call);
    await vi.waitFor(() => expect(reads).toBeGreaterThan(2));
    flow.cancel();
    expect(await flow.result).toEqual({ state: "cancelled" });
    expect(sent.at(-1)).toMatchObject({ action: "cancel", caPin });
  });
});
