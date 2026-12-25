import { formatDate, t } from "../../../shared/i18n";
import { formatRelativeTime } from "../../../shared/i18n/format";
import type { MachineRoute, MachineRoutes } from "./machineRoutes";
import type { MachineProbeResult } from "./machineSummary";
import { canTurnOn } from "./phoneAccess";
import type { PhoneAccess } from "./phonePairingTypes";
import {
  isPairingRefused,
  RECONNECT_GRACE_MS,
  type RemoteConnectionState,
} from "./remoteConnection";

/** The one status of a device, shared by the map, the list and the inspector. */
export type DeviceState =
  | "connected"
  | "connecting"
  | "not-answering"
  /** Only the owner can fix it: pair, sign in, update. */
  | "needs-you"
  /** A phone that is paired and not in use right now. */
  | "idle"
  | "off";

export type DeviceAction =
  | "try-now"
  | "start-host"
  | "sign-in"
  | "review"
  | "pair-again"
  | "update";

export type DeviceStatus = {
  state: DeviceState;
  /** It answered last time it was asked, so its connection is in use. */
  online: boolean;
  /** Short words for a card or a row: "Connected · Tailscale". */
  label: string;
  /** The same fact as one sentence. */
  sentence: string;
  /** Why it is so and what happens next, when the sentence cannot say it. */
  hint?: string;
  action?: DeviceAction;
  /** The technical reason, kept behind Details. */
  detail?: string;
  /** Wall-clock time at which the words change without a new answer. */
  changesAt?: number;
};

/** What is known about one computer's connection, before it is put into words. */
export type ComputerHealth = {
  enabled: boolean;
  connection: RemoteConnectionState;
  autoReconnect: boolean;
  probed?: MachineProbeResult;
  /** The build it runs, known only when it differs from this desktop's. */
  version?: string;
};

/** Hosts store a phone's activity once a minute and this page reads it every 30 s. */
const PHONE_ACTIVE_MS = 3 * 60_000;
/** A phone unseen for this long is listed with the devices that are not in use. */
const PHONE_UNUSED_MS = 14 * 24 * 60 * 60_000;

const enabledRoutes = (routes: MachineRoutes | undefined) =>
  routes?.routes.filter((route) => route.enabled) ?? [];

/** The way in that carries the connection; a Host URL machine has one saved address. */
export function routeInUse(routes: MachineRoutes | undefined): MachineRoute | undefined {
  const on = enabledRoutes(routes);
  return (
    on.find((route) => route.address === routes?.active) ??
    (on.length === 1 && on[0]?.kind === "url" ? on[0] : undefined)
  );
}

/** "21:25" today, with the date on any other day. */
function clock(at: number, now: number) {
  const time = { hour: "2-digit", minute: "2-digit" } as const;
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? formatDate(at, time)
    : formatDate(at, { ...time, day: "numeric", month: "short" });
}

function connected(routes: MachineRoutes | undefined): Pick<DeviceStatus, "label" | "sentence"> {
  switch (routeInUse(routes)?.kind) {
    case "tailscale":
      return { label: t("Connected · Tailscale"), sentence: t("Connected over Tailscale.") };
    case "lan":
      return {
        label: t("Connected · Home network"),
        sentence: t("Connected over your home network."),
      };
    case "tunnel":
      return {
        label: t("Connected · Public link"),
        sentence: t("Connected through a public link."),
      };
    default:
      return { label: t("Connected"), sentence: t("Connected.") };
  }
}

