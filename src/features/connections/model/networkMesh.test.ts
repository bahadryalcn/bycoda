// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalTunnel, TunnelOverview } from "../../../integrations/external-tunnels";
import { useNetworkMeshData } from "../ui/useNetworkMeshData";
import { PAIRED_DEVICES_REFRESH_MS } from "../ui/usePairedDevices";
import type { MachineRoutes } from "./machineRoutes";
import { buildNetworkMesh, type BuildNetworkMeshInput } from "./networkMesh";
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
const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60_000;
const phone = (id: string, lastSeenAt: number, name = "SM-S928B"): PairedDevice => ({
  id,
  name,
  kind: "phone",
  isCurrent: false,
  lastSeenAt,
});
const paired = (devices: PairedDevice[], canRevoke = true) =>
  ({ phase: "ready", list: { state: "ready", devices, truncated: false }, canRevoke }) as const;
const overview = (machine: RemoteMachine, tunnels: ExternalTunnel[]): TunnelOverview => ({
  environmentId: machine.environmentId,
  hostLocalUrl: machine.endpoint,
  providers: [],
  publicReachability: "unverified",
  phonesOverPublic: false,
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

const build = (input: Partial<BuildNetworkMeshInput>) =>
  buildNetworkMesh({
    machines: [],
    now: NOW,
    healthByMachineId: Object.fromEntries(
      (input.machines ?? []).map((machine) => [
        machine.id,
        { enabled: true, autoReconnect: true, connection: { status: "connected", lastSeen: NOW } },
      ]),
    ),
    ...input,
  });
const down = {
  enabled: true,
  autoReconnect: true,
  connection: { status: "unreachable", lastSeen: NOW - DAY },
} as const;

describe("buildNetworkMesh", () => {
  it("orders the local computer first and names it as its Host does", () => {
    const graph = build({
      machines: [mac, { ...bab, name: "This computer" }],
      localName: "BAB",
      routesByMachineId: { mac: routes },
    });
    expect(graph.computers.map((node) => node.name)).toEqual(["BAB", mac.name]);
    expect(graph.computers[1]?.status.label).toBe("Connected · Home network");
    expect(graph.edges).toEqual([
      expect.objectContaining({
        relation: "peer",
        fromId: "computer:bab",
        toId: "computer:mac",
        state: "active",
      }),
    ]);
  });

  it("draws a link in use only while the computer answers", () => {
    const stateWith = (health: BuildNetworkMeshInput["healthByMachineId"][string]) =>
      build({
        machines: [bab, mac],
        routesByMachineId: { mac: routes },
        healthByMachineId: { mac: health },
      }).edges[0]?.state;
    expect(stateWith({ ...down, connection: { status: "connected" } })).toBe("active");
    // The desktop still names an active route while the tunnel behind it is gone.
    expect(stateWith(down)).toBe("down");
    expect(
      stateWith({ ...down, connection: { status: "connecting", lastSeen: NOW - 1_000 } }),
    ).toBe("connecting");
    expect(stateWith({ ...down, connection: { status: "outdated-host" } })).toBe("active");
    expect(stateWith({ ...down, enabled: false, connection: { status: "connected" } })).toBe(
      "idle",
    );
  });

  it("claims nothing about away from saved addresses alone", () => {
    expect(build({ machines: [mac] }).computers[0]?.away).toBeUndefined();
    expect(
      build({ machines: [mac], routesByMachineId: { mac: routes } }).computers[0]?.away?.works,
    ).toBe(true);
  });

  it("recognizes reciprocal remote desktop links while keeping one edge per pair", () => {
    const graph = build({
      machines: [bab, mac, laptop],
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
    expect(
      graph.edges.find(
        ({ fromId, toId }) => fromId === "computer:laptop" && toId === "computer:mac",
      )?.state,
    ).toBe("idle");
  });

  it("deduplicates a phone across hosts and retains older credentials for each host", () => {
    const graph = build({
      machines: [mac, bab],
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
    expect(graph.phones).toHaveLength(1);
    expect(graph.phones[0]).toMatchObject({
      name: "SM-S928B",
      lastSeenAt: 120,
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

  it("shows a phone link in use only where the phone was just active", () => {
    const input = {
      machines: [bab, mac],
      pairedEntries: {
        "bab:bab-env": paired([phone("here", NOW - 60_000)]),
        "mac:mac-env": paired([phone("there", NOW - DAY)]),
      },
    };
    const phoneEdges = (graph: ReturnType<typeof build>) =>
      graph.edges.filter((edge) => edge.relation === "phone").map((edge) => edge.state);
    expect(build(input).phones[0]).toMatchObject({
      unused: false,
      status: { label: "Active now" },
      hostLinks: [{ status: { label: "Active now" } }, { status: { online: false } }],
    });
    expect(phoneEdges(build(input))).toEqual(["active", "idle"]);
    expect(phoneEdges(build({ ...input, healthByMachineId: { bab: down, mac: down } }))).toEqual([
      "idle",
      "idle",
    ]);
  });

  it("says whether a phone works away only for this computer while its Host answers", () => {
    const awayOf = (input: Partial<BuildNetworkMeshInput>) =>
      build({
        machines: [bab, mac],
        phoneAccess: { lan: { state: "ready" }, tailscale: { state: "ready" } },
        ...input,
      }).phones[0]?.away?.works;
    const onBab = { "bab:bab-env": paired([phone("a", NOW)]) };
    expect(awayOf({ pairedEntries: onBab })).toBe(true);
    // What the listeners of another computer do is not read, and a silent Host answers nothing.
    expect(awayOf({ pairedEntries: { "mac:mac-env": paired([phone("a", NOW)]) } })).toBeUndefined();
    expect(
      awayOf({ pairedEntries: onBab, healthByMachineId: { bab: down, mac: down } }),
    ).toBeUndefined();
    // Phones allowed over a live public address of this computer need no Tailscale.
    const publicly = overview(bab, [tunnel("host", 3800, "host", "ready")]);
    const homeOnly = { lan: { state: "ready" }, tailscale: { state: "unavailable" } } as const;
    for (const phonesOverPublic of [true, false])
      expect(
        awayOf({
          pairedEntries: onBab,
          phoneAccess: homeOnly,
          tunnelsByMachineId: { bab: { ...publicly, phonesOverPublic } },
        }),
      ).toBe(phonesOverPublic);
  });

  it("marks a phone as unused only when no computer saw it for 14 days", () => {
    const unused = (...seen: number[]) =>
      build({
        machines: [bab, mac],
        pairedEntries: {
          "bab:bab-env": paired([phone("a", NOW - seen[0]! * DAY)]),
          "mac:mac-env": paired([phone("b", NOW - seen[1]! * DAY)]),
        },
      }).phones[0]?.unused;
    expect(unused(20, 15)).toBe(true);
    expect(unused(20, 2)).toBe(false);
  });

  it("keeps active web apps and live or stopped host tunnels attached to their own computers", () => {
    const graph = build({
      machines: [bab, mac],
      tunnelsByMachineId: {
        bab: overview(bab, [
          tunnel("web", 3000, "dev-server", "ready"),
          tunnel("host", 3800, "host", "stopped"),
        ]),
        mac: overview(mac, [
          tunnel("web", 5173, "dev-server", "starting"),
          tunnel("host", 3800, "host", "ready"),
        ]),
      },
    });
    expect(
      graph.shares.map(({ machineId, title, live, unused }) => [machineId, title, live, unused]),
    ).toEqual([
      ["bab", "localhost:3000", true, false],
      ["bab", "Remote access", false, true],
      ["mac", "localhost:5173", false, false],
      ["mac", "Remote access", true, false],
    ]);
    expect(new Set(graph.shares.map((share) => share.id)).size).toBe(4);
    for (const share of graph.shares)
      expect(graph.edges.find(({ toId }) => toId === share.id)).toMatchObject({
        relation: "share",
        fromId: `computer:${share.machineId}`,
        state: share.live ? "public" : "idle",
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
      if (method === "mobile.access.status")
        return { state: "setup-required", mode: params.mode, machineName: "BAB" };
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
    expect(data.localName).toBe("BAB");
    expect(data.phoneAccess).toMatchObject({
      lan: { state: "setup-required" },
      tailscale: { state: "setup-required" },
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
