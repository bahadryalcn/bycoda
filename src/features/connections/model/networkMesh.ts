import type { ExternalTunnel, TunnelOverview } from "../../../integrations/external-tunnels";
import { t } from "../../../shared/i18n";
import {
  awayReadiness,
  computerStatus,
  phoneAwayReadiness,
  phoneStatus,
  phoneUnused,
  type AwayReadiness,
  type ComputerHealth,
  type DeviceStatus,
  type PhoneAwayReadiness,
} from "./deviceStatus";
import { isLocalSyncMachine, LOCAL_SYNC_MACHINE_NAME } from "./localSync";
import { mergeRoutes, type MachineRoutes } from "./machineRoutes";
import {
  findStaleDuplicateDevices,
  type PairedDevice,
  type PairedDeviceList,
} from "./pairedDevices";
import type { PhoneAccess } from "./phonePairingTypes";
import type { RemoteMachine } from "./protocol";

/** What a line on the map means: traffic flows, is being set up, is not used now, leaves the
 * private network, or does not get through. */
export type MeshLinkState = "active" | "connecting" | "idle" | "public" | "down";
export type MeshComputerNode = {
  id: string;
  kind: "computer";
  machine: RemoteMachine;
  isLocal: boolean;
  name: string;
  enabled: boolean;
  status: DeviceStatus;
  /** Whether it can be reached from elsewhere; absent until its addresses are known. */
  away?: AwayReadiness;
  routes?: MachineRoutes;
};
export type MeshPhoneHostLink = {
  machineId: string;
  machineName: string;
  isLocal: boolean;
  device: PairedDevice;
  status: DeviceStatus;
  duplicateDevices: PairedDevice[];
  canRevoke: boolean;
};
export type MeshPhoneNode = {
  id: string;
  kind: "phone";
  name: string;
  lastSeenAt?: number;
  status: DeviceStatus;
  /** Not seen for weeks; listed only on request. */
  unused: boolean;
  /** Whether it reaches this computer from elsewhere; absent while unknown or not paired here. */
  away?: PhoneAwayReadiness;
  hostLinks: MeshPhoneHostLink[];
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
  publicUrl?: string;
  /** Anyone with the link can open it now. */
  live: boolean;
  /** It ended, so it is listed only on request. */
  unused: boolean;
};
export type MeshNode = MeshComputerNode | MeshPhoneNode | MeshShareNode;
export type MeshEdge = {
  id: string;
  fromId: string;
  toId: string;
  relation: "peer" | "phone" | "share";
  state: MeshLinkState;
};
export type NetworkMeshGraph = {
  computers: MeshComputerNode[];
  phones: MeshPhoneNode[];
  shares: MeshShareNode[];
  edges: MeshEdge[];
};

type MeshPairedEntry =
  | { phase: "loading" | "error" }
  | { phase: "ready"; list: PairedDeviceList; canRevoke: boolean };