function localComputerStatus(
  name: string,
  { connection, autoReconnect }: ComputerHealth,
  now: number,
): DeviceStatus {
  const waiting = graceEndsAt(connection, autoReconnect, now);
  if (connection.status === "connecting" && (waiting || !connection.error))
    return {
      state: "connecting",
      online: false,
      label: t("Starting"),
      sentence: t("bycoda is starting on this computer."),
      changesAt: waiting,
    };
  if (connection.status !== "connected" && connection.status !== "outdated-host")
    return {
      state: "not-answering",
      online: false,
      label: t("Not running"),
      sentence: t("The host on this computer is not running."),
      action: "start-host",
      detail: connection.error,
    };
  return {
    state: "connected",
    online: true,
    // The name can already say it; the card never repeats itself.
    label: name === t("This computer") ? t("Running") : t("This computer"),
    sentence: t("This is the computer you are using."),
  };
}

/** When a computer that just went quiet stops counting as connecting; undefined once it did. */
function graceEndsAt(connection: RemoteConnectionState, autoReconnect: boolean, now: number) {
  if (connection.lastSeen === undefined || !autoReconnect) return undefined;
  const ends = connection.lastSeen + RECONNECT_GRACE_MS;
  return ends > now ? ends : undefined;
}

/**
 * One computer's status from its connection state. "Connected" needs a last answer and nothing
 * down since. A connection that just dropped is "Connecting" for the shared grace, then
 * "Not answering since T" until it answers, also while a new attempt runs, so the words do not
 * flip with every retry.
 */
export function computerStatus(
  computer: { name: string; isLocal: boolean; hasSsh: boolean; routes?: MachineRoutes },
  health: ComputerHealth,
  now: number,
): DeviceStatus {
  const { name, hasSsh, routes } = computer;
  const { connection } = health;
  if (!health.enabled)
    return {
      state: "off",
      online: false,
      label: t("Off"),
      sentence: t("You turned this computer off here. bycoda does not contact it."),
    };
  if (computer.isLocal) return localComputerStatus(name, health, now);

  const needsYou = { state: "needs-you", online: false } as const;
  switch (connection.status) {
    case "identity-mismatch":
      return isPairingRefused(connection)
        ? {
            ...needsYou,
            label: t("Pair again"),
            sentence: t("{p0} no longer accepts this computer. Pair again to reconnect.", {
              p0: name,
            }),
            action: "pair-again",
          }
        : {
            ...needsYou,
            label: t("Identity changed"),
            sentence: t(
              "This computer's identity changed. Remove it and add it again to reconnect.",
            ),
            detail: connection.error,
          };
    case "needs-auth":
      return {
        ...needsYou,
        label: t("Sign in needed"),
        sentence: t("{p0} asks for a password or key.", { p0: name }),
        action: hasSsh ? "sign-in" : undefined,
        detail: connection.error,
      };
    case "host-key":
      return {
        ...needsYou,
        label: t("Review needed"),
        sentence: t("The security key of {p0} is new or has changed. Check it before connecting.", {
          p0: name,
        }),
        action: hasSsh ? "review" : undefined,
        detail: connection.error,
      };
    case "connection-blocked":
      return {
        ...needsYou,
        label: t("Connection refused"),
        sentence: t("{p0} refused the connection.", { p0: name }),
        action: "try-now",
        detail: connection.error,
      };
    case "host-not-running":
    case "unreachable":
    case "connecting": {
      const waiting = graceEndsAt(connection, health.autoReconnect, now);
      const firstAttempt =
        connection.status === "connecting" &&
        connection.lastSeen === undefined &&
        !connection.error;
      if (waiting || firstAttempt)
        return {
          state: "connecting",
          online: false,
          label: t("Connecting"),
          sentence: t("Connecting to {p0}…", { p0: name }),
          changesAt: waiting,
        };
      const label =
        connection.lastSeen === undefined
          ? t("Not answering")
          : t("Not answering since {p0}", { p0: clock(connection.lastSeen, now) });
      return {
        state: "not-answering",
        online: false,
        label,
        sentence: label,
        hint:
          connection.status === "host-not-running"
            ? t("The computer is on, but bycoda is not running there.")
            : health.autoReconnect
              ? t("It may be asleep or off. bycoda keeps trying.")
              : t("It may be asleep or off."),
        action: "try-now",
        detail: connection.error,
      };
    }
    case "outdated-host":
    case "connected":
      if (connection.status === "outdated-host" || health.probed === "update")
        return {
          state: "needs-you",
          online: true,
          label: t("Update needed"),
          sentence: health.version
            ? t("Connected, but {p0} runs an older bycoda ({p1}). Update it to use everything.", {
                p0: name,
                p1: health.version,
              })
            : t("Connected, but {p0} runs an older bycoda. Update it to use everything.", {
                p0: name,
              }),
          action: hasSsh ? "update" : undefined,
        };
      return {
        state: "connected",
        online: true,
        ...connected(routes),
        ...(health.probed === "provider"
          ? { sentence: t("Connected, but no coding agent is installed there.") }
          : {}),
      };
  }
}

