import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalTunnel, TunnelOverview } from "../../../integrations/external-tunnels";
import { decodeConnectScheme, type ConnectSchemePayload } from "./connectScheme";
import { createLocalConnectScheme, redeemConnectScheme } from "./connectSchemePairing";
import type { RemoteMachine } from "./protocol";

const { invoke, remoteRequest, refreshRemoteMachines, notifyRemoteRecovered } = vi.hoisted(() => ({
  invoke: vi.fn(),
  remoteRequest: vi.fn(),
  refreshRemoteMachines: vi.fn(),
  notifyRemoteRecovered: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./connections", () => ({ remoteRequest, refreshRemoteMachines }));
vi.mock("./remoteHealth", () => ({ notifyRemoteRecovered }));

const local: RemoteMachine = {
  id: "local",
  name: "Studio",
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
  providers: [],
  tunnels,
  publicReachability: "unverified",
});

beforeEach(() => {
  vi.clearAllMocks();
  remoteRequest.mockImplementation(async (_machineId: string, method: string) => {
    if (method === "desktop.access.status") {
      return { enabled: false, state: "disabled" };
    }
    return {
      pairingId: "pairing",
      environmentId: "studio",
      ticket,
      expiresAt,
    };
  });
  invoke.mockResolvedValue(local);
});

describe("computer connect links", () => {
  it("creates a LAN and Tailscale connect link with caPin without any public tunnel", async () => {
    remoteRequest.mockImplementation(async (_machineId: string, method: string) => {
      if (method === "desktop.access.status") {
        return {
          enabled: true,
          state: "ready",
          caPin,
          lan: { address: "192.168.1.10", port: 3778, endpoint: "https://192.168.1.10:3778" },
          tailscale: {
            address: "100.64.1.2",
            port: 3778,
            endpoint: "https://100.64.1.2:3778",
          },
        };
      }
      return {
        pairingId: "pairing",
        environmentId: "studio",
        ticket,
        expiresAt,
      };
    });
    const result = await createLocalConnectScheme(local, null);
    expect(result).toMatchObject({
      pairingId: "pairing",
      expiresAt,
      routes: ["https://192.168.1.10:3778", "https://100.64.1.2:3778"],
    });
    expect(decodeConnectScheme(result.url, Date.now())).toEqual({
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
    remoteRequest.mockImplementation(async (_machineId: string, method: string) => {
      if (method === "desktop.access.status") {
        throw new Error("Unsupported host method: desktop.access.status");
      }
      return {
        pairingId: "pairing",
        environmentId: "studio",
        ticket,
        expiresAt,
      };
    });
    const list = overview([
      ready,
      { ...ready, id: "same-route" },
      { ...ready, id: "lan", publicUrl: "http://127.0.0.1:3776" },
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
    const result = await createLocalConnectScheme(local, list);
    expect(remoteRequest).toHaveBeenCalledWith(
      "local",
      "mobile.pairing.create",
      { kind: "desktop", name: "Studio" },
      false,
      true,
      "studio",
    );
    expect(result).toMatchObject({
      pairingId: "pairing",
      expiresAt,
      routes: [ready.publicUrl, "https://desk.network.ts.net:8443", "https://studio.ngrok.app"],
    });
    expect(decodeConnectScheme(result.url, Date.now())).toEqual({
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
    await expect(
      createLocalConnectScheme(local, { ...overview([ready]), environmentId: "other" }),
    ).rejects.toThrow("Enable Direct computer access");
    await expect(
      createLocalConnectScheme(
        local,
        overview([{ ...ready, publicUrl: "https://studio.example.com" }]),
      ),
    ).rejects.toThrow("Enable Direct computer access");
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
    name: local.name,
    environmentId: local.environmentId,
    ticket,
    expiresAt,
    routes: [{ kind: "tunnel", url: "https://studio.trycloudflare.com" }],
  };
  it("rejects self-pairing and expired links before invoking native pairing", async () => {
    await expect(
      redeemConnectScheme(payload, { localEnvironmentId: "studio", deviceName: "Office" }),
    ).rejects.toThrow("This link belongs to this computer.");
    await expect(
      redeemConnectScheme(
        { ...payload, expiresAt: "2000-01-01T00:00:00Z" },
        { deviceName: "Office" },
      ),
    ).rejects.toThrow("Connection link has expired.");
    expect(invoke).not.toHaveBeenCalled();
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
