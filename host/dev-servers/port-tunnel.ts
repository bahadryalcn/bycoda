import { isInterfaceAddress } from "./link-target";

export type PortTarget = {
  mode: "port";
  port: number;
  tls: boolean;
  address?: string;
} & ({ alias: string; local?: never } | { local: number; alias?: never });

function validPort(text: string | null) {
  return text && /^\d{1,5}$/.test(text) && +text > 0 && +text <= 65535 ? +text : undefined;
}

export function parsePortTarget(
  params: URLSearchParams,
  validAlias: (alias: string) => boolean,
): PortTarget | null {
  const keys = [...params.keys()];
  if (
    new Set(keys).size !== keys.length ||
    keys.some((key) => !["mode", "port", "tls", "address", "alias", "local"].includes(key))
  )
    return null;
  const port = validPort(params.get("port"));
  const tls = params.get("tls");
  const address = params.get("address");
  if (!port || (tls !== "0" && tls !== "1") || (address !== null && !isInterfaceAddress(address)))
    return null;
  const target = { mode: "port" as const, port, tls: tls === "1", ...(address ? { address } : {}) };
  const alias = params.get("alias");
  if (alias !== null)
    return !params.has("local") && validAlias(alias) ? { ...target, alias } : null;
  const local = validPort(params.get("local"));
  return local ? { ...target, local } : null;
}

const loopback = /^(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|\[::1\])$/i;
function localOrigin(value: string, alias?: string) {
  const match = /^https?:\/\/([^:/?#]+|\[::1\])(?::(\d+))?$/i.exec(value);
  if (!match || (match[2] && !validPort(match[2]))) return false;
  return alias ? match[1].toLowerCase() === alias : loopback.test(match[1]);
}

export type Viewer = { target: PortTarget; host: string; upgraded?: boolean };

function aliasReferrer(value: string, alias: string) {
  return URL.parse(value)?.hostname === alias;
}

/** Apps that pick a tenant from `name.localhost` must keep seeing that name. */
export function serverName({ target, host }: Viewer) {
  return !target.alias && host.endsWith(".localhost") ? host : "localhost";
}

export function acceptHead(
  viewer: Viewer,
  method: string,
  headers: { lower: string; value: string }[],
) {
  const { target } = viewer;
  const values = (key: string) =>
    headers.filter(({ lower }) => lower === key).map(({ value }) => value);
  const hosts = values("host");
  if (hosts.length !== 1) return false;
  const authority = hosts[0].toLowerCase();
  const port = target.local ?? target.port;
  const suffix = ":" + port;
  const host = authority.endsWith(suffix)
    ? authority.slice(0, -suffix.length)
    : port === 80
      ? authority
      : "";
  if (target.alias ? host !== target.alias : !loopback.test(host)) return false;
  const origins = values("origin");
  // The phone's page script also runs in third-party frames, so both viewers need this guard.
  if (origins.length > 1 || origins.some((value) => !localOrigin(value, target.alias)))
    return false;
  const site = values("sec-fetch-site");
  // WebViews send no `Sec-Fetch-Site` to the phone's plain HTTP alias, so a foreign frame's
  // request without `Origin` shows only in its referrer.
  if (target.alias && values("referer").some((value) => !aliasReferrer(value, target.alias)))
    return false;
  if (
    site.length > 1 ||
    (site[0]?.toLowerCase() === "cross-site" &&
      !(
        method === "GET" &&
        values("sec-fetch-mode").join().toLowerCase() === "navigate" &&
        values("sec-fetch-dest").join().toLowerCase() === "document"
      ))
  )
    return false;
  if (!viewer.host) viewer.host = host;
  return true;
}

export function rewriteUrl(value: string, viewer: Viewer, reverse = false) {
  const { target, host } = viewer;
  const match = /^(https?):\/\/(\[[^\]]+\]|[^:/?#@]+)(?::(\d+))?([/?#].*)?$/i.exec(value);
  if (!match) return value;
  const [, scheme, name, text, tail = ""] = match;
  const port = Number(text || (scheme.toLowerCase() === "https" ? 443 : 80));
  const local = target.local ?? target.port;
  const own = name.toLowerCase() === host;
  if (!own && !(reverse && /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(name))) return value;
  const server = serverName(viewer);
  const shown = own || server === "localhost" ? host : name;
  const same = port === (reverse ? target.port : local);
  const protocol = same ? (!reverse && target.tls ? "https" : "http") : scheme;
  const destination = same ? (reverse ? local : target.port) : port;
  const suffix = destination === (protocol === "https" ? 443 : 80) ? "" : ":" + destination;
  return protocol + "://" + (reverse ? shown : server) + suffix + tail;
}
