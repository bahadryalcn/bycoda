import { randomInt, randomUUID } from "node:crypto";
import { z } from "zod";
import type { HostStore } from "../../store";
import type { OAuthClient } from "./clients";
import { isOAuthScope, OAUTH_SCOPES, type OAuthScope } from "./scopes";
import { newSecret, RateWindow, sameDigest, secretDigest, storedJson } from "./store";

export const CONSENT_TTL_MS = 2 * 60_000;
export const MAX_CODE_ATTEMPTS = 3;
/** Pending requests per realm, so remote clients can never crowd out this computer's own. */
const MAX_PENDING = 10;
const MAX_PENDING_PER_CLIENT = 3;
/** New requests per minute; each one reaches the owner, so remote ones are fewer. */
const CONSENTS_PER_MINUTE = { local: 10, remote: 6 };
/** Phones hear about the first request of a realm, then at most once a minute. */
const PUSH_INTERVAL_MS = 60_000;
/** No 0/O, 1/I/L: the owner reads the code from one screen and types it on another. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

export type ConsentRequest = {
  client: OAuthClient;
  redirectUri: string;
  state: string;
  challenge: string;
  /** `/mcp` or `/mcp/<group>`. */
  resource: string;
  scopes: OAuthScope[];
};

/** What the owner sees: no code, nonce, state or challenge. Client name is untrusted text. */
export type PendingConsent = {
  id: string;
  clientName?: string;
  redirectHost: string;
  resource: string;
  scopes: OAuthScope[];
  createdAt: number;
  expiresAt: number;
  attemptsLeft: number;
};

export type ConsentDecision = { projectId: string; scopes: OAuthScope[]; expiresAt: number };

export type ConsentPoll =
  | { status: "pending" }
  | { status: "denied"; redirectUri: string; state: string }
  | {
      status: "approved";
      clientId: string;
      redirectUri: string;
      state: string;
      challenge: string;
      resource: string;
      decision: ConsentDecision;
    }
  | { status: "closed" };

export type DecideResult =
  | { status: "approved" | "denied" | "locked" | "closed" }
  | { status: "mismatch"; attemptsLeft: number };

export const DECIDE_INPUT = z.strictObject({
  id: z.string().min(1).max(64),
  approve: z.boolean(),
  code: z.string().max(32).optional(),
  projectId: z.string().min(1).max(256).optional(),
  scopes: z.array(z.enum(OAUTH_SCOPES)).min(1).max(OAUTH_SCOPES.length).optional(),
  expiresInDays: z.number().int().min(1).max(366).optional(),
});

const validScopes = (value: unknown): value is OAuthScope[] =>
  Array.isArray(value) && value.length > 0 && value.every(isOAuthScope);
const validDecision = (value: unknown): value is ConsentDecision =>
  !!value &&
  typeof value === "object" &&
  typeof (value as ConsentDecision).projectId === "string" &&
  validScopes((value as ConsentDecision).scopes) &&
  Number.isSafeInteger((value as ConsentDecision).expiresAt);

const normalizeCode = (code: string) => code.toUpperCase().replace(/[\s-]/g, "");

function redirectHost(uri: string) {
  try {
    return new URL(uri).host;
  } catch {
    return "";
  }
}

type Realm = "local" | "remote";
/** Stored resources are a bare path locally and start with the public origin remotely. */
const realmOf = (resource: string): Realm => (resource.startsWith("/") ? "local" : "remote");
const IN_REALM = "(substr(resource,1,1)='/')=?";

/**
 * Pending owner consents. One record per browser page, answered once from any owner device:
 * the first decision wins, a mismatched match code counts against the request, and an
 * unanswered request is denied when it expires. Local and remote requests have their own
 * limits, so a stranger reaching the public address cannot block this computer's clients.
 */
export class OAuthConsents {
  private readonly creations = {
    local: new RateWindow(CONSENTS_PER_MINUTE.local),
    remote: new RateWindow(CONSENTS_PER_MINUTE.remote),
  };
  private readonly pushedAt = { local: -Infinity, remote: -Infinity };

