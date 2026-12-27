import { useState, useSyncExternalStore, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { EmptyState } from "../../../shared/ui/EmptyState";
import type { IllustrationName } from "../../../shared/ui/StateIllustration";
import { Spinner } from "../../../shared/ui/Spinner";
import { Text } from "../../../shared/ui/Text";
import { knownRemoteMachine, OPEN_CONNECTIONS_EVENT } from "../model/connections";
import {
  machineHidesView,
  useMachineAvailability,
  type MachineUnavailableReason,
} from "../model/machineAvailability";
import { parseRemotePath } from "../model/remoteProjects";
import { readRemoteDownSince } from "../model/remoteHealth";
import { FAILURE_GRACE_MS } from "../../../shared/ui/reportFailure";
import {
  isReconnecting,
  reconnectRemoteMachine,
  subscribeReconnecting,
} from "../model/remoteReconnect";
import { useGracedFailure } from "../model/transientFailure";

export type MachineScene = Extract<
  IllustrationName,
  "connect-computer" | "unreachable" | "offline" | "permission"
>;

/**
 * Which scene says this state: a machine that is not added or turned off is "connect a computer",
 * one that needs sign-in or refused pairing asks for permission, an offline one is "unreachable" while
 * this computer has a network and "offline" while the network itself is down.
 */
export function machineScene(reason: MachineUnavailableReason, networkDown = false): MachineScene {
  switch (reason) {
    case "not-added":
    case "turned-off":
      return "connect-computer";
    case "needs-sign-in":
    case "pairing-refused":
      return "permission";
    case "offline":
      return networkDown ? "offline" : "unreachable";
  }
}

/** The explanation behind the info affordance: why, and what the user can do about it. */
function reasonText(reason: MachineUnavailableReason, networkDown: boolean): string {
  switch (reason) {
    case "not-added":
      return t(
        "This computer doesn’t have this project’s machine yet. Add it in Settings → Devices & sharing to open the project.",
      );
    case "pairing-refused":
      return t(
        "The machine no longer accepts this computer. Pair them again in Settings → Devices & sharing.",
      );
    case "needs-sign-in":
      return t(
        "The machine needs you to sign in again. Open Settings → Devices & sharing to reconnect.",
      );
    case "offline":
      return networkDown
        ? t("This computer has no network connection. bycoda reconnects when it is back.")
        : t(
            "The machine doesn’t answer on its home-network address or through Tailscale. It may be asleep or off, or Tailscale may be disconnected. bycoda keeps trying.",
          );
    case "turned-off":
      return t(
        "The machine is turned off on this computer. Turn it on in Settings → Devices & sharing.",
      );
  }
}

function subscribeNetwork(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

/**
 * What every view of a remote project shows instead of its content while the project's
 * machine cannot be asked: one title (the reason sits behind the info affordance) and the one next
 * step. `page` (the session pane) adds the scene for the reason and offers Manage connections;
 * `panel` (side panels, the session list) is compact and has no art. An offline machine shows
 * "Reconnecting…" while an attempt runs and "Try now" between attempts.
 * Renders nothing while the machine is available.
 */
export function MachineUnavailable({
  cwd,
  reason: shownReason,
  size = "panel",
}: {
  cwd: string;
  /** A reason the caller already knows (a session pane that found no saved machine). */
  reason?: MachineUnavailableReason;
  size?: "page" | "panel";
}) {
  useLocale();
  const availability = useMachineAvailability(cwd);
  const reason = shownReason ?? (availability.available ? undefined : availability.reason);
  const environmentId = parseRemotePath(cwd)?.environmentId;
  const reconnecting = useSyncExternalStore(
    subscribeReconnecting,
    () => !!environmentId && isReconnecting(environmentId),
    () => false,
  );
  const networkDown = !useSyncExternalStore(
    subscribeNetwork,
    () => navigator.onLine,
    () => true,
  );
  const [mountedAt] = useState(Date.now);
  const downSince = environmentId ? readRemoteDownSince(environmentId) : undefined;
  const elapsedOffline = downSince === undefined ? undefined : Math.max(0, mountedAt - downSince);
  const offline = useGracedFailure({
    error: reason === "offline" ? "Machine is unreachable" : undefined,
    graceMs:
      elapsedOffline === undefined ? undefined : Math.max(0, FAILURE_GRACE_MS - elapsedOffline),
    scope: cwd,
  });
  if (!reason) return null;
  if (offline.pending && !(elapsedOffline !== undefined && elapsedOffline >= FAILURE_GRACE_MS))
    return (
      <div className="grid h-full place-items-center" aria-busy>
        <Spinner />
      </div>
    );
  const name = environmentId ? knownRemoteMachine(environmentId)?.name : undefined;
  // The saved name alone ("evpc") reads as a code; "your computer evpc" says what it is.
  const title = !name
    ? t("This project’s machine isn’t available")
    : reason === "offline"
      ? t("Your computer {p0} isn’t reachable right now", { p0: name })
      : t("Your computer {p0} isn’t available", { p0: name });
  const retryable = reason === "offline" && !!environmentId && !reconnecting;
  const manage = size === "page" && reason !== "offline";
  return (
    <EmptyState
      data-machine-unavailable={reason}
      // The page centers the scene; the sidebar panel stays one short line with the reason behind Help.
      context={size === "page" ? "page" : "list"}
      className={size === "page" ? "h-full min-h-0 flex-1" : undefined}
      illustration={size === "page" ? machineScene(reason, networkDown) : false}
      title={title}
      description={reasonText(reason, networkDown)}
      action={
        retryable
          ? {
              label: t("Try now"),
              // The attempt reports its own failure through the connection state shown here.
              onClick: () => void reconnectRemoteMachine(environmentId).catch(() => undefined),
            }
          : manage
            ? {
                label: t("Manage machines"),
                onClick: () => window.dispatchEvent(new Event(OPEN_CONNECTIONS_EVENT)),
              }
            : undefined
      }
      extra={reconnecting ? <Text>{t("Reconnecting…")}</Text> : undefined}
    />
  );
}

/**
 * Shows `children` (a pane's content) unless its project's machine hides it: the shared
 * notice replaces them for every unavailable reason, except an offline machine when the pane
 * already has data (`hasData`), which keeps it. See `machineHidesView`. Mount the content only
 * through this gate, so a hidden pane starts no read.
 */
export function MachineGate({
  cwd,
  hasData,
  size,
  children,
}: {
  cwd: string;
  /** Whether the pane already holds something loaded for this project. Read each time the
   * machine's availability changes, so it sees what loaded since the pane last rendered. */
  hasData: () => boolean;
  size?: "page" | "panel";
  children: ReactNode;
}) {
  const availability = useMachineAvailability(cwd);
  if (availability.available || !machineHidesView(availability, hasData())) return children;
  return <MachineUnavailable cwd={cwd} size={size} />;
}
