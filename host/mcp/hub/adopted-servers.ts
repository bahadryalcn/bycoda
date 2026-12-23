import { randomUUID } from "node:crypto";
import type { SecretValueStore } from "../../secrets/secret-store";
import { mcpConnectionSettings, mcpServerIdentity, type InventoryDefinition } from "./inventory";
import { MCP_SHARING, readToolNames, type McpSharing } from "./policy";
import { projectMcpAccount } from "./project-credentials";

type Profile = NonNullable<InventoryDefinition["profile"]>;
type Adopted = InventoryDefinition & { profile: Profile };
type Authorize = () => Promise<void>;
const MAX_PROFILES = 500;
const MAX_CACHED_SCOPES = 32;
const STALE = "The MCP connection changed. Refresh and try again.";

const isAdopted = (entry: unknown): entry is Adopted => {
  const def = entry as Partial<Adopted> | null;
  const profile = def?.profile;
  return (
    !!def &&
    typeof def.name === "string" &&
    (def.kind === "stdio" ? typeof def.command === "string" : typeof def.url === "string") &&
    Array.isArray(def.aliases) &&
    Array.isArray(def.sources) &&
    !!profile &&
    typeof profile.id === "string" &&
    typeof profile.revision === "string" &&
    (profile.scope === "user" || profile.scope === "project") &&
    typeof profile.enabled === "boolean" &&
    (profile.sharing === undefined || MCP_SHARING.includes(profile.sharing)) &&
    (profile.readTools === undefined || !!readToolNames(profile.readTools))
  );
};

/**
 * Connections taken over from provider files, one registry per scope. A connection is adopted
 * once and then belongs to the Hub: a later change or removal in the provider file is reported
 * on the connection and applied only when the owner asks. Full connection settings are
 * private, including credentials that appear inside arguments or URLs.
 */
