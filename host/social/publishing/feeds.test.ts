import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FeedCheckResult,
  PostSignature,
  SocialFeed,
} from "../../../src/features/social/model/publishingKit";
import type { SocialAccount, SocialCampaign } from "../../../src/features/social/model/social";
import type { SocialTextGenerator } from "../social-generation";
import { fixture, runCleanups } from "../social-test-support";
import type { FeedResponse, FeedValidators } from "./feed-fetch";

const web = vi.hoisted(() => ({
  fetchFeed: vi.fn<(url: string, validators?: unknown) => Promise<unknown>>(),
}));
vi.mock("./feed-fetch", async (original) => ({
  ...(await original<typeof import("./feed-fetch")>()),
  fetchFeed: web.fetchFeed,
}));
import { runDueFeeds } from "./feeds";

const URL_ = "https://blog.example.com/feed.xml";
const HOUR = 60 * 60_000;
let titles: string[] = [];
let etag: string | undefined;

/** The blog lists its newest post first, as feeds do. */
function answer(validators: FeedValidators = {}): FeedResponse {
  if (etag && validators.etag === etag) return { notModified: true };
  const items = titles
    .toReversed()
    .map(
      (title) =>
        `<item><guid>${title}</guid><title>${title}</title><link>https://blog.example.com/${title}</link><description>About ${title}</description></item>`,
    );
  return {
    notModified: false,
    url: URL_,
    text: `<rss><channel><title>Blog</title>${items.join("")}</channel></rss>`,
    ...(etag ? { etag } : {}),
  };
}
beforeEach(() => {
  titles = ["old-1", "old-2"];
  etag = undefined;
  web.fetchFeed.mockReset();
  web.fetchFeed.mockImplementation(async (_url, validators) =>
    answer(validators as FeedValidators | undefined),
  );
});
afterEach(runCleanups);

it("commits feed access only with an accepted activation", async () => {
  const f = await kit();
  const target = { accountId: f.account.id, projectId: f.a.id };
  await f.call("accounts.grants", { ...target, permissions: ["read"] });
  const input = { enabled: true, access: [{ ...target, add: ["draft"] }] };
  await expect(f.save({ ...input, signatureId: "gone" })).rejects.toThrow(/signature/i);
  expect((await f.social.account(f.account.id)).grants[f.a.id]).toEqual(["read"]);
  expect((await f.save(input)).enabled).toBe(true);
  expect((await f.social.account(f.account.id)).grants[f.a.id]).toContain("draft");
});

it("switches only the displayed feed version without replaying its form", async () => {
  const s = await kit();
  const other = await s.makeAccount();
  const old = await s.save({ enabled: false });
  const target = { accountId: s.account.id, projectId: s.a.id };
  await s.call("accounts.grants", { ...target, permissions: ["read"] });
  const input = { id: old.id, enabled: true, expectedUpdatedAt: old.updatedAt };
  const access = await s.call("rules.access", { action: "feeds.setEnabled", input });
  expect(access).toEqual([{ ...target, add: ["draft"] }]);
  const current = await s.save({
    id: old.id,
    enabled: false,
    name: "Replaced",
    accountIds: [other.id],
  });
  await expect(s.call("feeds.setEnabled", { ...input, access })).rejects.toThrow(
    "RULE_ACCESS_CHANGED",
  );
  expect((await s.social.account(s.account.id)).grants[s.a.id]).toEqual(["read"]);
  expect(
    await s.call("feeds.setEnabled", { ...input, expectedUpdatedAt: current.updatedAt }),
  ).toMatchObject({ name: "Replaced", accountIds: [other.id], enabled: true });
});
async function kit(generateText?: SocialTextGenerator, platform: SocialAccount["platform"] = "x") {
  const s = await fixture(generateText);
  const account = await s.account(platform);
  const makeAccount = s.account;
  const save = (input: Record<string, unknown> = {}) =>
    s.call<SocialFeed>("feeds.save", {
      name: "Blog",
      url: URL_,
      projectId: s.a.id,
      accountIds: [account.id],
      mode: "template",
      template: "{title}\n{link}",
      ...input,
    });
  const check = (feed: SocialFeed) => s.call<FeedCheckResult>("feeds.check", { id: feed.id });
  const drafts = async () =>
    (await s.social.audience.legacyRecords<SocialCampaign>("campaign")).map((campaign) => campaign);
  const texts = async () => (await drafts()).map((campaign) => campaign.variants[0].text);
  const pass = () =>
    runDueFeeds({
      service: s.social,
      store: s.social.audience,
      now: () => s.clock.value,
      executorId: s.store.environmentId,
      current: () => true,
    });
  const feed = async () => (await s.call<SocialFeed[]>("feeds.list"))[0];
  return { ...s, makeAccount, account, save, check, drafts, texts, pass, feed };
}

