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
  private addressCheck?: Promise<void>;
  private notice?: string;
  private disposed = false;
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
        (!Number.isInteger(saved.tlsPort) || saved.tlsPort < 1 || saved.tlsPort > 65535))
    )
      throw new Error("Invalid saved LAN access");
    return { saved, identity: createLanIdentity(saved.key) };
  }
  private load(): Promise<void> {
    if (this.loading) return this.loading;
    const attempt = (async () => {
      const result = await readStateFile(this.file, (text) => this.parseSaved(text));
      // Corrupt state is retained as an evidence copy; phone access starts disabled.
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
    const networkHint = includeNetworkHint
      ? await windowsNetworkHint(addressInterfaces[this.saved?.address ?? addresses[0]])
      : undefined;
    const active = this.gateway?.address();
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
  async start(): Promise<void> {
    await this.load();
    if (this.saved?.enabled && !this.disposed) {
      this.watchAddress();
      await this.enable(this.saved.address);
    }
  }
  private watchAddress(): void {
    if (this.addressTimer || this.disposed) return;
    this.addressTimer = setInterval(() => {
      if (this.addressCheck || this.operation || this.disposed || !this.saved?.enabled) return;
      const check = (async () => {
        const selected = this.saved?.address;
        if (!selected) return;
        const lookup = () => {
          const current = this.saved?.interfaceName
            ? addressForInterface(this.saved.interfaceName, this.accepts)
            : selected;
          return { current, available: !!current && this.addresses().includes(current) };
        };
        let { current, available } = lookup();
        if (!available) {
          // The interface snapshot is cached for 30 s; one taken during a brief adapter gap
          // must not count as a miss for the following polls. Misses are rare, so re-read.
          invalidateNetworkInterfaces();
          ({ current, available } = lookup());
        }
        const active = this.gateway?.address();
        if (!available) {
          // A Wi-Fi roam or DHCP renewal drops the address for a moment. Closing the
          // listener ends every phone's WebSocket, so wait for a few polls in a row.
          this.missedPolls++;
          if (this.missedPolls >= ADDRESS_MISSES_BEFORE_CLOSE) {
            this.notice = "The selected mobile network interface is unavailable.";
            if (active) await this.closeGateway();
          }
          return;
        }
        this.missedPolls = 0;
        if (
          available &&
          (!active || (typeof active !== "string" && active.address !== current)) &&
          !this.disposed
        )
          await this.enable(current);
      })();
      this.addressCheck = check;
      void check
        .catch(() => {})
        .finally(() => {
          if (this.addressCheck === check) this.addressCheck = undefined;
        });
    }, ADDRESS_POLL_MS);
    this.addressTimer.unref?.();
  }
  enable(address?: unknown): Promise<MobileAccessStatus> {
    if (this.operation) return this.operation;
    const operation = (async (): Promise<MobileAccessStatus> => {
      await this.load();
      if (this.disposed) throw new Error("Host is closing");
      if (this.addresses === localMobileAddresses) await defaultRouteAddress();
      const addresses = this.orderedAddresses();
      const selected = address === undefined ? addresses[0] : address;
      if (typeof selected !== "string" || !this.accepts(selected) || !addresses.includes(selected))
        return this.status();
      if (
        this.gateway?.address() &&
        this.saved?.address === selected &&
        (!this.tlsOptions || this.wssGateway?.address())
      )
        return this.status();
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
      await this.closeGateway();
      const gateway = this.makeGateway(
        this.identity,
        this.environmentId,
        this.getPort,
        this.tlsOptions?.ingressSecret,
      );
      let wss: ReturnType<typeof createMobileWssGateway> | undefined;
      try {
        let portChanged = false;
        const listenSaved = async (
          listen: (port: number) => Promise<void>,
          savedPort: number | undefined,
          slot: number,
        ) => {
          if (savedPort) {
            try {
              return await listen(savedPort);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
              portChanged = true;
            }
          }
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
        const interfaceName = interfaceForAddress(selected);
        await this.persist({
          key: this.identity.encoded,
          enabled: true,
          address: selected,
          ...(interfaceName ? { interfaceName } : {}),
          port: active.port,
          ...(tlsPort ? { tlsPort } : {}),
        });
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
        if (wss && this.tlsOptions && material && tlsPort) {
          const secure = wss;
          this.startTlsRenewal(secure, selected, tlsPort, material);
          wss.on("error", () => {
            if (this.wssGateway === secure) void this.closeGateway().catch(() => {});
          });
        }
        gateway.on("error", () => {
          if (this.gateway === gateway) void this.closeGateway().catch(() => {});
        });
        return await this.status();
      } catch (error) {
        this.notice =
          (error as NodeJS.ErrnoException).code === "EADDRINUSE"
            ? "The saved mobile port is in use. Free it and retry."
            : (error as NodeJS.ErrnoException).code === "EACCES"
              ? "The mobile port is blocked by Windows or system policy. Choose another port or check network permissions."
              : (error as NodeJS.ErrnoException).code === "EADDRNOTAVAIL"
                ? "The selected mobile address is no longer available. Choose an active network and retry."
                : "Mobile access could not start. Check the selected network and retry.";
        if (this.gateway === gateway || (wss && this.wssGateway === wss)) {
          await this.closeGateway();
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
      this.saved.address === address &&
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
  async disable(): Promise<MobileAccessStatus> {
    clearInterval(this.addressTimer);
    this.addressTimer = undefined;
    await this.addressCheck?.catch(() => {});
    await this.operation?.catch(() => {});
    clearInterval(this.addressTimer);
    this.addressTimer = undefined;
    this.notice = undefined;
    await this.load();
    if (this.saved) await this.persist({ ...this.saved, enabled: false });
    await this.closeGateway();
    return this.status();
  }
  private async closeGateway(): Promise<void> {
    const gateway = this.gateway;
    const wss = this.wssGateway;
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
    await this.closeGateway();
  }
}
