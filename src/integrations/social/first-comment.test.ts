import { describe, expect, it, vi } from "vitest";
import type { SocialAccount, SocialJob } from "../../features/social/model/social";
import { SocialHttp } from "./adapter";
import {
  FIRST_COMMENT_CLOSED,
  FIRST_COMMENT_RECONNECT,
  FIRST_COMMENT_STORY,
  FIRST_COMMENT_UNSUPPORTED,
  FIRST_COMMENT_X_PRODUCT,
  firstCommentIssue,
  firstCommentSupport,
} from "./first-comment";
import { createSocialAdapters } from "./platformAdapters";

const account = (value: Partial<SocialAccount>): SocialAccount => ({
  id: "account",
  name: "Account",
  platform: "instagram",
  accountType: "professional",
  platformId: "123",
  connection: "oauth",
  scopes: ["instagram_business_manage_comments"],
  connected: true,
  accessApproved: true,
  paused: false,
  grants: {},
  executorId: "host",
  createdAt: 1,
  ...value,
});
const instagram = account({});

describe("firstCommentSupport", () => {
  it("says why an account cannot comment on its own posts", () => {
    expect(firstCommentSupport(instagram)).toBeUndefined();
    expect(firstCommentSupport(account({ scopes: [] }))).toBe(FIRST_COMMENT_RECONNECT);
    const x = account({ platform: "x", accountType: "member", scopes: ["tweet.write"] });
    expect(firstCommentSupport(x)).toBe(FIRST_COMMENT_X_PRODUCT);
    expect(firstCommentSupport({ ...x, xApiProduct: "pay-per-use" })).toBeUndefined();
    expect(firstCommentSupport(account({ platform: "tiktok", accountType: "member" }))).toBe(
      FIRST_COMMENT_UNSUPPORTED,
    );
    // An expired session is a connection problem, not a reason to drop the comment.
    expect(
      firstCommentSupport(
        account({
          platform: "linkedin",
          accountType: "member",
          connection: "browser",
          expiresAt: 1,
        }),
      ),
    ).toBeUndefined();
  });

  it("refuses the posts that take no comments", () => {
    const issue = (options: object) =>
      firstCommentIssue(instagram, { firstComment: "Hello", ...options });
    expect(issue({})).toBeUndefined();
    expect(issue({ instagram: { format: "story" } })).toBe(FIRST_COMMENT_STORY);
    expect(issue({ youtube: { privacy: "public", madeForKids: true } })).toBe(FIRST_COMMENT_CLOSED);
  });
});

describe("own-post requests", () => {
  const adapters = (body: unknown) => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(body));
    return { fetcher, adapters: createSocialAdapters(new SocialHttp(fetcher)) };
  };
  const comment = {
    id: "job",
    kind: "comment",
    payload: { text: "More below.", media: [], postId: "17890" },
  } as unknown as SocialJob;

  it("comments on Instagram media only as a follow-up to the account's own post", async () => {
    const { fetcher, adapters: social } = adapters({ id: "c1" });
    const send = (job: SocialJob) =>
      social.instagram.send(instagram, job, "token", async () => new Uint8Array());
    await expect(send(comment)).rejects.toMatchObject({ code: "unsupported" });
    expect(fetcher).not.toHaveBeenCalled();
    await send({
      ...comment,
      followUp: {
        parentJobId: "parent",
        action: "comment",
        source: { kind: "first-comment", campaignId: "campaign" },
      },
    });
    expect(new URL(String(fetcher.mock.calls[0][0])).pathname).toMatch(/\/17890\/comments$/);
  });

  it("reposts on X after the last authority check", async () => {
    const { fetcher, adapters: social } = adapters({ data: { retweeted: true } });
    const x = account({ platform: "x", accountType: "member", xApiProduct: "pay-per-use" });
    await expect(
      social.x.repostOwnPost!(x, "token", "42", async () => {
        throw new Error("stopped");
      }),
    ).rejects.toThrow("stopped");
    expect(fetcher).not.toHaveBeenCalled();
    await social.x.repostOwnPost!(x, "token", "42", async () => undefined);
    expect(new URL(String(fetcher.mock.calls[0][0])).pathname).toBe("/2/users/123/retweets");
    expect(social.linkedin.repostOwnPost).toBeUndefined();
  });
});
