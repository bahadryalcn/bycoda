import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  NEARBY_PAIR_PATH,
  NEARBY_PAIR_TTL_MS,
  NEARBY_PAIR_VERSION,
  NEARBY_VALUE,
  nearbyCode,
  nearbyCommitment,
  type NearbyPlatform,
  type NearbyRequest,
  type NearbyStarted,
  type NearbyStatus,
} from "../../src/integrations/nearby-pair";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type { DesktopAccessStatus } from "../security/desktop-tls";

const MAX_BODY_BYTES = 2_048;
const MAX_SEALED_LENGTH = 8_192;
const MAX_REQUESTS = 8;
const RATE_WINDOW_MS = 60_000;
const MAX_STARTS_PER_PEER = 6;
const MAX_STARTS = 30;
/** After a Deny, the same address cannot ask again for this long. */
const DENIED_COOLDOWN_MS = 60_000;
const PLATFORMS: readonly unknown[] = ["windows", "macos", "linux"];
// oxlint-disable-next-line bycoda/safe-timestamp-render -- only takes this Host's own clock, never input
const iso = (at: number) => new Date(at).toISOString();

type Entry = {
  id: string;
  nonce: string;
  commitment: string;
  caPin: string;
  name: string;
  platform: NearbyPlatform;
  address: string;
  createdAt: number;
  expiresAt: number;
  /** Set by the reveal; only then does the owner see the request. */
  publicKey?: string;
  code?: string;
  answer?: { state: "denied" } | Extract<NearbyStatus, { state: "sealed" }>;
};

export class NearbyRequestError extends Error {
  constructor(
    message: string,
    readonly httpStatus = 400,
  ) {
    super(message);
    this.name = "NearbyRequestError";
  }
}

/** A name another computer chose: one short line without control or direction characters. */
function requesterName(value: unknown): string {
  const name =
    typeof value === "string" && value.length <= 400
      ? value
          .replace(/\p{C}+/gu, " ")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  if (!name) throw new NearbyRequestError("Invalid computer name.");
  return truncateGraphemes(name, 60);
}

export type NearbyRequestsOptions = {
  environmentId: string;
  access: () => Promise<DesktopAccessStatus>;
  /** The private address behind a relayed connection; undefined for any other connection. */
  peerOf: (port: number | undefined) => string | undefined;
  now?: () => number;
};

/**
 * Connection requests from computers on this network or tailnet. They grant nothing: the owner
 * compares the code and allows one in the desktop app, which seals a normal one-time pairing
 * ticket to the requester's key. Requests live in memory for two minutes and are accepted only
 * from the private desktop listener, never from a public tunnel.
 */
export class NearbyRequests {
  private readonly entries = new Map<string, Entry>();
  private readonly starts = new Map<string, number[]>();
  private readonly denied = new Map<string, number>();

