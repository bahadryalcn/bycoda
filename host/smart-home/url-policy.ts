import { isIP } from "node:net";
import { hasControlCharacters } from "../../src/shared/lib/controlCharacters";
import type { SmartHomeWarningCode } from "../../src/shared/model/host-contracts/smart-home";

export type ValidatedSmartHomeUrl = {
  /** Normalized base URL without trailing slash (e.g. "http://homeassistant.local:8123"). */
  baseUrl: string;
  /** Exact scheme + host + port origin pinned for every request. */
  origin: string;
  protocol: "http:" | "https:";
  hostname: string;
  isPrivateAddress: boolean;
  warnings: SmartHomeWarningCode[];
  warningMessage?: string;
};

const INSECURE_PUBLIC_HTTP_WARNING =
  "Plain HTTP is configured for a non-private address. Your Home Assistant access token will be sent unencrypted over the network; use HTTPS or a private local/VPN address.";

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT / Tailscale)
  return false;
}

function isPrivateIpv6(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().split("%")[0] ?? "";
  if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") return true;
  // IPv4-mapped IPv6 addresses, e.g. ::ffff:192.168.1.10 or ::ffff:c0a8:010a
  if (ip.startsWith("::ffff:")) {
    const tail = ip.slice("::ffff:".length);
    if (isIP(tail) === 4) return isPrivateIpv4(tail);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1]!, 16);
      const lo = parseInt(hexMatch[2]!, 16);
      return isPrivateIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
    }
  }
  const firstHextet = ip.split(":")[0] ?? "";
  if (firstHextet) {
    const value = parseInt(firstHextet, 16);
    if (Number.isFinite(value)) {
      if ((value & 0xfe00) === 0xfc00) return true; // fc00::/7 (Unique Local)
      if ((value & 0xffc0) === 0xfe80) return true; // fe80::/10 (Link-local)
    }
  }
  return false;
}

/** True when hostname is loopback, RFC 1918, ULA, link-local, CGNAT/VPN, or a local DNS suffix. */
export function isPrivateSmartHomeHost(rawHostname: string): boolean {
  const stripped = rawHostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!stripped) return false;
  const ipVersion = isIP(stripped);
  if (ipVersion === 4) return isPrivateIpv4(stripped);
  if (ipVersion === 6) return isPrivateIpv6(stripped);
  if (stripped === "localhost") return true;
  if (
    stripped.endsWith(".localhost") ||
    stripped.endsWith(".local") ||
    stripped.endsWith(".lan") ||
    stripped.endsWith(".home.arpa") ||
    stripped.endsWith(".internal")
  ) {
    return true;
  }
  // Single-label local hostnames (e.g. "homeassistant") resolve on the local network/search domain.
  return !stripped.includes(".");
}

/** Validates and normalizes the owner's single Home Assistant base URL. */
export function validateSmartHomeBaseUrl(raw: string): ValidatedSmartHomeUrl {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || hasControlCharacters(trimmed)) {
    throw new Error("Invalid Home Assistant URL.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid Home Assistant URL. Use http:// or https:// with a valid host.");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Home Assistant URL must use http:// or https://.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Home Assistant URL must not include embedded credentials.");
  }
  if (parsed.search || parsed.hash) {
    throw new Error("Home Assistant base URL must not include query parameters or fragments.");
  }
  if (!parsed.hostname) {
    throw new Error("Home Assistant URL must include a hostname.");
  }
  // Strip trailing slashes from pathname while preserving any optional reverse-proxy prefix.
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const baseUrl = `${parsed.origin}${cleanPath}`;
  const isPrivateAddress = isPrivateSmartHomeHost(parsed.hostname);
  const warnings: SmartHomeWarningCode[] =
    parsed.protocol === "http:" && !isPrivateAddress ? ["insecure_public_http"] : [];
  return {
    baseUrl,
    origin: parsed.origin,
    protocol: parsed.protocol,
    hostname: parsed.hostname,
    isPrivateAddress,
    warnings,
    ...(warnings.length ? { warningMessage: INSECURE_PUBLIC_HTTP_WARNING } : {}),
  };
}

/** Resolves a redirect Location header and refuses any redirect to a different origin. */
export function resolveSameOriginRedirect(
  savedOrigin: string,
  currentUrl: string,
  locationHeader: string | null,
): string {
  if (!locationHeader || !locationHeader.trim() || hasControlCharacters(locationHeader)) {
    throw new Error("Home Assistant returned a redirect without a valid destination.");
  }
  let resolved: URL;
  try {
    resolved = new URL(locationHeader.trim(), currentUrl);
  } catch {
    throw new Error("Home Assistant returned an invalid redirect destination.");
  }
  if (resolved.origin !== savedOrigin) {
    throw new Error(
      "Home Assistant redirected to a different origin; request refused to protect your access token.",
    );
  }
  return resolved.toString();
}
