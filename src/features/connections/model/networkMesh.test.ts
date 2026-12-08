// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalTunnel, TunnelOverview } from "../../../integrations/external-tunnels";
import { useNetworkMeshData } from "../ui/useNetworkMeshData";
import { PAIRED_DEVICES_REFRESH_MS } from "../ui/usePairedDevices";
import type { MachineRoutes } from "./machineRoutes";
import { buildNetworkMesh, focusedMeshSubgraph, type MeshLocalAccess } from "./networkMesh";
import type { PairedDevice } from "./pairedDevices";
import type { RemoteMachine } from "./protocol";

const { invoke, remoteRequest } = vi.hoisted(() => ({ invoke: vi.fn(), remoteRequest: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./connections", () => ({
  remoteRequest,
  loadRemoteCapabilities: async () => ["devices.paired", "devices.revokeOther"],
}));

const bab: RemoteMachine = {
  id: "bab",
  name: "BAB",
  environmentId: "bab-env",
  endpoint: "http://127.0.0.1:3800",
  localHost: true,
};
const mac: RemoteMachine = {
  id: "mac",
  name: "BahadrYalcn MacBook Pro",
  environmentId: "mac-env",
  endpoint: "http://127.0.0.1:3801",
  ssh: { target: "user@192.168.1.8", alternate: "user@100.68.1.8", remotePort: 3800 },
};
const laptop: RemoteMachine = {
  id: "laptop",
  name: "Work Laptop",
  environmentId: "laptop-env",
  endpoint: "https://laptop.example.com",
};
const routes: MachineRoutes = {
  prefer: "lan",
  active: "192.168.1.8",
  routes: [
    { address: "192.168.1.8", kind: "lan", enabled: true, source: "saved" },
    { address: "100.68.1.8", kind: "tailscale", enabled: true, source: "other" },
    { address: "my-mac", kind: "name", enabled: true, source: "reported" },
  ],
};
const localAccess: MeshLocalAccess = {
  lan: { mode: "lan", state: "ready", endpoint: "https://192.168.1.2:3800", machineName: "BAB" },
  tailscale: { mode: "tailscale", state: "setup-required", addresses: ["100.68.1.2"] },
};
const phone = (id: string, lastSeenAt: number, name = "SM-S928B"): PairedDevice => ({
  id,
  name,
  kind: "phone",
  isCurrent: false,
  lastSeenAt,
});
const paired = (devices: PairedDevice[], canRevoke = true) =>
  ({ phase: "ready", list: { state: "ready", devices, truncated: false }, canRevoke }) as const;
const overview = (
  machine: RemoteMachine,
  tunnels: ExternalTunnel[],
  phonesOverPublic = false,
): TunnelOverview => ({
  environmentId: machine.environmentId,
  hostLocalUrl: machine.endpoint,
  providers: [],
  publicReachability: "unverified",
  phonesOverPublic,
  tunnels,
});
const tunnel = (
  id: string,
  port: number,
  target: ExternalTunnel["target"],
  state: ExternalTunnel["state"],
): ExternalTunnel => ({
  id,
  provider: "cloudflare",
  target,
  localUrl: `http://localhost:${port}`,
  state,
  startedAt: 100,
  ...(state === "ready" ? { publicUrl: `https://${id}-${port}.trycloudflare.com` } : {}),
});

