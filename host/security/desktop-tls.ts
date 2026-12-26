import { mkdir } from "node:fs/promises";
import { connect, isIP, type AddressInfo, type Socket } from "node:net";
import { dirname } from "node:path";
import { createServer } from "node:tls";
import { isLanAddress, isTailnetAddress } from "../../src/integrations/mobile-lan";
import { localMobileAddresses, tailnetMobileAddresses } from "../mobile/mobile-lan";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import { GATEWAY_ADMISSION, OVER_CAPACITY_HTTP_RESPONSE } from "./gateway-admission";
import type { MobileTlsAuthority, MobileTlsMaterial } from "./mobile-tls";

/** Preferred port on every private interface; each address is its own bind tuple. */
export const DESKTOP_TLS_DEFAULT_PORT = 3778;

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

type Mode = "lan" | "tailscale";
type SavedDesktopAccess = {
  version: 1;
  enabled: boolean;
  lanPort?: number;
  tailscalePort?: number;
};

export type DesktopTlsRelay = {
  listen(port: number): Promise<void>;
  address(): AddressInfo | undefined;
  /** The private address whose session this relay forwards from the given loopback port. */
  peerOf(port: number): string | undefined;
  setSecureContext(material: MobileTlsMaterial): void;
  close(): Promise<void>;
};
export type DesktopTlsRelayOptions = {
  address: string;
  material: MobileTlsMaterial;
  /** The Host's tunnel ingress port, read per connection. */
  tunnelIngressPort: () => number | undefined;
  limits?: Partial<{
    maxConnections: number;
    rejectReserve: number;
    handshakeTimeoutMs: number;
    connectTimeoutMs: number;
  }>;
};

const SERVICE_UNAVAILABLE =
  "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
const validPort = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;

/**
 * TLS termination only: every established session is relayed byte for byte to the Host's
 * loopback tunnel ingress, so the Host applies the same credential, device proof and phone
 * policy as for a public tunnel. It never forwards anywhere else.
 */
export function createDesktopTlsRelay(options: DesktopTlsRelayOptions): DesktopTlsRelay {
  if (!isIP(options.address)) throw new Error("Desktop TLS requires an exact local IP address.");
  const limits = {
    maxConnections: GATEWAY_ADMISSION.maxAdmitted,
    rejectReserve: GATEWAY_ADMISSION.rejectReserve,
    handshakeTimeoutMs: 10_000,
    connectTimeoutMs: 10_000,
    ...options.limits,
  };
  for (const limit of Object.values(limits))
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new Error("Invalid desktop TLS resource limit.");
  const ceiling = limits.maxConnections + limits.rejectReserve;
  const raw = new Set<Socket>();
  const admitted = new Set<Socket>();
  const upstreams = new Set<Socket>();
  const peers = new Map<number, string>();
  let closing = false;
  const context = (material: MobileTlsMaterial) => ({
    key: material.privateKeyPem,
    cert: material.certificatePem + material.caCertificatePem,
  });
  const server = createServer({
    ...context(options.material),
    minVersion: "TLSv1.2",
    handshakeTimeout: limits.handshakeTimeoutMs,
  });
  server.maxConnections = ceiling;

  server.on("connection", (socket: Socket) => {
    if (closing || raw.size >= ceiling) {
      socket.destroy();
      return;
    }
    raw.add(socket);
    socket.once("close", () => raw.delete(socket));
    socket.on("error", () => socket.destroy());
  });
  server.on("tlsClientError", (_error, socket) => socket.destroy());
  server.on("secureConnection", (socket) => {
    socket.on("error", () => socket.destroy());
    // An IP literal sends no SNI; any name other than this address is not for this listener.
    if (closing || (socket.servername && socket.servername !== options.address)) {
      socket.destroy();
      return;
    }
    // Sessions past the cap keep TLS long enough to read a 429 instead of a reset.
    if (admitted.size >= limits.maxConnections) {
      socket.end(OVER_CAPACITY_HTTP_RESPONSE, () => socket.destroy());
      return;
    }
    const port = options.tunnelIngressPort();
    if (!validPort(port)) {
      socket.end(SERVICE_UNAVAILABLE, () => socket.destroy());
      return;
    }
    admitted.add(socket);
    socket.once("close", () => admitted.delete(socket));
    const upstream = connect({ host: "127.0.0.1", port });
    upstreams.add(upstream);
    upstream.once("close", () => upstreams.delete(upstream));
    upstream.setTimeout(limits.connectTimeoutMs, () => upstream.destroy());
    // Runs before any relayed byte is written, so the Host can ask who is behind its request.
    upstream.once("connect", () => {
      upstream.setTimeout(0);
      const { localPort } = upstream;
      if (!localPort || !socket.remoteAddress) return;
      peers.set(localPort, socket.remoteAddress);
      upstream.once("close", () => peers.delete(localPort));
    });
    upstream.on("error", () => {
      upstream.destroy();
      socket.destroy();
    });
    upstream.once("close", () => socket.destroy());
    socket.once("close", () => upstream.destroy());
    // `pipe` pauses the faster side while the other drains.
    socket.pipe(upstream).pipe(socket);
  });

  return {
    listen: (port) =>
      new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, options.address, () => {
          server.off("error", reject);
          // A listener that fails later closes; the owner sees it unbound and rebinds.
          server.on("error", () => void close().catch(() => undefined));
          resolve();
        });
      }),
    address() {
      const bound = server.address();
      return bound && typeof bound !== "string" ? bound : undefined;
    },
    peerOf: (port) => peers.get(port),
    setSecureContext(material) {
      server.setSecureContext(context(material));
    },
    close,
  };
  function close(): Promise<void> {
    closing = true;
    for (const socket of raw) socket.destroy();
    for (const socket of upstreams) socket.destroy();
    if (!server.listening) return Promise.resolve();
    return new Promise((resolve) => server.close(() => resolve()));
  }
}

