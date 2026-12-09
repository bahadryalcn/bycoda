import { afterEach, describe, expect, it } from "vitest";
import type { ReviewGuide } from "../../src/shared/model/host-contracts/pull-requests";
import { HostStore } from "../store";
import { PullRequestStorage } from "./pull-request-storage";

const ref = { host: "github.com" as const, repo: "acme/app", number: 1 };

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  return { store, storage: new PullRequestStorage(store) };
}

const cacheRow = (key: string) => ({
  key,
  part: "snapshot",
  payload: { key },
  fetchedAt: 1,
  expiresAt: 100,
});

describe("pull request storage", () => {
  it("expires cache rows by prefix without touching a longer pull request number", async () => {
    const { storage } = setup();
    await storage.putCacheRow(cacheRow("github.com/acme/app#1:snapshot"));
    await storage.putCacheRow(cacheRow("github.com/acme/app#12:snapshot"));
    await storage.expireCache("github.com/acme/app#1:");
    expect((await storage.cacheRow("github.com/acme/app#1:snapshot"))?.expiresAt).toBe(0);
    expect((await storage.cacheRow("github.com/acme/app#12:snapshot"))?.expiresAt).toBe(100);
  });

  it("skips a cache row whose payload no longer parses", async () => {
    const { storage, store } = setup();
    await storage.putCacheRow(cacheRow("k"));
    await store.db.prepare("UPDATE pull_request_cache SET payload_json='{' WHERE key='k'").run();
    expect(await storage.cacheRow("k")).toBeUndefined();
  });

  it("keeps one review guide per pull request and settings per scope", async () => {
    const { storage } = setup();
    const guide: ReviewGuide = {
      headSha: "c".repeat(40),
      generatedAt: 5,
      model: { harness: "claude", model: "opus" },
      stops: [],
    };
    expect(await storage.guide(ref)).toBeUndefined();
    await storage.putGuide(ref, guide);
    await storage.putGuide({ ...ref, repo: "Acme/App" }, { ...guide, generatedAt: 6 });
    expect(await storage.guide(ref)).toEqual({ ...guide, generatedAt: 6 });
    expect(await storage.deleteGuide(ref)).toBe(true);
    expect(await storage.deleteGuide(ref)).toBe(false);
    await storage.putSettings("global", { enabled: true });
    await storage.putSettings("p1", { enabled: false, instructions: "Be brief." });
    expect(await storage.settings("global")).toEqual({ enabled: true });
    expect(await storage.settings("p1")).toEqual({ enabled: false, instructions: "Be brief." });
    expect(await storage.settings("p2")).toBeUndefined();
    expect(await storage.deleteSettings("p1")).toBe(true);
    expect(await storage.deleteSettings("p1")).toBe(false);
    expect(await storage.settings("p1")).toBeUndefined();
    expect(await storage.settings("global")).toEqual({ enabled: true });
  });

  it("creates its tables once for concurrent first calls", async () => {
    const { storage } = setup();
    await Promise.all([storage.ready(), storage.links(), storage.draft(ref)]);
    expect(await storage.links()).toEqual([]);
  });
});
