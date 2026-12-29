import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { DEVICE_PROOF_HEADER, DEVICE_PROOF_MAX_BYTES } from "../../src/integrations/device-proof";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { randomBytes } from "node:crypto";
import {
  isLanAddress,
  isTailnetAddress,
  MOBILE_LAN_MAX_BYTES,
  MOBILE_LAN_MAX_WIRE_BYTES,
  MOBILE_LAN_WINDOW_MS,
  type MobileAccessMode,
} from "../../src/integrations/mobile-lan";
import type { MobileAccessStatus } from "../../src/integrations/mobile-access";
import { createLanIdentity, openLanRequest } from "./mobile-lan-crypto";
import { ownerRpcDeadlineMs } from "../server/owner-rpc";
import type { Socket } from "node:net";
import { MOBILE_INGRESS_HEADER } from "../security/ingress";
import { createMobileWssGateway } from "../security/mobile-wss";
import { GATEWAY_ADMISSION, OVER_CAPACITY_HTTP_RESPONSE } from "../security/gateway-admission";
import type { MobileTlsAuthority, MobileTlsMaterial } from "../security/mobile-tls";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import {
  currentHostname,
  currentNetworkInterfaces,
  invalidateNetworkInterfaces,
  type NetworkInterfaces,
  defaultRouteAddress,
  knownDefaultRouteAddress,
  windowsNetworkHint,
} from "./mobile-network";

/** Adapters that only reach this computer's own VMs, containers or a VPN, including
 * Linux and macOS bridges (Docker user networks `br-<12 hex>`, libvirt, LXD, Podman/CNI,
 * VMware `vmnet*`, macOS `bridge1xx`). Named bridges such as `br-lan` stay: they are
 * often the real home-network interface. */
const VIRTUAL_INTERFACE =
  /virtual|vethernet|docker|wsl|vpn|vmware|vbox|hyper-v|^br-[0-9a-f]{12}$|virbr|lxdbr|podman|^cni|^vmnet|^bridge1\d\d/i;
export function localMobileAddresses(
  interfaces = currentNetworkInterfaces(),
  preferred = knownDefaultRouteAddress(),
): string[] {
  return reachableAddresses(interfaces, preferred).filter(isLanAddress);
}
/** This machine's home-network and Tailscale (100.64.0.0/10) IPv4 addresses, which
 * a client may learn as other ways to reach it. Hints only: a client proves each
 * one (host key, environment id) before using it. Virtual adapters are left out:
 * another computer cannot reach them. */
export function reachableAddresses(
  interfaces: NetworkInterfaces = currentNetworkInterfaces(),
  preferred = knownDefaultRouteAddress(),
): string[] {
  const lan: string[] = [];
  const tailnet: string[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") continue;
      // Tailscale on Windows reports its address as a /32, so the point-to-point VPN
      // filter below applies to home-network addresses only.
      if (isTailnetAddress(entry.address)) tailnet.push(entry.address);
      else if (
        isLanAddress(entry.address) &&
        entry.netmask !== "255.255.255.255" &&
        !VIRTUAL_INTERFACE.test(name)
      )
        lan.push(entry.address);
    }
  }
  lan.sort((a, b) => Number(b === preferred) - Number(a === preferred));
  return [...new Set([...lan, ...tailnet])];
}
/** This machine's Tailscale IPv4 addresses: the only ones the tailnet listener binds. */
export function tailnetMobileAddresses(
  interfaces = currentNetworkInterfaces(),
  preferred = knownDefaultRouteAddress(),
): string[] {
  return reachableAddresses(interfaces, preferred).filter(isTailnetAddress);
}
function interfaceForAddress(address: string): string | undefined {
  return Object.entries(currentNetworkInterfaces()).find(([, entries]) =>
    (entries ?? []).some(
      (entry) => !entry.internal && entry.family === "IPv4" && entry.address === address,
    ),
  )?.[0];
}
function addressForInterface(
  name: string,
  accepts: (address: string) => boolean,
): string | undefined {
  return (currentNetworkInterfaces()[name] ?? []).find(
    (entry) => !entry.internal && entry.family === "IPv4" && accepts(entry.address),
  )?.address;
}

/** A gateway failure with its own status, so a phone can tell a retryable one from a
 * rejection. Retry: 429, 502, 504. Fix first: 400 `clock-skew` (set the phone clock),
 * 413 (send less). Re-pair or re-scan: 403, which covers anything that fails decryption,
 * authentication, the boot epoch or replay protection. */
class LanFailure extends Error {
  constructor(
    readonly status: 400 | 413 | 502 | 504,
    readonly code: string,
  ) {
    super(code);
  }
}

