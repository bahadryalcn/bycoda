import { describe, expect, it } from "vitest";
import type { SocialAccount, SocialPlatform } from "../../model/social";
import { emptyDraft, type ContentDraft, type ContentMedia } from "./contentDraft";
import { draftProblems } from "./contentRules";

const account = (platform: SocialPlatform, patch: Partial<SocialAccount> = {}): SocialAccount =>
  ({
    id: platform,
    platform,
    platformId: "1",
    name: `Studio ${platform}`,
    accountType: "member",
    connection: "oauth",
    scopes: [],
    connected: true,
    grants: { p1: ["draft", "publish"] },
    ...patch,
  }) as unknown as SocialAccount;

function problemsOf(accounts: SocialAccount[], draft: Partial<ContentDraft>) {
  return draftProblems({
    draft: { ...emptyDraft(), text: "Hello", accountIds: accounts.map(({ id }) => id), ...draft },
    projectId: "p1",
    accounts,
    snapshot: {
      policies: undefined as never,
      capabilities: Object.fromEntries(
        accounts.map(({ id }) => [
          id,
          [{ operation: "publish", status: "available", reasonCode: "api.ready" }],
        ]),
      ) as never,
    },
    now: 1_000,
  });
}
const video = (probe?: ContentMedia["probe"]): ContentMedia => ({
  localId: "v",
  name: "v.mp4",
  media: { kind: "video", uploadId: "v" },
  probe,
});

describe("a post without its video", () => {
  const tiktok = { tiktok: { privacy: "SELF_ONLY", consent: true } };
  const short = {
    youtube: {
      title: "Hi",
      privacy: "public" as const,
      madeForKids: false,
      format: "short" as const,
    },
  };
  const reel = { facebook: { target: "reel" as const, frameRate: 30 } };

  it.each([
    ["tiktok", tiktok, "Attach one video or up to four TikTok photos."],
    ["youtube", short, "Attach exactly one video."],
    ["facebook", reel, "A Reel needs exactly one video."],
  ] as const)(
    "asks %s only for the video, not for its size or length",
    (platform, options, text) => {
      expect(problemsOf([account(platform)], { platform: { [platform]: options } })).toEqual([
        expect.objectContaining({ text, kind: "missing", field: "media", accountId: platform }),
      ]);
    },
  );

  it("still reports an attached video whose size and length cannot be read", () => {
    const read = (platform: "tiktok" | "youtube", options: object) =>
      problemsOf([account(platform)], { media: [video()], platform: { [platform]: options } });
    expect(read("tiktok", tiktok)).toEqual([
      expect.objectContaining({ text: "The video length could not be read.", kind: "wrong" }),
    ]);
    expect(read("youtube", short)).toEqual([
      expect.objectContaining({
        text: "Shorts need readable video dimensions and duration.",
        kind: "wrong",
      }),
    ]);
  });
});

describe("one problem per answer", () => {
  it("names each missing answer and its control, and marks a wrong one apart", () => {
    const missing = problemsOf([account("youtube")], { text: "", media: [video()] });
    expect(missing.map(({ kind, need, field }) => [kind, need, field])).toEqual([
      ["missing", "Title", "title"],
      ["missing", "Privacy", "privacy"],
      ["missing", "Made for kids", "kids"],
    ]);
    const reddit = account("reddit");
    const subreddit = (value: string) =>
      problemsOf([reddit], {
        platform: { reddit: { reddit: { subreddit: value, flair: "", title: "T" } } },
      })[0]!;
    expect(subreddit("")).toMatchObject({ kind: "missing", field: "community" });
    expect(subreddit("a b")).toMatchObject({ kind: "wrong", field: "community" });
  });

  it("orders accounts, content, account answers and then the time", () => {
    const later = { when: "later" as const, scheduledAt: "" };
    expect(problemsOf([], { text: "", ...later }).map(({ field }) => field)).toEqual([
      "accounts",
      "text",
      "time",
    ]);
    expect(
      problemsOf([account("reddit")], { ...later }).map(({ field, accountId }) => [
        field,
        accountId,
      ]),
    ).toEqual([
      ["community", "reddit"],
      ["time", undefined],
    ]);
  });

  it("says at once that X does not take a repeating post", () => {
    const repeat = { every: "week" as const, minMinutes: 60, maxMinutes: 120, totalPosts: 3 };
    expect(problemsOf([account("x")], { repeat })).toEqual([
      expect.objectContaining({
        text: "X does not accept the same post again. Remove X to repeat this post.",
        accountId: "x",
      }),
    ]);
  });
});
