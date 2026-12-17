import { createHash, randomBytes } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { HOST_PROTOCOL_VERSION } from "../../src/features/connections/model/protocol";
import type { SocialCredentialStore } from "./social-credentials";
import type { SocialService } from "./social";
import { SocialPeerUnavailable } from "./social-peer-errors";

type Peer = {
  environmentId: string;
  endpoint: string;
  mapping: Record<string, string>;
};
type Identity = {
  sessionId: string;
  projectId: string;
  provider: HostSession["session"]["harness"];
};
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function clonePeer(peer: Peer): Peer {
  return {
    environmentId: peer.environmentId,
    endpoint: peer.endpoint,
    mapping: { ...peer.mapping },
  };
}
function endpoint(value: unknown): string {
  const url = new URL(String(value));
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["", "/"].includes(url.pathname) ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))
  )
    throw new Error("Use an HTTPS peer endpoint or a local loopback endpoint.");
  return url.origin;
}
/** A peer credential can only attest its own sessions and request scoped tool grants.
 * It cannot read social data or administer either host. Native pairing transfers it
 * directly between the two hosts; neither renderer nor model ever receives it. */
export class SocialPeers {
  readonly ready: Promise<void>;
  // Exact mirrors of social_peers and social_peer_tokens. This class is the only writer
  // of both tables, so reads and misses never need the Host DB writer FIFO.
  // Device revocation is still checked against the devices table on every token hit.
  private readonly peers = new Map<string, Peer>();
  private readonly tokens = new Map<string, { peerId: string; deviceHash: string }>();
  constructor(
    private readonly service: SocialService,
    private readonly vault: SocialCredentialStore,
    private readonly fetcher: typeof fetch = fetch,
  ) {
    this.ready = (async () => {
      await service.store.ready;
      await service.ready;
      await service.store.db.scope(async () => {
        await service.store.db.exec(
          "CREATE TABLE IF NOT EXISTS social_peers (id TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS social_peer_tokens (hash TEXT PRIMARY KEY,peer_id TEXT NOT NULL,device_hash TEXT NOT NULL); CREATE TABLE IF NOT EXISTS social_peer_identities (id TEXT PRIMARY KEY, value TEXT NOT NULL)",
        );
        for (const row of await service.store.db.prepare("SELECT id,value FROM social_peers").all())
          this.peers.set(String(row.id), clonePeer(JSON.parse(String(row.value)) as Peer));
        for (const row of await service.store.db
          .prepare("SELECT hash,peer_id,device_hash FROM social_peer_tokens")
          .all())
          this.tokens.set(String(row.hash), {
            peerId: String(row.peer_id),
            deviceHash: String(row.device_hash),
          });
        service.setPeerResolver(
          (id) => this.identity(id),
          async (id) => await this.verify(id),
        );
        service.remoteAccess = async (id) => await this.access(id);
        service.isDelegated = () => this.peers.has("authority");
      });
    })();
  }
  private peer(id: string): Peer | undefined {
    const peer = this.peers.get(id);
    return peer ? clonePeer(peer) : undefined;
  }
  private async save(id: string, peer: Peer) {
    const stored = clonePeer(peer);
    await this.service.store.db.scope(async () => {
      await this.service.store.db
        .prepare(
          "INSERT INTO social_peers VALUES (?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value WHERE value<>excluded.value",
        )
        .run(id, JSON.stringify(stored));
      this.peers.set(id, stored);
    });
  }
  async status() {
    await this.ready;

    const authority = this.peer("authority");
    return {
      environmentId: this.service.store.environmentId,
      authority: authority
        ? { environmentId: authority.environmentId, mapping: authority.mapping }
        : null,
      projects: (await this.service.store.projects()).map(({ id, name }) => ({ id, name })),
    };
  }
  async enroll(targetId: string, deviceHash: string) {
    await this.ready;

    if (!targetId || targetId === this.service.store.environmentId || targetId.length > 200)
      throw new Error("Invalid social authority.");
    const token = randomBytes(32).toString("base64url");
    await this.service.store.db.scope(async () => {
      this.dropPeerTokens(targetId);
      await this.service.store.db
        .prepare("DELETE FROM social_peer_tokens WHERE peer_id=?")
        .run(targetId);
      await this.service.store.db
        .prepare("INSERT INTO social_peer_tokens VALUES (?,?,?)")
        .run(hash(token), targetId, deviceHash);
      this.tokens.set(hash(token), { peerId: targetId, deviceHash });
    });
    await this.vault.set(`social-peer:${targetId}`, { accessToken: token });
    return { token, environmentId: this.service.store.environmentId };
  }
  async authenticated(token: string): Promise<string | undefined> {
    await this.ready;

    const key = hash(token);
    const row = this.tokens.get(key);
    if (!row) return undefined;
    const db = this.service.store.db;
    const read = () => db.prepare("SELECT id FROM devices WHERE hash=?").get(row.deviceHash);
    // A nested reader might predate a revocation. Use the writer in that case
    // to keep request authorization without waiting for a second reader lease.
    const device = await (db.ownsReadScope ? db.scope(read) : db.readScope(read));
    return device && this.tokens.get(key) === row ? row.peerId : undefined;
  }
  private dropPeerTokens(peerId: string) {
    // Drop before the durable delete so a revoked token fails closed during the write.
    for (const [key, row] of this.tokens) if (row.peerId === peerId) this.tokens.delete(key);
  }
  private async rpc<T>(peer: Peer, method: string, params: Record<string, unknown>): Promise<T> {
    const credential = await this.vault.get(`social-peer:${peer.environmentId}`);
    if (!credential) throw new Error("Social peer credential unavailable; reconnect authority.");
    const response = await this.fetcher(`${endpoint(peer.endpoint)}/rpc`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${credential.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        version: HOST_PROTOCOL_VERSION,
        environmentId: peer.environmentId,
        method,
        params,
      }),
    }).catch(() => {
      throw new SocialPeerUnavailable();
    });
    if ([502, 503, 504].includes(response.status)) throw new SocialPeerUnavailable();
    const result = (await response.json()) as { result?: T; error?: string };
    if (!response.ok || result.error || result.result === undefined)
      throw new Error(
        "Trusted source session unavailable or verification denied. Reconnect the trusted peer.",
      );
    return result.result;
  }
  async register(input: Record<string, unknown>, deviceHash: string) {
    await this.ready;

    const environmentId = String(input.environmentId ?? "");
    if (
      !environmentId ||
      environmentId === this.service.store.environmentId ||
      environmentId.length > 200 ||
      !/^[A-Za-z0-9_-]{43}$/.test(String(input.token))
    )
      throw new Error("Invalid trusted peer enrollment.");
    const mapping = input.mapping as Record<string, string>;
    if (
      !mapping ||
      typeof mapping !== "object" ||
      Array.isArray(mapping) ||
      Object.keys(mapping).length > 1000 ||
      !Object.keys(mapping).length
    )
      throw new Error("Choose explicit source-to-authority project mappings.");
    const peer: Peer = {
      environmentId,
      endpoint: endpoint(input.endpoint),
      mapping,
    };
    // A failed check leaves no trusted inbound grant. The encrypted token can be
    // replaced by a subsequent pairing without modifying account credentials.
    await this.vault.set(`social-peer:${environmentId}`, {
      accessToken: String(input.token),
    });
    const source = await this.rpc<{
      projects: { id: string }[];
      authority: unknown;
    }>(peer, "social.peer.status", {});
    if (
      source.authority &&
      (source.authority as { environmentId?: string }).environmentId !==
        this.service.store.environmentId
    )
      throw new Error("Peer chains are not supported. Choose one direct central authority.");
    for (const [from, to] of Object.entries(mapping)) {
      if (!source.projects.some((project) => project.id === from) || typeof to !== "string")
        throw new Error("Source project identity was not verified.");
      await this.service.store.project(to);
    }
    await this.service.store.db.scope(async () => {
      await this.save(environmentId, peer);
      this.dropPeerTokens(environmentId);
      await this.service.store.db
        .prepare("DELETE FROM social_peer_tokens WHERE peer_id=?")
        .run(environmentId);
      await this.service.store.db
        .prepare("INSERT INTO social_peer_tokens VALUES (?,?,?)")
        .run(hash(String(input.token)), environmentId, deviceHash);
      this.tokens.set(hash(String(input.token)), { peerId: environmentId, deviceHash });
    });
    return { connected: true, environmentId, mapping };
  }
  async useAuthority(input: Record<string, unknown>) {
    await this.ready;

    const targetId = String(input.environmentId ?? "");
    const peer: Peer = {
      environmentId: targetId,
      endpoint: endpoint(input.endpoint),
      mapping: input.mapping as Record<string, string>,
    };
    const target = await this.rpc<{
      environmentId: string;
      authority: unknown;
    }>(peer, "social.peer.status", {});
    if (target.environmentId !== targetId) throw new Error("Social authority identity changed.");
    if (target.authority)
      throw new Error("Peer chains are not supported. Choose one direct central authority.");
    await this.service.suspendLocalExecution();
    await this.save("authority", peer);
    return await this.status();
  }
  async resetAuthority() {
    await this.ready;

    await this.service.suspendLocalExecution();
    if (this.peers.has("authority")) {
      await this.service.store.db.scope(async () => {
        const authority = this.peers.get("authority");
        if (authority) {
          this.dropPeerTokens(authority.environmentId);
          await this.service.store.db
            .prepare("DELETE FROM social_peer_tokens WHERE peer_id=?")
            .run(authority.environmentId);
        }
        await this.service.store.db.prepare("DELETE FROM social_peers WHERE id='authority'").run();
        this.peers.delete("authority");
      });
    }
    return await this.status();
  }
  async peerRpc(peerId: string, method: string, params: Record<string, unknown>) {
    await this.ready;

    if (method === "social.peer.status") return await this.status();
    if (method === "social.peer.identity") {
      const session = await this.service.sessionIdentity(String(params.sessionId ?? ""));
      if (session.session.id.includes("/"))
        throw new Error("Indirect peer sessions are not allowed.");
      return {
        sessionId: session.session.id,
        projectId: session.projectId,
        provider: session.session.harness,
      } satisfies Identity;
    }
    if (method === "social.peer.grant") {
      if (this.peer("authority")) throw new Error("Only the central authority issues peer grants.");
      const peer = this.peer(peerId);
      if (!peer) throw new Error("Peer project mapping is not registered.");
      const id = `${peerId}/${String(params.sessionId ?? "")}`;
      await this.verify(id);
      return {
        ...(await this.service.issueSessionGrant(id)),
        environmentId: this.service.store.environmentId,
      };
    }
    throw new Error("Peer credentials cannot access this operation.");
  }
  private async identity(id: string): Promise<HostSession | undefined> {
    if (!id.includes("/")) return undefined;
    // A durable row alone never upgrades restart state into verified authority.
    await this.verify(id);
    const peer = this.peer(id.slice(0, id.indexOf("/")));
    if (!peer || this.peer("authority")) return undefined;
    const row = await this.service.store.db.readScope(() =>
      this.service.store.db.prepare("SELECT value FROM social_peer_identities WHERE id=?").get(id),
    );
    if (!row) return undefined;
    const identity = JSON.parse(String(row.value)) as HostSession;
    if (!Object.values(peer.mapping).includes(identity.projectId)) return undefined;
    // This lookup is identity data only; verifyPeer still owns fresh token and
    // source-session checks before each existing delivery/admission boundary.
    return identity;
  }
  private async verify(id: string) {
    if (!id.includes("/")) return;
    const split = id.indexOf("/");
    const peerId = id.slice(0, split);
    const sessionId = id.slice(split + 1);
    const peer = this.peer(peerId);
    if (!peer || this.peer("authority")) {
      throw new Error("Social peer was removed or is no longer an authority.");
    }
    {
      const credential = await this.vault.get(`social-peer:${peerId}`);
      if (!credential || (await this.authenticated(credential.accessToken)) !== peerId)
        throw new Error("Peer owner device was revoked.");
      const identity = await this.rpc<Identity>(peer, "social.peer.identity", {
        sessionId,
      });
      const projectId = peer.mapping[identity.projectId];
      if (identity.sessionId !== sessionId || !projectId || typeof identity.provider !== "string")
        throw new Error("Source session/project identity changed.");
      await this.service.store.project(projectId);
      const saved = await this.service.store.db.readScope(() =>
        this.service.store.db
          .prepare("SELECT value FROM social_peer_identities WHERE id=?")
          .get(id),
      );
      if (saved) {
        const previous = JSON.parse(String(saved.value)) as HostSession;
        if (
          previous.projectId !== projectId ||
          previous.session.id !== id ||
          previous.session.harness !== identity.provider
        )
          throw new Error("Source session/project identity changed.");
      }
      // Persist only the exact freshly verified mapping. Yielded verification may
      // not overwrite a removed/replaced peer's identity.
      const current = this.peer(peerId);
      const currentCredential = await this.vault.get(`social-peer:${peerId}`);
      if (
        !current ||
        JSON.stringify(current) !== JSON.stringify(peer) ||
        this.peer("authority") ||
        currentCredential?.accessToken !== credential.accessToken ||
        (await this.authenticated(credential.accessToken)) !== peerId
      )
        throw new Error("Peer identity changed while verifying.");
      const nextValue = JSON.stringify({
        projectId,
        session: { id, harness: identity.provider },
      });
      if (!saved || String(saved.value) !== nextValue) {
        await this.service.store.db
          .prepare(
            "INSERT INTO social_peer_identities VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET value=excluded.value WHERE value<>excluded.value",
          )
          .run(id, nextValue);
      }
    }
  }
  private async access(sessionId: string) {
    const authority = this.peer("authority");
    if (!authority) return undefined;
    // Verify locally before requesting a central grant; tools cannot choose a
    // different session identity by passing JSON fields.
    await this.service.sessionIdentity(sessionId);
    const grant = await this.rpc<{
      token: string;
      expiresAt: number;
      environmentId: string;
    }>(authority, "social.peer.grant", { sessionId });
    return { ...grant, endpoint: authority.endpoint };
  }
}
