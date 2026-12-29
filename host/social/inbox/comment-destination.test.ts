import { afterEach, expect, it } from "vitest";
import type {
  SocialCommentDestination,
  SocialContact,
  SocialDraft,
  SocialJob,
} from "../../../src/features/social/model/social";
import { fixture, owner, runCleanups } from "../social-test-support";

afterEach(runCleanups);

async function setup() {
  const s = await fixture();
  const account = await s.account("x");
  const contact = await s.call<SocialContact>("contacts.upsert", {
    accountId: account.id,
    platformId: "recipient",
    name: "Draft recipient",
    projectIds: [s.a.id],
    commentEligible: true,
  });
  const draft = (postId: string) =>
    s.call<SocialDraft>("comments.draft", {
      accountId: account.id,
      projectId: s.a.id,
      contactId: contact.id,
      postId,
      text: "My comment",
    });
  const read = (draftId: string) =>
    s.call<SocialCommentDestination>("comments.destination", { draftId });
  return { s, account, draft, read };
}

it.each([false, true])(
  "returns only the matching successful publication, archived %s",
  async (archived) => {
    const { s, account, draft, read } = await setup();
    const postId = "12345";
    const campaign = await s.campaign([account]);
    const [job] = await s.call<SocialJob[]>("campaigns.schedule", { id: campaign.id });
    const url = "https://x.com/owner/status/12345";
    await s.social.writeJob({
      ...job,
      status: "succeeded",
      platformId: postId,
      url,
      payload: {
        ...job.payload,
        media: [{ kind: "video", uploadId: "private-upload" }],
        link: "https://example.com/article",
      },
    });
    if (archived) {
      await s.store.transaction(async () => {
        await s.store.db
          .prepare("INSERT INTO social_jobs_cold SELECT * FROM social_jobs WHERE id=?")
          .run(job.id);
        await s.store.db.prepare("DELETE FROM social_jobs WHERE id=?").run(job.id);
      });
      await s.restart();
    }
    const target = await draft(postId);
    expect(await read(target.id)).toEqual({
      accountId: account.id,
      postId,
      author: account.name,
      text: job.payload.text,
      media: "video",
      url,
    });
    expect(s.send).not.toHaveBeenCalled();
  },
);

it("uses an exact inbound post, never another comment under it, a message, or another account", async () => {
  const { s, account, draft, read } = await setup();
  const other = await s.account();
  const target = await draft("345");
  const envelope = { accountId: account.id, postId: "345", url: "https://x.com/i/web/status/345" };
  const event = {
    eventId: "345",
    threadId: "345",
    postId: "345",
    contactId: "author",
    contactName: "Post author",
    text: "Original post",
    kind: "comment" as const,
    at: s.clock.value,
  };
  await s.social.ingest(other.id, [event]);
  await s.social.ingest(account.id, [
    { ...event, eventId: "999", threadId: "999", text: "A reply" },
    { ...event, eventId: "888", kind: "message", text: "Private" },
  ]);
  expect(await read(target.id)).toEqual(envelope);
  await s.social.ingest(account.id, [event]);
  expect(await read(target.id)).toEqual({
    ...envelope,
    author: "Post author",
    text: "Original post",
  });
  expect(s.send).not.toHaveBeenCalled();
  expect(s.poll).not.toHaveBeenCalled();
});

it("uses only post-bearing engagement records and falls back to IDs for an unknown target", async () => {
  const { s, account, draft, read } = await setup();
  const interaction = {
    accountId: account.id,
    personId: "gone",
    ref: "678",
    platform: "x" as const,
    at: s.clock.value,
    direction: "inbound" as const,
  };
  await s.social.audience.addInteraction({
    ...interaction,
    id: "like",
    kind: "like",
    text: "Not post text",
  });
  const target = await draft("678");
  expect(await read(target.id)).toEqual({
    accountId: account.id,
    postId: "678",
    url: "https://x.com/i/web/status/678",
  });
  await s.social.audience.addInteraction({
    ...interaction,
    id: "search",
    kind: "search",
    text: "Search result",
  });
  expect(await read(target.id)).toEqual({
    accountId: account.id,
    postId: "678",
    url: "https://x.com/i/web/status/678",
    text: "Search result",
  });
  const unknown = await draft("opaque-id");
  expect(await read(unknown.id)).toEqual({ accountId: account.id, postId: "opaque-id" });
});

it("rejects non-comment drafts, caller-supplied destinations and callers outside owner scope", async () => {
  const { s, account, draft, read } = await setup();
  const target = await draft("345");
  const action = "comments.destination";
  await expect(
    s.call(action, { draftId: target.id }, (await s.session()).principal),
  ).rejects.toThrow(/owner/i);
  await expect(
    s.call(action, { draftId: target.id }, { ...owner, projectId: s.b.id }),
  ).rejects.toThrow(/project/i);
  await expect(s.call(action, { draftId: target.id, accountId: account.id })).rejects.toThrow();
  const thread = await s.thread(account);
  const reply = await s.call<SocialDraft>("replies.draft", {
    threadId: thread.id,
    text: "My reply",
  });
  await expect(read(reply.id)).rejects.toThrow(/comment/i);
});
