import { mkdir, readdir, readFile, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import { readStateFile, writeFileAtomic } from "../../storage/atomic-write";

/** Listings captured from one real start, replayed while the child is down. */
export type HubCache = {
  version: 2;
  protocolVersion: string;
  initialize: Record<string, unknown>;
  tools: unknown[];
  lists: Record<string, unknown>;
  savedAt: number;
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const isCache = (value: unknown): value is HubCache => {
  if (!value || typeof value !== "object") return false;
  const cache = value as Partial<HubCache>;
  return (
    cache.version === 2 &&
    typeof cache.protocolVersion === "string" &&
    !!cache.initialize &&
    typeof cache.initialize === "object" &&
    Array.isArray(cache.tools) &&
    !!cache.lists &&
    typeof cache.lists === "object"
  );
};

/** A cache neither written nor read for this long is removed. */
export const CACHE_MAX_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
/** Launch folders and credentials each make their own file; only the newest per server stay. */
export const CACHE_KEPT_PER_SERVER = 5;
/** `<server>-<launch digest>.json`, the only names `prune` may look at. */
const CACHE_FILE = /^(.+)-[0-9a-f]{10}\.json$/;

/** One file per server name under `<dataDir>/mcp-hub/`, written atomically. */
export class HubCacheStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir, "mcp-hub");
  }

  private file(name: string): string {
    if (!NAME.test(name)) throw new Error("Invalid MCP server name.");
    return join(this.dir, `${name}.json`);
  }

  async read(name: string): Promise<HubCache | undefined> {
    try {
      const result = await readStateFile(this.file(name), (text) => JSON.parse(text) as unknown, {
        quarantine: false,
      });
      if (result.status !== "ok" || !isCache(result.value)) return undefined;
      // The modification time records the last use, which `prune` goes by.
      const used = new Date();
      await utimes(this.file(name), used, used).catch(() => undefined);
      return result.value;
    } catch {
      return undefined;
    }
  }

  /**
   * Removes idle and surplus cache files, never one in `inUse`. A file qualifies only with a
   * cache name and a cache body, so other Hub state in the folder is never touched.
   */
  async prune(inUse: ReadonlySet<string>, now = Date.now()): Promise<void> {
    const entries = await readdir(this.dir, { withFileTypes: true }).catch(() => []);
    const servers = new Map<string, Array<{ file: string; name: string; usedAt: number }>>();
    for (const entry of entries) {
      const server = CACHE_FILE.exec(entry.name)?.[1];
      const name = entry.name.slice(0, -".json".length);
      if (!server || !entry.isFile() || !NAME.test(name)) continue;
      const file = join(this.dir, entry.name);
      try {
        const value = JSON.parse(await readFile(file, "utf8")) as unknown;
        if (!isCache(value) || typeof value.savedAt !== "number") continue;
        const files = servers.get(server) ?? [];
        files.push({ file, name, usedAt: (await stat(file)).mtimeMs });
        servers.set(server, files);
      } catch {
        // Unreadable or not JSON: not provably ours, so it stays.
      }
    }
    for (const files of servers.values()) {
      files.sort((a, b) => b.usedAt - a.usedAt);
      for (const [index, { file, name, usedAt }] of files.entries()) {
        if (inUse.has(name)) continue;
        if (index < CACHE_KEPT_PER_SERVER && now - usedAt < CACHE_MAX_IDLE_MS) continue;
        await rm(file, { force: true }).catch(() => undefined);
      }
    }
  }

  async write(name: string, cache: HubCache): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    await writeFileAtomic(this.file(name), JSON.stringify(cache, null, 2));
  }
}
