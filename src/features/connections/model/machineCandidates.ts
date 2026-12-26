import type { Computer } from "@bycoda/account-contracts";
import type { AccountPairPlan } from "./accountDesktopPairing";
import type { NearbyPairPlan } from "./nearbyPairing";
import type { RemoteMachine } from "./protocol";

export type CandidateSource =
  | "account"
  | "lan"
  | "tailscale"
  | "ssh-config"
  | "known-hosts"
  | "servers";
export type CandidateRouteKind = "lan" | "tailscale" | "tunnel" | "name";
export type CandidateRoute = { address: string; kind: CandidateRouteKind };
export type DirectRoute = { url: string; kind: string; caPin?: string };

/** One machine the desktop could add. The Rust `discover_machine_candidates` command returns the same shape. */
export type MachineCandidate = {
  key: string;
  name: string;
  os?: "macos" | "windows" | "linux";
  online?: boolean;
  /** Whether an SSH server answered; absent while it was not checked. */
  sshReachable?: boolean;
  sources: CandidateSource[];
  routes: CandidateRoute[];
  directRoutes?: DirectRoute[];
  environmentId?: string;
  sshUser?: string;
  alreadyAdded: boolean;
  group?: "shared" | "mobile";
  /** An account computer: its account device id, and whether the account heard from it lately. */
  accountPair?: { deviceId: string; online: boolean };
};

/** A merged candidate. `sshRoutes` are the routes a native source vouches for; account routes are Host routes, not SSH. */
export type DiscoveredMachine = MachineCandidate & {
  sshRoutes: CandidateRoute[];
};

/** The account directory is re-published every 10 minutes; a computer is online while it is fresher than this. */
export const ACCOUNT_ONLINE_WINDOW_MS = 15 * 60_000;

const SOURCE_RANK: Record<CandidateSource, number> = {
  account: 0,
  lan: 1,
  tailscale: 1,
  "ssh-config": 2,
  "known-hosts": 2,
  servers: 2,
};

function directRouteRank(kind: string): number {
  if (kind === "lan") return 0;
  if (kind === "tailscale") return 1;
  return 2;
}

/** `user@host:port` or a URL down to its lower-case host. */
export function hostOf(address: string): string {
  const text = address.trim();
  try {
    if (text.includes("://")) return new URL(text).hostname.toLowerCase();
  } catch {
    // -- not a URL after all; fall through to the plain-host rules.
  }
  const withoutUser = text.slice(text.lastIndexOf("@") + 1);
  const bracket = /^\[([^\]]+)\]/.exec(withoutUser);
  if (bracket?.[1]) return bracket[1].toLowerCase();
  const parts = withoutUser.split(":");
  return (parts.length === 2 ? parts[0]! : withoutUser).replace(/\.$/, "").toLowerCase();
}

function routeKindOfHost(host: string): CandidateRouteKind {
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) || host.endsWith(".ts.net"))
    return "tailscale";
  if (
    host === "localhost" ||
    /^(10|127)\./.test(host) ||
    host.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.startsWith("169.254.") ||
    host.endsWith(".local") ||
    host.startsWith("fe80:")
  )
    return "lan";
  return host.includes(".") ? "tunnel" : "name";
}

function osOf(platform: Computer["platform"]): MachineCandidate["os"] {
  return platform === "windows" || platform === "macos" || platform === "linux"
    ? platform
    : undefined;
}

/** An account computer as a candidate; its routes keep only the host, since the Host port is not SSH. */
export function candidateFromComputer(
  computer: Computer,
  now: number = Date.now(),
): MachineCandidate {
  const seen = Date.parse(computer.lastSeenAt);
  const online = Number.isFinite(seen) ? now - seen <= ACCOUNT_ONLINE_WINDOW_MS : undefined;
  const routes: CandidateRoute[] = [];
  for (const route of computer.routes) {
    const address = hostOf(route.endpoint);
    if (address && !routes.some((entry) => entry.address === address))
      routes.push({ address, kind: routeKindOfHost(address) });
  }
  return {
    key: `account:${computer.environmentId}`,
    name: computer.name,
    os: osOf(computer.platform),
    online,
    sources: ["account"],
    routes,
    environmentId: computer.environmentId,
    alreadyAdded: false,
    accountPair: { deviceId: computer.deviceId, online: online !== false },
    ...(computer.platform === "ios" || computer.platform === "android"
      ? { group: "mobile" as const }
      : {}),
  };
}

/**
 * Identity tokens in priority order: environment id, tailscale address, home-network address,
 * ssh host. A home-network address can repeat on another network; a row joined by one keeps the
 * account computer's environment id, and SSH setup refuses a Host that answers with another.
 */