const UPSTREAM_DEFAULT_MS = 180_000;
/** Slack past the Host's own deadline, so its `HOST_RPC_DEADLINE` answer reaches the phone instead of a bare 504. */
const UPSTREAM_DEADLINE_GRACE_MS = 30_000;
/**
 * Socket budget for one upstream call, read from the authenticated RPC body. A normal method
 * keeps 180 s; a long owner method gets its Host deadline plus the grace; a method the Host
 * bounds itself (Infinity) gets no gateway timer, so 0 disables the socket timeout.
 */
function upstreamBudgetMs(path: string, body: string): number {
  if (path !== "/rpc") return UPSTREAM_DEFAULT_MS;
  let call: { method?: unknown; params?: unknown } = {};
  try {
    const parsed: unknown = JSON.parse(body);
    if (parsed && typeof parsed === "object") call = parsed;
  } catch {
    return UPSTREAM_DEFAULT_MS;
  }
  const params =
    call.params && typeof call.params === "object" && !Array.isArray(call.params)
      ? (call.params as Record<string, unknown>)
      : {};
  const deadline = ownerRpcDeadlineMs(String(call.method), params);
  if (!Number.isFinite(deadline)) return 0;
  return Math.max(UPSTREAM_DEFAULT_MS, deadline + UPSTREAM_DEADLINE_GRACE_MS);
}

async function boundedBody(request: IncomingMessage): Promise<string> {
  if (Number(request.headers["content-length"]) > MOBILE_LAN_MAX_WIRE_BYTES)
    throw new LanFailure(413, "request-too-large");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MOBILE_LAN_MAX_WIRE_BYTES) throw new LanFailure(413, "request-too-large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** The LAN listener exposes only encrypted envelopes; owner RPC stays loopback. */
export function createLanGateway(
  identity: ReturnType<typeof createLanIdentity>,
  environmentId: string,
  getPort: () => number,
  /** Per-boot secret that marks forwarded requests as the phone listener's. */
  ingressSecret?: string,
) {
  const seen = new Map<string, number>();
  const epoch = randomBytes(32).toString("hex");
  let pending = 0;
  const server = createServer(
    { requestTimeout: 180_000, headersTimeout: 10_000, maxHeaderSize: 8192 },
    async (request, response) => {
      response.setHeader("Content-Type", "application/json");
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("X-Content-Type-Options", "nosniff");
      const deny = () => {
        if (!response.destroyed)
          response.writeHead(403).end('{"error":"Mobile LAN request rejected."}');
      };
      const fail = (failure: LanFailure) => {
        if (!response.destroyed)
          response
            .writeHead(failure.status)
            .end(JSON.stringify({ error: "Mobile LAN request failed.", code: failure.code }));
      };
      // The public boot challenge prevents replay across listener restarts.
      if (
        request.method === "GET" &&
        request.url === "/mobile/lan/hello" &&
        request.headers.origin === undefined &&
        request.headers.authorization === undefined
      ) {
        response.end(JSON.stringify({ version: 1, epoch }));
        return;
      }
      if (
        request.method !== "POST" ||
        request.url !== "/mobile/lan" ||
        request.headers.origin !== undefined ||
        request.headers.authorization !== undefined ||
        request.headers["content-type"]?.split(";")[0].trim() !== "application/json"
      ) {
        request.resume();
        deny();
        return;
      }
      if (pending >= 16) {
        request.resume();
        response.setHeader("Retry-After", "1");
        response.writeHead(429).end('{"error":"Mobile LAN is busy."}');
        return;
      }
      pending++;
      try {
        const opened = openLanRequest(
          JSON.parse(await boundedBody(request)),
          identity,
          environmentId,
        );
        const input = opened.input;
        const now = Date.now();
        for (const [id, expiry] of seen) if (expiry <= now) seen.delete(id);
        if (
          !input ||
          typeof input !== "object" ||
          input.epoch !== epoch ||
          !Number.isFinite(input.time)
        )
          throw new Error("Invalid request");
        // The envelope is already authenticated here, so naming the skew reveals nothing.
        if (Math.abs(now - input.time) > MOBILE_LAN_WINDOW_MS)
          throw new LanFailure(400, "clock-skew");
        if (
          seen.has(opened.envelope.id) ||
          seen.size >= 10_000 ||
          !["/rpc", "/mobile/pairing/redeem"].includes(input.path) ||
          typeof input.body !== "string" ||
          Buffer.byteLength(input.body) > MOBILE_LAN_MAX_BYTES ||
          (input.path === "/rpc" &&
            (typeof input.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input.token))) ||
          (input.path === "/mobile/pairing/redeem" && input.token !== undefined) ||
          // Device proof of possession: a compact JWS that only /rpc requests carry.
          (input.proof !== undefined &&
            (input.path !== "/rpc" ||
              typeof input.proof !== "string" ||
              input.proof.length > DEVICE_PROOF_MAX_BYTES ||
              !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(input.proof)))
        )
          throw new Error("Invalid request");
        // Remember before dispatch; a captured write can never execute twice.
        seen.set(opened.envelope.id, now + MOBILE_LAN_WINDOW_MS * 2);
        const budget = upstreamBudgetMs(input.path, input.body);
        const result = await new Promise<{ status: number; body: string }>((resolve, reject) => {
          const upstream = httpRequest(
            {
              hostname: "127.0.0.1",
              port: getPort(),
              path: input.path,
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "Content-Length": Buffer.byteLength(input.body),
                ...(input.token ? { Authorization: `Bearer ${input.token}` } : {}),
                // The gateway only relays the client's proof; the Host verifies it.
                ...(input.proof ? { [DEVICE_PROOF_HEADER]: input.proof } : {}),
                // Marks this as the phone listener, so the Host never takes it for this computer.
                ...(ingressSecret ? { [MOBILE_INGRESS_HEADER]: ingressSecret } : {}),
              },
            },
            (reply) => {
              let size = 0;
              const chunks: Buffer[] = [];
              reply.on("data", (chunk: Buffer) => {
                size += chunk.length;
                if (size > MOBILE_LAN_MAX_BYTES)
                  upstream.destroy(new LanFailure(413, "response-too-large"));
                else chunks.push(chunk);
              });
              reply.on("error", () => reject(new LanFailure(502, "upstream-failed")));
              reply.on("end", () =>
                resolve({
                  status: reply.statusCode ?? 502,
                  body: Buffer.concat(chunks).toString("utf8"),
                }),
              );
            },
          );
          const disconnect = () => {
            if (!response.writableEnded) upstream.destroy(new Error("Disconnected"));
          };
          response.once("close", disconnect);
          upstream.once("close", () => response.off("close", disconnect));
          if (budget > 0)
            upstream.setTimeout(budget, () =>
              upstream.destroy(new LanFailure(504, "upstream-timeout")),
            );
          upstream.on("error", (error) =>
            reject(error instanceof LanFailure ? error : new LanFailure(502, "upstream-failed")),
          );
          upstream.end(input.body);
        });
        if (!response.destroyed) response.end(JSON.stringify(opened.seal(result)));
      } catch (error) {
        if (error instanceof LanFailure) fail(error);
        else deny();
      } finally {
        pending--;
      }
    },
  );
  // Admission happens per TCP socket: plain HTTP lets a 429 reach sockets past the cap
  // instead of Node dropping them silently. Only the reserve is answered, the rest are destroyed.
  const admitted = new Set<Socket>();
  const rejecting = new Set<Socket>();
  server.maxConnections = GATEWAY_ADMISSION.maxAdmitted + GATEWAY_ADMISSION.rejectReserve;
  server.on("connection", (socket) => {
    socket.on("error", () => socket.destroy());
    if (admitted.size < GATEWAY_ADMISSION.maxAdmitted) {
      admitted.add(socket);
      socket.once("close", () => admitted.delete(socket));
    } else if (rejecting.size < GATEWAY_ADMISSION.rejectReserve) {
      rejecting.add(socket);
      socket.once("close", () => rejecting.delete(socket));
      socket.end(OVER_CAPACITY_HTTP_RESPONSE, () => socket.destroy());
    } else socket.destroy();
  });
  return server;
}