type Listener = { address: string; relay: DesktopTlsRelay; material: MobileTlsMaterial };
export type DesktopTlsAccessOptions = {
  stateFile: string;
  environmentId: string;
  machineName: string;
  tlsAuthority: MobileTlsAuthority;
  tunnelIngressPort: () => number | undefined;
  lanAddresses?: () => string[];
  tailnetAddresses?: () => string[];
  makeRelay?: (options: DesktopTlsRelayOptions) => DesktopTlsRelay;
  /** Address and certificate check period; 0 disables the timer (tests). */
  pollMs?: number;
  /** Setting used before the owner saved one. Default: on. */
  defaultEnabled?: boolean;
};

/**
 * Private desktop-to-desktop TLS listeners on this computer's home-network (RFC 1918) and
 * Tailscale (100.64.0.0/10) IPv4 addresses only, never a wildcard or public address. On by
 * default; the owner can turn it off. Clients pin the CA certificate (`caPin`).
 */
export class DesktopTlsAccess {
  readonly environmentId: string;
  readonly machineName: string;
  private saved?: SavedDesktopAccess;
  private loading?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Map<Mode, Listener>();
  private readonly failures = new Map<Mode, string>();
  private timer?: ReturnType<typeof setInterval>;
  private refreshing = false;
  private disposed = false;

  constructor(private readonly options: DesktopTlsAccessOptions) {
    if (options.tlsAuthority.environmentId !== options.environmentId)
      throw new Error("Desktop TLS Host identity changed.");
    this.environmentId = options.environmentId;
    this.machineName = options.machineName;
  }

  private parse(text: string): SavedDesktopAccess {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Invalid saved desktop access");
    const saved = parsed as SavedDesktopAccess;
    if (
      saved.version !== 1 ||
      typeof saved.enabled !== "boolean" ||
      (saved.lanPort !== undefined && !validPort(saved.lanPort)) ||
      (saved.tailscalePort !== undefined && !validPort(saved.tailscalePort))
    )
      throw new Error("Invalid saved desktop access");
    return {
      version: 1,
      enabled: saved.enabled,
      ...(saved.lanPort ? { lanPort: saved.lanPort } : {}),
      ...(saved.tailscalePort ? { tailscalePort: saved.tailscalePort } : {}),
    };
  }
  private load(): Promise<void> {
    if (this.loading) return this.loading;
    const attempt = (async () => {
      const result = await readStateFile(this.options.stateFile, (text) => this.parse(text));
      // Missing: the default (on). Corrupt: kept as evidence; off until the owner turns it on.
      this.saved =
        result.status === "ok"
          ? result.value
          : {
              version: 1,
              enabled: result.status === "missing" && this.options.defaultEnabled !== false,
            };
    })();
    this.loading = attempt;
    // A rejected load must not be cached for the Host's lifetime; a later call retries.
    attempt.catch(() => {
      if (this.loading === attempt) this.loading = undefined;
    });
    return attempt;
  }
  private async persist(saved: SavedDesktopAccess) {
    await mkdir(dirname(this.options.stateFile), { recursive: true, mode: 0o700 });
    await writeFileAtomic(this.options.stateFile, JSON.stringify(saved), { mode: 0o600 });
    this.saved = saved;
  }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const next = this.queue.then(action);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private desired(mode: Mode): string | undefined {
    const accepts = mode === "lan" ? isLanAddress : isTailnetAddress;
    const source =
      mode === "lan"
        ? (this.options.lanAddresses ?? localMobileAddresses)
        : (this.options.tailnetAddresses ?? tailnetMobileAddresses);
    // Explicit private IPv4 only: a wildcard, loopback or public address never binds.
    return source().find((address) => accepts(address));
  }

  private async closeListener(mode: Mode): Promise<void> {
    const listener = this.listeners.get(mode);
    this.listeners.delete(mode);
    await listener?.relay.close();
  }

