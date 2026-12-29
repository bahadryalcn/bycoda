import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { fixture, owner, runCleanups } from "../../../../../host/social/social-test-support";
import type { SocialDraft, SocialJob, SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { YouTubeFacts } from "../accounts/youtube/YouTubeResult";
import { readPages, readPlatformRequests } from "../overview/useOverviewData";
import {
  createInboxReplyOperation,
  resumeInboxReply,
  type InboxReplyOperation,
} from "./inboxReplyOperation";
import { postCheckReason } from "./CommentDestination";
import { readReview } from "./ReplyReview";

afterEach(runCleanups);

async function setup() {
  const host = await fixture();
  const account = await host.account();
  const thread = await host.thread(account);
  const request: SocialClient["request"] = (action, input, id) =>
    host.call(action, input, owner, id);
  const client = {
    request,
    comments: { destination: (draftId: string) => request("comments.destination", { draftId }) },
    sectionSnapshot: (q: Record<string, unknown>) => request("workspace.snapshot", q),
  } as unknown as SocialClient;
  const make = async (text: string): Promise<InboxReplyOperation> => {
    const input = { threadId: thread.id, text, factIds: [] };
    return {
      ...createInboxReplyOperation(input),
      draft: await host.call<SocialDraft>("replies.draft", input),
    };
  };
  return { host, client, make, account, thread };
}

it.each([false, true])(
  "guards retry against intervening cancellation (replacement %s)",
  async (replacement) => {
    const { host, client, make } = await setup();
    const operation = await make("Owner reply");
    await expect(
      resumeInboxReply((action, input, id) => {
        if (action === "replies.send") throw Error("Lost connection");
        return client.request(action, input, id);
      }, operation),
    ).rejects.toThrow("Lost connection");
    const retry = resumeInboxReply(client.request, operation, async () => {
      const draft = replacement ? (await make("Replacement")).draft! : operation.draft!;
      if (replacement) await host.approveDraft(draft.id);
      const job = await client.request<SocialJob>(
        "replies.send",
        { id: draft.id },
        crypto.randomUUID(),
      );
      await client.request("jobs.cancel", { id: job.id }, crypto.randomUUID());
    });
    if (replacement) await expect(retry).rejects.toThrow();
    else await retry;
    expect((operation.conflict ?? operation.job)?.status).toBe("cancelled");
    expect(operation.queued).not.toBe(true);
    expect((await host.call<SocialJob[]>("jobs.status")).map((job) => job.status)).toEqual([
      "cancelled",
    ]);
    await host.enable();
    await host.social.tick();
    expect(host.send).not.toHaveBeenCalled();
  },
);

it("keeps the competing reply visible while only the winning text reaches the adapter", async () => {
  const { host, client, make } = await setup();
  const attempts = [await make("First"), await make("Second")];
  const results = await Promise.allSettled(
    attempts.map((o) => resumeInboxReply(client.request, o)),
  );
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const losing = attempts.find((op) => op.conflict)!;
  expect(losing.conflict?.id).toBe(attempts.find((op) => op.queued)?.job?.id);
  expect(losing.queued).not.toBe(true);
  await host.enable();
  await host.social.tick();
  expect(host.send).toHaveBeenCalledTimes(1);
  expect(host.send.mock.calls[0][1].payload.text).not.toEqual(losing.draft?.text);
});

it("reopens a real approved draft, checks its destination and reconciles a lost receipt", async () => {
  const { host, client, make, account } = await setup();
  const operation = await make("Ready");
  const id = operation.draft!.id;
  await host.approveDraft(id);
  await host.restart();
  const { snapshot } = await host.call<{ snapshot: SocialSnapshot }>("workspace.snapshot", {
    section: "inbox",
    projectId: host.a.id,
  });
  const draft = snapshot.drafts.find((d) => d.id === id)!;
  const preview = await readReview(client, { draft, accountName: account.name });
  Object.assign(operation, {
    draft: preview.draft,
    approved: true,
    approvedAt: draft.approvedAt,
    sendAttempted: true,
  });
  const reads: string[] = [];
  await resumeInboxReply(async (action, input, key) => {
    reads.push(action);
    const result = await client.request(action, input, key);
    if (action === "replies.send") throw Error("Lost receipt");
    return result as never;
  }, operation);
  expect(reads).toEqual(["jobs.forDraft", "replies.send", "jobs.forDraft", "inbox.setStatus"]);
  expect(operation.job?.draftId).toBe(id);
  await host.enable();
  await host.social.tick();
  expect(host.send).toHaveBeenCalledTimes(1);
});

it.each(["stranger", "older", "media", "id", "inbound"])(
  "reviews and releases a held public comment on a %s post",
  async (mode) => {
    const { host, account, client } = await setup();
    const postId = mode === "id" ? "opaque-id" : "1234567890111";
    const url = "https://x.com/i/web/status/" + postId;
    if (mode === "older" || mode === "media") {
      const campaign = await host.campaign([account]);
      const [published] = await host.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
      await host.social.writeJob({
        ...published,
        status: "succeeded",
        platformId: postId,
        url,
        payload:
          mode === "media"
            ? { text: "", media: [{ kind: "image", uploadId: "photo" }] }
            : { text: "Original announcement", media: [] },
      });
      if (mode === "older") {
        for (let i = 1; i <= 101; i++) {
          const id = "newer-" + i;
          await host.social.writeJob({
            ...published,
            id,
            dedupeKey: id,
            platformId: String(10000 + i),
            status: "succeeded",
            createdAt: published.createdAt + i,
            scheduledAt: published.scheduledAt + i,
          });
        }
        const { snapshot } = await client.sectionSnapshot({
          section: "history",
          limit: 100,
          filters: { jobs: { accountId: account.id, kind: "publish", status: "succeeded" } },
        });
        expect(snapshot?.jobs).toHaveLength(100);
        expect(snapshot?.jobs?.some((j) => j.platformId === postId)).toBe(false);
      }
    }
    if (mode === "inbound") {
      await host.social.ingest(account.id, [
        {
          eventId: postId,
          threadId: postId,
          postId,
          contactId: "writer",
          contactName: "Author",
          text: "Original post",
          kind: "comment",
          at: host.clock.value,
        },
      ]);
    }
    const ai = (await host.session()).principal;
    const contact = await host.call<{ id: string }>("contacts.upsert", {
      accountId: account.id,
      platformId: "knownperson",
      name: "Recipient",
      projectIds: [host.a.id],
      commentEligible: true,
    });
    await host.call("autonomy.set", {
      accountId: account.id,
      policy: { levels: { comment: "approve" } },
    });
    const draft = await host.call<SocialDraft>(
      "comments.draft",
      {
        accountId: account.id,
        projectId: host.a.id,
        contactId: contact.id,
        postId,
        text: "Hello!",
      },
      ai,
    );
    const job = await host.call<SocialJob>("comments.send", { id: draft.id }, ai);
    expect(job.status).toBe("review");
    const target = { job, accountName: account.name, platform: account.platform };
    const preview = await readReview(client, target);
    const post = preview.destination!;
    expect(post).toMatchObject({ postId, accountId: account.id });
    if (mode === "older")
      expect(post).toMatchObject({ author: account.name, text: "Original announcement" });
    if (mode === "inbound") expect(post).toMatchObject({ author: "Author", text: "Original post" });
    if (mode === "media") expect(post).toMatchObject({ author: account.name, media: "image" });
    if (mode === "stranger") expect(post.author).toBeUndefined();
    if (mode === "id") expect(post.url).toBeUndefined();
    else expect(post.url).toBe(url);
    if (mode === "older" || mode === "inbound") expect(postCheckReason(post)).toBeUndefined();
    else expect(postCheckReason(post)).toContain(mode === "id" ? "Confirm" : "Open");
    expect((await readReview(client, preview)).destination).toEqual(post);
    await resumeInboxReply(client.request, {
      ...createInboxReplyOperation({ threadId: "", text: draft.text, factIds: [] }),
      draft,
      heldJobId: job.id,
    });
    expect((await host.call<SocialJob>("jobs.status", { id: job.id })).status).toBe("queued");
    expect(host.send).not.toHaveBeenCalled();
  },
);

it("reads Instagram per account and preserves literal YouTube edits", async () => {
  const host = await fixture();
  const instagram = await host.account("instagram"),
    youtube = await host.account("youtube");
  const ai = (await host.session()).principal;
  for (let i = 0; i < 15; i++)
    await host.social.ingest(instagram.id, [
      {
        eventId: "ev" + i,
        threadId: "ig" + i,
        contactId: "p" + i,
        contactName: "P",
        kind: "comment",
        text: "test",
        at: host.clock.value,
      },
    ]);
  const descriptions = ["2026-10-10T09:00:01Z", "2026-10-10T09:00:59Z"];
  for (const description of descriptions)
    await host.call(
      "youtube.changes.request",
      {
        accountId: youtube.id,
        action: "youtube.channel.update",
        input: { patch: { description } },
      },
      ai,
      crypto.randomUUID(),
    );
  const { snapshot } = await host.call<{ snapshot: SocialSnapshot }>("workspace.snapshot", {
    section: "accounts",
  });
  const request = vi.fn((op: string, input: Record<string, unknown>) => host.call(op, input));
  for (let i = 0; i < 2; i++) {
    const result = await readPlatformRequests(
      { request } as unknown as SocialClient,
      snapshot.accounts,
      2,
      () => true,
    );
    expect(result.failed).toBe(false);
    const markup = result.items.flatMap(({ operation }) =>
      operation
        ? [
            renderToStaticMarkup(
              createElement(YouTubeFacts, {
                data: { action: operation.action, ...operation.input },
              }),
            ),
          ]
        : [],
    );
    expect(markup).toHaveLength(2);
    expect(markup[0]).not.toBe(markup[1]);
    for (const description of descriptions) expect(markup.join("")).toContain(description);
  }
  expect(
    request.mock.calls.filter(([op]) => op === "instagram.comments.requests.list"),
  ).toHaveLength(2);
});

it("keeps a shifted waiting row reachable after the history head changes", async () => {
  const { host, client, account } = await setup();
  const add = async () => {
    host.clock.value += 1000;
    const campaign = await host.campaign([account]);
    return (await host.call<SocialJob[]>("campaigns.schedule", { id: campaign.id }))[0];
  };
  const a = await add(),
    b = await add();
  const cache = new Map();
  const read = async (expand = false) => {
    const result = await readPages(
      client,
      { section: "history", limit: 1 },
      2,
      () => true,
      cache,
      expand,
    );
    return { ids: result.snapshot?.jobs.map((j) => j.id), more: result.more };
  };
  expect(await read()).toEqual({ ids: [b.id, a.id], more: false });
  const c = await add();
  expect(await read()).toEqual({ ids: [c.id, b.id], more: true });
  expect(await read(true)).toEqual({ ids: [c.id, b.id, a.id], more: false });
  await host.call("jobs.cancel", { id: a.id });
  expect(await read()).toEqual({ ids: [c.id, b.id], more: true });
  expect(
    (
      await readPages(client, { section: "history", limit: 1 }, 2, () => true, cache, true)
    ).snapshot?.jobs.at(-1)?.status,
  ).toBe("cancelled");
});

async function heldReply() {
  const context = await setup(),
    { host, account, thread, client } = context;
  await host.call("autonomy.set", {
    accountId: account.id,
    policy: { levels: { reply: "approve" } },
  });
  const ai = (await host.session()).principal;
  const draft = await host.call<SocialDraft>(
    "replies.draft",
    { threadId: thread.id, text: "Held" },
    ai,
  );
  await host.call("replies.send", { id: draft.id }, ai);
  const job = (await client.sectionSnapshot({ section: "history" })).snapshot!.jobs[0];
  return { ...context, job, draft };
}

it("keeps the held draft on a Host without exact job lookup", async () => {
  const { client, account, job, draft } = await heldReply();
  const legacy = {
    ...client,
    request: ((action, input, id) => {
      if (action === "jobs.forDraft") throw Error("Unsupported social operation.");
      return client.request(action, input, id);
    }) as SocialClient["request"],
  };
  await expect(readReview(legacy, { job, accountName: account.name })).rejects.toThrow(
    "Update bycoda on this computer",
  );
  expect(await client.request("drafts.read", { id: draft.id })).toEqual(draft);
});

it.each([true, false])(
  "confirms the exact released job after approval (cancelled %s)",
  async (cancelled) => {
    const { host, client, thread, account, job } = await heldReply();
    const preview = await readReview(client, { job, accountName: account.name });
    await readReview(client, preview);
    const operation: InboxReplyOperation = {
      ...createInboxReplyOperation({ threadId: thread.id, text: preview.draft!.text, factIds: [] }),
      draft: preview.draft,
      heldJobId: job.id,
    };
    await resumeInboxReply(async (action, input, id) => {
      if (cancelled && action === "drafts.approve") await host.call("jobs.cancel", { id: job.id });
      return client.request(action, input, id);
    }, operation);
    expect(operation.job).toMatchObject({ id: job.id, status: cancelled ? "cancelled" : "queued" });
    expect(!!operation.queued).toBe(!cancelled);
    await host.restart();
    await host.enable();
    await host.social.tick();
    expect(host.send).toHaveBeenCalledTimes(cancelled ? 0 : 1);
  },
);

it("allows a fresh replacement only after the previous reply was cancelled before dispatch", async () => {
  const { host, client, account, make } = await setup();
  const original = await make("Old reply");
  await resumeInboxReply(client.request, original);
  const stale = await make("Before cancellation");
  await host.call("jobs.cancel", { id: original.job!.id });
  await expect(
    readReview(client, { draft: stale.draft, accountName: account.name }),
  ).rejects.toThrow();
  const next = await make("Send this instead");
  const preview = await readReview(client, { draft: next.draft, accountName: account.name });
  expect(preview.reviewedCancellations).toEqual([original.job!.id]);
  next.reviewedCancellations = preview.reviewedCancellations;
  await resumeInboxReply(client.request, next);
  expect(next.job?.status).toBe("queued");
  await host.enable();
  await host.social.tick();
  expect(host.send).toHaveBeenCalledTimes(1);
  expect(host.send.mock.calls[0][1].payload.text).toBe(next.draft!.text);
});

it("checks the exact competing reply on review and submit after 100 unrelated drafts", async () => {
  const { host, account, client, make, thread } = await setup();
  const op = await make("Approved");
  await host.approveDraft(op.draft!.id);
  const draft = await client.request<SocialDraft>("drafts.read", { id: op.draft!.id });
  host.clock.value += 1000;
  await host.social.ingest(account.id, [
    {
      eventId: "ev2",
      threadId: "another",
      contactId: "p2",
      contactName: "P",
      kind: "message",
      text: "question",
      at: host.clock.value,
      replyUntil: host.clock.value + 3600000,
    },
  ]);
  const other = (await client.sectionSnapshot({ section: "inbox" })).snapshot!.threads.find(
    (x) => x.id !== thread.id,
  )!;
  for (let i = 0; i < 100; i++)
    await host.call("replies.draft", { threadId: other.id, text: "Answer " + i });
  await host.restart();
  const preview = await readReview(client, { draft, accountName: account.name });
  expect(preview.draft).toEqual(draft);
  await make("A newer reply");
  await expect(readReview(client, preview)).rejects.toThrow("changed");
});

it.each(["dispatchedAt", "delivery", "platformId"] as const)(
  "keeps a cancelled job's key when it contains %s",
  async (field) => {
    const { host, client, make, account } = await setup();
    const original = await make("Original");
    await resumeInboxReply(client.request, original);
    const previous = original.job!;
    const evidence = {
      dispatchedAt: host.clock.value,
      delivery: { status: "accepted", at: host.clock.value },
      platformId: "prior-delivery",
    };
    await host.social.writeJob({ ...previous, status: "cancelled", [field]: evidence[field] });
    await host.restart();
    const replacement = await make("Manual answer");
    await expect(
      readReview(client, { accountName: account.name, draft: replacement.draft }),
    ).rejects.toThrow();
    await expect(resumeInboxReply(client.request, replacement)).rejects.toThrow();
    await expect(
      host.call("replies.send", {
        id: replacement.draft!.id,
        retryApprovedAt: replacement.approvedAt,
      }),
    ).rejects.toThrow();
    const jobs = await host.call<SocialJob[]>("jobs.status");
    expect(jobs).toMatchObject([
      { id: previous.id, dedupeKey: previous.dedupeKey, status: "cancelled" },
    ]);
    await host.enable();
    await host.social.tick();
    expect(host.send).not.toHaveBeenCalled();
  },
);

it.each(["youtube", "instagram"] as const)(
  "refreshes a hidden %s decision without rereading quiet suffixes",
  async (platform) => {
    const host = await fixture(),
      account = await host.account(platform),
      other = await host.account(platform);
    const store = host.social.audience;
    const put = async (id: string, accountId = account.id, pending = true) => {
      if (platform === "youtube")
        return store.putRecord("youtube-operation", id, {
          id,
          accountId,
          channelId: account.platformId,
          actorId: owner.actorId,
          fingerprint: id,
          action: "youtube.channel.update",
          input: { accountId, patch: { description: id } },
          status: pending ? "awaiting_approval" : "rejected",
          createdAt: host.clock.value,
        });
      return store.putRecord("instagram-moderation", id, {
        id,
        accountId,
        platformAccountId: account.platformId,
        projectId: host.a.id,
        threadId: "comment",
        commentId: id,
        eventId: id,
        commentDigest: "digest",
        action: "hide",
        status: pending ? "pending" : "dismissed",
        createdAt: host.clock.value,
      });
    };
    const action =
      platform === "youtube" ? "youtube.operations.list" : "instagram.comments.requests.list";
    const request = vi.fn((op: string, input: Record<string, unknown>) => host.call(op, input));
    const client = { request } as unknown as SocialClient;
    const cache = new Map();
    const read = async () => {
      request.mockClear();
      const result = await readPlatformRequests(
        client,
        [{ ...account, connected: true }],
        2,
        () => true,
        cache,
      );
      expect(result.failed).toBe(false);
      return {
        ids: result.items.map((row) => row.id),
        reads: request.mock.calls.filter(([op]) => op === action).length,
      };
    };
    const size = platform === "youtube" ? 60 : 30;
    // Real YouTube operation IDs are hex. Put the fixture prefix before every possible ID.
    const prefix = platform === "youtube" ? "-row" : "row";
    for (let i = 0; i < size; i++) await put(prefix + String(i).padStart(3, "0"));
    expect((await read()).ids).toHaveLength(size);
    await put("other", other.id);
    expect((await read()).reads).toBe(1);
    const hidden =
      platform === "youtube"
        ? (
            await host.call<{ id: string }>(
              "youtube.changes.request",
              {
                accountId: account.id,
                action: "youtube.channel.update",
                input: { patch: { description: "New decision" } },
              },
              (await host.session()).principal,
              crypto.randomUUID(),
            )
          ).id
        : "aa";
    if (platform === "instagram") await put(hidden);
    const added = await read();
    expect(added.ids).toContain(hidden);
    expect(added.reads).toBe(2);
    expect((await read()).reads).toBe(1);
    await put(hidden, account.id, false);
    const resolved = await read();
    expect(resolved.ids).not.toContain(hidden);
    expect(resolved.reads).toBe(2);
    expect((await read()).reads).toBe(1);
    await store.deleteRecord(
      platform === "youtube" ? "youtube-operation" : "instagram-moderation",
      hidden,
    );
    expect((await read()).reads).toBe(2);
    expect((await read()).reads).toBe(1);
  },
);
