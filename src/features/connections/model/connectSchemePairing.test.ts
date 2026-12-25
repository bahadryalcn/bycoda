import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalTunnel, TunnelOverview } from "../../../integrations/external-tunnels";
import {
  decodeConnectScheme,
  encodeConnectScheme,
  type ConnectSchemePayload,
} from "./connectScheme";
import { createLocalConnectScheme, redeemConnectScheme } from "./connectSchemePairing";
import type { RemoteMachine } from "./protocol";

const { invoke, remoteRequest, refreshRemoteMachines, notifyRemoteRecovered } = vi.hoisted(() => ({
  invoke: vi.fn(),
  remoteRequest: vi.fn(),
  refreshRemoteMachines: vi.fn(),
  notifyRemoteRecovered: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("./connections", () => ({ remoteRequest, refreshRemoteMachines }));
vi.mock("./remoteHealth", () => ({ notifyRemoteRecovered }));

const local: RemoteMachine = {
  id: "local",
  name: "This computer (local sync)",
  environmentId: "studio",
  endpoint: "http://127.0.0.1:3776",
};
const ticket = "t".repeat(43);
const caPin = `sha256/${"A".repeat(43)}=`;
const expiresAt = "2099-01-01T00:00:00Z";
const ready: ExternalTunnel = {
  id: "host",
  provider: "cloudflare",
  target: "host",
  state: "ready",
  localUrl: local.endpoint,
  publicUrl: "https://studio.trycloudflare.com",
  startedAt: 1,
};
const overview = (tunnels: ExternalTunnel[]): TunnelOverview => ({
  environmentId: local.environmentId,
  hostLocalUrl: local.endpoint,
  providers: [
    { provider: "cloudflare", installed: true, credential: "not-required" },
    { provider: "ngrok", installed: true, credential: "missing" },
    { provider: "tailscale", installed: true, credential: "not-required" },
  ],
  tunnels: tunnels.map((tunnel, index) => ({
    canStop: true,
    ...tunnel,
    id: `11111111-1111-4111-8111-11111111111${index}`,
  })),
  publicReachability: "unverified",
});

const direct = {
  enabled: true,
  state: "ready",
  caPin,
  lan: { address: "192.168.1.10", port: 3778, endpoint: "https://192.168.1.10:3778" },
  tailscale: { address: "100.64.1.2", port: 3778, endpoint: "https://100.64.1.2:3778" },
};
/** What this computer's Host answers; a missing method is one an older Host does not know. */
function hostAnswers(answers: Record<string, unknown>) {
  const all: Record<string, unknown> = {
    "environment.describe": { name: "Studio" },
    "mobile.pairing.create": { pairingId: "pairing", environmentId: "studio", ticket, expiresAt },
    ...answers,
  };
  remoteRequest.mockImplementation(async (_machineId: string, method: string) => {
    if (!(method in all)) throw new Error(`Unsupported host method: ${method}`);
    return all[method];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  hostAnswers({});
  invoke.mockResolvedValue(local);
});

describe("computer connect links", () => {
  it("creates a LAN and Tailscale connect link with caPin without any public tunnel", async () => {
    hostAnswers({ "desktop.access.status": direct, "tunnels.status": overview([]) });
    const result = await createLocalConnectScheme(local);
    expect(result.pairingId).toBe("pairing");
    // The Host's own name: the saved entry only says "This computer".
    expect(decodeConnectScheme(result.url)).toEqual({
      ok: true,
      payload: {
        v: 1,
        name: "Studio",
        environmentId: "studio",
        ticket,
        expiresAt,
        caPin,
        routes: [
          { kind: "lan", url: "https://192.168.1.10:3778" },
          { kind: "tailscale", url: "https://100.64.1.2:3778" },
        ],
      },
    });
  });

  it("orders LAN, Tailscale, and public Host shares and falls back gracefully on older Hosts", async () => {
    const list = overview([
      ready,
      { ...ready, id: "same-route" },
      { ...ready, id: "web", target: "dev-server", publicUrl: "https://web.trycloudflare.com" },
      { ...ready, id: "stopped", state: "stopped", publicUrl: "https://old.trycloudflare.com" },
      {
        ...ready,
        id: "funnel",
        provider: "tailscale",
        publicUrl: "https://desk.network.ts.net:8443",
      },
      { ...ready, id: "ngrok", provider: "ngrok", publicUrl: "https://studio.ngrok.app" },
    ]);
    hostAnswers({ "tunnels.status": list });
    const result = await createLocalConnectScheme(local);
    expect(remoteRequest).toHaveBeenCalledWith(
      "local",
      "mobile.pairing.create",
      { kind: "desktop", name: "Studio" },
      false,
      true,
      "studio",
    );
    expect(decodeConnectScheme(result.url)).toEqual({
      ok: true,
      payload: {
        v: 1,
        name: "Studio",
        environmentId: "studio",
        ticket,
        expiresAt,
        routes: [
          { kind: "tunnel", url: ready.publicUrl },
          { kind: "tailscale", url: "https://desk.network.ts.net:8443" },
          { kind: "tunnel", url: "https://studio.ngrok.app" },
        ],
      },
    });
  });

  it("requires a direct route or public share before creating a ticket", async () => {
    for (const tunnels of [
      { ...overview([ready]), environmentId: "other" },
      overview([{ ...ready, publicUrl: "https://studio.example.com" }]),
    ]) {
      hostAnswers({
        "desktop.access.status": { enabled: false, state: "disabled" },
        "tunnels.status": tunnels,
      });
      await expect(createLocalConnectScheme(local)).rejects.toThrow(
        "turn on Allow my computers to connect",
      );
    }
    expect(remoteRequest).not.toHaveBeenCalledWith(
      "local",
      "mobile.pairing.create",
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  const payload: ConnectSchemePayload = {
    v: 1,
    name: "Studio",
    environmentId: local.environmentId,
    ticket,
    expiresAt,
    routes: [{ kind: "tunnel", url: "https://studio.trycloudflare.com" }],
  };
  it("rejects this computer's own link before invoking native pairing", async () => {
    await expect(
      redeemConnectScheme(payload, { localEnvironmentId: "studio", deviceName: "Office" }),
    ).rejects.toThrow("This link belongs to this computer.");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("lets the other computer judge a link that looks expired on this one's clock", async () => {
    const link = decodeConnectScheme(
      encodeConnectScheme({
        ...payload,
        expiresAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      }),
    );
    if (!link.ok) throw new Error(link.error);
    await redeemConnectScheme(link.payload, { deviceName: "Office" });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("redeems through remote_pair_connect with caPin and refreshes machine readers after success", async () => {
    const directPayload: ConnectSchemePayload = {
      ...payload,
      caPin,
      routes: [
        { kind: "lan", url: "https://192.168.1.10:3778" },
        { kind: "tailscale", url: "https://100.64.1.2:3778" },
      ],
    };
    await expect(
      redeemConnectScheme(directPayload, { localEnvironmentId: "office", deviceName: "Office" }),
    ).resolves.toEqual(local);
    expect(invoke).toHaveBeenCalledWith("remote_pair_connect", {
      name: "Studio",
      environmentId: "studio",
      routes: ["https://192.168.1.10:3778", "https://100.64.1.2:3778"],
      ticket,
      claimId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      deviceName: "Office",
      caPin,
    });
    expect(refreshRemoteMachines).toHaveBeenCalledOnce();
    expect(notifyRemoteRecovered).toHaveBeenCalledWith("studio");

    vi.clearAllMocks();
    await expect(
      redeemConnectScheme(payload, { localEnvironmentId: "office", deviceName: "Office" }),
    ).resolves.toEqual(local);
    expect(invoke).toHaveBeenCalledWith("remote_pair_connect", {
      name: "Studio",
      environmentId: "studio",
      routes: ["https://studio.trycloudflare.com"],
      ticket,
      claimId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      deviceName: "Office",
      caPin: null,
    });
  });
});