describe("buildNetworkMesh", () => {
  it("orders the local computer first and shows all routes on a peer edge", () => {
    const graph = buildNetworkMesh({
      machines: [mac, bab],
      routesByMachineId: { mac: routes },
      localAccess,
    });
    expect(graph.computers.map((node) => node.machine.id)).toEqual(["bab", "mac"]);
    expect(graph.computers[0]?.routes.map(({ kind, state }) => [kind, state])).toEqual([
      ["lan", "active"],
      ["tailscale", "offline"],
    ]);
    const [peer] = graph.edges;
    expect(peer).toMatchObject({
      relation: "peer",
      fromId: "computer:bab",
      toId: "computer:mac",
      primaryLabel: "LAN",
      primaryState: "active",
    });
    expect(peer?.routes.map(({ kind, state }) => [kind, state])).toEqual([
      ["lan", "active"],
      ["tailscale", "standby"],
      ["ssh", "standby"],
    ]);
  });

  it("shows a failed LAN route and active Tailscale while away", () => {
    const graph = buildNetworkMesh({
      machines: [bab, mac],
      routesByMachineId: { mac: { ...routes, active: "100.68.1.8" } },
    });
    expect(graph.edges[0]).toMatchObject({ primaryLabel: "Tailscale", primaryState: "active" });
    expect(graph.computers[1]?.routes.map(({ kind, state }) => [kind, state])).toEqual([
      ["lan", "offline"],
      ["tailscale", "active"],
      ["ssh", "standby"],
    ]);
  });

  it("blocks a disabled computer even when the native store still has an active route", () => {
    const graph = buildNetworkMesh({
      machines: [bab, mac],
      routesByMachineId: { mac: routes },
      statusByMachineId: { mac: "disabled" },
    });
    expect(graph.computers[1]).toMatchObject({ enabled: false, status: "disabled" });
    expect(graph.edges[0]?.primaryState).toBe("blocked");
    expect(graph.edges[0]?.routes.map((route) => route.state)).toEqual([
      "blocked",
      "blocked",
      "blocked",
    ]);
  });

  it("leaves LAN in standby when Tailscale was attempted first and blocks disabled addresses", () => {
    const [lan, tail, ssh] = routes.routes;
    if (!lan || !tail || !ssh) throw new Error("Missing fixture route");
    const graph = buildNetworkMesh({
      machines: [mac],
      routesByMachineId: {
        mac: {
          prefer: "tailscale",
          active: tail.address,
          routes: [tail, lan, { ...ssh, enabled: false }],
        },
      },
    });
    expect(graph.computers[0]?.routes.map(({ kind, state }) => [kind, state])).toEqual([
      ["tailscale", "active"],
      ["lan", "standby"],
      ["ssh", "blocked"],
    ]);
  });

  it("recognizes reciprocal remote desktop links while keeping one edge per pair", () => {
    const graph = buildNetworkMesh({
      machines: [bab, mac, laptop],
      statusByMachineId: { laptop: "connected" },
      routesByMachineId: { mac: routes },
      pairedEntries: {
        "mac:mac-env": paired([
          { id: "laptop-key", name: "Bycoda on Work Laptop", kind: "desktop", isCurrent: false },
        ]),
        "laptop:laptop-env": paired([
          { id: "mac-key", name: "bahadryalcn macbook pro", kind: "desktop", isCurrent: false },
        ]),
      },
    });
    expect(graph.phones).toHaveLength(0);
    expect(graph.edges).toHaveLength(3);
    const edge = graph.edges.find(
      ({ fromId, toId }) => fromId === "computer:laptop" && toId === "computer:mac",
    );
    expect(edge?.routes.map((route) => route.kind)).toEqual(["lan", "tailscale", "ssh", "url"]);
  });

  it("deduplicates a phone across hosts and retains older credentials for each host", () => {
    const graph = buildNetworkMesh({
      machines: [mac, bab],
      localAccess,
      routesByMachineId: { mac: routes },
      pairedEntries: {
        "bab:bab-env": paired([
          phone("oldest", 10),
          phone("bab-newest", 100),
          phone("older", 25, " sm-s928b "),
        ]),
        "mac:mac-env": paired([phone("mac-newest", 120)], false),
        "mac:replaced-env": paired([phone("replaced", 999, "Another phone")]),
      },
    });
    expect(graph.summary).toMatchObject({
      computerCount: 2,
      phoneCount: 1,
      duplicateCredentialCount: 2,
    });
    expect(graph.phones[0]).toMatchObject({
      name: "SM-S928B",
      lastSeenAt: 120,
      overallState: "active",
      hostLinks: [
        {
          machineName: "BAB",
          device: { id: "bab-newest" },
          duplicateDevices: [{ id: "older" }, { id: "oldest" }],
          canRevoke: true,
        },
        {
          machineName: "BahadrYalcn MacBook Pro",
          device: { id: "mac-newest" },
          duplicateDevices: [],
          canRevoke: false,
        },
      ],
    });
    expect(graph.edges.filter((edge) => edge.relation === "phone")).toHaveLength(2);
  });

  it.each([false, true])(
    "honors phonesOverPublic=%s when private listeners are down",
    (allowed) => {
      const graph = buildNetworkMesh({
        machines: [bab],
        localAccess: { lan: { state: "unavailable" }, tailscale: { state: "unavailable" } },
        pairedEntries: { "bab:bab-env": paired([phone("bab-phone", 10)]) },
        tunnelsByMachineId: {
          bab: overview(
            bab,
            [tunnel("host", 3800, "host", "ready"), tunnel("web", 3000, "dev-server", "ready")],
            allowed,
          ),
        },
      });
      const expected = allowed ? "public" : "blocked";
      expect(graph.phones[0]?.overallState).toBe(expected);
      const publicRoute = graph.phones[0]?.hostLinks[0]?.routes.filter(
        (route) => route.kind === "tunnel",
      );
      expect(publicRoute).toEqual([
        expect.objectContaining({
          state: expected,
          address: "https://host-3800.trycloudflare.com",
        }),
      ]);
      expect(graph.summary.activeShareCount).toBe(2);
    },
  );

  it("keeps active web apps and live or stopped host tunnels attached to their own computers", () => {
    const graph = buildNetworkMesh({
      machines: [bab, mac],
      routesByMachineId: { mac: routes },
      pairedEntries: { "bab:bab-env": paired([phone("bab-phone", 10)]) },
      tunnelsByMachineId: {
        bab: overview(bab, [
          tunnel("web", 3000, "dev-server", "ready"),
          tunnel("host", 3800, "host", "stopped"),
        ]),
        mac: overview(mac, [
          tunnel("web", 5173, "dev-server", "ready"),
          tunnel("host", 3800, "host", "ready"),
        ]),
      },
    });
    expect(graph.summary).toMatchObject({ activeShareCount: 3, totalShareCount: 4 });
    expect(
      graph.shares.map(({ machineId, title, tunnel, state }) => [
        machineId,
        title,
        tunnel.localUrl,
        state,
      ]),
    ).toEqual([
      ["bab", "Web app", "http://localhost:3000", "public"],
      ["bab", "Remote access", "http://localhost:3800", "offline"],
      ["mac", "Web app", "http://localhost:5173", "public"],
      ["mac", "Remote access", "http://localhost:3800", "public"],
    ]);
    expect(new Set(graph.shares.map((share) => share.id)).size).toBe(4);
    for (const share of graph.shares) {
      const edge = graph.edges.find(({ toId }) => toId === share.id);
      expect(edge).toMatchObject({ relation: "share", fromId: `computer:${share.machineId}` });
      expect(focusedMeshSubgraph(graph, share.id)).toEqual({
        nodeIds: new Set([share.id, `computer:${share.machineId}`]),
        edgeIds: new Set([edge?.id]),
      });
    }
    const focused = focusedMeshSubgraph(graph, "computer:mac");
    expect(focused.nodeIds).toEqual(
      new Set([
        "computer:mac",
        "computer:bab",
        ...graph.shares.filter((share) => share.machineId === "mac").map((share) => share.id),
      ]),
    );
    expect(focused.edgeIds.size).toBe(3);
    expect(focusedMeshSubgraph(graph, "unknown")).toEqual({
      nodeIds: new Set(),
      edgeIds: new Set(),
    });
  });
});

