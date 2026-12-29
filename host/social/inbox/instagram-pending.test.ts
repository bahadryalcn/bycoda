import { afterEach, expect, it } from "vitest";
import type { InstagramModerationReview } from "../../../src/features/social/model/instagramModeration";
import { fixture, runCleanups } from "../social-test-support";
import { hash } from "../core/social-helpers";

afterEach(runCleanups);

it("pages outstanding Instagram decisions by account, preserving exact comment checks and the thread read", async () => {
  const s = await fixture();
  const account = await s.account("instagram"),
    other = await s.account("instagram");
  const thread = await s.thread(account, "ig-comment", "Text", "comment");
  const event = thread.events[0];
  const action = "instagram.comments.requests.list";
  const list = (input: Record<string, unknown>) =>
    s.call<{ requests: InstagramModerationReview[]; next?: string }>(action, input);
  for (let i = 0; i < 29; i++) {
    const threadId = i > 1 ? "other-thread" : thread.id;
    const id = encodeURIComponent(threadId) + "/" + String(i).padStart(3, "0");
    await s.social.audience.putRecord("instagram-moderation", id, {
      id,
      threadId,
      accountId: i === 28 ? other.id : account.id,
      platformAccountId: account.platformId,
      projectId: s.a.id,
      eventId: event.id,
      commentId: event.platformId!,
      commentDigest: hash(i === 1 ? "Edited" : event.text),
      action: "hide",
      createdAt: i,
      status:
        i === 27
          ? "dismissed"
          : i === 26
            ? "applied"
            : i === 25
              ? "uncertain"
              : i === 24
                ? "attempting"
                : "pending",
    });
  }
  const first = await list({ accountId: account.id });
  expect(first.requests).toHaveLength(25);
  expect(first.next).toBeTruthy();
  const last = await list({ accountId: account.id, before: first.next });
  expect(last.next).toBeUndefined();
  const all = [...first.requests, ...last.requests];
  expect(new Set(all.map((row) => row.id)).size).toBe(26);
  expect(all.every((row) => row.accountId === account.id)).toBe(true);
  expect(new Set(all.map((row) => row.status))).toEqual(
    new Set(["pending", "uncertain", "attempting"]),
  );
  expect(all.filter((row) => row.threadId === thread.id)).toEqual(
    (await list({ threadId: thread.id })).requests,
  );
  expect(all.find((row) => row.createdAt === 0)?.commentText).toBe("Text");
  expect(all.find((row) => row.createdAt === 1)?.commentText).toBeUndefined();
  await expect(list({ accountId: account.id, threadId: thread.id })).rejects.toThrow();
  await expect(
    s.call(action, { accountId: account.id }, (await s.session()).principal),
  ).rejects.toThrow();
});
