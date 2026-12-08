import type { ExternalTunnel, TunnelOverview } from "../../../integrations/external-tunnels";
import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import { t } from "../../../shared/i18n";
import { isLocalSyncMachine, LOCAL_SYNC_MACHINE_NAME } from "./localSync";
import { mergeRoutes, type MachineRoutes } from "./machineRoutes";
import { machineSummary, machineSummaryText, type MachineStatus } from "./machineSummary";
import {
  findStaleDuplicateDevices,
  type PairedDevice,
  type PairedDeviceList,
} from "./pairedDevices";
import type { RemoteMachine } from "./protocol";

export type MeshRouteState = "active" | "standby" | "public" | "offline" | "blocked";
export type MeshRouteKind = "lan" | "tailscale" | "ssh" | "tunnel" | "url";
export type MeshNodeKind = "computer" | "phone" | "share";
export type MeshRouteEntry = {
  id: string;
  kind: MeshRouteKind;
  label: string;
  address: string;
  detail?: string;
  state: MeshRouteState;
  stateLabel: string;
};
export type MeshComputerNode = {
  id: string;
  kind: "computer";
  machine: RemoteMachine;
  isLocal: boolean;
  name: string;
  subtitle: string;
  status: MachineStatus;
  enabled: boolean;
  routes: MeshRouteEntry[];
  routesData?: MachineRoutes;
  pairedCount: number;
  shareCount: number;
};
export type MeshPhoneHostLink = {
  machineId: string;
  machineName: string;
  isLocal: boolean;
  device: PairedDevice;
  duplicateDevices: PairedDevice[];
  canRevoke: boolean;
  routes: MeshRouteEntry[];
  activeState: MeshRouteState;
};
export type MeshPhoneNode = {
  id: string;
  kind: "phone";
  name: string;
  lastSeenAt?: number;
  hostLinks: MeshPhoneHostLink[];
  overallState: MeshRouteState;
};
export type MeshShareNode = {
  id: string;
  kind: "share";
  machineId: string;
  machineName: string;
  isLocal: boolean;
  tunnel: ExternalTunnel;
  targetKind: "dev-server" | "host";
  title: string;
  providerLabel: string;
  publicUrl?: string;
  state: MeshRouteState;
  stateLabel: string;
};
export type MeshNode = MeshComputerNode | MeshPhoneNode | MeshShareNode;
export type MeshEdge = {
  id: string;
  fromId: string;
  toId: string;
  relation: "peer" | "phone" | "share";
  routes: MeshRouteEntry[];
  primaryLabel: string;
  primaryState: MeshRouteState;
  secondaryLabel?: string;
};
export type NetworkMeshGraph = {
  computers: MeshComputerNode[];
  phones: MeshPhoneNode[];
  shares: MeshShareNode[];
  nodesById: Record<string, MeshNode>;
  edges: MeshEdge[];
  summary: {
    computerCount: number;
    phoneCount: number;
    activeShareCount: number;
    totalShareCount: number;
    duplicateCredentialCount: number;
  };
};

export type MeshLocalAccess = Partial<Record<"lan" | "tailscale", MobileAccessStatus>>;
type MeshPairedEntry =
  | { phase: "loading" | "error" }
  | { phase: "ready"; list: PairedDeviceList; canRevoke: boolean };

export type BuildNetworkMeshInput = {
  machines: readonly RemoteMachine[];
  routesByMachineId?: Readonly<Record<string, MachineRoutes>>;
  localAccess?: MeshLocalAccess;
  tunnelsByMachineId?: Readonly<Record<string, TunnelOverview>>;
  /** Keyed by saved id and environment id, as in the paired-device reader. */
  pairedEntries?: Readonly<Record<string, MeshPairedEntry>>;
  statusByMachineId?: Readonly<Record<string, MachineStatus>>;
  enabledByMachineId?: Readonly<Record<string, boolean>>;
};

const routeLabel = (kind: MeshRouteKind) =>
  ({
    lan: t("LAN"),
    tailscale: t("Tailscale"),
    ssh: t("SSH"),
    tunnel: t("Tunnel"),
    url: t("Host URL"),
  })[kind];