export type BuildNetworkMeshInput = {
  machines: readonly RemoteMachine[];
  now: number;
  healthByMachineId: Readonly<Record<string, ComputerHealth>>;
  routesByMachineId?: Readonly<Record<string, MachineRoutes>>;
  /** This computer's own name, once its Host told it. */
  localName?: string;
  /** What this computer's phone listeners report. */
  phoneAccess?: PhoneAccess;
  tunnelsByMachineId?: Readonly<Record<string, TunnelOverview>>;
  /** Keyed by saved id and environment id, as in the paired-device reader. */
  pairedEntries?: Readonly<Record<string, MeshPairedEntry>>;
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

function computerLink(status: DeviceStatus): MeshLinkState {
  if (status.online) return "active";
  if (status.state === "connecting") return "connecting";
  return status.state === "off" ? "idle" : "down";
}

function makeEdge(
  relation: MeshEdge["relation"],
  fromId: string,
  toId: string,
  state: MeshLinkState,
): MeshEdge {
  const endpoints = relation === "peer" ? [fromId, toId].sort() : [fromId, toId];
  return { id: JSON.stringify([relation, ...endpoints]), fromId, toId, relation, state };
}

const stopped = (tunnel: ExternalTunnel) =>
  tunnel.state === "stopped" || tunnel.state === "interrupted" || tunnel.state === "error";
/** Anyone with its address can open it now. */
const isLive = (tunnel: ExternalTunnel) => tunnel.state === "ready" && Boolean(tunnel.publicUrl);

export function buildNetworkMesh(input: BuildNetworkMeshInput): NetworkMeshGraph {
  const { now } = input;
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
      const health = input.healthByMachineId[machine.id] ?? {
        enabled: true,
        connection: { status: "connecting" },
        autoReconnect: true,
      };
      const native = input.routesByMachineId?.[machine.id];
      const routes = isLocal ? undefined : mergeRoutes(machine, native);
      const name = isLocal
        ? input.localName ||
          (machine.name === LOCAL_SYNC_MACHINE_NAME ? t("This computer") : machine.name)
        : machine.name;
      return {
        id: `computer:${machine.id}`,
        kind: "computer",
        machine,
        isLocal,
        name,
        enabled: health.enabled,
        status: computerStatus(
          { name, isLocal, hasSsh: Boolean(machine.ssh), routes },
          health,
          now,
        ),
        // Saved addresses alone do not show every way in, so nothing is claimed from them.
        ...(native ? { away: awayReadiness(name, routes) } : {}),
        ...(routes ? { routes } : {}),
      };
    });

  const local = computers.find((computer) => computer.isLocal);
  const remotes = computers.filter((computer) => !computer.isLocal);
  const edges: MeshEdge[] = local
    ? remotes.map((remote) => makeEdge("peer", local.id, remote.id, computerLink(remote.status)))
    : [];

  // Two other computers that are paired with each other. What flows there is not known here.
  const peerIds = new Set<string>();
  const remotesByName = groupByName(remotes, (computer) => computerName(computer.name));
  for (const owner of remotes) {
    for (const device of pairedFor(owner.machine).devices) {
      if (device.kind !== "desktop" || device.isCurrent || device.isLocalDesktop) continue;
      const candidates = remotesByName.get(computerName(device.name));
      const peer = candidates?.length === 1 ? candidates[0] : undefined;
      if (!peer || peer.id === owner.id) continue;
      const edge = makeEdge("peer", peer.id, owner.id, "idle");
      if (!peerIds.has(edge.id)) edges.push(edge);
      peerIds.add(edge.id);
    }
  }

  const phonesByName = new Map<string, MeshPhoneNode>();
  const shares: MeshShareNode[] = [];
  for (const computer of computers) {
    const { machine } = computer;
    const paired = pairedFor(machine);
    const overview = overviewFor(machine);
    const away =
      computer.isLocal && computer.status.online
        ? phoneAwayReadiness(
            input.phoneAccess,
            overview?.phonesOverPublic === true &&
              overview.tunnels.some((tunnel) => tunnel.target === "host" && isLive(tunnel)),
          )
        : undefined;
    const phoneDevices = paired.devices.filter((device) => device.kind === "phone");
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
      let phone = phonesByName.get(key);
      if (!phone) {
        phone = {
          id: `phone:${key}`,
          kind: "phone",
          name: device.name.trim(),
          status: phoneStatus(undefined, now),
          unused: true,
          hostLinks: [],
        };
        phonesByName.set(key, phone);
      }
      if (device.lastSeenAt !== undefined && device.lastSeenAt > (phone.lastSeenAt ?? -1)) {
        phone.lastSeenAt = device.lastSeenAt;
        phone.name = device.name.trim();
        phone.status = phoneStatus(device.lastSeenAt, now);
      }
      if (!phoneUnused(device.lastSeenAt ?? device.pairedAt, now)) phone.unused = false;
      if (away) phone.away = away;
      const status = phoneStatus(device.lastSeenAt, now);
      phone.hostLinks.push({
        machineId: machine.id,
        machineName: computer.name,
        isLocal: computer.isLocal,
        device,
        status,
        duplicateDevices: findStaleDuplicateDevices(devices),
        canRevoke: paired.canRevoke,
      });
      edges.push(
        makeEdge(
          "phone",
          phone.id,
          computer.id,
          computer.status.online && status.online ? "active" : "idle",
        ),
      );
    }

    for (const tunnel of overview?.tunnels ?? []) {
      const live = isLive(tunnel);
      const share: MeshShareNode = {
        id: `share:${JSON.stringify([machine.id, tunnel.id])}`,
        kind: "share",
        machineId: machine.id,
        machineName: computer.name,
        isLocal: computer.isLocal,
        tunnel,
        targetKind: tunnel.target,
        title:
          tunnel.target === "dev-server"
            ? tunnel.localUrl.replace(/^https?:\/\//i, "").replace(/\/$/, "")
            : t("Remote access"),
        ...(tunnel.publicUrl ? { publicUrl: tunnel.publicUrl } : {}),
        live,
        unused: stopped(tunnel),
      };
      shares.push(share);
      edges.push(makeEdge("share", computer.id, share.id, live ? "public" : "idle"));
    }
  }

  return { computers, phones: [...phonesByName.values()], shares, edges };
}