  private async sync(mode: Mode): Promise<void> {
    const address = this.saved?.enabled && !this.disposed ? this.desired(mode) : undefined;
    const current = this.listeners.get(mode);
    if (!address) {
      this.failures.delete(mode);
      await this.closeListener(mode);
      return;
    }
    if (current && current.address === address && current.relay.address()) {
      // The authority returns its cached leaf until renewal is due. A failed renewal keeps
      // the working listener and its leaf; the next poll retries.
      const renewed = await this.options.tlsAuthority.issue([address]).catch(() => undefined);
      if (renewed && renewed.certificatePem !== current.material.certificatePem) {
        current.relay.setSecureContext(renewed);
        current.material = renewed;
      }
      return;
    }
    const material = await this.options.tlsAuthority.issue([address]);
    await this.closeListener(mode);
    const relay = (this.options.makeRelay ?? createDesktopTlsRelay)({
      address,
      material,
      tunnelIngressPort: this.options.tunnelIngressPort,
    });
    const key = mode === "lan" ? "lanPort" : "tailscalePort";
    const saved = this.saved?.[key];
    const candidates = [...new Set([DESKTOP_TLS_DEFAULT_PORT, ...(saved ? [saved] : []), 0])];
    let lastError: unknown;
    for (const port of candidates) {
      try {
        await relay.listen(port);
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EADDRINUSE" && code !== "EACCES") break;
      }
    }
    const bound = relay.address();
    if (lastError || !bound || this.disposed || !this.saved?.enabled) {
      await relay.close();
      if (lastError) throw lastError;
      return;
    }
    this.listeners.set(mode, { address, relay, material });
    this.failures.delete(mode);
    if (this.saved[key] !== bound.port) await this.persist({ ...this.saved, [key]: bound.port });
  }

  /** Rebinds to the current private addresses and installs a renewed leaf when one is issued. */
  refresh(): Promise<DesktopAccessStatus> {
    return this.serial(async () => {
      await this.load();
      for (const mode of ["lan", "tailscale"] as const) {
        try {
          await this.sync(mode);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          this.failures.set(
            mode,
            code === "EADDRNOTAVAIL"
              ? "The private network address is no longer available."
              : code === "EACCES"
                ? "The desktop access port is blocked by system policy."
                : "Desktop access could not start on this network.",
          );
          await this.closeListener(mode).catch(() => undefined);
        }
      }
      return await this.status();
    });
  }

  async start(): Promise<void> {
    await this.load();
    if (this.disposed || !this.saved?.enabled) return;
    this.watch();
    await this.refresh();
  }

  private watch(): void {
    const period = this.options.pollMs ?? 10_000;
    if (this.timer || this.disposed || period <= 0) return;
    this.timer = setInterval(() => {
      if (this.refreshing || this.disposed) return;
      this.refreshing = true;
      void this.refresh()
        .catch(() => undefined)
        .finally(() => {
          this.refreshing = false;
        });
    }, period);
    this.timer.unref?.();
  }

  async setEnabled(enabled: boolean): Promise<DesktopAccessStatus> {
    if (typeof enabled !== "boolean") throw new Error("Invalid desktop access setting.");
    await this.serial(async () => {
      await this.load();
      if (this.disposed) throw new Error("Host is closing");
      await this.persist({ ...(this.saved ?? { version: 1 }), enabled });
    });
    if (enabled) this.watch();
    else {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    return await this.refresh();
  }

  listensOn(port: number) {
    return Array.from(this.listeners.values()).some(({ relay }) => relay.address()?.port === port);
  }

  /** Who is behind a connection to the tunnel ingress; undefined for a public tunnel or any other. */
  peerOf(port: number | undefined): string | undefined {
    if (port === undefined) return undefined;
    for (const { relay } of this.listeners.values()) {
      const peer = relay.peerOf(port);
      if (peer) return peer;
    }
    return undefined;
  }

  async status(): Promise<DesktopAccessStatus> {
    await this.load();
    const enabled = this.saved?.enabled === true;
    if (!enabled) return { enabled, state: "disabled" };
    const endpoints: Partial<Record<Mode, DesktopAccessEndpoint>> = {};
    let material: MobileTlsMaterial | undefined;
    for (const [mode, listener] of this.listeners) {
      const bound = listener.relay.address();
      if (!bound) continue;
      endpoints[mode] = {
        address: listener.address,
        port: bound.port,
        endpoint: `https://${listener.address}:${bound.port}`,
      };
      material ??= listener.material;
    }
    if (!material) {
      const reason = this.failures.get("lan") ?? this.failures.get("tailscale");
      return {
        enabled,
        state: "unavailable",
        reason: reason ?? "No home network or Tailscale address is available.",
      };
    }
    return {
      enabled,
      state: "ready",
      caPin: material.caCertPin,
      caGeneration: material.caGeneration,
      ...(endpoints.lan ? { lan: endpoints.lan } : {}),
      ...(endpoints.tailscale ? { tailscale: endpoints.tailscale } : {}),
    };
  }

  /** Origins a client may name in a Host proof: one per active private listener. */
  proofOrigins(): string[] {
    if (!this.saved?.enabled) return [];
    return [...this.listeners.values()].flatMap((listener) => {
      const bound = listener.relay.address();
      return bound ? [`https://${listener.address}:${bound.port}`] : [];
    });
  }

  async close(): Promise<void> {
    this.disposed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.queue.catch(() => undefined);
    await Promise.all([this.closeListener("lan"), this.closeListener("tailscale")]);
  }
}
