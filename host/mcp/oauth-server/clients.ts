import { randomUUID } from "node:crypto";
import type { HostStore } from "../../store";
import type { ClientRegistration } from "./registration";
import { validRedirectUri } from "./registration";
import { isOAuthScope, type OAuthScope } from "./scopes";
import { storedJson } from "./store";

/** Per realm: remote registrations never evict this computer's own clients. */
export const MAX_CLIENTS = 100;
/** A registration that never completed an authorization is forgotten after a day. */
export const UNUSED_CLIENT_TTL_MS = 24 * 60 * 60_000;

export type OAuthClient = {
  id: string;
  name: string | undefined;
  redirectUris: string[];
  scopes: OAuthScope[] | undefined;
  createdAt: number;
  usedAt: number | undefined;
};

const validUris = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every(validRedirectUri);
const validScopes = (value: unknown): value is OAuthScope[] =>
  Array.isArray(value) && value.every(isOAuthScope);

/** Dynamically registered public clients (RFC 7591). */
export class OAuthClients {
  constructor(
    private readonly store: HostStore,
    private readonly ready: Promise<void>,
    private readonly now: () => number,
  ) {}

  /**
   * Stores a client registered through the local or the remote realm; at that realm's cap its
   * oldest client without an active grant is evicted.
   */
  async register(
    registration: ClientRegistration,
    remote: boolean,
  ): Promise<OAuthClient | undefined> {
    await this.ready;
    const db = this.store.db;
    const realm = remote ? 1 : 0;
    return await db.scope(async () => {
      const now = this.now();
      await db
        .prepare("DELETE FROM mcp_oauth_clients WHERE used_at IS NULL AND created_at<=?")
        .run(now - UNUSED_CLIENT_TTL_MS);
      const count = Number(
        (await db.prepare("SELECT COUNT(*) AS n FROM mcp_oauth_clients WHERE remote=?").get(realm))
          ?.n ?? 0,
      );
      if (count >= MAX_CLIENTS) {
        const evict = await db
          .prepare(
            `SELECT id FROM mcp_oauth_clients c WHERE c.remote=? AND NOT EXISTS (
              SELECT 1 FROM mcp_oauth_grants g WHERE g.client_id=c.id AND g.revoked_at IS NULL
                AND g.expires_at>? AND g.activated_at IS NOT NULL
            ) ORDER BY COALESCE(used_at, created_at) ASC LIMIT 1`,
          )
          .get(realm, now);
        if (!evict) return undefined;
        await db.prepare("DELETE FROM mcp_oauth_clients WHERE id=?").run(evict.id);
      }
      const client: OAuthClient = {
        id: randomUUID(),
        name: registration.name,
        redirectUris: registration.redirectUris,
        scopes: registration.scopes?.length ? registration.scopes : undefined,
        createdAt: now,
        usedAt: undefined,
      };
      await db
        .prepare("INSERT INTO mcp_oauth_clients VALUES (?,?,?,?,?,NULL,?)")
        .run(
          client.id,
          client.name ?? null,
          JSON.stringify(client.redirectUris),
          client.scopes ? JSON.stringify(client.scopes) : null,
          now,
          realm,
        );
      return client;
    });
  }

  async get(id: string): Promise<OAuthClient | undefined> {
    await this.ready;
    const row = await this.store.db.prepare("SELECT * FROM mcp_oauth_clients WHERE id=?").get(id);
    if (!row) return undefined;
    if (row.used_at === null && row.created_at <= this.now() - UNUSED_CLIENT_TTL_MS)
      return undefined;
    const redirectUris = storedJson(row.redirect_uris, validUris);
    const scopes = row.scope === null ? undefined : storedJson(row.scope, validScopes);
    if (!redirectUris || (row.scope !== null && !scopes)) return undefined;
    return {
      id: row.id,
      name: typeof row.name === "string" ? row.name : undefined,
      redirectUris,
      scopes,
      createdAt: row.created_at,
      usedAt: row.used_at ?? undefined,
    };
  }

  /** Marks the client as authorized at least once, which exempts it from the unused TTL. */
  async markUsed(id: string): Promise<void> {
    await this.store.db
      .prepare("UPDATE mcp_oauth_clients SET used_at=? WHERE id=?")
      .run(this.now(), id);
  }
}
