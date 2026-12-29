import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute, join, normalize } from "node:path";
import { osSecretValues, type SecretValueStore } from "../../secrets/secret-store";
import type { InventoryDefinition } from "./inventory";

type Credential = { revision: string; values: Record<string, string>; scope?: "user" | "project" };
type Kind = InventoryDefinition["kind"];

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[!#$%&'*+.\x2d^_`|~0-9A-Za-z]+$/;
const TEMPLATE_PATTERN = /\$\{[^}]+\}|\{env:[^}]+\}/;
const RESERVED_HEADERS = new Set([
  "accept",
  "connection",
  "content-length",
  "content-type",
  "expect",
  "host",
  "keep-alive",
  "mcp-protocol-version",
  "mcp-session-id",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export function projectMcpAccount(cwd: string): string {
  if (!isAbsolute(cwd)) throw new Error("An absolute project folder is required.");
  const normalized = normalize(cwd);
  const path =
    process.platform === "win32" ? normalized.replaceAll("\\", "/").toLowerCase() : normalized;
  return `mcp-project:${createHash("sha256").update(path.replace(/\/+$/, "")).digest("hex")}`;
}

function credentialRef(cwd: string | undefined, def: InventoryDefinition): string {
  const identity = [
    cwd ? projectMcpAccount(cwd) : "machine",
    def.profile?.id ?? [def.name, def.source, def.kind, def.command, def.args, def.url],
  ];
  return `mcp-project:${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`;
}

function validate(kind: Kind, values: unknown): Record<string, string> {
  if (!values || typeof values !== "object" || Array.isArray(values))
    throw new Error("MCP credentials must be a map of names to values.");
  const entries = Object.entries(values);
  if (!entries.length || entries.length > 32) throw new Error("Enter between 1 and 32 values.");
  const seen = new Set<string>();
  return Object.fromEntries(
    entries.map(([key, value]) => {
      const header = kind === "http";
      const name = header || process.platform === "win32" ? key.toLowerCase() : key;
      if (
        key.length > 128 ||
        !(header ? HEADER_NAME.test(key) && !RESERVED_HEADERS.has(name) : ENV_NAME.test(key)) ||
        seen.has(name) ||
        typeof value !== "string" ||
        !value.length ||
        value.length > 8192 ||
        ["\0", "\r", "\n"].some((character) => value.includes(character)) ||
        (header && /[^\t\x20-\x7e\x80-\xff]/.test(value))
      )
        throw new Error("Invalid MCP credential name or value.");
      seen.add(name);
      // A pasted token without an auth scheme ("abc" instead of "Bearer abc") is rejected by
      // servers, so a bare Authorization value is sent as a Bearer credential.
      if (header && name === "authorization" && !/\s/.test(value)) return [name, `Bearer ${value}`];
      return [header ? name : key, value];
    }),
  );
}

/** Values saved before entries recorded their kind: invalid for `kind` but valid for the other. */
function savedForOtherKind(kind: Kind, values: unknown): boolean {
  const passes = (candidate: Kind) => {
    try {
      validate(candidate, values);
      return true;
    } catch {
      return false;
    }
  };
  return !passes(kind) && passes(kind === "http" ? "stdio" : "http");
}

export function permitsPrivateHeaders(url: string): boolean {
  const endpoint = URL.parse(url);
  if (!endpoint) return false;
  if (endpoint.username || endpoint.password) return false;
  if (endpoint.protocol === "https:") return true;
  const host = endpoint.hostname;
  return (
    endpoint.protocol === "http:" &&
    (host === "[::1]" || (isIP(host) === 4 && host.startsWith("127.")))
  );
}

export type SkippedMcpCredential = {
  /** Safe header or env variable name; never a credential value. */
  name?: string;
  reason: "templated" | "empty" | "reserved" | "invalid" | "insecureEndpoint";
};

/** Splits discovered headers or env vars into vault-storable entries and safe skipped metadata. */
export function partitionImportCredentials(
  kind: Kind,
  rawValues: Record<string, string>,
  url?: string,
): { storable: Record<string, string>; skipped: SkippedMcpCredential[] } {
  const header = kind === "http";
  const endpointPermitted = !header || (Boolean(url) && permitsPrivateHeaders(url!));
  const storable: Record<string, string> = {};
  const skipped: SkippedMcpCredential[] = [];
  const seen = new Set<string>();
  let count = 0;

  for (const [key, value] of Object.entries(rawValues)) {
    const validKeySyntax =
      key.length > 0 && key.length <= 128 && (header ? HEADER_NAME.test(key) : ENV_NAME.test(key));
    const safeName = validKeySyntax ? key : undefined;
    const normalized = header || process.platform === "win32" ? key.toLowerCase() : key;

    if (header && validKeySyntax && RESERVED_HEADERS.has(normalized)) {
      skipped.push({ name: safeName, reason: "reserved" });
      continue;
    }
    if (typeof value !== "string" || value.length === 0) {
      skipped.push({ ...(safeName ? { name: safeName } : {}), reason: "empty" });
      continue;
    }
    if (TEMPLATE_PATTERN.test(value)) {
      skipped.push({ ...(safeName ? { name: safeName } : {}), reason: "templated" });
      continue;
    }
    if (!endpointPermitted) {
      skipped.push({ ...(safeName ? { name: safeName } : {}), reason: "insecureEndpoint" });
      continue;
    }
    const validValue =
      value.length <= 8192 &&
      !["\0", "\r", "\n"].some((ch) => value.includes(ch)) &&
      (!header || !/[^\t\x20-\x7e\x80-\xff]/.test(value));
    if (!validKeySyntax || !validValue || seen.has(normalized) || count >= 32) {
      skipped.push({ ...(safeName ? { name: safeName } : {}), reason: "invalid" });
      continue;
    }
    seen.add(normalized);
    storable[key] = value;
    count++;
  }
  return { storable, skipped };
}

function credentialKey(kind: Kind, name: string): string {
  return kind === "http" || process.platform === "win32" ? name.toLowerCase() : name;
}

function mergeCredentialValues(
  kind: Kind,
  existing: Record<string, string>,
  incoming: Record<string, string>,
): Record<string, string> {
  const incomingKeys = new Set(Object.keys(incoming).map((key) => credentialKey(kind, key)));
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(existing)) {
    if (!incomingKeys.has(credentialKey(kind, key))) merged[key] = value;
  }
  Object.assign(merged, incoming);
  if (Object.keys(merged).length > 32) throw new Error("Enter between 1 and 32 values.");
  return validate(kind, merged);
}

export class ProjectMcpCredentials {
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly vault: SecretValueStore) {}

  private async readUnlocked(
    cwd: string | undefined,
    def: InventoryDefinition,
  ): Promise<Credential | undefined> {
    const raw = await this.vault.get(credentialRef(cwd, def));
    if (raw === undefined) return undefined;
    try {
      const entry = JSON.parse(raw) as Credential & { kind?: Kind };
      if (typeof entry.revision !== "string" || !/^[a-f0-9-]{36}$/.test(entry.revision))
        throw new Error();
      // A Hub-added server keeps its credential key when an edit switches it between a URL and
      // a command, so values saved for the other kind are stale for this connection: they read
      // as absent instead of failing every MCP list that reads this server's credentials.
      if (entry.kind ? entry.kind !== def.kind : savedForOtherKind(def.kind, entry.values))
        return undefined;
      return {
        revision: entry.revision,
        values: validate(def.kind, entry.values),
        scope: cwd ? "project" : "user",
      };
    } catch {
      throw new Error("Stored MCP project credentials are invalid.");
    }
  }

  async get(cwd: string | undefined, def: InventoryDefinition): Promise<Credential | undefined> {
    await this.writing.catch(() => undefined);
    return this.readUnlocked(cwd, def);
  }

  async set(
    cwd: string | undefined,
    def: InventoryDefinition,
    values: unknown,
    options?: { merge?: boolean },
  ): Promise<void> {
    if (def.kind === "http" && (!def.url || !permitsPrivateHeaders(def.url)))
      throw new Error("Private MCP headers require HTTPS or a loopback IP.");
    const incoming = validate(def.kind, values);
    const ref = credentialRef(cwd, def);
    await this.write(async () => {
      let nextValues = incoming;
      if (options?.merge) {
        const existing = await this.readUnlocked(cwd, def);
        if (existing) nextValues = mergeCredentialValues(def.kind, existing.values, incoming);
      }
      const entry = { revision: randomUUID(), kind: def.kind, values: nextValues };
      await this.vault.set(ref, JSON.stringify(entry));
    });
  }

  clear(cwd: string | undefined, def: InventoryDefinition): Promise<void> {
    const ref = credentialRef(cwd, def);
    return this.write(() => this.vault.delete(ref));
  }

  private write(operation: () => Promise<void>): Promise<void> {
    this.writing = this.writing.catch(() => undefined).then(operation);
    return this.writing;
  }
}

export function osProjectMcpCredentialValues(dataDir: string): SecretValueStore {
  const directory = join(dataDir, "mcp-hub", "project-credentials");
  const namespace = createHash("sha256").update(dataDir).digest("hex").slice(0, 12);
  const store = osSecretValues(directory, `mcp-project-${namespace}`);
  const existing = async () => {
    try {
      await stat(join(directory, "vault", "tokens.enc"));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw new Error("MCP project credential vault unavailable.");
    }
  };
  return {
    get: async (ref) => ((await existing()) ? store.get(ref) : undefined),
    set: store.set,
    delete: async (ref) => {
      if (await existing()) await store.delete(ref);
    },
  };
}
