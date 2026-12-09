import { createHash, randomUUID } from "node:crypto";
import type { HostStore } from "../../store";
import type { StoreRow } from "../../store-db";
import { validMcpScopes, type McpGrant } from "../mcp-tokens";
import type { OAuthClients } from "./clients";
import type { ConsentDecision } from "./consents";
import { grantScopesOf, isOAuthScope, resourceIn, type OAuthScope } from "./scopes";
import { newSecret, secretDigest, storedJson } from "./store";

export const CODE_TTL_MS = 60_000;
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 30 * 86400_000;
/** Grant ids carry this prefix so the owner token RPCs can tell them from manual grants. */
export const OAUTH_GRANT_PREFIX = "oauth_";

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};
export type TokenError = {
  error: "invalid_grant" | "invalid_scope" | "invalid_target";
  error_description: string;
};

/** Secret-free summary of one authorized client for the owner's token list. */
export type OAuthGrantSummary = {
  id: string;
  clientName?: string;
  redirectHost: string;
  projectId: string;
  scopes: McpGrant["scopes"];
  resource: string;
  createdAt: number;
  expiresAt: number;
  revokedAt?: number;
};

const validScopes = (value: unknown): value is OAuthScope[] =>
  Array.isArray(value) && value.length > 0 && value.every(isOAuthScope);

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

const invalid = (description: string): TokenError => ({
  error: "invalid_grant",
  error_description: description,
});

/**
 * Codes, access and refresh tokens. One authorization (a consent approval) is one family:
 * every token it produces shares the family id, and a replayed code or rotated refresh token
 * revokes the whole family.
 */
export class OAuthTokens {
  constructor(
    private readonly store: HostStore,
    private readonly ready: Promise<void>,
    private readonly now: () => number,
    private readonly clients: OAuthClients,
  ) {}

  /** A single-use code for an approved consent, bound to its client, redirect and challenge. */
  async issueCode(
    binding: {
      clientId: string;
      clientName: string | undefined;
      redirectUri: string;
      challenge: string;
      resource: string;
    },
    decision: ConsentDecision,
  ): Promise<string> {
    await this.ready;
    const db = this.store.db;
    const code = newSecret();
    const family = randomUUID();
    const now = this.now();
    await db.scope(async () => {
      // Authorizations whose code was never redeemed leave no visible grant behind.
      await db
        .prepare("DELETE FROM mcp_oauth_grants WHERE activated_at IS NULL AND created_at<=?")
        .run(now - 10 * 60_000);
      await db.prepare("DELETE FROM mcp_oauth_tokens WHERE expires_at<=?").run(now - 86400_000);
      const scopes = JSON.stringify(decision.scopes);
      await db
        .prepare("INSERT INTO mcp_oauth_grants VALUES (?,?,?,?,?,?,?,?,?,NULL,NULL)")
        .run(
          family,
          binding.clientId,
          binding.clientName ?? null,
          binding.redirectUri,
          decision.projectId,
          scopes,
          binding.resource,
          now,
          decision.expiresAt,
        );
      await db
        .prepare("INSERT INTO mcp_oauth_tokens VALUES (?,'code',?,?,?,?,?,?,?,?,NULL,NULL,?)")
        .run(
          secretDigest(code),
          family,
          binding.clientId,
          decision.projectId,
          scopes,
          binding.resource,
          binding.redirectUri,
          binding.challenge,
          now + CODE_TTL_MS,
          now,
        );
    });
    return code;
  }