/** Names that lead somewhere only on one network. */
const LOCAL_NAME =
  /\.(?:local|localdomain|localhost|lan|home|internal|intranet|corp|private|arpa)$/i;

/** Whether an address is on the public internet for sure; private IPv4 ones have a kind already. */
const isPublicHost = (host: string) =>
  /^\d+(?:\.\d+){3}$/.test(host)
    ? !/^(?:0|169\.254)\./.test(host)
    : /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(host) && !LOCAL_NAME.test(host);

export type AwayReadiness = { works: boolean; sentence: string };

/** Whether a computer can be reached when the owner is not at home, and the one thing to do if not.
 * Undefined while an address cannot be placed on either side. */
export function awayReadiness(
  name: string,
  routes: MachineRoutes | undefined,
): AwayReadiness | undefined {
  const on = enabledRoutes(routes);
  const works = { works: true, sentence: t("Works away from home.") };
  const urls = on.filter((route) => route.kind === "url");
  if (on.some((route) => route.kind === "tunnel") || urls.some((url) => isPublicHost(url.address)))
    return works;
  const tailscale = on.some((route) => route.kind === "tailscale");
  if (tailscale && routes?.tailscaleHere !== false) return works;
  if (!on.length || urls.length) return undefined;
  if (tailscale)
    return {
      works: false,
      sentence: t("Works on your home network only. Turn on Tailscale on this computer."),
    };
  if (on.some((route) => route.kind === "name")) return undefined;
  if (routes?.routes.some((route) => route.kind === "tailscale"))
    return {
      works: false,
      sentence: t(
        "Works on your home network only. Its Tailscale address is turned off here, under Addresses.",
      ),
    };
  return {
    works: false,
    sentence:
      routes?.tailscaleHere === true
        ? t("Works on your home network only. Turn on Tailscale on {p0}.", { p0: name })
        : t("Works on your home network only. Turn on Tailscale on both computers."),
  };
}

/** A phone says only when it was last here: an open listener does not mean the phone is near. */
export function phoneStatus(lastSeenAt: number | undefined, now: number): DeviceStatus {
  if (lastSeenAt !== undefined && now - lastSeenAt < PHONE_ACTIVE_MS)
    return {
      state: "connected",
      online: true,
      label: t("Active now"),
      sentence: t("Active now"),
      changesAt: lastSeenAt + PHONE_ACTIVE_MS,
    };
  const label =
    lastSeenAt === undefined
      ? t("Not used yet")
      : t("Active {p0}", { p0: formatRelativeTime(lastSeenAt, { now }) });
  return { state: "idle", online: false, label, sentence: label };
}

export const phoneUnused = (lastUsedAt: number | undefined, now: number) =>
  lastUsedAt !== undefined && now - lastUsedAt >= PHONE_UNUSED_MS;

/** `summary`: the page's sentence when only this keeps everything from working away. */
export type PhoneAwayReadiness = AwayReadiness & { summary?: string };

/**
 * Whether phones can reach this computer when they are not at home, from what its phone listeners
 * report, and the one thing to do if not. Undefined while that is not known. `overPublic`: phones
 * may use a public address of this computer that is open now.
 */