// Windows (Hyper-V, WSL, Docker) reserves new blocks of the dynamic range 49152-65535 after
// reboots and network service restarts. An OS-assigned port lands there and later fails with
// EACCES, which moves the endpoint paired phones hold. Paired ports come from below that range.
const STABLE_PORT_FIRST = 20000;
const STABLE_PORT_SPAN = 20000;
const STABLE_PORT_ATTEMPTS = 24;

/** A port chosen from the environment id, so it stays the same across restarts and reinstalls. */
export function stablePortCandidates(environmentId: string, slot: number): number[] {
  let hash = 2166136261;
  for (const char of environmentId) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  const base = hash % STABLE_PORT_SPAN;
  // Even offsets for the plain listener, odd for TLS: the two never pick the same port.
  return Array.from(
    { length: STABLE_PORT_ATTEMPTS },
    (_, index) =>
      STABLE_PORT_FIRST + ((base - (base % 2) + slot + index * 2 * 97) % STABLE_PORT_SPAN),
  );
}

async function listenStablePort(
  listen: (port: number) => Promise<void>,
  environmentId: string,
  slot: number,
) {
  for (const port of stablePortCandidates(environmentId, slot)) {
    try {
      return await listen(port);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EACCES" && code !== "EADDRINUSE") throw error;
    }
  }
  await listen(0);
}

/** The check reads the OS interface list only, so a short period costs nothing and a
 * restored address is served again within one tick. The listener is closed only after
 * this many consecutive polls without the address. */
const ADDRESS_POLL_MS = 5_000;
const ADDRESS_MISSES_BEFORE_CLOSE = 3;