  /** `realm` is the issuing address (see `resourceIn`); another realm's code is unknown here. */
  async exchangeCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    verifier: string;
    resource: string | undefined;
    realm: string;
  }): Promise<TokenResponse | TokenError> {
    await this.ready;
    const db = this.store.db;
    return await db.scope(async () => {
      const hash = secretDigest(input.code);
      const row = await db
        .prepare("SELECT * FROM mcp_oauth_tokens WHERE hash=? AND kind='code'")
        .get(hash);
      if (!row || !resourceIn(input.realm, row.resource))
        return invalid("Unknown authorization code.");
      const claimed = await db
        .prepare("UPDATE mcp_oauth_tokens SET used_at=? WHERE hash=? AND used_at IS NULL")
        .run(this.now(), hash);
      if (Number(claimed.changes) !== 1) {
        await this.revokeFamily(row.family);
        return invalid("Authorization code was already used; its tokens are revoked.");
      }
      if (row.revoked_at !== null || row.expires_at <= this.now())
        return invalid("Authorization code expired.");
      if (
        row.client_id !== input.clientId ||
        row.redirect_uri !== input.redirectUri ||
        row.challenge !== s256(input.verifier)
      )
        return invalid("Authorization code does not match this client, redirect or verifier.");
      if (input.resource !== undefined && input.resource !== row.resource)
        return { error: "invalid_target", error_description: "Resource does not match." };
      const scopes = storedJson(row.scopes, validScopes);
      const grant = await this.activeGrant(row.family);
      if (!scopes || !grant) return invalid("Authorization is no longer valid.");
      await db
        .prepare("UPDATE mcp_oauth_grants SET activated_at=? WHERE id=?")
        .run(this.now(), row.family);
      await this.clients.markUsed(row.client_id);
      return await this.issuePair(row, scopes, grant.expires_at);
    });
  }

  async refresh(input: {
    refreshToken: string;
    clientId: string;
    scopes: OAuthScope[] | undefined;
    resource: string | undefined;
    realm: string;
  }): Promise<TokenResponse | TokenError> {
    await this.ready;
    const db = this.store.db;
    return await db.scope(async () => {
      const hash = secretDigest(input.refreshToken);
      const row = await db
        .prepare("SELECT * FROM mcp_oauth_tokens WHERE hash=? AND kind='refresh'")
        .get(hash);
      if (!row || !resourceIn(input.realm, row.resource)) return invalid("Unknown refresh token.");
      if (row.used_at !== null) {
        // A rotated token came back: someone holds a copy. End the whole authorization.
        await this.revokeFamily(row.family);
        return invalid("Refresh token was already used; this authorization is revoked.");
      }
      if (row.revoked_at !== null || row.expires_at <= this.now())
        return invalid("Refresh token expired or revoked.");
      if (row.client_id !== input.clientId)
        return invalid("Refresh token belongs to another client.");
      if (input.resource !== undefined && input.resource !== row.resource)
        return { error: "invalid_target", error_description: "Resource does not match." };
      const current = storedJson(row.scopes, validScopes);
      const grant = await this.activeGrant(row.family);
      if (!current || !grant) return invalid("Authorization is no longer valid.");
      if (input.scopes && !input.scopes.every((scope) => current.includes(scope)))
        return { error: "invalid_scope", error_description: "Scope exceeds the authorization." };
      const claimed = await db
        .prepare("UPDATE mcp_oauth_tokens SET used_at=? WHERE hash=? AND used_at IS NULL")
        .run(this.now(), hash);
      if (Number(claimed.changes) !== 1) return invalid("Refresh token was already used.");
      return await this.issuePair(
        row,
        input.scopes?.length ? input.scopes : current,
        grant.expires_at,
      );
    });
  }

  /** RFC 7009: a refresh token ends its family; an access token ends only itself. */
  async revoke(token: string, clientId: string | undefined): Promise<void> {
    await this.ready;
    const db = this.store.db;
    await db.scope(async () => {
      const row = await db
        .prepare("SELECT * FROM mcp_oauth_tokens WHERE hash=? AND kind IN ('access','refresh')")
        .get(secretDigest(token));
      if (!row || (clientId !== undefined && clientId !== row.client_id)) return;
      if (row.kind === "refresh") await this.revokeFamily(row.family);
      else
        await db
          .prepare("UPDATE mcp_oauth_tokens SET revoked_at=? WHERE hash=? AND revoked_at IS NULL")
          .run(this.now(), row.hash);
    });
  }

  /** An access token as the grant shape scope enforcement already uses, bound to its resource. */
  async resolve(token: string): Promise<McpGrant | undefined> {
    await this.ready;
    const db = this.store.db;
    return await db.scope(async () => {
      const row = await db
        .prepare("SELECT * FROM mcp_oauth_tokens WHERE hash=? AND kind='access'")
        .get(secretDigest(token));
      const now = this.now();
      if (!row || row.revoked_at !== null || row.expires_at <= now) return undefined;
      const grant = await this.activeGrant(row.family);
      const scopes = storedJson(row.scopes, validScopes);
      if (!grant || !scopes) return undefined;
      const grantScopes = grantScopesOf(scopes);
      if (!validMcpScopes(grantScopes)) return undefined;
      try {
        await this.store.project(row.project_id);
      } catch {
        return undefined;
      }
      return {
        id: `${OAUTH_GRANT_PREFIX}${row.family}`,
        name: typeof grant.client_name === "string" ? grant.client_name : "OAuth client",
        projectId: row.project_id,
        scopes: grantScopes,
        createdAt: grant.created_at,
        expiresAt: row.expires_at,
        resource: row.resource,
      };
    });
  }

  async grants(): Promise<OAuthGrantSummary[]> {
    await this.ready;
    const rows = await this.store.db
      .prepare(
        "SELECT * FROM mcp_oauth_grants WHERE activated_at IS NOT NULL ORDER BY created_at DESC LIMIT 200",
      )
      .all();
    return rows.flatMap((row) => {
      const scopes = storedJson(row.scopes, validScopes);
      if (!scopes) return [];
      let host = "";
      try {
        host = new URL(row.redirect_uri).host;
      } catch {
        // A stored redirect is validated at registration; an unreadable one shows no host.
      }
      return [
        {
          id: `${OAUTH_GRANT_PREFIX}${row.id}`,
          ...(typeof row.client_name === "string" ? { clientName: row.client_name } : {}),
          redirectHost: host,
          projectId: row.project_id,
          scopes: grantScopesOf(scopes),
          resource: row.resource,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          ...(row.revoked_at !== null ? { revokedAt: row.revoked_at } : {}),
        },
      ];
    });
  }

  /** Owner revocation of one authorized client; `false` when no such grant exists. */
  async revokeGrant(id: string): Promise<boolean> {
    await this.ready;
    if (!id.startsWith(OAUTH_GRANT_PREFIX)) return false;
    const family = id.slice(OAUTH_GRANT_PREFIX.length);
    const db = this.store.db;
    return await db.scope(async () => {
      const row = await db.prepare("SELECT id FROM mcp_oauth_grants WHERE id=?").get(family);
      if (!row) return false;
      await this.revokeFamily(family);
      return true;
    });
  }

  private async activeGrant(family: string) {
    const grant = await this.store.db
      .prepare("SELECT * FROM mcp_oauth_grants WHERE id=?")
      .get(family);
    return grant && grant.revoked_at === null && grant.expires_at > this.now() ? grant : undefined;
  }

  private async revokeFamily(family: string) {
    const now = this.now();
    await this.store.db
      .prepare("UPDATE mcp_oauth_tokens SET revoked_at=? WHERE family=? AND revoked_at IS NULL")
      .run(now, family);
    await this.store.db
      .prepare("UPDATE mcp_oauth_grants SET revoked_at=? WHERE id=? AND revoked_at IS NULL")
      .run(now, family);
  }

  private async issuePair(
    /** The code or refresh token row the new pair continues. */
    from: StoreRow,
    scopes: OAuthScope[],
    grantExpiresAt: number,
  ): Promise<TokenResponse> {
    const now = this.now();
    const access = newSecret();
    const refresh = newSecret();
    const accessExpires = Math.min(now + ACCESS_TTL_MS, grantExpiresAt);
    const refreshExpires = Math.min(now + REFRESH_TTL_MS, grantExpiresAt);
    const insert = this.store.db.prepare(
      "INSERT INTO mcp_oauth_tokens VALUES (?,?,?,?,?,?,?,NULL,NULL,?,NULL,NULL,?)",
    );
    const stored = JSON.stringify(scopes);
    for (const [token, kind, expires] of [
      [access, "access", accessExpires],
      [refresh, "refresh", refreshExpires],
    ] as const)
      await insert.run(
        secretDigest(token),
        kind,
        from.family,
        from.client_id,
        from.project_id,
        stored,
        from.resource,
        expires,
        now,
      );
    return {
      access_token: access,
      token_type: "Bearer",
      expires_in: Math.max(1, Math.ceil((accessExpires - now) / 1000)),
      refresh_token: refresh,
      scope: scopes.join(" "),
    };
  }
}
