import { invoke } from "@tauri-apps/api/core";
import { bytesToBase64Url } from "../../../integrations/account-pair-crypto";
import { tunnelPublicUrl, type TunnelOverview } from "../../../integrations/external-tunnels";
import { t } from "../../../shared/i18n";
import {
  decodeConnectScheme,
  encodeConnectScheme,
  isValidCaPin,
  routeRequiresCaPin,
  type ConnectSchemePayload,
  type ConnectSchemeRoute,
} from "./connectScheme";
import { refreshRemoteMachines, remoteRequest } from "./connections";
import { readDesktopAccessStatus, type DesktopAccessStatus } from "./desktopAccess";
import { readPhonePairingCreated } from "./phonePairingContract";
import type { RemoteMachine } from "./protocol";
import { notifyRemoteRecovered } from "./remoteHealth";

export class ConnectSchemePairingError extends Error {}
export type ConnectSchemeFeedback = { title: string; details?: string };

function tunnelRouteKind(provider: string, url: string): ConnectSchemeRoute["kind"] {
  if (provider === "tailscale") return "tailscale";
  try {
    if (new URL(url).hostname.endsWith(".ts.net")) return "tailscale";
  } catch {
    // Fall through to generic tunnel kind.
  }
  return "tunnel";
}

export async function createLocalConnectScheme(
  localMachine: RemoteMachine,
  tunnels?: TunnelOverview | null,
) {
  const routes = new Map<string, ConnectSchemeRoute>();
  let desktopAccess: DesktopAccessStatus | null = null;
  try {
    desktopAccess = readDesktopAccessStatus(
      await remoteRequest<DesktopAccessStatus>(
        localMachine.id,
        "desktop.access.status",
        {},
        true,
        true,
        localMachine.environmentId,
      ),
    );
  } catch {
    // Older Hosts without desktop.access.v1 fall back to public Host tunnels.
  }

  const directCaPin =
    desktopAccess?.state === "ready" && isValidCaPin(desktopAccess.caPin)
      ? desktopAccess.caPin
      : undefined;
  if (directCaPin) {
    if (desktopAccess?.lan?.endpoint) {
      routes.set(desktopAccess.lan.endpoint, {
        url: desktopAccess.lan.endpoint,
        kind: "lan",
      });
    }
    if (desktopAccess?.tailscale?.endpoint) {
      routes.set(desktopAccess.tailscale.endpoint, {
        url: desktopAccess.tailscale.endpoint,
        kind: "tailscale",
      });
    }
  }

  if (tunnels?.environmentId === localMachine.environmentId) {
    for (const tunnel of tunnels.tunnels) {
      if (tunnel.target !== "host" || tunnel.state !== "ready") continue;
      const url = tunnelPublicUrl(tunnel.provider, tunnel.publicUrl);
      if (url && !routes.has(url))
        routes.set(url, { url, kind: tunnelRouteKind(tunnel.provider, url) });
    }
  }
  if (!routes.size)
    throw new ConnectSchemePairingError(
      t(
        "Enable Direct computer access (LAN & Tailscale) or start a Remote access share to create a connect link.",
      ),
    );

  const created = readPhonePairingCreated(
    await remoteRequest(
      localMachine.id,
      "mobile.pairing.create",
      { kind: "desktop", name: localMachine.name },
      false,
      true,
      localMachine.environmentId,
    ),
    localMachine,
  );
  const selectedRoutes = [...routes.values()].slice(0, 6);
  const needsCaPin = selectedRoutes.some((route) => routeRequiresCaPin(route.url));
  const url = encodeConnectScheme({
    v: 1,
    name: localMachine.name,
    environmentId: localMachine.environmentId,
    ticket: created.ticket,
    expiresAt: created.expiresAt,
    ...(needsCaPin && directCaPin ? { caPin: directCaPin } : {}),
    routes: selectedRoutes,
  });
  if (!decodeConnectScheme(url, Date.now()).ok)
    throw new ConnectSchemePairingError(t("Could not create a valid connect link."));
  return {
    url,
    routes: selectedRoutes.map((route) => route.url),
    expiresAt: created.expiresAt,
    pairingId: created.pairingId,
  };
}

export async function redeemConnectScheme(
  payload: ConnectSchemePayload,
  options: { localEnvironmentId?: string; deviceName: string },
) {
  if (payload.environmentId === options.localEnvironmentId)
    throw new ConnectSchemePairingError(t("This link belongs to this computer."));
  if (payload.expiresAt !== undefined) {
    const expiresAt = Date.parse(payload.expiresAt);
    if (!Number.isFinite(expiresAt))
      throw new ConnectSchemePairingError(t("Invalid connection link expiration."));
    if (expiresAt <= Date.now())
      throw new ConnectSchemePairingError(t("Connection link has expired."));
  }

  const claimId = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const machine = await invoke<RemoteMachine>("remote_pair_connect", {
    name: payload.name,
    environmentId: payload.environmentId,
    routes: payload.routes.map((route) => route.url),
    ticket: payload.ticket,
    claimId,
    deviceName: options.deviceName,
    caPin: payload.caPin ?? null,
  });
  refreshRemoteMachines();
  notifyRemoteRecovered(machine.environmentId);
  return machine;
}