type SavedAccess = {
  key: string;
  enabled: boolean;
  address?: string;
  port?: number;
  tlsPort?: number;
  interfaceName?: string;
  /** Turned on by phone access being in use, not by the owner: closes when it no longer is. */
  automatic?: boolean;
};
export type MobileLanTlsOptions = {
  tlsAuthority: MobileTlsAuthority;
  ingressSecret?: string;
  makeWssGateway?: typeof createMobileWssGateway;
};
export class MobileLanAccess {
  private saved?: SavedAccess;
  private identity?: ReturnType<typeof createLanIdentity>;
  private gateway?: ReturnType<typeof createLanGateway>;
  private wssGateway?: ReturnType<typeof createMobileWssGateway>;
  private tlsBootstrap?: MobileAccessStatus["tls"];
  private tlsExpiresAt?: number;
  private renewal?: ReturnType<typeof setTimeout>;
  private renewalOwner?: object;
  private loading?: Promise<void>;
  private operation?: Promise<MobileAccessStatus>;
  private addressTimer?: ReturnType<typeof setInterval>;
  private missedPolls = 0;
  /** Consecutive polls that saw the preferred address again while bound to another. */
  private returnPolls = 0;
  private preferredMissing = false;
  private disabling?: Promise<MobileAccessStatus>;
  /** Owner offs so far: an on queued before one is superseded by it. */
  private offs = 0;
  private addressCheck?: Promise<void>;
  private notice?: string;
  private disposed = false;
  /** A damaged state file may have held an off, so nothing turns on by itself over it. */
  private unreadable = false;
  private loggedFailure?: string;
  constructor(
    private readonly file: string,
    private readonly environmentId: string,
    private readonly getPort: () => number,
    private readonly addresses = localMobileAddresses,
    private readonly makeGateway = createLanGateway,
    private readonly tlsOptions?: MobileLanTlsOptions,
    /** `tailscale`: the same encrypted phone listener, bound to this machine's tailnet
     * address instead of a home-network one. */
    private readonly mode: MobileAccessMode = "lan",
    /** With no choice saved by the owner, listen while this answers true. */
    private readonly inUse?: () => Promise<boolean>,
  ) {
    this.accepts = mode === "tailscale" ? isTailnetAddress : isLanAddress;
    // Both listeners share the stable-port hash but bind different addresses; offset the
    // slots anyway so a saved port never points at the other listener's choice.
    this.slotOffset = mode === "tailscale" ? 2 : 0;
  }
  private readonly accepts: (address: string) => boolean;
  private readonly slotOffset: number;

  private parseSaved(text: string): {
    saved: SavedAccess;
    identity: ReturnType<typeof createLanIdentity>;
  } {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Invalid saved LAN access");
    const saved = parsed as SavedAccess;
    if (
      typeof saved.enabled !== "boolean" ||
      typeof saved.key !== "string" ||
      (saved.address !== undefined &&
        (typeof saved.address !== "string" || !this.accepts(saved.address))) ||
      (saved.interfaceName !== undefined &&
        (typeof saved.interfaceName !== "string" ||
          !saved.interfaceName ||
          saved.interfaceName.length > 256)) ||
      (saved.port !== undefined &&
        (!Number.isInteger(saved.port) || saved.port < 1 || saved.port > 65535)) ||
      (saved.tlsPort !== undefined &&
        (!Number.isInteger(saved.tlsPort) || saved.tlsPort < 1 || saved.tlsPort > 65535)) ||
      (saved.automatic !== undefined && typeof saved.automatic !== "boolean")
    )
      throw new Error("Invalid saved LAN access");
    return { saved, identity: createLanIdentity(saved.key) };
  }
  private load(): Promise<void> {
    if (this.loading) return this.loading;
    const attempt = (async () => {
      const result = await readStateFile(this.file, (text) => this.parseSaved(text));
      // Corrupt state is retained as an evidence copy; phone access starts disabled.
      this.unreadable = result.status === "corrupt";
      if (result.status !== "ok") return;
      this.identity = result.value.identity;
      this.saved = result.value.saved;
    })();
    this.loading = attempt;
    // A rejected load must not be cached forever; let a later call retry.
    attempt.catch(() => {
      if (this.loading === attempt) this.loading = undefined;
    });
    return attempt;
  }
  private async persist(saved: SavedAccess) {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    await writeFileAtomic(this.file, JSON.stringify(saved), { mode: 0o600 });
    this.saved = saved;
  }
  /** Whether phone access is in use, judged from this LAN listener: it is on, or the owner
   * never chose and a phone is paired. A LAN off is taken as "no phone listeners". */
  async usedByPhones(hasPairedPhone: () => Promise<boolean>): Promise<boolean> {
    await this.load();
    if (this.unreadable) return false;
    return this.saved ? this.saved.enabled : await hasPairedPhone();
  }
  listensOn(port: number) {
    return [this.gateway, this.wssGateway].some((gateway) => {
      const bound = gateway?.address();
      return bound && typeof bound !== "string" && bound.port === port;
    });
  }

