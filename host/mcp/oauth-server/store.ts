import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { HostStore } from "../../store";

/**
 * Tables of the Host's OAuth authorization server. Every secret (codes, tokens, the consent
 * page nonce and match code) is stored as a SHA-256 digest only.
 */
export async function createOAuthTables(store: HostStore): Promise<void> {
  await store.ready;
  await store.db.exec(`CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
    id TEXT PRIMARY KEY, name TEXT, redirect_uris TEXT NOT NULL, scope TEXT,
    created_at INTEGER NOT NULL, used_at INTEGER, remote INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS mcp_oauth_consents (
    id TEXT PRIMARY KEY, nonce_hash TEXT NOT NULL, code_hash TEXT NOT NULL,
    client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL, state TEXT NOT NULL,
    challenge TEXT NOT NULL, resource TEXT NOT NULL, scopes TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, shown_at INTEGER,
    status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, decision TEXT
  );
  CREATE TABLE IF NOT EXISTS mcp_oauth_grants (
    id TEXT PRIMARY KEY, client_id TEXT NOT NULL, client_name TEXT, redirect_uri TEXT NOT NULL,
    project_id TEXT NOT NULL, scopes TEXT NOT NULL, resource TEXT NOT NULL,
    created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, activated_at INTEGER,
    revoked_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS mcp_oauth_tokens (
    hash TEXT PRIMARY KEY, kind TEXT NOT NULL, family TEXT NOT NULL, client_id TEXT NOT NULL,
    project_id TEXT NOT NULL, scopes TEXT NOT NULL, resource TEXT NOT NULL,
    redirect_uri TEXT, challenge TEXT, expires_at INTEGER NOT NULL, revoked_at INTEGER,
    used_at INTEGER, created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS mcp_oauth_tokens_family ON mcp_oauth_tokens(family);`);
}

export const secretDigest = (value: string) => createHash("sha256").update(value).digest("hex");

/** 32 random bytes as 43 base64url characters, the shape the `/mcp` bearer gate accepts. */
export const newSecret = () => randomBytes(32).toString("base64url");

export function sameDigest(value: string, digest: string): boolean {
  const actual = Buffer.from(secretDigest(value), "hex");
  const expected = Buffer.from(digest, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A fixed one-minute window; refuses once `limit` admissions were counted in it. */
export class RateWindow {
  private start = 0;
  private count = 0;
  constructor(private readonly limit: number) {}
  admit(now: number): boolean {
    if (now - this.start >= 60_000 || now < this.start) {
      this.start = now;
      this.count = 0;
    }
    return ++this.count <= this.limit;
  }
}

/**
 * A `RateWindow` per key, such as a registered client. Keys whose window ended are dropped once
 * the map holds `maxKeys`, so it stays bounded by the callers active within a minute; past that
 * a new key is refused rather than growing the map.
 */
export class KeyedRateWindows {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(
    private readonly limit: number,
    private readonly maxKeys: number,
  ) {}
  admit(key: string, now: number): boolean {
    let entry = this.windows.get(key);
    if (!entry && this.windows.size >= this.maxKeys) {
      for (const [other, window] of this.windows)
        if (now - window.start >= 60_000 || now < window.start) this.windows.delete(other);
      if (this.windows.size >= this.maxKeys) return false;
    }
    if (!entry) this.windows.set(key, (entry = { start: now, count: 0 }));
    else if (now - entry.start >= 60_000 || now < entry.start)
      Object.assign(entry, { start: now, count: 0 });
    return ++entry.count <= this.limit;
  }
}

/** Decodes a stored JSON column; corrupt persistence never becomes authority. */
export function storedJson<T>(raw: unknown, valid: (value: unknown) => value is T): T | undefined {
  try {
    const value: unknown = JSON.parse(String(raw));
    return valid(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