function identityTokens(candidate: MachineCandidate): string[] {
  const tokens: string[] = [];
  const push = (token: string) => {
    if (!tokens.includes(token)) tokens.push(token);
  };
  if (candidate.environmentId) push(`env:${candidate.environmentId}`);
  for (const route of candidate.routes)
    if (route.kind === "tailscale") push(`ts:${hostOf(route.address)}`);
  for (const route of candidate.directRoutes ?? [])
    if (route.kind === "tailscale") push(`ts:${hostOf(route.url)}`);
  for (const route of candidate.routes)
    if (route.kind === "lan") push(`lan:${hostOf(route.address)}`);
  for (const route of candidate.directRoutes ?? [])
    if (route.kind === "lan") push(`lan:${hostOf(route.url)}`);
  for (const route of candidate.routes)
    if (route.kind === "name") push(`ssh:${hostOf(route.address)}`);
  return tokens;
}

function mergeOnline(a: boolean | undefined, b: boolean | undefined): boolean | undefined {
  if (a || b) return true;
  return a === false || b === false ? false : undefined;
}

function mergeInto(target: DiscoveredMachine, next: MachineCandidate): void {
  const sshSource = next.sources.some((source) => source !== "account" && source !== "lan");
  target.os ??= next.os;
  target.online = mergeOnline(target.online, next.online);
  target.sshReachable = mergeOnline(target.sshReachable, next.sshReachable);
  target.environmentId ??= next.environmentId;
  target.sshUser ??= next.sshUser;
  target.accountPair ??= next.accountPair;
  target.alreadyAdded ||= next.alreadyAdded;
  for (const source of next.sources)
    if (!target.sources.includes(source)) target.sources.push(source);
  for (const route of next.routes) {
    if (!target.routes.some((entry) => entry.address === route.address)) target.routes.push(route);
    const ssh = sshSource && route.kind !== "tunnel";
    if (ssh && !target.sshRoutes.some((entry) => entry.address === route.address))
      target.sshRoutes.push(route);
  }
  if (next.directRoutes?.length) {
    target.directRoutes ??= [];
    for (const route of next.directRoutes) {
      const existingIndex = target.directRoutes.findIndex((entry) => entry.url === route.url);
      if (existingIndex === -1) {
        target.directRoutes.push({ ...route });
      } else if (!target.directRoutes[existingIndex]!.caPin && route.caPin) {
        target.directRoutes[existingIndex] = { ...route };
      }
    }
    target.directRoutes.sort((a, b) => directRouteRank(a.kind) - directRouteRank(b.kind));
  }
  // A machine that is also an account computer is not "shared" noise.
  if (target.sources.includes("account") && target.group === "shared") delete target.group;
}

function isSaved(candidate: MachineCandidate, saved: RemoteMachine[]): boolean {
  if (candidate.alreadyAdded) return true;
  const hosts = new Set([
    ...candidate.routes.map((route) => hostOf(route.address)),
    ...(candidate.directRoutes ?? []).map((route) => hostOf(route.url)),
  ]);
  return saved.some((machine) => {
    if (candidate.environmentId && machine.environmentId === candidate.environmentId) return true;
    return [machine.ssh?.target, machine.ssh?.alternate, machine.endpoint]
      .filter((value): value is string => Boolean(value))
      .some((value) => hosts.has(hostOf(value)));
  });
}

function bestSourceRank(candidate: MachineCandidate): number {
  return Math.min(...candidate.sources.map((source) => SOURCE_RANK[source]), 9);
}

/**
 * One sorted list from the account's computers and the native candidates. The same machine
 * seen by several sources is one row (matched by environment id, then tailscale address, then
 * ssh host). Order: online first, then account, tailscale and config-only, then name.
 */
export function mergeMachineCandidates({
  account,
  native,
  saved,
}: {
  account: MachineCandidate[];
  native: MachineCandidate[];
  saved: RemoteMachine[];
}): DiscoveredMachine[] {
  const groups: DiscoveredMachine[] = [];
  const index = new Map<string, DiscoveredMachine>();
  for (const candidate of [...account, ...native]) {
    const match = identityTokens(candidate)
      .map((token) => index.get(token))
      .find(
        (group) =>
          group &&
          !(
            group.environmentId &&
            candidate.environmentId &&
            group.environmentId !== candidate.environmentId
          ),
      );
    let group = match;
    if (!group) {
      group = {
        key: candidate.key,
        name: candidate.name,
        sources: [],
        routes: [],
        sshRoutes: [],
        alreadyAdded: false,
        ...(candidate.group ? { group: candidate.group } : {}),
      };
      groups.push(group);
    }
    mergeInto(group, candidate);
    for (const token of identityTokens(group)) if (!index.has(token)) index.set(token, group);
  }
  for (const group of groups) group.alreadyAdded = isSaved(group, saved);
  return groups.sort(
    (a, b) =>
      Number(b.online === true) - Number(a.online === true) ||
      Number(a.group === "shared") - Number(b.group === "shared") ||
      bestSourceRank(a) - bestSourceRank(b) ||
      a.name.localeCompare(b.name),
  );
}

