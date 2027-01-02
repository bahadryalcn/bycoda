import { routeKindOfAddress } from "./machineSummary";
import type { RemoteMachine } from "./protocol";

export type RoutePreference = "saved" | "lan" | "tailscale";
export type MachineRoute = {
  address: string;
  /** Where the address leads, from the resolved one when the desktop could look it up. */
  kind: "tailscale" | "lan" | "name" | "tunnel" | "url";
  /** `account`: learned from the signed-in account (a Quick Tunnel). `direct`: the computer's own
   * verified listener, used without SSH. */
  source: "saved" | "other" | "reported" | "account" | "direct";
  enabled: boolean;
  /** What a name such as an SSH alias points at, when that differs from `address`. */
  resolved?: string;
  /** `lan` only: whether this computer is on that network now. Absent on an older desktop. */
  onThisNetwork?: boolean;
};
export type MachineRoutes = {
  routes: MachineRoute[];
  prefer: RoutePreference;
  active?: string | null;
  /** Whether Tailscale is on, on this computer. Absent on an older desktop. */
  tailscaleHere?: boolean;
};

const hostOf = (address: string) =>
  address
    .replace(/^[a-z]+:\/\//i, "")
    .replace(/^[^@/]*@/, "")
    .replace(/[:/].*$/, "");

/** What a machine can be reached at from its own record, before the desktop's
 * route store answers; an endpoint machine's saved address is not in that store. */
export function savedRoutes(machine: RemoteMachine): MachineRoute[] {
  const first = machine.ssh?.target ?? machine.endpoint;
  const kind = routeKindOfAddress(first);
  const routes: MachineRoute[] = [
    {
      address: hostOf(first),
      kind: kind === "ssh" ? (machine.ssh ? "name" : "url") : kind,
      source: "saved",
      enabled: true,
    },
  ];
  if (machine.ssh?.alternate)
    routes.push({
      address: hostOf(machine.ssh.alternate),
      kind: routeKindOfAddress(machine.ssh.alternate) === "tailscale" ? "tailscale" : "lan",
      source: "other",
      enabled: true,
    });
  return routes;
}

export type ShownRoute = MachineRoute & { inUse: boolean };

/** One entry per address. The computer's own listener answers on an address that is listed already,
 * so it only marks that one as in use. */
export function shownRoutes({ routes, active }: MachineRoutes): ShownRoute[] {
  const hosts = (route: MachineRoute) => [hostOf(route.address), hostOf(route.resolved ?? "")];
  const inUse = routes.find((route) => route.enabled && route.address === active);
  const listed = routes.filter(
    (route) =>
      route.source !== "direct" ||
      !routes.some(
        (other) =>
          other.enabled &&
          other.source !== "direct" &&
          hosts(other).includes(hostOf(route.address)),
      ),
  );
  return listed.map((route) => ({
    ...route,
    inUse:
      route.enabled &&
      inUse !== undefined &&
      (route === inUse ||
        (!listed.includes(inUse) && hosts(route).includes(hostOf(inUse.address)))),
  }));
}

/** The desktop's answer for the machine, with its saved endpoint first when the
 * machine has no SSH route list of its own. */
export function mergeRoutes(machine: RemoteMachine, native?: MachineRoutes): MachineRoutes {
  if (!native) return { routes: savedRoutes(machine), prefer: "saved" };
  if (machine.ssh) return native;
  const saved = savedRoutes(machine).slice(0, 1);
  // A learned tunnel can be the saved endpoint itself; it is one route.
  return {
    ...native,
    routes: [...saved, ...native.routes.filter((route) => route.address !== saved[0]?.address)],
  };
}
