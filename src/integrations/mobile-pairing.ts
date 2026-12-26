import type { DeviceProofJwk, DeviceReplacementProof } from "./device-proof";
import { isLanKey, isPrivateRouteAddress } from "./mobile-lan";

/** Shared, credential-free contract for the desktop-to-phone pairing QR. */
export const MOBILE_PAIRING_VERSION = 1 as const;
export const MOBILE_PAIRING_TTL_MS = 120_000;
/** A link the owner sends to another computer: still one use, but it survives a chat message. */
export const DESKTOP_SHARE_TTL_MS = 60 * 60_000;
export const MOBILE_PAIRING_MAX_BYTES = 4_096;
export const MOBILE_PAIRING_MAX_ROUTES = 4;

export type MobilePairingRoute = {
  endpoint: string;
  lanKey?: string;
};

export type MobilePairingCode = {
  kind: "bycoda.mobile-pairing";
  version: typeof MOBILE_PAIRING_VERSION;
  endpoint: string;
  lanKey?: string;
  /** Additional private routes (for example Tailscale alongside LAN) for the same Host. */
  routes?: MobilePairingRoute[];
  environmentId: string;
  name: string;
  ticket: string;
  expiresAt: string;
};

export type MobilePairingTicket = Pick<
  MobilePairingCode,
  "ticket" | "expiresAt" | "environmentId"
> & { pairingId: string };
/** The redemption body sent to `/mobile/pairing/redeem` (the phone listener sends the same). */
export type MobilePairingRedeemInput = {
  version: typeof MOBILE_PAIRING_VERSION;
  environmentId: string;
  ticket: string;
  claimId: string;
  deviceName?: string;
  /** Public key the new credential is bound to; the private key never leaves the client. */
  proofKey: DeviceProofJwk;
  /** Sent when this client pairs again with the same Host: retires its earlier credential. */
  replaces?: DeviceReplacementProof;
  /** `deviceInstallId`: names a phone installation whose keys did not survive a reinstall. */
  installId?: string;
};
export type MobilePairingStatus = {
  state: "pending" | "paired" | "expired" | "cancelled";
  deviceName?: string;
};
export type MobilePairingRedemption = {
  deviceId: string;
  token: string;
  environmentId: string;
};

export type MobilePairingCodeErrorKind = "invalid" | "expired" | "insecure-endpoint";

export class MobilePairingCodeError extends Error {
  constructor(readonly kind: MobilePairingCodeErrorKind) {
    super(kind);
    this.name = "MobilePairingCodeError";
  }
}

export function mobilePairingEndpoint(value: string, lanKey?: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new MobilePairingCodeError("invalid");
  }
  if (
    lanKey !== undefined &&
    (!isLanKey(lanKey) || url.protocol !== "http:" || !isPrivateRouteAddress(url.hostname))
  )
    throw new MobilePairingCodeError("insecure-endpoint");
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && isPrivateRouteAddress(url.hostname) && isLanKey(lanKey))
  )
    throw new MobilePairingCodeError("insecure-endpoint");
  if (
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new MobilePairingCodeError("invalid");
  }
  return url.origin;
}

function parsePairingRoutes(
  rawRoutes: unknown,
  primaryEndpoint: string,
): MobilePairingRoute[] | undefined {
  if (rawRoutes === undefined) return undefined;
  if (!Array.isArray(rawRoutes) || rawRoutes.length > MOBILE_PAIRING_MAX_ROUTES) {
    throw new MobilePairingCodeError("invalid");
  }
  const seen = new Set<string>([primaryEndpoint]);
  const parsed: MobilePairingRoute[] = [];
  for (const item of rawRoutes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new MobilePairingCodeError("invalid");
    }
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.endpoint !== "string" ||
      entry.endpoint.length > 1_024 ||
      (entry.lanKey !== undefined && typeof entry.lanKey !== "string")
    ) {
      throw new MobilePairingCodeError("invalid");
    }
    const normalized = mobilePairingEndpoint(entry.endpoint, entry.lanKey);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    parsed.push({
      endpoint: normalized,
      ...(entry.lanKey !== undefined ? { lanKey: entry.lanKey } : {}),
    });
  }
  return parsed.length ? parsed : undefined;
}

export function parseMobilePairingCode(value: string, now = Date.now()): MobilePairingCode {
  const trimmed = value.trim();
  if (trimmed.length > MOBILE_PAIRING_MAX_BYTES) throw new MobilePairingCodeError("invalid");
  let decoded: unknown;
  try {
    decoded = JSON.parse(trimmed);
  } catch {
    throw new MobilePairingCodeError("invalid");
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw new MobilePairingCodeError("invalid");
  }
  const input = decoded as Record<string, unknown>;
  const { kind, version, endpoint, environmentId, name, ticket, expiresAt } = input;
  if (
    kind !== "bycoda.mobile-pairing" ||
    version !== MOBILE_PAIRING_VERSION ||
    typeof endpoint !== "string" ||
    endpoint.length > 1_024 ||
    typeof environmentId !== "string" ||
    !environmentId.trim() ||
    environmentId.length > 200 ||
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 120 ||
    typeof ticket !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(ticket) ||
    typeof expiresAt !== "string"
  ) {
    throw new MobilePairingCodeError("invalid");
  }
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry) || expiry > now + MOBILE_PAIRING_TTL_MS + 30_000) {
    throw new MobilePairingCodeError("invalid");
  }
  if (expiry <= now) throw new MobilePairingCodeError("expired");
  const normalizedEndpoint = mobilePairingEndpoint(endpoint, input.lanKey as string | undefined);
  const routes = parsePairingRoutes(input.routes, normalizedEndpoint);
  return {
    kind,
    version,
    endpoint: normalizedEndpoint,
    ...(input.lanKey !== undefined ? { lanKey: input.lanKey as string } : {}),
    ...(routes ? { routes } : {}),
    environmentId,
    name: name.trim(),
    ticket,
    expiresAt,
  };
}

export function formatMobilePairingCode(code: MobilePairingCode): string {
  return JSON.stringify(parseMobilePairingCode(JSON.stringify(code)));
}
