import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../../shared/i18n";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import { toast } from "../../../shared/ui/ToastRegion";
import {
  cachedRemoteCapabilities,
  loadRemoteCapabilities,
  useRemoteMachines,
} from "../../connections/public/connections";
import { isLocalSyncMachine } from "../../connections/public/localSync";
import { readRemoteConnection } from "../../connections/public/remoteHealth";
import {
  claimMcpSignInRequest,
  dismissMcpSignInRequest,
  hostRequest,
  MCP_SIGN_IN_REQUESTS_CAPABILITY,
  readMcpSignInRequests,
  refreshMcpSignInRequests,
  runHostSignIn,
  subscribeMcpSignInRequests,
  type McpSignInEntry,
  type McpSignInHost,
} from "../model/mcpDeviceSignIn";

/** A request lasts five minutes; this keeps a new one visible within seconds while in use. */
const POLL_MS = 5_000;
const REACHABLE = new Set(["connected", "connecting", "outdated-host"]);

export type McpSignInRequests = {
  requests: readonly McpSignInEntry[];
  /** The request this desktop is signing in for; `waiting` once the provider's page is open. */
  active?: { id: string; waiting: boolean };
  /** The request whose dismissal is in flight. */
  dismissing: string;
  signIn: (entry: McpSignInEntry) => Promise<void>;
  dismiss: (entry: McpSignInEntry) => Promise<void>;
  cancel: () => void;
};

/**
 * Sessions' MCP sign-in requests on every connected Host that offers them. Signing in claims the
 * request on its Host, so no other device or the Host's own browser starts a second attempt, and
 * then runs the Settings sign-in: this computer's Host receives the redirect itself; a Host on
 * another computer gets it relayed from a loopback port here.
 */
export function useMcpSignInRequests(): McpSignInRequests {
  const { machines } = useRemoteMachines();
  const listed = useSyncExternalStore(
    subscribeMcpSignInRequests,
    readMcpSignInRequests,
    readMcpSignInRequests,
  );
  const [active, setActive] = useState<{ entry: McpSignInEntry; waiting: boolean }>();
  const [dismissing, setDismissing] = useState("");
  const attempt = useRef<AbortController | undefined>(undefined);

  const hosts = useEffectEvent((): McpSignInHost[] =>
    machines.flatMap((machine) => {
      const capabilities = cachedRemoteCapabilities(machine.environmentId);
      const status = readRemoteConnection(machine.environmentId).status;
      if (!REACHABLE.has(status)) return [];
      if (!capabilities) {
        // Ask a machine that answers; its next tick then knows whether to list.
        if (status === "connected")
          void loadRemoteCapabilities(machine.environmentId).catch(() => undefined);
        return [];
      }
      if (!capabilities.includes(MCP_SIGN_IN_REQUESTS_CAPABILITY)) return [];
      return [
        {
          machineId: machine.id,
          environmentId: machine.environmentId,
          local: isLocalSyncMachine(machine),
        },
      ];
    }),
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- polls each Host's sign-in requests while a window is in the foreground; stops on unmount
  useEffect(() => {
    const polling = startForegroundPolling(() => refreshMcpSignInRequests(hosts()), POLL_MS, {
      immediate: true,
    });
    return () => polling.stop();
  }, []);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- a relayed sign-in holds a loopback port here; closing the window releases it
  useEffect(() => () => attempt.current?.abort(), []);

  async function signIn(entry: McpSignInEntry) {
    if (attempt.current) return;
    const controller = new AbortController();
    attempt.current = controller;
    setActive({ entry, waiting: false });
    try {
      const claim = await claimMcpSignInRequest(entry);
      if (claim.status !== "claimed") {
        toast.show({ tone: "info", message: t("This request was already answered or expired.") });
        return;
      }
      const outcome = await runHostSignIn({
        request: hostRequest(entry.host),
        relay: !entry.host.local,
        name: claim.name,
        params: claim.projectId ? { projectId: claim.projectId } : {},
        signal: controller.signal,
        onOpened: () => setActive({ entry, waiting: true }),
      });
      if (outcome === "success")
        toast.show({ tone: "success", title: entry.server, message: t("Signed in") });
      else if (outcome === "failure")
        toast.show({ tone: "danger", title: entry.server, message: t("Sign-in failed") });
      else if (outcome === "outdated")
        toast.show({ tone: "warning", title: entry.server, message: t("Update needed") });
    } catch {
      if (!controller.signal.aborted)
        toast.show({
          tone: "danger",
          title: entry.server,
          message: t("Sign-in could not be started. Check the server, then try again."),
        });
    } finally {
      if (attempt.current === controller) {
        attempt.current = undefined;
        setActive(undefined);
      }
    }
  }

  async function dismiss(entry: McpSignInEntry) {
    if (dismissing) return;
    setDismissing(entry.id);
    try {
      await dismissMcpSignInRequest(entry);
    } catch {
      // The request stays listed, so the owner can dismiss it again.
    } finally {
      setDismissing("");
    }
  }

  // A claimed request leaves the Host's list; this desktop keeps showing the one it runs.
  const requests =
    active && !listed.some((entry) => entry.id === active.entry.id)
      ? [active.entry, ...listed]
      : listed;
  return {
    requests,
    ...(active ? { active: { id: active.entry.id, waiting: active.waiting } } : {}),
    dismissing,
    signIn,
    dismiss,
    cancel: () => attempt.current?.abort("user"),
  };
}