  constructor(private readonly options: NearbyRequestsOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private prune(): void {
    const now = this.now();
    for (const entry of this.entries.values())
      if (entry.expiresAt <= now) this.entries.delete(entry.id);
    for (const [address, until] of this.denied) if (until <= now) this.denied.delete(address);
    for (const [address, times] of this.starts) {
      const recent = times.filter((time) => now - time < RATE_WINDOW_MS);
      if (recent.length) this.starts.set(address, recent);
      else this.starts.delete(address);
    }
  }

  private async start(address: string, input: Record<string, unknown>): Promise<NearbyStarted> {
    const { commitment, platform } = input;
    if (
      input.version !== NEARBY_PAIR_VERSION ||
      typeof commitment !== "string" ||
      !NEARBY_VALUE.test(commitment) ||
      !PLATFORMS.includes(platform)
    )
      throw new NearbyRequestError("Invalid connection request.");
    const name = requesterName(input.name);
    const access = await this.options.access();
    if (access.state !== "ready" || !access.caPin)
      throw new NearbyRequestError("This computer does not accept connections.", 403);
    this.prune();
    const now = this.now();
    const recent = this.starts.get(address) ?? [];
    const total = [...this.starts.values()].reduce((count, times) => count + times.length, 0);
    if (this.denied.has(address) || recent.length >= MAX_STARTS_PER_PEER || total >= MAX_STARTS)
      throw new NearbyRequestError("Too many requests. Try again shortly.", 429);
    // A computer that asks again gave up on its earlier request.
    for (const entry of this.entries.values())
      if (entry.address === address) this.entries.delete(entry.id);
    if (this.entries.size >= MAX_REQUESTS)
      throw new NearbyRequestError("Too many requests. Try again shortly.", 429);
    this.starts.set(address, [...recent, now]);
    const entry: Entry = {
      id: randomBytes(32).toString("base64url"),
      nonce: randomBytes(32).toString("base64url"),
      commitment,
      caPin: access.caPin,
      name,
      platform: platform as NearbyPlatform,
      address,
      createdAt: now,
      expiresAt: now + NEARBY_PAIR_TTL_MS,
    };
    this.entries.set(entry.id, entry);
    return {
      id: entry.id,
      nonce: entry.nonce,
      environmentId: this.options.environmentId,
      caPin: entry.caPin,
      expiresAt: iso(entry.expiresAt),
    };
  }

  private owned(address: string, id: unknown): Entry | undefined {
    this.prune();
    const entry = typeof id === "string" ? this.entries.get(id) : undefined;
    return entry?.address === address ? entry : undefined;
  }

  private reveal(address: string, input: Record<string, unknown>): NearbyStatus {
    const entry = this.owned(address, input.id);
    if (!entry) return { state: "expired" };
    const { publicKey, nonce } = input;
    if (
      entry.publicKey ||
      typeof publicKey !== "string" ||
      !NEARBY_VALUE.test(publicKey) ||
      typeof nonce !== "string" ||
      !NEARBY_VALUE.test(nonce) ||
      nearbyCommitment(publicKey, nonce) !== entry.commitment
    ) {
      // One guess per commitment.
      this.entries.delete(entry.id);
      throw new NearbyRequestError("Connection request refused.", 403);
    }
    entry.publicKey = publicKey;
    entry.code = nearbyCode(
      { ...entry, environmentId: this.options.environmentId },
      { publicKey, nonce },
    );
    return { state: "pending" };
  }

  private status(address: string, id: unknown): NearbyStatus {
    const entry = this.owned(address, id);
    return entry ? (entry.answer ?? { state: "pending" }) : { state: "expired" };
  }

  private cancel(address: string, id: unknown): NearbyStatus {
    const entry = this.owned(address, id);
    if (entry) this.entries.delete(entry.id);
    return { state: "expired" };
  }

  /** Requests the owner has not answered yet, oldest first. */
  list(): NearbyRequest[] {
    this.prune();
    return [...this.entries.values()].flatMap((entry) =>
      entry.publicKey && entry.code && !entry.answer
        ? [
            {
              id: entry.id,
              name: entry.name,
              platform: entry.platform,
              address: entry.address,
              code: entry.code,
              publicKey: entry.publicKey,
              createdAt: iso(entry.createdAt),
              expiresAt: iso(entry.expiresAt),
            },
          ]
        : [],
    );
  }

  /** The owner's answer: a sealed ticket, or a refusal when there is none. */
  answer(input: Record<string, unknown>): { answered: true } {
    this.prune();
    const { id, desktopPublicKey, sealed } = input;
    const entry = typeof id === "string" ? this.entries.get(id) : undefined;
    if (!entry?.publicKey || entry.answer)
      throw new Error("This computer is no longer waiting. Ask it to try again.");
    if (input.deny === true) {
      entry.answer = { state: "denied" };
      this.denied.set(entry.address, this.now() + DENIED_COOLDOWN_MS);
      return { answered: true };
    }
    if (
      typeof desktopPublicKey !== "string" ||
      !NEARBY_VALUE.test(desktopPublicKey) ||
      typeof sealed !== "string" ||
      sealed.length > MAX_SEALED_LENGTH ||
      !/^[A-Za-z0-9_-]+$/.test(sealed)
    )
      throw new Error("Invalid connection answer.");
    entry.answer = { state: "sealed", desktopPublicKey, sealed };
    return { answered: true };
  }

  async handle(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    if (!request.url?.startsWith(NEARBY_PAIR_PATH)) return false;
    const action = request.url.slice(NEARBY_PAIR_PATH.length);
    const reply = (status: number, body: unknown) => {
      if (!response.destroyed) response.writeHead(status).end(JSON.stringify(body));
    };
    try {
      const address = this.options.peerOf(request.socket.remotePort);
      if (!address || request.method !== "POST" || request.headers.origin !== undefined)
        throw new NearbyRequestError("Unsupported request origin or route", 403);
      const input = await readBody(request);
      const result =
        action === "start"
          ? await this.start(address, input)
          : action === "reveal"
            ? this.reveal(address, input)
            : action === "status"
              ? this.status(address, input.id)
              : action === "cancel"
                ? this.cancel(address, input.id)
                : undefined;
      if (!result) throw new NearbyRequestError("Unsupported request origin or route", 403);
      reply(200, { result });
    } catch (error) {
      const known = error instanceof NearbyRequestError;
      if (!request.complete) request.resume();
      reply(known ? error.httpStatus : 400, {
        error: known ? error.message : "Connection request failed.",
      });
    }
    return true;
  }
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) throw new NearbyRequestError("The request is too large.", 413);
    chunks.push(buffer);
  }
  let input: unknown;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new NearbyRequestError("Invalid connection request.");
  }
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new NearbyRequestError("Invalid connection request.");
  return input as Record<string, unknown>;
}