  constructor(
    private readonly store: HostStore,
    private readonly ready: Promise<void>,
    private readonly now: () => number,
    /**
     * Tells the owner's phones that a page now shows its match code: for the first such page of
     * a realm, then at most once a minute, since the owner's list shows every waiting request.
     */
    private readonly shown: (id: string) => void,
  ) {}

  /** `undefined` when too many requests of the request's realm are pending or arriving. */
  async create(
    request: ConsentRequest,
  ): Promise<{ id: string; nonce: string; code: string; expiresAt: number } | undefined> {
    await this.ready;
    const db = this.store.db;
    const now = this.now();
    const realm = realmOf(request.resource);
    if (!this.creations[realm].admit(now)) return undefined;
    return await db.scope(async () => {
      await db
        .prepare(
          "UPDATE mcp_oauth_consents SET status='expired' WHERE status='pending' AND expires_at<=?",
        )
        .run(now);
      await db.prepare("DELETE FROM mcp_oauth_consents WHERE created_at<=?").run(now - 60 * 60_000);
      // Reloading the same authorization page replaces its own earlier request.
      await db
        .prepare(
          "UPDATE mcp_oauth_consents SET status='expired' WHERE status='pending' AND client_id=? AND state=? AND challenge=?",
        )
        .run(request.client.id, request.state, request.challenge);
      const counts = await db
        .prepare(
          `SELECT COUNT(*) AS total, SUM(client_id=?) AS mine FROM mcp_oauth_consents
            WHERE status='pending' AND ${IN_REALM}`,
        )
        .get(request.client.id, realm === "local" ? 1 : 0);
      if (
        Number(counts?.total ?? 0) >= MAX_PENDING ||
        Number(counts?.mine ?? 0) >= MAX_PENDING_PER_CLIENT
      )
        return undefined;
      const id = randomUUID();
      const nonce = newSecret();
      const code = Array.from(
        { length: CODE_LENGTH },
        () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
      ).join("");
      const expiresAt = now + CONSENT_TTL_MS;
      await db
        .prepare(
          "INSERT INTO mcp_oauth_consents VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL,'pending',0,NULL)",
        )
        .run(
          id,
          secretDigest(nonce),
          secretDigest(code),
          request.client.id,
          request.redirectUri,
          request.state,
          request.challenge,
          request.resource,
          JSON.stringify(request.scopes),
          now,
          expiresAt,
        );
      return { id, nonce, code, expiresAt };
    });
  }

  /**
   * The browser page's status read, bound to its consent by the page nonce. An approval is
   * handed out once (`closed` afterwards); expiry answers as a denial.
   */
  async poll(id: string, nonce: string): Promise<ConsentPoll | undefined> {
    await this.ready;
    const db = this.store.db;
    let firstShown: Realm | undefined;
    const result = await db.scope(async (): Promise<ConsentPoll | undefined> => {
      const row = await db.prepare("SELECT * FROM mcp_oauth_consents WHERE id=?").get(id);
      if (!row || !sameDigest(nonce, row.nonce_hash)) return undefined;
      const now = this.now();
      if (row.status === "pending" && row.expires_at <= now) {
        await db
          .prepare("UPDATE mcp_oauth_consents SET status='expired' WHERE id=? AND status='pending'")
          .run(id);
        row.status = "expired";
      }
      if (row.status === "pending") {
        if (row.shown_at === null) {
          await db.prepare("UPDATE mcp_oauth_consents SET shown_at=? WHERE id=?").run(now, id);
          firstShown = realmOf(row.resource);
        }
        return { status: "pending" };
      }
      if (row.status === "denied" || row.status === "expired")
        return { status: "denied", redirectUri: row.redirect_uri, state: row.state };
      if (row.status !== "approved") return { status: "closed" };
      const decision = storedJson(row.decision, validDecision);
      const claimed = await db
        .prepare(
          "UPDATE mcp_oauth_consents SET status='delivered' WHERE id=? AND status='approved'",
        )
        .run(id);
      if (!decision || Number(claimed.changes) !== 1) return { status: "closed" };
      return {
        status: "approved",
        clientId: row.client_id,
        redirectUri: row.redirect_uri,
        state: row.state,
        challenge: row.challenge,
        resource: row.resource,
        decision,
      };
    });
    if (firstShown) {
      const now = this.now();
      const last = this.pushedAt[firstShown];
      if (now - last >= PUSH_INTERVAL_MS || now < last) {
        this.pushedAt[firstShown] = now;
        this.shown(id);
      }
    }
    return result;
  }

