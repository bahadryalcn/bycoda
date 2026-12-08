import { createSocket, type RemoteInfo, type Socket } from "node:dgram";
import { isIP } from "node:net";
import { isLanAddress } from "../../src/integrations/mobile-lan";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import type { DesktopAccessStatus } from "../security/desktop-tls";
import { localMobileAddresses } from "./mobile-lan";

export const LAN_DISCOVERY_PORT = 41234;
export const LAN_DISCOVERY_MULTICAST = "239.255.77.76";
export const LAN_DISCOVERY_PROBE = "BYCODA_DISCOVER_V1";
export const LAN_DISCOVERY_MAX_REPLY_BYTES = 1024;
const RATE_WINDOW_MS = 1000;
const RATE_MAX_REPLIES = 5;
const RATE_MAX_TRACKED = 1024;

/** Public discovery hint for nearby desktops. Never carries a token, ticket, secret or trust pin. */
export type LanDiscoveryReply = {
  v: 1;
  environmentId: string;
  name: string;
  os: "windows" | "macos" | "linux";
  lanIp?: string;
  lanPort?: number;
  tailscaleIp?: string;
  tailscalePort?: number;
};

export function discoveryOs(platform: NodeJS.Platform = process.platform): LanDiscoveryReply["os"] {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

/** Probes are answered only for home-network (RFC 1918) or loopback senders. */
export function isDiscoverySource(address: string): boolean {
  return isLanAddress(address) || (isIP(address) === 4 && address.startsWith("127."));
}

/** The reply for one probe, or nothing while desktop access is off or has no listener. */
export function discoveryReply(
  status: DesktopAccessStatus,
  identity: { environmentId: string; machineName: string },
  platform: NodeJS.Platform = process.platform,
): Buffer | undefined {
  if (!status.enabled || status.state !== "ready") return undefined;
  if (!status.lan && !status.tailscale) return undefined;
  const reply: LanDiscoveryReply = {
    v: 1,
    environmentId: identity.environmentId,
    name: truncateGraphemes(identity.machineName, 64),
    os: discoveryOs(platform),
    ...(status.lan ? { lanIp: status.lan.address, lanPort: status.lan.port } : {}),
    ...(status.tailscale
      ? { tailscaleIp: status.tailscale.address, tailscalePort: status.tailscale.port }
      : {}),
  };
  const bytes = Buffer.from(JSON.stringify(reply));
  return bytes.length <= LAN_DISCOVERY_MAX_REPLY_BYTES ? bytes : undefined;
}

function closeQuietly(socket: Socket): void {
  try {
    socket.close();
  } catch {
    // Already closed.
  }
}

export type LanDiscoveryOptions = {
  environmentId: string;
  machineName: string;
  status: () => Promise<DesktopAccessStatus>;
  port?: number;
  /** Tests bind loopback; the Host binds every interface to receive multicast and broadcast. */
  bindAddress?: string;
  interfaceAddresses?: () => string[];
  now?: () => number;
};

/**
 * Answers `BYCODA_DISCOVER_V1` probes from the home network with the public desktop access facts.
 * A bind failure (port in use, no network) leaves discovery off without failing the Host.
 */
export class LanDiscovery {
  private socket?: Socket;
  private starting?: Promise<void>;
  private readonly recent = new Map<string, { since: number; count: number }>();
  private disposed = false;
  constructor(private readonly options: LanDiscoveryOptions) {}

  /** The bound UDP port while answering, else undefined. */
  port(): number | undefined {
    try {
      return this.socket?.address().port;
    } catch {
      return undefined;
    }
  }

  private allow(address: string): boolean {
    const now = (this.options.now ?? Date.now)();
    const entry = this.recent.get(address);
    if (entry && now - entry.since < RATE_WINDOW_MS) {
      if (entry.count >= RATE_MAX_REPLIES) return false;
      entry.count++;
      return true;
    }
    if (!entry && this.recent.size >= RATE_MAX_TRACKED) {
      for (const [key, value] of this.recent)
        if (now - value.since >= RATE_WINDOW_MS) this.recent.delete(key);
      // Still full: a flood of distinct senders gets no replies until the window passes.
      if (this.recent.size >= RATE_MAX_TRACKED) return false;
    }
    this.recent.set(address, { since: now, count: 1 });
    return true;
  }

  private receive(socket: Socket, message: Buffer, remote: RemoteInfo): void {
    if (
      message.length > 64 ||
      message.toString("utf8").trim() !== LAN_DISCOVERY_PROBE ||
      remote.family !== "IPv4" ||
      !isDiscoverySource(remote.address) ||
      remote.port < 1 ||
      !this.allow(remote.address)
    )
      return;
    void this.options
      .status()
      .then((status) => {
        const reply = discoveryReply(status, this.options);
        if (!reply || this.socket !== socket) return;
        socket.send(reply, remote.port, remote.address, () => undefined);
      })
      .catch(() => undefined);
  }

  start(): Promise<void> {
    if (this.disposed || this.socket) return Promise.resolve();
    if (this.starting) return this.starting;
    const attempt = new Promise<void>((resolve) => {
      const socket = createSocket({ type: "udp4", reuseAddr: true });
      const failed = () => {
        closeQuietly(socket);
        resolve();
      };
      socket.once("error", failed);
      socket.on("message", (message, remote) => this.receive(socket, message, remote));
      socket.bind(
        { port: this.options.port ?? LAN_DISCOVERY_PORT, address: this.options.bindAddress },
        () => {
          socket.off("error", failed);
          if (this.disposed) {
            closeQuietly(socket);
            resolve();
            return;
          }
          socket.on("error", () => {
            if (this.socket === socket) this.socket = undefined;
            closeQuietly(socket);
          });
          // Replies are unicast; a TTL of 1 keeps any multicast this socket sends on the segment.
          try {
            socket.setMulticastTTL(1);
          } catch {
            // Loopback-only sockets cannot set multicast options.
          }
          // shortcut: memberships are joined at start, upgrade to rejoining on interface changes if
          // clients miss multicast after a network switch (broadcast and unicast probes still work).
          let joined = false;
          for (const address of (this.options.interfaceAddresses ?? localMobileAddresses)()) {
            try {
              socket.addMembership(LAN_DISCOVERY_MULTICAST, address);
              joined = true;
            } catch {
              // An adapter that left since the address list was read.
            }
          }
          if (!joined) {
            try {
              socket.addMembership(LAN_DISCOVERY_MULTICAST);
            } catch {
              // No multicast route: unicast and broadcast probes are still answered.
            }
          }
          this.socket = socket;
          resolve();
        },
      );
    });
    this.starting = attempt;
    void attempt
      .finally(() => {
        if (this.starting === attempt) this.starting = undefined;
      })
      .catch(() => undefined);
    return attempt;
  }

  private stop(): void {
    const socket = this.socket;
    this.socket = undefined;
    this.recent.clear();
    if (socket) closeQuietly(socket);
  }

  /** Follows the owner's desktop access setting: no socket while it is off. */
  async setEnabled(enabled: boolean): Promise<void> {
    if (enabled) await this.start();
    else {
      await this.starting;
      this.stop();
    }
  }

  async close(): Promise<void> {
    this.disposed = true;
    await this.starting;
    this.stop();
  }
}