  async status({ includeNetworkHint = true } = {}): Promise<MobileAccessStatus> {
    await this.load();
    if (this.addresses === localMobileAddresses) await defaultRouteAddress();
    const addresses = this.orderedAddresses();
    const addressInterfaces = Object.fromEntries(
      addresses.flatMap((address) => {
        const name = interfaceForAddress(address);
        return name ? [[address, name]] : [];
      }),
    );
    const active = this.gateway?.address();
    const networkHint = includeNetworkHint
      ? await windowsNetworkHint(
          addressInterfaces[this.boundAddress() ?? this.saved?.address ?? addresses[0]],
        )
      : undefined;
    const ready = active && typeof active !== "string" && addresses.includes(active.address);
    const tlsActive = this.wssGateway?.address();
    const tls =
      ready &&
      tlsActive &&
      typeof tlsActive !== "string" &&
      tlsActive.address === active.address &&
      tlsActive.port === this.saved?.tlsPort &&
      this.tlsExpiresAt !== undefined &&
      this.tlsExpiresAt > Date.now()
        ? this.tlsBootstrap
        : undefined;
    return {
      mode: this.mode,
      state: ready
        ? "ready"
        : this.notice
          ? "unavailable"
          : addresses.length
            ? "setup-required"
            : "unavailable",
      addresses,
      addressInterfaces,
      ...(networkHint ? { networkHint } : {}),
      ...(this.notice ? { reason: this.notice } : {}),
      machineName: currentHostname().slice(0, 120),
      ...(ready
        ? { endpoint: `http://${active.address}:${active.port}`, lanKey: this.identity!.publicKey }
        : {}),
      ...(tls ? { tls } : {}),
    };
  }
  private orderedAddresses(): string[] {
    const addresses = [...this.addresses()];
    const saved = this.saved;
    if (saved?.enabled && saved.address)
      addresses.sort((a, b) => Number(b === saved.address) - Number(a === saved.address));
    return addresses;
  }
  private boundAddress(): string | undefined {
    const active = this.gateway?.address();
    return active && typeof active !== "string" ? active.address : undefined;
  }
  /** The saved address when it is here, else its adapter's current one. The saved choice is
   * the preference; the listener may be on a fallback while that is away. */
  private preferredOf(addresses: string[]): string | undefined {
    const saved = this.saved;
    const onInterface = saved?.interfaceName
      ? addressForInterface(saved.interfaceName, this.accepts)
      : undefined;
    return [saved?.address, onInterface].find((address) => address && addresses.includes(address));
  }
  /** A choice the owner made wins; without one, a listener with `inUse` runs on its own. */
  private isAutomatic(): boolean {
    return !!this.inUse && !this.unreadable && (!this.saved || !!this.saved.automatic);
  }
  async start(): Promise<void> {
    await this.load();
    if (this.disposed || !(this.isAutomatic() || this.saved?.enabled)) return;
    this.watchAddress();
    await this.refresh();
  }
  /** Checks now instead of at the next poll: phone access or a pairing just changed. */
  async refresh(): Promise<void> {
    await this.addressCheck?.catch(() => {});
    await this.check();
  }
  private watchAddress(): void {
    if (this.addressTimer || this.disposed) return;
    this.addressTimer = setInterval(() => void this.check().catch(() => {}), ADDRESS_POLL_MS);
    this.addressTimer.unref?.();
  }
  private check(): Promise<void> {
    if (this.addressCheck) return this.addressCheck;
    if (this.operation || this.disabling || this.disposed) return Promise.resolve();
    const check = this.followAddress();
    this.addressCheck = check;
    void check
      .catch(() => {})
      .finally(() => {
        if (this.addressCheck === check) this.addressCheck = undefined;
      });
    return check;
  }
  /**
   * Keeps the listener on the preferred (saved) address, else any usable one until that returns.
   * Moving ends every phone's WebSocket, so leaving a bound address for another waits for a few
   * polls in a row, and so does settling for a fallback while nothing is bound yet (boot).
   */
  private async followAddress(): Promise<void> {
    await this.load();
    if (this.isAutomatic()) {
      if (!(await this.inUse!())) {
        this.notice = undefined;
        this.missedPolls = 0;
        await this.closeGateway("phone access is not in use");
        return;
      }
      this.watchAddress();
    } else if (!this.saved?.enabled) return;
    if (this.addresses === localMobileAddresses) await defaultRouteAddress();
    const bound = this.boundAddress();
    const lookup = () => {
      const addresses = this.addresses();
      return { addresses, preferred: this.preferredOf(addresses) };
    };
    let { addresses, preferred } = lookup();
    if ((bound && !addresses.includes(bound)) || (!preferred && !this.preferredMissing)) {
      // The interface snapshot is cached for 30 s; one taken during a brief adapter gap must
      // not count as a miss. Re-read for that only: the read blocks the event loop.
      invalidateNetworkInterfaces();
      if (this.addresses === localMobileAddresses) await defaultRouteAddress();
      ({ addresses, preferred } = lookup());
    }
    this.preferredMissing = !preferred;
    const present = bound && addresses.includes(bound) ? bound : undefined;
    let target = preferred;
    if (preferred) {
      this.missedPolls = 0;
      if (present && preferred !== present) {
        if (++this.returnPolls < ADDRESS_MISSES_BEFORE_CLOSE) return;
      }
      this.returnPolls = 0;
    } else {
      this.returnPolls = 0;
      // Already on a fallback that still works: stay.
      if (present) {
        this.missedPolls = 0;
        return;
      }
      target = addresses[0];
      if (!bound && !target) {
        this.missedPolls = 0;
        return;
      }
      const chosen = !!(this.saved?.address || this.saved?.interfaceName);
      if ((bound || chosen) && ++this.missedPolls < ADDRESS_MISSES_BEFORE_CLOSE) return;
      if (!target) {
        this.notice = "The selected mobile network interface is unavailable.";
        await this.closeGateway("no usable address");
        return;
      }
    }
    if (target && bound !== target && !this.disposed) await this.open(target, false);
  }
  /** The owner's request: its outcome is a saved choice. */
  enable(address?: unknown): Promise<MobileAccessStatus> {
    return this.open(address, true);
  }
  private open(address: unknown, byOwner: boolean): Promise<MobileAccessStatus> {
    if (this.disabling)
      return byOwner
        ? this.disabling.catch(() => {}).then(() => this.open(address, true))
        : this.disabling;
    if (this.operation) {
      if (!byOwner) return this.operation;
      const offs = this.offs;
      return this.operation
        .catch(() => {})
        .then(() => (this.offs === offs ? this.open(address, true) : this.status()));
    }
    const operation = (async (): Promise<MobileAccessStatus> => {
      await this.load();
      if (this.disposed) throw new Error("Host is closing");
      if (!byOwner && this.saved?.enabled === false) return this.status();
      const automatic = !byOwner && this.isAutomatic();
      if (this.addresses === localMobileAddresses) await defaultRouteAddress();
      const addresses = this.orderedAddresses();
      const bound = this.boundAddress();
      const selected =
        address ??
        this.preferredOf(addresses) ??
        (bound && addresses.includes(bound) ? bound : addresses[0]);
      // Only an address the owner named replaces the preference.
      const named = byOwner && address !== undefined;
      if (selected === undefined && byOwner) {
        // Turned on while this network is away: bind when an address appears.
        this.identity ??= createLanIdentity();
        await this.persist({
          ...this.saved,
          key: this.identity.encoded,
          enabled: true,
          automatic: undefined,
        });
        this.unreadable = false;
        this.watchAddress();
        return this.status();
      }
      if (typeof selected !== "string" || !this.accepts(selected) || !addresses.includes(selected))
        return this.status();
      if (bound === selected && (!this.tlsOptions || this.wssGateway?.address())) {
        const renamed = named && this.saved?.address !== selected;
        if (this.saved && byOwner && (this.saved.automatic || renamed))
          await this.persist({
            ...this.saved,
            ...(renamed ? this.preference(selected, true) : {}),
            automatic: undefined,
          });
        return this.status();
      }
      this.identity ??= createLanIdentity();
      let material;
      try {
        if (this.tlsOptions) {
          if (this.tlsOptions.tlsAuthority.environmentId !== this.environmentId)
            throw new Error("TLS Host identity changed");
          material = await this.tlsOptions.tlsAuthority.issue([selected]);
        }
      } catch {
        return { mode: this.mode, state: "unavailable", addresses };
      }
      await this.closeGateway("rebinding");
      const gateway = this.makeGateway(
        this.identity,
        this.environmentId,
        this.getPort,
        this.tlsOptions?.ingressSecret,
      );
      let wss: ReturnType<typeof createMobileWssGateway> | undefined;
      let attemptedSavedPort: number | undefined;
      try {
        let portChanged = false;
        const listenSaved = async (
          listen: (port: number) => Promise<void>,
          savedPort: number | undefined,
          slot: number,
        ) => {
          if (savedPort) {
            attemptedSavedPort = savedPort;
            try {
              const result = await listen(savedPort);
              attemptedSavedPort = undefined;
              return result;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
              attemptedSavedPort = undefined;
              portChanged = true;
            }
          }
          attemptedSavedPort = undefined;
          await listenStablePort(listen, this.environmentId, slot);
        };
        const listenGateway = (port: number) =>
          new Promise<void>((resolve, reject) => {
            gateway.once("error", reject);
            gateway.listen(port, selected, () => {
              gateway.off("error", reject);
              resolve();
            });
          });
        // A paired device holds this endpoint. Never silently replace a saved
        // port when another process owns it; surface unavailable instead.
        await listenSaved(listenGateway, this.saved?.port, this.slotOffset);
        if (this.disposed) throw new Error("Host is closing");
        const active = gateway.address();
        if (!active || typeof active === "string") throw new Error("LAN access unavailable");
        let tls: MobileAccessStatus["tls"];
        let tlsPort: number | undefined;
        if (material && this.tlsOptions) {
          wss = (this.tlsOptions.makeWssGateway ?? createMobileWssGateway)({
            address: selected,
            getPort: this.getPort,
            material,
            ingressSecret: this.tlsOptions.ingressSecret,
          });
          const listen = (port: number) =>
            new Promise<void>((resolve, reject) => {
              wss!.once("error", reject);
              wss!.listen(port, selected, () => {
                wss!.off("error", reject);
                resolve();
              });
            });
          await listenSaved(listen, this.saved?.tlsPort, this.slotOffset + 1);
          const address = wss.address();
          if (!address || typeof address === "string")
            throw new Error("Mobile TLS access unavailable");
          tlsPort = address.port;
          tls = await this.tlsOptions.tlsAuthority.bootstrap(selected, tlsPort);
        }
        const previousAddress = this.saved?.address;
        await this.persist({
          key: this.identity.encoded,
          enabled: true,
          ...this.preference(selected, named),
          port: active.port,
          ...(tlsPort ? { tlsPort } : {}),
          ...(automatic ? { automatic } : {}),
        });
        this.unreadable = false;
        if (this.disposed) throw new Error("Host is closing");
        this.gateway = gateway;
        this.wssGateway = wss;
        this.tlsBootstrap = tls;
        this.tlsExpiresAt = material?.expiresAt;
        this.notice =
          portChanged || (previousAddress && previousAddress !== selected)
            ? "Mobile address changed. Reconnect paired devices using the new endpoint."
            : undefined;
        this.watchAddress();
        this.loggedFailure = undefined;
        this.log(
          `listener opened on ${selected}:${active.port}${tlsPort ? ` (TLS ${tlsPort})` : ""}: ` +
            (byOwner
              ? "owner request"
              : previousAddress && previousAddress !== selected
                ? `address changed from ${previousAddress}`
                : automatic
                  ? "phone access is in use"
                  : "saved setting"),
        );
        if (wss && this.tlsOptions && material && tlsPort) {
          const secure = wss;
          this.startTlsRenewal(secure, selected, tlsPort, material);
          wss.on("error", () => {
            if (this.wssGateway === secure)
              void this.closeGateway("TLS listener error").catch(() => {});
          });
        }
        gateway.on("error", () => {
          if (this.gateway === gateway) void this.closeGateway("listener error").catch(() => {});
        });
        return await this.status();
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        this.notice =
          code === "EADDRINUSE"
            ? attemptedSavedPort
              ? `The saved mobile port (${attemptedSavedPort}) is in use. Free port ${attemptedSavedPort} and retry.`
              : "No free mobile port is available on this computer. Free a local port and retry."
            : code === "EACCES"
              ? "The mobile port is blocked by Windows or system policy. Check firewall or network permissions and retry."
              : code === "EADDRNOTAVAIL"
                ? "The selected mobile address is no longer available. Choose an active network and retry."
                : "Mobile access could not start. Check the selected network and retry.";
        // Retried every poll: log each distinct failure once.
        if (this.loggedFailure !== this.notice) {
          this.loggedFailure = this.notice;
          this.log(`listener could not open on ${selected}: ${this.notice}`);
        }
        if (this.gateway === gateway || (wss && this.wssGateway === wss)) {
          await this.closeGateway("start failed");
        } else {
          gateway.closeAllConnections();
          gateway.close();
          wss?.closeAllConnections();
          wss?.close();
        }
        return {
          mode: this.mode,
          state: "unavailable",
          addresses,
          reason: this.notice,
        } as MobileAccessStatus;
      }
    })();
    this.operation = operation;
    void operation
      .finally(() => {
        if (this.operation === operation) this.operation = undefined;
      })
      .catch(() => {});
    return operation;
  }
  /** What to save as the preferred address after binding `selected`. A fallback to another
   * adapter leaves it alone; the same adapter or the same address updates it. */
  private preference(
    selected: string,
    named: boolean,
  ): Pick<SavedAccess, "address" | "interfaceName"> {
    const saved = this.saved;
    const name = interfaceForAddress(selected);
    const fallback =
      !named &&
      !!saved?.address &&
      saved.address !== selected &&
      (!name || name !== saved.interfaceName);
    const address = fallback ? saved.address : selected;
    const interfaceName = fallback ? saved.interfaceName : name;
    return { address, ...(interfaceName ? { interfaceName } : {}) };
  }
  private startTlsRenewal(
    secure: ReturnType<typeof createMobileWssGateway>,
    address: string,
    port: number,
    material: MobileTlsMaterial,
  ): void {
    const authority = this.tlsOptions!.tlsAuthority;
    const owner = Object.freeze({
      caSpkiPin: material.caSpkiPin,
      caGeneration: material.caGeneration,
      caCertificatePem: material.caCertificatePem,
    });
    this.renewalOwner = owner;
    const current = () =>
      !this.disposed &&
      this.renewalOwner === owner &&
      this.wssGateway === secure &&
      this.saved?.enabled === true &&
      this.boundAddress() === address &&
      this.saved.tlsPort === port;
    let retryDelay = 60_000;
    const schedule = (delay: number) => {
      if (!current()) return;
      const timer = setTimeout(() => {
        if (!current() || this.renewal !== timer) return;
        this.renewal = undefined;
        void renew().catch(() => {});
      }, delay);
      this.renewal = timer;
      timer.unref?.();
    };
    const renew = async () => {
      let nextDelay = 3_600_000;
      try {
        const renewed = await authority.issue([address]);
        if (!current()) return;
        if (
          renewed.caSpkiPin !== owner.caSpkiPin ||
          renewed.caGeneration !== owner.caGeneration ||
          renewed.caCertificatePem !== owner.caCertificatePem ||
          !Number.isFinite(renewed.expiresAt) ||
          renewed.expiresAt <= Date.now()
        )
          throw new Error("Mobile TLS renewal changed its original trust or validity.");
        const bound = secure.address();
        if (!bound || typeof bound === "string" || bound.address !== address || bound.port !== port)
          throw new Error("The original mobile TLS listener binding could not be confirmed.");
        secure.setSecureContext({
          key: renewed.privateKeyPem,
          cert: renewed.certificatePem + renewed.caCertificatePem,
        });
        this.tlsExpiresAt = renewed.expiresAt;
        retryDelay = 60_000;
      } catch {
        // Keep the original listener and context. Failed issuance is not proof
        // that it stopped; an expired leaf is omitted from bootstrap disclosure.
        nextDelay = retryDelay;
        retryDelay = Math.min(retryDelay * 2, 3_600_000);
      } finally {
        // Schedule only after actual settlement: a hung issue never overlaps a
        // second one, and a closed/replaced owner cannot install or restart it.
        schedule(nextDelay);
      }
    };
    schedule(3_600_000);
  }
  /** The owner's off. No poll or earlier request runs past it. */
  disable(): Promise<MobileAccessStatus> {
    if (this.disabling) return this.disabling;
    this.offs++;
    const off = this.turnOff();
    this.disabling = off;
    void off
      .finally(() => {
        if (this.disabling === off) this.disabling = undefined;
      })
      .catch(() => {});
    return off;
  }
  private async turnOff(): Promise<MobileAccessStatus> {
    clearInterval(this.addressTimer);
    this.addressTimer = undefined;
    await this.addressCheck?.catch(() => {});
    // An owner's earlier queued on starts as its predecessor settles.
    while (this.operation) await this.operation.catch(() => {});
    clearInterval(this.addressTimer);
    this.addressTimer = undefined;
    this.notice = undefined;
    this.missedPolls = 0;
    this.returnPolls = 0;
    await this.load();
    // Saved even when the listener never ran, so it stays off. A damaged file is already off.
    if (!this.unreadable) {
      this.identity ??= createLanIdentity();
      await this.persist({
        ...this.saved,
        key: this.identity.encoded,
        enabled: false,
        automatic: undefined,
      });
    }
    await this.closeGateway("turned off by the owner");
    return this.status();
  }
  private log(message: string): void {
    console.info(`[mobile-${this.mode}] ${message}`);
  }
  private async closeGateway(reason: string): Promise<void> {
    const gateway = this.gateway;
    const wss = this.wssGateway;
    const bound = gateway?.address();
    if (bound && typeof bound !== "string")
      this.log(`listener closed on ${bound.address}:${bound.port}: ${reason}`);
    this.gateway = undefined;
    this.wssGateway = undefined;
    this.tlsBootstrap = undefined;
    this.tlsExpiresAt = undefined;
    this.renewalOwner = undefined;
    clearTimeout(this.renewal);
    this.renewal = undefined;
    await Promise.all(
      [gateway, wss]
        .filter((server) => server !== undefined)
        .map(async (server) => {
          server.closeAllConnections();
          await new Promise<void>((resolve) => server.close(() => resolve()));
        }),
    );
  }
  async close(): Promise<void> {
    this.disposed = true;
    clearInterval(this.addressTimer);
    this.addressTimer = undefined;
    await this.addressCheck?.catch(() => {});
    await this.operation?.catch(() => {});
    await this.closeGateway("host closing");
  }
}