export function phoneAwayReadiness(
  access: PhoneAccess | undefined,
  overPublic: boolean,
): PhoneAwayReadiness | undefined {
  if (overPublic) return { works: true, sentence: t("Works away from home.") };
  const { lan, tailscale } = access ?? {};
  if (tailscale?.state === "ready")
    return { works: true, sentence: t("Works away from home when the phone has Tailscale on.") };
  if (!lan || !tailscale) return undefined;
  if (lan.state !== "ready")
    return [lan, tailscale].some(canTurnOn)
      ? {
          works: false,
          sentence: t(
            "Phones are not allowed to connect to this computer. Turn this on under Access.",
          ),
          summary: t(
            "Everything is connected, but phones are not allowed to connect to this computer.",
          ),
        }
      : undefined;
  return canTurnOn(tailscale)
    ? {
        works: false,
        sentence: t("Works on your home network only. Under Access, choose Use Tailscale too."),
        summary: t(
          "Everything is connected, but phones work at home only. Under Access, choose Use Tailscale too.",
        ),
      }
    : {
        works: false,
        sentence: t("Works on your home network only. Turn on Tailscale on this computer."),
        summary: t(
          "Everything is connected, but phones work at home only. Turn on Tailscale on this computer.",
        ),
      };
}

type SummaryComputer = {
  name: string;
  isLocal: boolean;
  status: DeviceStatus;
  away?: Pick<AwayReadiness, "works">;
};
type SummaryPhone = { away?: Pick<PhoneAwayReadiness, "works" | "summary"> };

/** The page's one sentence: the first thing that needs the owner, else that all is well. */
export function devicesSummary(
  computers: readonly SummaryComputer[],
  phones: readonly SummaryPhone[],
): string {
  const local = computers.find((computer) => computer.isLocal);
  if (local?.status.state === "not-answering") return local.status.sentence;
  const others = computers.filter((computer) => !computer.isLocal);
  const inUse = others.filter((computer) => computer.status.state !== "off");
  const during = (state: DeviceState) =>
    inUse.filter((computer) => computer.status.state === state);

  const needsYou = during("needs-you").filter((computer) => !computer.status.online);
  if (needsYou.length === 1) return needsYou[0]!.status.sentence;
  if (needsYou.length) return t("{p0} computers need you.", { p0: needsYou.length });
  const silent = during("not-answering");
  if (silent.length === 1) return t("{p0} is not answering.", { p0: silent[0]!.name });
  if (silent.length) return t("{p0} computers are not answering.", { p0: silent.length });
  // These still work, so one that does not comes first.
  const outdated = during("needs-you");
  if (outdated.length === 1) return t("{p0} needs an update.", { p0: outdated[0]!.name });
  if (outdated.length) return t("{p0} computers need you.", { p0: outdated.length });
  const connecting = during("connecting");
  if (connecting.length === 1) return connecting[0]!.status.sentence;
  if (connecting.length) return t("Connecting to {p0} computers…", { p0: connecting.length });

  if (!inUse.length) {
    if (others.length) return t("Your other computers are turned off here.");
    if (phones.length === 1) return t("1 phone is paired with this computer.");
    if (phones.length)
      return t("{p0} phones are paired with this computer.", { p0: phones.length });
    return t("Add a computer or phone to use bycoda from anywhere.");
  }
  const homeOnly = inUse.filter((computer) => computer.away?.works === false);
  if (homeOnly.length === 1)
    return t("Everything is connected, but {p0} works at home only.", { p0: homeOnly[0]!.name });
  if (homeOnly.length) return t("Everything is connected, but works at home only.");
  const phoneLimit = phones.find((phone) => phone.away?.summary)?.away?.summary;
  if (phoneLimit) return phoneLimit;
  return [...inUse, ...phones].every((device) => device.away?.works)
    ? t("Everything is connected and works away from home.")
    : t("Everything is connected.");
}