export type SshAddPlan = {
  target: string;
  alternate: string | null;
  name: string;
  /** SSH port when it is not the one SSH config chooses (pairing a saved machine again). */
  port?: number | null;
  /** The account computer this row is; SSH setup refuses a Host with another identity. */
  environmentId?: string;
};

/** A route address without its SSH port, and that port: `host`, `host:2222` or `[v6]:2222`. */
function splitSshPort(address: string): { host: string; port: number | null } {
  const match = /^\[([^\]]+)\]:(\d+)$/.exec(address) ?? /^([^:]+):(\d+)$/.exec(address);
  return match ? { host: match[1]!, port: Number(match[2]) } : { host: address, port: null };
}

/**
 * The SSH add this candidate allows, or null when it has no SSH route (account only). A machine
 * has one SSH port, so the second address is one that answers on the first one's port.
 */
export function sshAddPlan(candidate: DiscoveredMachine): SshAddPlan | null {
  const order: CandidateRouteKind[] = ["name", "tailscale", "lan"];
  const routes = order
    .flatMap((kind) => candidate.sshRoutes.filter((route) => route.kind === kind))
    .map((route) => splitSshPort(route.address));
  const first = routes[0];
  if (!first) return null;
  const withUser = (address: string) =>
    candidate.sshUser && !address.includes("@") ? `${candidate.sshUser}@${address}` : address;
  const second = routes.find((route) => route.host !== first.host && route.port === first.port);
  return {
    target: withUser(first.host),
    alternate: second ? withUser(second.host) : null,
    name: candidate.name,
    ...(first.port ? { port: first.port } : {}),
    ...(candidate.environmentId ? { environmentId: candidate.environmentId } : {}),
  };
}

/** `user@host` or `user@host:port` as typed, split into what SSH setup takes. */
export function parseSshEntry(text: string): Pick<SshAddPlan, "target" | "port"> {
  const entry = text.trim();
  const at = entry.lastIndexOf("@") + 1;
  const { host, port } = splitSshPort(entry.slice(at));
  return { target: entry.slice(0, at) + host, ...(port ? { port } : {}) };
}

/** The address of a plan as the owner would type it. */
export function sshEntryText({ target, port }: Pick<SshAddPlan, "target" | "port">): string {
  if (!port) return target;
  const at = target.lastIndexOf("@") + 1;
  const host = target.slice(at);
  return `${target.slice(0, at)}${host.includes(":") ? `[${host}]` : host}:${port}`;
}

/** Whether a found row is a computer someone would add. Old `known_hosts` lines and plain servers are
 * only found by typing their name, and a phone is added on its own tab. */
export function isComputerToAdd(candidate: MachineCandidate): boolean {
  return (
    candidate.group !== "mobile" &&
    candidate.sources.some((source) => source !== "known-hosts" && source !== "servers")
  );
}

/** How Add connects to a found computer. The app decides; the owner only presses Add. */
export type AddWay =
  | { way: "account"; plan: AccountPairPlan }
  /** It answers bycoda on this network or tailnet: it is asked directly, without an account. */
  | { way: "nearby"; plan: NearbyPairPlan }
  /** `needsUser`: nothing here knows the user name on that computer, so it is asked first. */
  | { way: "ssh"; plan: SshAddPlan; needsUser: boolean }
  /** The owner copies a link on that computer. */
  | { way: "link" };

/**
 * The account first, since it needs no address or password; then SSH that is already set up here;
 * then asking the computer itself; then SSH with a user name; then a copied link. Seeing a computer
 * on Tailscale says nothing about SSH, so one without an SSH entry here or an SSH server that
 * answered goes straight to the link instead of a password prompt that may never come.
 */
export function addWay(candidate: DiscoveredMachine): AddWay {
  const { accountPair, environmentId, name } = candidate;
  const ssh = sshAddPlan(candidate);
  const knownToSsh = candidate.sources.some(
    (source) => source === "ssh-config" || source === "known-hosts" || source === "servers",
  );
  const trySsh = knownToSsh || (candidate.sshReachable ?? !candidate.directRoutes?.length);
  const sshWay = trySsh ? ssh : null;
  const needsUser =
    !!sshWay && !sshWay.target.includes("@") && !candidate.sources.includes("ssh-config");
  const routes = candidate.directRoutes?.map((route) => route.url) ?? [];
  const nearby = routes.length > 0 && (!sshWay || needsUser);
  if (accountPair && environmentId && (accountPair.online || (!sshWay && !nearby)))
    return { way: "account", plan: { deviceId: accountPair.deviceId, environmentId, name } };
  if (nearby)
    return { way: "nearby", plan: { name, routes, ...(environmentId ? { environmentId } : {}) } };
  if (sshWay) return { way: "ssh", plan: sshWay, needsUser };
  return { way: "link" };
}

/** Off or away, and nothing here is set up to reach it later: adding it now cannot work. */
export function cannotAddNow(candidate: DiscoveredMachine): boolean {
  if (candidate.online !== false) return false;
  const next = addWay(candidate);
  return next.way === "link" || (next.way === "ssh" && next.needsUser);
}