const stateLabel = (state: MeshRouteState) =>
  ({
    active: t("Active"),
    standby: t("Available"),
    public: t("Public"),
    offline: t("Offline"),
    blocked: t("Blocked"),
  })[state];
const providerLabel = (provider: ExternalTunnel["provider"]) =>
  ({
    cloudflare: t("Cloudflare"),
    ngrok: "ngrok",
    tailscale: t("Tailscale"),
  })[provider];

const routePriority: Record<MeshRouteState, number> = {
  active: 0,
  public: 1,
  standby: 2,
  blocked: 3,
  offline: 4,
};
const normalizeName = (name: string) =>
  name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const computerName = (name: string) => normalizeName(name).replace(/^bycoda on /, "");

function groupByName<T>(items: readonly T[], name: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = name(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function routeEntry(
  machineId: string,
  kind: MeshRouteKind,
  address: string,
  state: MeshRouteState,
): MeshRouteEntry {
  return {
    id: JSON.stringify([machineId, kind, address]),
    kind,
    label: routeLabel(kind),
    address,
    state,
    stateLabel: stateLabel(state),
  };
}

function localRoutes(machineId: string, access: MeshLocalAccess | undefined, enabled: boolean) {
  return (["lan", "tailscale"] as const).flatMap((kind) => {
    const listener = access?.[kind];
    if (!listener) return [];
    const addresses = listener.endpoint ? [listener.endpoint] : (listener.addresses ?? []);
    const state = !enabled ? "blocked" : listener.state === "ready" ? "active" : "offline";
    return (addresses.length ? addresses : [""]).map((address) =>
      routeEntry(machineId, kind, address, state),
    );
  });
}

function remoteRoutes(
  machine: RemoteMachine,
  routesData: MachineRoutes,
  status: MachineStatus,
  enabled: boolean,
) {
  const { routes, active } = routesData;
  const reachable = status === "connected" || status === "update";
  const activeIndex = routes.findIndex((route) => route.enabled && route.address === active);
  const currentIndex =
    activeIndex < 0 && !machine.ssh && reachable
      ? routes.findIndex((route) => route.enabled && route.source === "saved")
      : activeIndex;
  return routes.map((route, index) => {
    let state: MeshRouteState = "standby";
    if (!enabled || !route.enabled) state = "blocked";
    else if (index === currentIndex && reachable) state = "active";
    else if (status === "offline" || status === "reconnecting") state = "offline";
    // A LAN target listed before the active tailnet target was bypassed by failover.
    else if (
      route.kind === "lan" &&
      index < activeIndex &&
      routes[activeIndex]?.kind === "tailscale"
    )
      state = "offline";
    return routeEntry(machine.id, route.kind === "name" ? "ssh" : route.kind, route.address, state);
  });
}

function makeEdge(
  relation: MeshEdge["relation"],
  fromId: string,
  toId: string,
  routes: MeshRouteEntry[],
  fallbackLabel: string,
): MeshEdge {
  const [first, ...rest] = [...routes].sort(
    (a, b) => routePriority[a.state] - routePriority[b.state],
  );
  const secondaryLabel = [...new Set(rest.map((route) => route.label))]
    .filter((label) => label !== first?.label)
    .join(" · ");
  const endpoints = relation === "peer" ? [fromId, toId].sort() : [fromId, toId];
  return {
    id: JSON.stringify([relation, ...endpoints]),
    fromId,
    toId,
    relation,
    routes,
    primaryLabel: first?.label ?? fallbackLabel,
    primaryState: first?.state ?? "offline",
    ...(secondaryLabel ? { secondaryLabel } : {}),
  };
}

function phoneRoutes(computer: MeshComputerNode, overview: TunnelOverview | undefined) {
  const privateRoutes = computer.routes.filter(
    (route) => route.kind === "lan" || route.kind === "tailscale",
  );
  const publicRoutes = (overview?.tunnels ?? []).flatMap((tunnel) => {
    if (tunnel.target !== "host" || !tunnel.publicUrl) return [];
    const state =
      tunnel.state !== "ready"
        ? "offline"
        : overview?.phonesOverPublic === true
          ? "public"
          : "blocked";
    return [routeEntry(computer.machine.id, "tunnel", tunnel.publicUrl, state)];
  });
  return [...privateRoutes, ...publicRoutes];
}

function bestState(routes: readonly MeshRouteEntry[]): MeshRouteState {
  return routes.reduce<MeshRouteState>(
    (best, route) => (routePriority[route.state] < routePriority[best] ? route.state : best),
    "offline",
  );
}

export function buildNetworkMesh(input: BuildNetworkMeshInput): NetworkMeshGraph {
  const overviewFor = (machine: RemoteMachine) => {
    const overview = input.tunnelsByMachineId?.[machine.id];
    return overview?.environmentId === machine.environmentId ? overview : undefined;
  };
  const pairedFor = (machine: RemoteMachine) => {
    const entry = input.pairedEntries?.[`${machine.id}:${machine.environmentId}`];
    return entry?.phase === "ready" && entry.list.state === "ready"
      ? { devices: entry.list.devices, canRevoke: entry.canRevoke }
      : { devices: [], canRevoke: false };
  };

  const computers = [...input.machines]
    .sort((a, b) => Number(isLocalSyncMachine(b)) - Number(isLocalSyncMachine(a)))
    .map((machine): MeshComputerNode => {
      const isLocal = isLocalSyncMachine(machine);
      const routesData = isLocal
        ? undefined
        : mergeRoutes(machine, input.routesByMachineId?.[machine.id]);
      const reportedStatus = input.statusByMachineId?.[machine.id];
      const enabled =
        input.enabledByMachineId?.[machine.id] !== false && reportedStatus !== "disabled";
      const status = !enabled
        ? "disabled"
        : (reportedStatus ?? (isLocal || routesData?.active ? "connected" : "offline"));
      const knownLocalName =
        input.localAccess?.lan?.machineName || input.localAccess?.tailscale?.machineName;
      const name = isLocal
        ? knownLocalName ||
          (machine.name === LOCAL_SYNC_MACHINE_NAME ? t("This computer") : machine.name)
        : machine.name;
      return {
        id: `computer:${machine.id}`,
        kind: "computer",
        machine,
        isLocal,
        name,
        subtitle: isLocal ? t("This computer") : machineSummaryText(machineSummary({ status })),
        status,
        enabled,
        routes: routesData
          ? remoteRoutes(machine, routesData, status, enabled)
          : localRoutes(machine.id, input.localAccess, enabled),
        ...(routesData ? { routesData } : {}),
        pairedCount: pairedFor(machine).devices.filter((device) => !device.isLocalDesktop).length,
        shareCount: overviewFor(machine)?.tunnels.length ?? 0,
      };
    });

  const local = computers.find((computer) => computer.isLocal);
  const remotes = computers.filter((computer) => !computer.isLocal);
  const peerEdges = new Map<string, MeshEdge>();
  const addPeer = (from: MeshComputerNode, to: MeshComputerNode) => {
    const next = makeEdge("peer", from.id, to.id, to.routes, t("Host URL"));
    const previous = peerEdges.get(next.id);
    if (previous) {
      const routes = [
        ...new Map([...previous.routes, ...next.routes].map((route) => [route.id, route])).values(),
      ];
      peerEdges.set(
        next.id,
        makeEdge("peer", previous.fromId, previous.toId, routes, t("Host URL")),
      );
    } else peerEdges.set(next.id, next);
  };
  if (local) for (const remote of remotes) addPeer(local, remote);

  const remotesByName = groupByName(remotes, (computer) => computerName(computer.name));
  for (const owner of remotes) {
    for (const device of pairedFor(owner.machine).devices) {
      if (device.kind !== "desktop" || device.isCurrent || device.isLocalDesktop) continue;
      const candidates = remotesByName.get(computerName(device.name));
      const peer = candidates?.length === 1 ? candidates[0] : undefined;
      if (peer && peer.id !== owner.id) addPeer(peer, owner);
    }
  }

  const edges = [...peerEdges.values()];
  const phonesByName = new Map<string, MeshPhoneNode>();
  const shares: MeshShareNode[] = [];
  let duplicateCredentialCount = 0;
  for (const computer of computers) {
    const { machine } = computer;
    const overview = overviewFor(machine);
    const paired = pairedFor(machine);
    const phoneDevices = paired.devices.filter((device) => device.kind === "phone");
    const routes = phoneRoutes(computer, overview);
    for (const [key, devices] of groupByName(phoneDevices, (device) =>
      normalizeName(device.name),
    )) {
      const [device] = devices.sort(
        (a, b) =>
          Number(b.isCurrent) - Number(a.isCurrent) ||
          (b.lastSeenAt ?? b.pairedAt ?? 0) - (a.lastSeenAt ?? a.pairedAt ?? 0) ||
          (b.pairedAt ?? 0) - (a.pairedAt ?? 0),
      );
      if (!device) continue;
      const duplicateDevices = findStaleDuplicateDevices(devices);
      let phone = phonesByName.get(key);
      if (!phone) {
        phone = {
          id: `phone:${key}`,
          kind: "phone",
          name: device.name.trim(),
          hostLinks: [],
          overallState: "offline",
        };
        phonesByName.set(key, phone);
      }
      for (const credential of devices) {
        if (
          credential.lastSeenAt !== undefined &&
          credential.lastSeenAt > (phone.lastSeenAt ?? -1)
        ) {
          phone.lastSeenAt = credential.lastSeenAt;
          phone.name = credential.name.trim();
        }
      }
      const activeState = bestState(routes);
      phone.hostLinks.push({
        machineId: machine.id,
        machineName: computer.name,
        isLocal: computer.isLocal,
        device,
        duplicateDevices,
        canRevoke: paired.canRevoke,
        routes,
        activeState,
      });
      if (routePriority[activeState] < routePriority[phone.overallState])
        phone.overallState = activeState;
      duplicateCredentialCount += duplicateDevices.length;
      edges.push(makeEdge("phone", phone.id, computer.id, routes, t("Host URL")));
    }

    for (const tunnel of overview?.tunnels ?? []) {
      const state = tunnel.state === "ready" && tunnel.publicUrl ? "public" : "offline";
      const provider = providerLabel(tunnel.provider);
      const share: MeshShareNode = {
        id: `share:${JSON.stringify([machine.id, tunnel.id])}`,
        kind: "share",
        machineId: machine.id,
        machineName: computer.name,
        isLocal: computer.isLocal,
        tunnel,
        targetKind: tunnel.target,
        title: tunnel.target === "dev-server" ? t("Web app") : t("Remote access"),
        providerLabel: provider,
        ...(tunnel.publicUrl ? { publicUrl: tunnel.publicUrl } : {}),
        state,
        stateLabel: stateLabel(state),
      };
      shares.push(share);
      const route = routeEntry(machine.id, "tunnel", tunnel.publicUrl ?? tunnel.localUrl, state);
      edges.push(
        makeEdge(
          "share",
          computer.id,
          share.id,
          [{ ...route, label: provider, detail: tunnel.localUrl }],
          share.title,
        ),
      );
    }
  }

  const phones = [...phonesByName.values()];
  return {
    computers,
    phones,
    shares,
    edges,
    nodesById: Object.fromEntries(
      [...computers, ...phones, ...shares].map((node) => [node.id, node]),
    ),
    summary: {
      computerCount: computers.length,
      phoneCount: phones.length,
      activeShareCount: shares.filter((share) => share.state === "public").length,
      totalShareCount: shares.length,
      duplicateCredentialCount,
    },
  };
}

export function focusedMeshSubgraph(
  graph: NetworkMeshGraph,
  nodeId: string,
): { nodeIds: Set<string>; edgeIds: Set<string> } {
  const nodeIds = new Set<string>();
  const edgeIds = new Set<string>();
  if (!Object.prototype.hasOwnProperty.call(graph.nodesById, nodeId)) return { nodeIds, edgeIds };
  nodeIds.add(nodeId);
  for (const edge of graph.edges) {
    if (edge.fromId !== nodeId && edge.toId !== nodeId) continue;
    nodeIds.add(edge.fromId);
    nodeIds.add(edge.toId);
    edgeIds.add(edge.id);
  }
  return { nodeIds, edgeIds };
}