  async list(): Promise<PendingConsent[]> {
    await this.ready;
    const rows = await this.store.db.readScope(() =>
      this.store.db
        .prepare(
          `SELECT s.*, c.name AS client_name FROM mcp_oauth_consents s
          LEFT JOIN mcp_oauth_clients c ON c.id=s.client_id
          WHERE s.status='pending' AND s.shown_at IS NOT NULL AND s.expires_at>?
          ORDER BY s.created_at ASC`,
        )
        .all(this.now()),
    );
    return rows.flatMap((row) => {
      const scopes = storedJson(row.scopes, validScopes);
      if (!scopes) return [];
      return [
        {
          id: row.id,
          ...(typeof row.client_name === "string" ? { clientName: row.client_name } : {}),
          redirectHost: redirectHost(row.redirect_uri),
          resource: row.resource,
          scopes,
          createdAt: row.created_at,
          expiresAt: row.expires_at,
          attemptsLeft: Math.max(0, MAX_CODE_ATTEMPTS - row.attempts),
        },
      ];
    });
  }

  /** Owner decision; `projectExists` throws for an unknown project. */
  async decide(
    input: Record<string, unknown>,
    projectExists: (id: string) => Promise<unknown>,
  ): Promise<DecideResult> {
    await this.ready;
    const parsed = DECIDE_INPUT.safeParse(input);
    if (!parsed.success) throw new Error("Invalid MCP connection decision.");
    const { id, approve, code, projectId, scopes, expiresInDays } = parsed.data;
    if (approve && (!code || !projectId || !scopes || !expiresInDays))
      throw new Error("Approval needs the match code, a project, scopes and an expiry.");
    if (approve) await projectExists(projectId!);
    const db = this.store.db;
    return await db.scope(async (): Promise<DecideResult> => {
      const row = await db.prepare("SELECT * FROM mcp_oauth_consents WHERE id=?").get(id);
      const now = this.now();
      if (!row || row.status !== "pending" || row.shown_at === null) return { status: "closed" };
      if (row.expires_at <= now) {
        await db
          .prepare("UPDATE mcp_oauth_consents SET status='expired' WHERE id=? AND status='pending'")
          .run(id);
        return { status: "closed" };
      }
      const settle = async (status: "denied" | "approved", decision?: ConsentDecision) =>
        Number(
          (
            await db
              .prepare(
                "UPDATE mcp_oauth_consents SET status=?, decision=? WHERE id=? AND status='pending'",
              )
              .run(status, decision ? JSON.stringify(decision) : null, id)
          ).changes,
        ) === 1;
      if (!approve) return (await settle("denied")) ? { status: "denied" } : { status: "closed" };
      const requested = storedJson(row.scopes, validScopes) ?? [];
      if (!scopes!.every((scope) => requested.includes(scope)))
        throw new Error("Approved scopes must be among the requested scopes.");
      if (!sameDigest(normalizeCode(code!), row.code_hash)) {
        const attempts = row.attempts + 1;
        await db
          .prepare(
            "UPDATE mcp_oauth_consents SET attempts=?, status=? WHERE id=? AND status='pending'",
          )
          .run(attempts, attempts >= MAX_CODE_ATTEMPTS ? "denied" : "pending", id);
        return attempts >= MAX_CODE_ATTEMPTS
          ? { status: "locked" }
          : { status: "mismatch", attemptsLeft: MAX_CODE_ATTEMPTS - attempts };
      }
      const decision: ConsentDecision = {
        projectId: projectId!,
        scopes: requested.filter((scope) => scopes!.includes(scope)),
        expiresAt: now + expiresInDays! * 86400_000,
      };
      return (await settle("approved", decision)) ? { status: "approved" } : { status: "closed" };
    });
  }
}