export class AdoptedMcpServers {
  private readonly state = new Map<string, Adopted[]>();
  private readonly scans = new Map<string, { input: InventoryDefinition[]; result: Adopted[] }>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly vault: SecretValueStore) {}

  /** The scope's connections, each marked when its provider source changed or disappeared. */
  adopt(cwd: string | undefined, scanned: InventoryDefinition[]): Promise<Adopted[]> {
    const key = this.key(cwd);
    const cached = this.scans.get(key);
    if (cached?.input === scanned) return Promise.resolve(cached.result);
    return this.run(async () => {
      const latest = this.scans.get(key);
      if (latest?.input === scanned) return latest.result;
      const known = await this.read(key);
      const scope = cwd ? "project" : "user";
      const present = this.byIdentity(scanned, scope);
      const state = new Map<string, Profile["source"]>();
      const definitions = known.map((def) => {
        const identity = mcpServerIdentity(def);
        const discovered = present.get(identity);
        if (!discovered) {
          state.set(def.profile.id, "removed");
          return def;
        }
        present.delete(identity);
        if (mcpConnectionSettings(def) !== mcpConnectionSettings(discovered))
          state.set(def.profile.id, "changed");
        return { ...def, aliases: discovered.aliases, sources: discovered.sources };
      });
      const used = new Set(definitions.map((def) => def.name));
      for (const def of present.values()) {
        if (definitions.length >= MAX_PROFILES) throw new Error("MCP adoption capacity reached.");
        const base = def.name.slice(0, 54);
        let name = def.name;
        for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
        used.add(name);
        definitions.push({
          ...def,
          name,
          profile: { id: randomUUID(), revision: randomUUID(), scope, enabled: true },
        });
      }
      await this.save(key, definitions, known);
      const result = definitions.map((def) => {
        const source = state.get(def.profile.id);
        return source ? { ...def, profile: { ...def.profile, source } } : def;
      });
      this.scans.set(key, { input: scanned, result });
      if (this.state.size > MAX_CACHED_SCOPES) {
        const oldest = [...this.state.keys()].find((scope) => scope !== "adopted:global");
        if (oldest) {
          this.state.delete(oldest);
          this.scans.delete(oldest);
        }
      }
      return result;
    });
  }

  setEnabled(
    cwd: string | undefined,
    id: string,
    revision: string,
    enabled: boolean,
    authorize: Authorize,
  ) {
    return this.change(cwd, id, revision, authorize, (item) => ({
      ...item,
      profile: { ...item.profile, enabled },
    }));
  }

  /** `undefined` returns the connection to automatic sharing. */
  setSharing(
    cwd: string | undefined,
    id: string,
    revision: string,
    sharing: McpSharing | undefined,
    authorize: Authorize,
  ) {
    return this.change(cwd, id, revision, authorize, (item) => {
      const { sharing: _previous, ...profile } = item.profile;
      return { ...item, profile: sharing ? { ...profile, sharing } : profile };
    });
  }

  /** The owner's list of tools that only read; an empty list clears it. */
  setReadTools(
    cwd: string | undefined,
    id: string,
    revision: string,
    readTools: string[],
    authorize: Authorize,
  ) {
    return this.change(cwd, id, revision, authorize, (item) => {
      const { readTools: _previous, ...profile } = item.profile;
      return { ...item, profile: readTools.length ? { ...profile, readTools } : profile };
    });
  }

  /** Replace the saved settings with what the provider files declare now. */
  reimport(
    cwd: string | undefined,
    id: string,
    revision: string,
    scanned: InventoryDefinition[],
    authorize: Authorize,
  ) {
    const present = this.byIdentity(scanned, cwd ? "project" : "user");
    return this.change(cwd, id, revision, authorize, (item) => {
      const discovered = present.get(mcpServerIdentity(item));
      if (!discovered) throw new Error("No provider file declares this MCP server any more.");
      return { ...discovered, name: item.name, profile: item.profile };
    });
  }

  /** Forget a connection whose provider source is gone; a declared one would be adopted again. */
  remove(
    cwd: string | undefined,
    id: string,
    revision: string,
    scanned: InventoryDefinition[],
    authorize: Authorize,
  ) {
    const present = this.byIdentity(scanned, cwd ? "project" : "user");
    return this.change(cwd, id, revision, authorize, (item) => {
      if (present.has(mcpServerIdentity(item)))
        throw new Error("A provider file still declares this MCP server. Turn it off instead.");
      return undefined;
    });
  }

  private byIdentity(scanned: InventoryDefinition[], scope: "user" | "project") {
    return new Map<string, InventoryDefinition>(
      scanned.map((def) => [
        mcpServerIdentity(def),
        { ...def, aliases: def.aliases.map((alias) => ({ ...alias, scope })) },
      ]),
    );
  }

  /** One revision-checked edit; resolves to undefined when the id is not an adopted connection. */
  private change(
    cwd: string | undefined,
    id: string,
    revision: string,
    authorize: Authorize,
    edit: (item: Adopted) => Adopted | undefined,
  ) {
    const key = this.key(cwd);
    return this.run(async () => {
      const known = await this.read(key);
      const item = known.find((def) => def.profile.id === id);
      if (!item) return undefined;
      if (item.profile.revision !== revision) throw new Error(STALE);
      const edited = edit(item);
      const next = edited && {
        ...edited,
        profile: { ...edited.profile, revision: randomUUID() },
      };
      const definitions = known.flatMap((def) => (def === item ? (next ? [next] : []) : [def]));
      await authorize();
      await this.save(key, definitions, known);
      this.scans.delete(key);
      return next
        ? { name: id, revision: next.profile.revision, enabled: next.profile.enabled }
        : { removed: true as const };
    });
  }

  private async save(key: string, definitions: Adopted[], known: Adopted[]) {
    const serialized = JSON.stringify(definitions);
    if (serialized !== JSON.stringify(known)) await this.vault.set(key, serialized);
    this.state.set(key, definitions);
  }

  private key(cwd: string | undefined) {
    return `adopted:${cwd ? projectMcpAccount(cwd) : "global"}`;
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const request = this.tail.catch(() => undefined).then(operation);
    this.tail = request;
    return request;
  }

  private async read(key: string): Promise<Adopted[]> {
    const known = this.state.get(key);
    if (known) return known;
    const stored = await this.vault.get(key);
    if (stored === undefined) return [];
    let definitions: unknown;
    try {
      definitions = JSON.parse(stored);
    } catch {
      definitions = undefined;
    }
    if (!Array.isArray(definitions) || !definitions.every(isAdopted))
      throw new Error("The adopted MCP registry is unreadable.");
    return definitions;
  }
}
