import { remoteRequest } from "./connections";
import type { RemoteMachine } from "./protocol";

export type DesktopAccessEndpoint = {
  address: string;
  port: number;
  /** `https://<address>:<port>` */
  endpoint: string;
};

export type DesktopAccessStatus = {
  enabled: boolean;
  state: "ready" | "disabled" | "unavailable";
  /** `sha256/` of the CA certificate DER (`mobileCaCertPin`). */
  caPin?: string;
  caGeneration?: number;
  lan?: DesktopAccessEndpoint;
  tailscale?: DesktopAccessEndpoint;
  reason?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readEndpoint(value: unknown): DesktopAccessEndpoint | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.address !== "string" ||
    typeof value.port !== "number" ||
    typeof value.endpoint !== "string"
  )
    return undefined;
  return {
    address: value.address,
    port: value.port,
    endpoint: value.endpoint,
  };
}

export function readDesktopAccessStatus(value: unknown): DesktopAccessStatus | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.enabled !== "boolean" ||
    (value.state !== "ready" && value.state !== "disabled" && value.state !== "unavailable")
  )
    return null;
  const lan = readEndpoint(value.lan);
  const tailscale = readEndpoint(value.tailscale);
  return {
    enabled: value.enabled,
    state: value.state,
    ...(typeof value.caPin === "string" ? { caPin: value.caPin } : {}),
    ...(typeof value.caGeneration === "number" ? { caGeneration: value.caGeneration } : {}),
    ...(lan ? { lan } : {}),
    ...(tailscale ? { tailscale } : {}),
    ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
  };
}

export function isDesktopAccessUnsupportedError(error: unknown): boolean {
  const text = String(error).replace(/^Error: /, "");
  return /unknown (?:host )?method|unsupported (?:host |remote )?(?:method|operation)|not supported|update bycoda host/i.test(
    text,
  );
}

export const desktopAccessApi = {
  async status(machine: RemoteMachine, fresh = true): Promise<DesktopAccessStatus | null> {
    const raw = await remoteRequest<DesktopAccessStatus>(
      machine.id,
      "desktop.access.status",
      {},
      fresh,
      true,
      machine.environmentId,
    );
    return readDesktopAccessStatus(raw);
  },
  async setEnabled(machine: RemoteMachine, enabled: boolean): Promise<DesktopAccessStatus | null> {
    const raw = await remoteRequest<DesktopAccessStatus>(
      machine.id,
      "desktop.access.setEnabled",
      { enabled },
      false,
      true,
      machine.environmentId,
    );
    return readDesktopAccessStatus(raw);
  },
};
