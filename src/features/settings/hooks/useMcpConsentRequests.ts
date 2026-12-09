import { useEffect, useEffectEvent, useState } from "react";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";
import { remoteRequest, useRemoteMachines } from "../../connections/public/connections";
import type { OAuthConsent } from "../model/externalMcp";
import { hostsOffering } from "../model/mcpDeviceSignIn";

/** This computer's Host lists external MCP clients' connection requests for the owner. */
export const MCP_CONSENTS_CAPABILITY = "mcp.oauth.consents.v1";
/** A request waits a few minutes in the client's browser; this shows a new one within seconds. */
const POLL_MS = 5_000;

const isConsent = (value: unknown): value is OAuthConsent =>
  !!value && typeof (value as OAuthConsent).id === "string";

/**
 * External MCP clients waiting for the owner on this computer's Host, the one Settings > External
 * MCP access answers for. Reads only while a window is in the foreground and only when that Host
 * is reachable and offers the requests; otherwise the list is empty.
 */
export function useMcpConsentRequests(): readonly OAuthConsent[] {
  const { machines } = useRemoteMachines();
  const [consents, setConsents] = useState<readonly OAuthConsent[]>([]);
  const localHost = useEffectEvent(() =>
    hostsOffering(machines, MCP_CONSENTS_CAPABILITY).find((host) => host.local),
  );
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- polls this computer's Host for pending client connection requests while a window is in the foreground; stops on unmount
  useEffect(() => {
    let alive = true;
    const polling = startForegroundPolling(
      async () => {
        const host = localHost();
        if (!host) {
          if (alive) setConsents((current) => (current.length ? [] : current));
          return;
        }
        try {
          const result = await remoteRequest<{ consents?: unknown } | null>(
            host.machineId,
            "mcp.oauth.consents.list",
          );
          const listed = Array.isArray(result?.consents) ? result.consents.filter(isConsent) : [];
          // An unchanged list keeps its identity, so an idle poll renders nothing.
          if (alive)
            setConsents((current) =>
              JSON.stringify(current) === JSON.stringify(listed) ? current : listed,
            );
        } catch {
          // A passing failure keeps the last list; the next read retries.
        }
      },
      POLL_MS,
      { immediate: true },
    );
    return () => {
      alive = false;
      polling.stop();
    };
  }, []);
  return consents;
}
