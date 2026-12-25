import { isPrivateRouteAddress } from "../../../integrations/mobile-lan";
import { routeKindOfAddress } from "./machineSummary";

export const CONNECT_SCHEME_PREFIX = "bycoda://connect/v1/";
export type ConnectSchemeRouteKind = "lan" | "tailscale" | "tunnel" | "url";
export type ConnectSchemeRoute = {
  url: string;
  kind: ConnectSchemeRouteKind;
  fingerprint?: string;
};
export type ConnectSchemePayload = {
  v: 1;
  name: string;
  environmentId: string;
  ticket: string;
  expiresAt?: string;
  caPin?: string;
  routes: ConnectSchemeRoute[];
};
export type ConnectSchemeParseResult =
  | { ok: true; payload: ConnectSchemePayload }
  | { ok: false; error: string };

const MAX_LINK_LENGTH = 4096;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const FINGERPRINT = /^(?:[a-fA-F0-9]{64}|[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]=?)$/;
const CA_PIN = /^sha256\/[A-Za-z0-9+/=]{43,44}$/;

export function isValidCaPin(value: unknown): value is string {
  return typeof value === "string" && CA_PIN.test(value);
}

export function routeRequiresCaPin(url: string): boolean {
  try {
    return isPrivateRouteAddress(new URL(url).hostname);
  } catch {
    return false;
  }
}

function isLoopback(host: string) {
  return (
    host === "localhost" ||
    host === "localhost." ||
    host === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

export function classifyConnectRoute(url: string): ConnectSchemeRouteKind {
  try {
    const host = new URL(url).hostname.replace(/\.$/, "");
    if (
      isLoopback(host) ||
      /^169\.254(?:\.\d{1,3}){2}$/.test(host) ||
      /^\[(?:fe[89ab][0-9a-f]|f[cd][0-9a-f]{2}):/i.test(host)
    )
      return "lan";
    if (/\.(?:cfargotunnel\.com|ngrok(?:-free)?\.(?:app|dev)|ngrok\.io)$/.test(host))
      return "tunnel";
    const kind = routeKindOfAddress(host);
    return kind === "ssh" ? "url" : kind;
  } catch {
    return "url";
  }
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function encodeConnectScheme(payload: ConnectSchemePayload): string {
  return CONNECT_SCHEME_PREFIX + encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function validUrl(value: unknown): value is string {
  if (typeof value !== "string" || /[\s\\]/.test(value)) return false;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (
    !authority ||
    authority.includes("@") ||
    [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
  } catch {
    return false;
  }
}

function isRoute(value: unknown): value is ConnectSchemeRoute {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => ["url", "kind", "fingerprint"].includes(key)) &&
    validUrl(value.url) &&
    (value.kind === "lan" ||
      value.kind === "tailscale" ||
      value.kind === "tunnel" ||
      value.kind === "url") &&
    (value.fingerprint === undefined ||
      (typeof value.fingerprint === "string" && FINGERPRINT.test(value.fingerprint)))
  );
}

function isPayload(value: unknown): value is ConnectSchemePayload {
  return (
    isRecord(value) &&
    Object.keys(value).every((key) =>
      ["v", "name", "environmentId", "ticket", "expiresAt", "caPin", "routes"].includes(key),
    ) &&
    value.v === 1 &&
    hasText(value.name, 120) &&
    hasText(value.environmentId, 128) &&
    typeof value.ticket === "string" &&
    /^[A-Za-z0-9_-]{16,128}$/.test(value.ticket) &&
    (value.expiresAt === undefined || typeof value.expiresAt === "string") &&
    (value.caPin === undefined || isValidCaPin(value.caPin)) &&
    Array.isArray(value.routes) &&
    value.routes.length >= 1 &&
    value.routes.length <= 6 &&
    value.routes.every(isRoute)
  );
}

function parseExpiration(value: string): number {
  const match =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      value,
    );
  if (!match) return NaN;
  const day = new Date(`${match[1]}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== match[1]) return NaN;
  return Date.parse(value);
}

/**
 * Checks a payload from a link or from an account answer. `expiresAt` is only checked for shape: it
 * comes from the other computer's clock, so the Host that issued the ticket decides whether it expired.
 */
export function checkConnectPayload(value: unknown): ConnectSchemeParseResult {
  if (!isPayload(value)) return { ok: false, error: "Invalid connection link payload." };
  if (value.routes.some((route) => routeRequiresCaPin(route.url)) && !value.caPin)
    return {
      ok: false,
      error: "Private network connection links require a Host certificate pin.",
    };
  if (value.expiresAt !== undefined && !Number.isFinite(parseExpiration(value.expiresAt)))
    return { ok: false, error: "Invalid connection link expiration." };
  return { ok: true, payload: value };
}

export function decodeConnectScheme(raw: string): ConnectSchemeParseResult {
  const link = raw.trim();
  if (!link.startsWith(CONNECT_SCHEME_PREFIX))
    return { ok: false, error: "Invalid connection link." };
  if (link.length > MAX_LINK_LENGTH) return { ok: false, error: "Connection link is too long." };
  const encoded = link.slice(CONNECT_SCHEME_PREFIX.length);
  if (!BASE64URL.test(encoded)) return { ok: false, error: "Invalid connection link payload." };

  let value: unknown;
  try {
    const bytes = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), (char) =>
      char.charCodeAt(0),
    );
    if (encodeBase64Url(bytes) !== encoded)
      return { ok: false, error: "Invalid connection link payload." };
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { ok: false, error: "Invalid connection link payload." };
  }
  return checkConnectPayload(value);
}