describe("useNetworkMeshData", () => {
  let root: Root;
  let data: ReturnType<typeof useNetworkMeshData>;

  function Probe({ machines, active }: { machines: RemoteMachine[]; active: boolean }) {
    data = useNetworkMeshData(machines, active, "account");
    return null;
  }

  const render = (machines: RemoteMachine[], active = true) =>
    act(async () => root.render(createElement(Probe, { machines, active })));

  const tunnelStatus = (machine: RemoteMachine): TunnelOverview => ({
    ...overview(machine, []),
    hostLocalUrl: "http://localhost:3800",
    providers: [
      { provider: "ngrok", credential: "missing", installed: false },
      { provider: "cloudflare", credential: "not-required", installed: true },
      { provider: "tailscale", credential: "not-required", installed: true },
    ],
  });

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    root = createRoot(document.createElement("div"));
    invoke.mockResolvedValue(routes);
    remoteRequest.mockImplementation(async (id, method, params) => {
      if (method === "tunnels.status") return tunnelStatus(id === bab.id ? bab : mac);
      if (method === "devices.paired") return { devices: [phone(`${id}-phone`, 100)] };
      if (method === "mobile.access.status") return { state: "setup-required", mode: params.mode };
      if (method === "tunnels.stop") return {};
      throw new Error(`Unexpected method: ${method}`);
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    vi.resetAllMocks();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("loads each transport only while active, targets mutations and pauses hidden polling", async () => {
    vi.useFakeTimers();
    await render([bab, mac], false);
    expect(invoke).not.toHaveBeenCalled();
    expect(remoteRequest).not.toHaveBeenCalled();

    await render([bab, mac]);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("remote_machine_routes", {
      machineId: mac.id,
      environmentId: mac.environmentId,
      target: mac.ssh,
    });
    expect(data.routesByMachineId).toEqual({ mac: routes });
    expect(data.localAccess).toEqual({
      lan: { mode: "lan", state: "setup-required" },
      tailscale: { mode: "tailscale", state: "setup-required" },
    });
    expect(data.pairedEntries["bab:bab-env"]).toMatchObject({ phase: "ready", canRevoke: true });
    expect(data.tunnelsByMachineId).toEqual({ bab: tunnelStatus(bab), mac: tunnelStatus(mac) });

    remoteRequest.mockClear();
    await act(async () => expect(await data.tunnelActions.stop(mac.id, "mac-tunnel")).toBe(true));
    expect(remoteRequest.mock.calls).toEqual([
      [mac.id, "tunnels.stop", { id: "mac-tunnel" }, false, true],
      [mac.id, "tunnels.status", {}, true, true],
    ]);

    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    remoteRequest.mockClear();
    invoke.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(PAIRED_DEVICES_REFRESH_MS));
    expect(remoteRequest).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("drops late route and tunnel reads when a machine ID is rebound to another Host", async () => {
    const oldRoutes = Promise.withResolvers<MachineRoutes>();
    const oldTunnels = Promise.withResolvers<TunnelOverview>();
    const replacement = { ...mac, environmentId: "replacement-env" };
    const replacementRoutes = { ...routes, active: "100.68.1.8" };
    invoke.mockReturnValueOnce(oldRoutes.promise).mockResolvedValue(replacementRoutes);
    let machine = mac;
    remoteRequest.mockImplementation(async (_id, method) => {
      if (method === "tunnels.status")
        return machine === mac ? oldTunnels.promise : tunnelStatus(machine);
      if (method === "devices.paired") return { devices: [] };
      throw new Error(`Unexpected method: ${method}`);
    });

    await render([mac]);
    const staleActions = data.tunnelActions;
    machine = replacement;
    await render([replacement]);
    await act(async () => {
      oldRoutes.resolve(routes);
      oldTunnels.resolve(tunnelStatus(mac));
    });
    expect(data.routesByMachineId.mac).toEqual(replacementRoutes);
    expect(data.tunnelsByMachineId.mac?.environmentId).toBe(replacement.environmentId);
    await expect(staleActions.stop(mac.id, "old-tunnel")).resolves.toBe(false);
    expect(remoteRequest.mock.calls.some(([, method]) => method === "tunnels.stop")).toBe(false);
  });
});
