import { afterEach, describe, expect, it } from "vitest";
import type { PullRequestWatch } from "../../src/shared/model/host-contracts/pull-requests";
import { hasMergedArchivePullRequest } from "../settings-defaults/pull-request-links";
import { HostStore } from "../store";
import {
  MAX_WATCHING_LINKS_PER_SESSION,
  PullRequestLinks,
  hostArchiveLinks,
} from "./pull-request-links";
import { PullRequestStorage } from "./pull-request-storage";

const ref = (number: number, repo = "acme/app") => ({
  host: "github.com" as const,
  repo,
  number,
});
const watch = (startedAt = 1): PullRequestWatch => ({
  startedAt,
  startedBy: "user",
  until: "checks",
  baseline: "all",
  headSha: null,
  checksPending: false,
  toldFailed: [],
  toldPassed: [],
  owedChecks: [],
  approvalAnnounced: false,
  approvalHolds: [],
  remarksThrough: "2026-12-01T00:00:00Z",
  remarkIds: [],
  conflictTold: false,
  behindTold: false,
  mergeQueueRemovalId: null,
  commentWakes: 0,
  readFailures: 0,
});

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  const storage = new PullRequestStorage(store);
  let id = 0;
  const clock = { now: 5_000 };
  const links = new PullRequestLinks({
    storage,
    archive: hostArchiveLinks(store),
    now: () => clock.now,
    newId: () => `link-${++id}`,
  });
  return { store, storage, links, clock };
}

describe("pull request links", () => {
  it("adds one link per session and pull request, keeping the stronger source", async () => {
    const { links } = setup();
    const first = await links.add({
      sessionId: "s1",
      projectId: "p1",
      ref: ref(1),
      source: "agent",
    });
    expect(first).toEqual({
      created: true,
      link: {
        id: "link-1",
        sessionId: "s1",
        projectId: "p1",
        ref: ref(1),
        url: "https://github.com/acme/app/pull/1",
        source: "agent",
        linkedAt: 5_000,
      },
    });
    const again = await links.add({
      sessionId: "s1",
      projectId: "p1",
      ref: ref(1, "Acme/App"),
      source: "user",
    });
    expect(again).toMatchObject({ created: false, link: { id: "link-1", source: "user" } });
    const weaker = await links.add({
      sessionId: "s1",
      projectId: "p1",
      ref: ref(1),
      source: "agent",
    });
    expect(weaker.link.source).toBe("user");
    await links.add({ sessionId: "s2", projectId: "p1", ref: ref(1), source: "created" });
    await links.add({ sessionId: "s3", projectId: "p2", ref: ref(2), source: "user" });
    expect((await links.list({ sessionId: "s1" })).map((link) => link.id)).toEqual(["link-1"]);
    expect((await links.list({ projectId: "p1" })).map((link) => link.id)).toEqual([
      "link-1",
      "link-2",
    ]);
    expect((await links.list({ ref: ref(1, "ACME/app") })).length).toBe(2);
    expect((await links.find("s3", ref(2)))?.id).toBe("link-3");
  });

  it("refuses refs the Host may not request", async () => {
    const { links } = setup();
    await expect(
      links.add({ sessionId: "s1", projectId: "p1", ref: ref(1, "acme/.."), source: "user" }),
    ).rejects.toThrow("PULL_REQUEST_UNSUPPORTED:");
  });

  it("allows ten watching links per session and ends a watch without losing the link", async () => {
    const { links, clock } = setup();
    const ids: string[] = [];
    for (let number = 1; number <= MAX_WATCHING_LINKS_PER_SESSION + 1; number++)
      ids.push(
        (await links.add({ sessionId: "s1", projectId: "p1", ref: ref(number), source: "user" }))
          .link.id,
      );
    for (const id of ids.slice(0, MAX_WATCHING_LINKS_PER_SESSION))
      await links.startWatch(id, watch());
    await expect(links.startWatch(ids[10]!, watch())).rejects.toThrow("already watches 10");
    // Restarting a watching link keeps its place.
    await links.startWatch(ids[0]!, watch(2));
    clock.now = 9_000;
    const ended = await links.endWatch(ids[0]!, "stopped");
    expect(ended).toMatchObject({ endedWatch: { reason: "stopped", endedAt: 9_000 } });
    expect(ended?.watch).toBeUndefined();
    const restarted = await links.startWatch(ids[10]!, watch());
    expect(restarted.watch).toEqual(watch());
    await expect(links.startWatch(ids[0]!, watch(3))).rejects.toThrow("already watches 10");
    await links.endWatch(ids[10]!, "stopped");
    const again = await links.startWatch(ids[0]!, watch(3));
    expect(again).toMatchObject({ watch: { startedAt: 3 } });
    expect(again.endedWatch).toBeUndefined();
    await expect(links.startWatch("missing", watch())).rejects.toThrow("PULL_REQUEST_NOT_FOUND:");
  });

  it("updates only a running watch, so an evaluation that raced a stop cannot restart it", async () => {
    const { links } = setup();
    const { link } = await links.add({
      sessionId: "s1",
      projectId: "p1",
      ref: ref(1),
      source: "user",
    });
    await links.startWatch(link.id, watch());
    const updated = await links.updateWatch(link.id, (current) => ({
      ...current,
      checksPending: true,
    }));
    expect(updated?.watch?.checksPending).toBe(true);
    expect((await links.get(link.id))?.watch?.checksPending).toBe(true);
    await links.endWatch(link.id, "merged");
    expect(await links.updateWatch(link.id, (current) => current)).toBeUndefined();
    expect((await links.get(link.id))?.watch).toBeUndefined();
  });

  it("feeds archive evidence: a merged state is recorded, an unlink forgets it", async () => {
    const { links, store } = setup();
    const { link } = await links.add({
      sessionId: "s1",
      projectId: "p1",
      ref: ref(1),
      source: "user",
      state: "open",
    });
    await links.add({ sessionId: "s2", projectId: "p1", ref: ref(1), source: "agent" });
    expect(await hasMergedArchivePullRequest(store, "s1")).toBe(false);
    await links.recordState(ref(1), "merged");
    expect(await hasMergedArchivePullRequest(store, "s1")).toBe(true);
    expect(await hasMergedArchivePullRequest(store, "s2")).toBe(true);
    // An ended watch keeps the evidence.
    await links.startWatch(link.id, watch());
    await links.endWatch(link.id, "merged");
    expect(await hasMergedArchivePullRequest(store, "s1")).toBe(true);
    expect((await links.remove(link.id))?.id).toBe(link.id);
    expect(await hasMergedArchivePullRequest(store, "s1")).toBe(false);
    expect(await links.remove(link.id)).toBeUndefined();
    expect((await links.removeSession("s2")).length).toBe(1);
    expect(await hasMergedArchivePullRequest(store, "s2")).toBe(false);
    expect(await links.list()).toEqual([]);
  });

  it("keeps a link whose stored watch no longer parses, without the watch", async () => {
    const { links, store } = setup();
    const { link } = await links.add({
      sessionId: "s1",
      projectId: "p1",
      ref: ref(1),
      source: "user",
    });
    await store.db
      .prepare("UPDATE pull_request_links SET watch_json='{\"broken\":true}' WHERE id=?")
      .run(link.id);
    expect(await links.get(link.id)).toEqual(link);
  });
});
