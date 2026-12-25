import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CACHE_MAX_IDLE_MS, HubCacheStore, type HubCache } from "./cache";
import { CACHE_PRUNE_DELAY_MS, McpHub } from "./hub";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "bycoda-mcp-cache-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const cache: HubCache = {
  version: 2,
  protocolVersion: "2025-06-18",
  initialize: {},
  tools: [],
  lists: {},
  savedAt: 1,
};
const digest = (n: number) => String(n).padStart(10, "0");

describe("HubCacheStore.prune", () => {
  it("removes idle and surplus caches and nothing else", async () => {
    const dir = temp();
    const hubDir = join(dir, "mcp-hub");
    mkdirSync(join(hubDir, "oauth"), { recursive: true });
    const put = (file: string, body: unknown, ageMs: number) => {
      const path = join(hubDir, file);
      writeFileSync(path, typeof body === "string" ? body : JSON.stringify(body));
      const at = new Date(Date.now() - ageMs);
      utimesSync(path, at, at);
    };
    const old = CACHE_MAX_IDLE_MS + 60_000;
    put(`idle-${digest(1)}.json`, cache, old);
    put(`read-${digest(1)}.json`, cache, old);
    put(`held-${digest(1)}.json`, cache, old);
    for (let n = 1; n <= 7; n++) put(`busy-${digest(n)}.json`, cache, n * 60_000);
    // Other Hub state, however old or similarly named, stays.
    const kept = ["loading.json", "observed-outputs.json", "call-ledger.sqlite3"];
    for (const file of kept) put(file, cache, old);
    put(`other-${digest(1)}.json`, { version: 1 }, old);
    put(`broken-${digest(1)}.json`, "{", old);
    put(join("oauth", `index-${digest(1)}.json`), cache, old);

    const store = new HubCacheStore(dir);
    expect(await store.read(`read-${digest(1)}`)).toBeDefined();
    await store.prune(new Set([`held-${digest(1)}`]));

    expect(readdirSync(hubDir).sort()).toEqual(
      [
        ...kept,
        "oauth",
        `broken-${digest(1)}.json`,
        `other-${digest(1)}.json`,
        `held-${digest(1)}.json`,
        `read-${digest(1)}.json`,
        ...[1, 2, 3, 4, 5].map((n) => `busy-${digest(n)}.json`),
      ].sort(),
    );
    expect(readdirSync(join(hubDir, "oauth"))).toHaveLength(1);
  });

  it("runs once after the Host starts, however often the Hub is warmed", async () => {
    const prune = vi.spyOn(HubCacheStore.prototype, "prune").mockRejectedValue(new Error("disk"));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const hub = new McpHub({ dataDir: temp(), inventory: async () => [] });
    vi.spyOn(hub, "externalMcp").mockResolvedValue(undefined);
    hub.warm(1);
    hub.warm(2);
    expect(prune).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(CACHE_PRUNE_DELAY_MS);
    hub.warm(3);
    await vi.advanceTimersByTimeAsync(CACHE_PRUNE_DELAY_MS);
    expect(prune).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    await hub.shutdown();
  });
});