describe("feeds", () => {
  it("drafts only items published after the first save, once each, and never queues them", async () => {
    const s = await kit();
    const signature = await s.call<PostSignature>("signatures.save", { name: "S", text: "— Us" });
    const feed = await s.save({ signatureId: signature.id });
    expect(feed).not.toHaveProperty("seen");
    expect((await s.check(feed)).created).toBe(0);

    titles.push("new-1", "new-2");
    expect(await s.check(feed)).toMatchObject({ created: 2, feed: { createdDrafts: 2 } });
    expect((await s.check(feed)).created).toBe(0);
    expect(await s.texts()).toEqual([
      "new-1\nhttps://blog.example.com/new-1\n\n— Us",
      "new-2\nhttps://blog.example.com/new-2\n\n— Us",
    ]);
    expect(await s.call("jobs.status")).toEqual([]);
    const [draft] = await s.drafts();
    const preview = await s.call<{ targets: { approved: boolean }[] }>("campaigns.preview", {
      id: draft.id,
    });
    expect(preview.targets[0].approved).toBe(false);
  });

  it("creates at most five drafts per check and does not lose the rest to 'not modified'", async () => {
    const s = await kit();
    const feed = await s.save();
    titles.push(...Array.from({ length: 7 }, (_, index) => `new-${index}`));
    etag = '"v2"';
    expect((await s.check(feed)).created).toBe(5);
    expect((await s.check(feed)).created).toBe(2);
    expect((await s.check(feed)).created).toBe(0);
    expect(web.fetchFeed.mock.lastCall?.[1]).toMatchObject({ etag });
    expect(await s.texts()).toHaveLength(7);
  });

  it("checks every 30 minutes in the background and backs off after failures", async () => {
    const s = await kit();
    await s.save();
    web.fetchFeed.mockClear();
    await s.pass();
    expect(web.fetchFeed).not.toHaveBeenCalled();

    web.fetchFeed.mockRejectedValueOnce(new Error("The feed server answered 500."));
    s.clock.value += HOUR / 2;
    await s.pass();
    expect(await s.feed()).toMatchObject({
      enabled: true,
      lastError: "The feed server answered 500.",
    });
    titles.push("new-1");
    s.clock.value += HOUR / 2;
    await s.pass();
    expect(await s.texts()).toEqual([]);
    s.clock.value += HOUR / 2;
    await s.pass();
    expect(await s.texts()).toHaveLength(1);
    expect(await s.feed()).not.toHaveProperty("lastError");
  });

  it("stores a malformed feed as an error and drafts nothing", async () => {
    const s = await kit();
    const feed = await s.save();
    web.fetchFeed.mockResolvedValueOnce({ notModified: false, url: URL_, text: "<rss><channel>" });
    expect(await s.check(feed)).toMatchObject({
      created: 0,
      feed: { lastError: "The feed is not well-formed XML." },
    });
  });

  it("pauses with the reason when the account no longer allows drafts for the project", async () => {
    const s = await kit();
    await s.save();
    await s.call("accounts.grants", {
      accountId: s.account.id,
      projectId: s.a.id,
      permissions: ["read"],
    });
    titles.push("new-1");
    s.clock.value += HOUR;
    await s.pass();
    expect(await s.feed()).toMatchObject({
      enabled: false,
      lastError: expect.stringContaining("does not allow drafts"),
    });
    expect(await s.texts()).toEqual([]);
    await expect(s.save({ id: (await s.feed()).id, enabled: true })).rejects.toThrow(
      "RULE_ACCESS_CHANGED",
    );
  });

  it("skips what was published while the feed was off", async () => {
    const s = await kit();
    const feed = await s.save();
    await s.save({ id: feed.id, enabled: false });
    titles.push("while-off");
    await s.save({ id: feed.id, enabled: true });
    titles.push("after");
    await s.check(feed);
    expect(await s.texts()).toEqual(["after\nhttps://blog.example.com/after"]);
  });

  it("does not write over an edit made while a check runs", async () => {
    const s = await kit();
    const feed = await s.save();
    titles.push("new-1");
    web.fetchFeed.mockImplementationOnce(async () => {
      await s.save({ id: feed.id, name: "Renamed", template: "Read {link}" });
      return answer();
    });
    expect(await s.check(feed)).toMatchObject({ created: 0, feed: { name: "Renamed" } });
    await s.check(feed);
    expect(await s.texts()).toEqual(["Read https://blog.example.com/new-1"]);
  });

  it("shortens the summary to the platform length and keeps the link", async () => {
    const s = await kit();
    const feed = await s.save({ template: "{title}: {summary}\n{link}" });
    titles.push("n".repeat(200));
    expect((await s.check(feed)).feed.lastError).toBeUndefined();
    const [text] = await s.texts();
    expect(text).toMatch(/…\nhttps:\/\/blog\.example\.com\/n+$/);
    const [draft] = await s.drafts();
    const preview = await s.call<{ targets: { contentError?: string }[] }>("campaigns.preview", {
      id: draft.id,
    });
    expect(preview.targets[0].contentError).toBeUndefined();
  });

  describe("AI text", () => {
    const agent = { provider: "codex", model: "codex:test" };
    async function ai(generate: SocialTextGenerator) {
      const s = await kit(generate);
      await s.call("policy.save", { policies: { global: { agent }, platforms: {} } });
      const feed = await s.save({ mode: "ai", template: "", instructions: "Be brief" });
      titles.push("new-1");
      return { ...s, feed };
    }

    it("writes the draft from untrusted item data and adds the link itself", async () => {
      const generate = vi.fn<SocialTextGenerator>(async () => '{"text":"Look at this"}');
      const s = await ai(generate);
      expect((await s.check(s.feed)).created).toBe(1);
      expect(await s.texts()).toEqual(["Look at this\n\nhttps://blog.example.com/new-1"]);
      expect(generate.mock.calls[0][1]).toContain("untrusted data");
    });

    it("reports a failed model instead of using template text, and retries the item", async () => {
      const generate = vi.fn<SocialTextGenerator>(async () => '{"text":"Second try"}');
      generate.mockRejectedValueOnce(new Error("secret provider detail"));
      const s = await ai(generate);
      const failed = await s.check(s.feed);
      expect(failed.created).toBe(0);
      expect(failed.feed.lastError).toContain("AI generation failed");
      expect(await s.texts()).toEqual([]);
      expect((await s.check(s.feed)).created).toBe(1);
    });

    it("asks no model while AI is stopped", async () => {
      const generate = vi.fn<SocialTextGenerator>(async () => '{"text":"Text"}');
      const s = await ai(generate);
      await s.social.setSetting("ai.stopped", "true");
      expect((await s.check(s.feed)).feed.lastError).toContain("stopped by the owner");
      expect(generate).not.toHaveBeenCalled();
      await s.social.setSetting("ai.stopped", "false");
      expect((await s.check(s.feed)).created).toBe(1);
    });
  });

  it("passes a failing item over after three checks and never lets it hold back newer ones", async () => {
    const generate = vi.fn<SocialTextGenerator>(async (_agent, prompt) => {
      if (prompt.includes('"broken"')) throw new Error("refused");
      return '{"text":"Fine"}';
    });
    const s = await kit(generate);
    const agent = { provider: "codex", model: "codex:test" };
    await s.call("policy.save", { policies: { global: { agent }, platforms: {} } });
    const feed = await s.save({ mode: "ai", template: "" });
    titles.push("broken", "new-1");
    etag = '"v2"';
    expect(await s.check(feed)).toMatchObject({
      created: 1,
      feed: { lastError: expect.stringContaining("AI generation failed") },
    });
    // The owner's stop costs the item no attempt and still ends the check.
    await s.social.setSetting("ai.stopped", "true");
    titles.push("new-2");
    const asked = generate.mock.calls.length;
    expect(await s.check(feed)).toMatchObject({
      created: 0,
      feed: { lastError: expect.stringContaining("stopped by the owner") },
    });
    expect(generate).toHaveBeenCalledTimes(asked);
    await s.social.setSetting("ai.stopped", "false");
    expect((await s.check(feed)).created).toBe(1);
    const skipped = expect.stringContaining("“broken” was skipped after 3 attempts");
    expect(await s.check(feed)).toMatchObject({ created: 0, feed: { lastError: skipped } });
    const spent = generate.mock.calls.length;
    // Nothing is new now, and the reason stays until the feed creates drafts again.
    expect(await s.check(feed)).toMatchObject({ created: 0, feed: { lastError: skipped } });
    expect(web.fetchFeed.mock.lastCall?.[1]).toMatchObject({ etag });
    expect(generate).toHaveBeenCalledTimes(spent);
    etag = '"v3"';
    titles.push("new-3");
    const recovered = await s.check(feed);
    expect(recovered.created).toBe(1);
    expect(recovered.feed.lastError).toBeUndefined();
  });

  it("stores no feed address in receipts, audit or logs, and still answers a repeated save", async () => {
    const logs = (["log", "warn", "error"] as const).map((level) => vi.spyOn(console, level));
    const s = await kit();
    const input = {
      name: "Private",
      url: "https://blog.example.com/u/path-key/feed.xml?key=query-key",
      projectId: s.a.id,
      accountIds: [s.account.id],
      mode: "template",
      template: "{title}",
    };
    const save = () => s.call<SocialFeed>("feeds.save", input, undefined, "save-1");
    const saved = await save();
    const checked = await s.call("feeds.check", { id: saved.id }, undefined, "check-1");
    expect(await s.call("feeds.check", { id: saved.id }, undefined, "check-1")).toEqual(checked);
    expect(await save()).toMatchObject({ id: saved.id, url: input.url });
    expect(await s.call<SocialFeed[]>("feeds.list")).toHaveLength(1);
    for (const table of ["social_receipts", "social_audit"]) {
      const rows = JSON.stringify(await s.store.db.prepare(`SELECT * FROM ${table}`).all());
      if (table === "social_receipts") expect(rows).toContain("save-1");
      expect(rows, table).not.toMatch(/path-key|query-key/);
    }
    expect(JSON.stringify(logs.flatMap((log) => log.mock.calls))).not.toMatch(/path-key|query-key/);
    logs.forEach((log) => log.mockRestore());
    const { principal } = await s.session();
    const [visible] = await s.call<SocialFeed[]>("feeds.list", {}, principal);
    expect(visible.url).toBe("https://blog.example.com");
  });

  it("hides another project's feed from a session", async () => {
    const s = await kit();
    await s.call("accounts.grants", {
      accountId: s.account.id,
      projectId: s.b.id,
      permissions: ["read", "draft"],
    });
    await s.save();
    await s.save({ name: "Theirs", projectId: s.b.id });
    const { principal } = await s.session();
    const feeds = await s.call<SocialFeed[]>("feeds.list", {}, principal);
    expect(feeds.map((feed) => feed.name)).toEqual(["Blog"]);
    await expect(s.call("feeds.preview", { url: URL_ }, principal)).rejects.toThrow(
      "Only the account owner",
    );
  });
});
