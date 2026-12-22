import { connect, isIP } from "node:net";
import type { LinkTarget } from "../../src/shared/model/host-contracts/dev-servers";
import { currentHostname, currentNetworkInterfaces } from "../mobile/mobile-network";
import { tailscaleDnsName } from "../tunnels/tailscale-funnel";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";

/** `tailscale status` can take over a second cold on Windows; the name rarely changes. */
const TAILNET_WAIT_MS = 2_000;
const TAILNET_CACHE_MS = 60_000;

const normalize = (name: string) =>
  name
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");
const canonicalIp = (ip: string) =>
  isIP(ip) === 6 ? normalize(new URL("http://[" + ip + "]").hostname) : ip;

export function isInterfaceAddress(ip: string) {
  if (!isIP(ip) || ip.includes("%")) return false;
  const address = canonicalIp(ip);
  return Object.values(currentNetworkInterfaces()).some((entries) =>
    entries?.some((entry) => canonicalIp(entry.address.split("%")[0]) === address),
  );
}

let pending: Promise<string | undefined> | undefined;
let tailnet: { name: string; at: number } | undefined;
async function ownTailnet(name: string) {
  if (!name.endsWith(".ts.net")) return false;
  if (tailnet && elapsedSince(tailnet.at) < TAILNET_CACHE_MS) return tailnet.name === name;
  pending ??= tailscaleDnsName()
    .then((dns) => {
      if (dns) tailnet = { name: normalize(dns), at: monotonicNow() };
      return dns;
    })
    .catch(() => undefined)
    .finally(() => {
      pending = undefined;
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const dns = await Promise.race([
      pending,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), TAILNET_WAIT_MS);
      }),
    ]);
    return !!dns && normalize(dns) === name;
  } finally {
    clearTimeout(timer);
  }
}

/** `own` binds the connection to that address, so it can never reach another computer that took it. */
function probe(host: string, port: number, own = false) {
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host, port, ...(own ? { localAddress: host } : {}) });
    const finish = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.setTimeout(1000, () => finish(false));
  });
}

export async function linkTarget(
  input: string,
  ownPort: (port: number) => boolean,
  enabled: () => boolean,
): Promise<LinkTarget> {
  const invalid = { kind: "blocked", reason: "invalid" } as const;
  const disabled = { kind: "blocked", reason: "disabled" } as const;
  const url = URL.parse(input);
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    /^https?:\/\/[^/?#]*@/i.test(input.trim())
  )
    return invalid;
  const tls = url.protocol === "https:";
  const port = Number(url.port || (tls ? 443 : 80));
  if (!port) return invalid;
  const name = normalize(url.hostname);
  const machine = normalize(currentHostname());
  const loopback =
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name === "::1" ||
    name === "::" ||
    name === "0.0.0.0" ||
    (isIP(name) === 4 && name.startsWith("127.")) ||
    /^::ffff:7f[0-9a-f]{2}:/.test(name);
  const specific = !loopback && isInterfaceAddress(name);
  if (
    !loopback &&
    !specific &&
    name !== machine &&
    name !== machine + ".local" &&
    !(await ownTailnet(name))
  )
    return { kind: "external" };
  if (ownPort(port)) return { kind: "blocked", reason: "own-port" };
  if (!enabled()) return disabled;
  const direct = specific && probe(name, port, true);
  const families = [probe("127.0.0.1", port), probe("::1", port)];
  // A refused loopback connection takes about two seconds on Windows: the first answer counts.
  const local = await Promise.any(
    families.map(async (family) => (await family) || Promise.reject(new Error("refused"))),
  ).catch(() => false);
  const listening = local || (await direct);
  if (!enabled()) return disabled;
  return {
    kind: "tunnel",
    port,
    tls,
    listening,
    ...(specific && !local ? { address: name } : {}),
  };
}
