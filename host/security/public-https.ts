import { lookup } from "node:dns/promises";
import type { IncomingHttpHeaders } from "node:http";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";

const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  // Azure answers its machine metadata on this otherwise public address.
  ["168.63.129.16", 32],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["192.88.99.0", 24],
  ["224.0.0.0", 3],
] as const)
  blockedV4.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [
  ["::", 96],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["64:ff9b:1::", 48],
  ["100::", 64],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const)
  blockedV6.addSubnet(address, prefix, "ipv6");

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  return (
    family !== 0 &&
    (family !== 6 || globalV6.check(address, "ipv6")) &&
    !(family === 4 ? blockedV4.check(address, "ipv4") : blockedV6.check(address, "ipv6"))
  );
}

export type PinnedAddress = { address: string; family: number };

/** One address of a host whose every address is public; otherwise throws `refusal`. */
export async function publicAddress(
  hostname: string,
  signal: AbortSignal,
  refusal: string,
): Promise<PinnedAddress> {
  signal.throwIfAborted();
  const addresses = await Promise.race([
    lookup(hostname.replace(/^\[|\]$/g, ""), { all: true, verbatim: true }),
    new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
    ),
  ]);
  signal.throwIfAborted();
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address)))
    throw new Error(refusal);
  return addresses[0]!;
}

export type PinnedReply = { status: number; headers: IncomingHttpHeaders; body: Buffer };

/**
 * One GET to the validated address, so a second DNS answer cannot redirect the connection. It
 * follows no redirect: the caller checks the next URL and resolves its address again. The body is
 * read only where `readable` accepts the answer, and is empty otherwise.
 */
export function pinnedGet(
  url: URL,
  address: PinnedAddress,
  options: {
    headers: Record<string, string>;
    signal: AbortSignal;
    maxBytes: number;
    tooLarge: string;
    readable: (status: number, headers: IncomingHttpHeaders) => boolean;
  },
): Promise<PinnedReply> {
  return new Promise((resolve, reject) => {
    let answered = false;
    const outgoing = request(
      url,
      {
        method: "GET",
        signal: options.signal,
        agent: false,
        family: address.family,
        headers: options.headers,
        lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
      },
      (response) => {
        answered = true;
        const status = response.statusCode ?? 0;
        const finish = (body: Buffer) => resolve({ status, headers: response.headers, body });
        if (!options.readable(status, response.headers)) {
          response.destroy();
          finish(Buffer.alloc(0));
          return;
        }
        let size = 0;
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > options.maxBytes) {
            reject(new Error(options.tooLarge));
            response.destroy();
          } else chunks.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => finish(Buffer.concat(chunks)));
      },
    );
    outgoing.on("error", reject);
    // A "101 Upgrade" answer closes the request with neither a response nor an error.
    outgoing.on("close", () => {
      if (!answered) reject(new Error("The server closed the connection without an answer."));
    });
    outgoing.end();
  });
}

/** Where a redirect answer points, or undefined for any other answer. Empty when it names nothing. */
export const redirectLocation = ({ status, headers }: PinnedReply): string | undefined =>
  [301, 302, 303, 307, 308].includes(status) ? (headers.location ?? "") : undefined;
