import { describe, expect, it } from "vitest";
import type { SocialAccount, SocialCampaign, SocialPlatform } from "../../model/social";
import {
  emptyDraft,
  draftFromCampaign,
  type ContentDraft,
  type ContentMedia,
} from "./contentDraft";
import {
  buildDraftVariants,
  buildVariants,
  characterCount,
  characterLimit,
  draftProblems,
  type RuleInput,
} from "./contentRules";
import { setOptions } from "./contentSets";

const account = (platform: SocialPlatform): SocialAccount =>
  ({
    id: platform,
    platform,
    platformId: "1",
    name: platform,
    accountType: "member",
    connection: platform === "bluesky" ? "token" : "oauth",
    scopes: [],
    connected: true,
    grants: { p1: ["draft", "publish"] },
  }) as unknown as SocialAccount;
const [threads, bluesky, pinterest] = (["threads", "bluesky", "pinterest"] as const).map(account);
const upload = (id: string, kind: "image" | "video" = "image"): ContentMedia => ({
  localId: id,
  name: `${id}.jpg`,
  media: { kind, uploadId: id },
});
const remote: ContentMedia = {
  localId: "web",
  name: "web.jpg",
  media: { kind: "image", url: "https://cdn.example.com/web.jpg" },
};

function input(draft: Partial<ContentDraft>, accounts: SocialAccount[]): RuleInput {
  return {
    draft: { ...emptyDraft(), text: "Merhaba", accountIds: accounts.map(({ id }) => id), ...draft },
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
  };
}
const texts = (value: RuleInput) => draftProblems(value).map((problem) => problem.text);

describe("Threads, Bluesky and Pinterest posts", () => {
  it("count text the way each platform does", () => {
    const link = "https://example.com";
    expect(characterCount(threads!, "👋", link)).toBe(4 + 1 + link.length);
    // The link is a card without media and part of the text with it.
    expect(characterCount(bluesky!, "👩‍👩‍👧ş", link, { hasMedia: false })).toBe(2);
    expect(characterCount(bluesky!, "ş", link, { hasMedia: true })).toBe(2 + link.length);
    expect(characterCount(pinterest!, "ğüz", link)).toBe(3);
    expect(
      [threads!, bluesky!, pinterest!].map((item) => characterLimit(item, undefined, {})),
    ).toEqual([500, 300, 800]);
  });

  it("report a text over the limit once", () => {
    expect(texts(input({ text: "ş".repeat(301) }, [bluesky!]))).toEqual([
      expect.stringContaining("at most 300 characters"),
    ]);
    expect(texts(input({ text: "ş".repeat(501) }, [threads!]))).toEqual([
      expect.stringContaining("at most 500 characters"),
    ]);
  });

  it("need public addresses on Threads and uploads on the other two", () => {
    expect(texts(input({ media: [upload("a")] }, [threads!]))).toEqual([
      expect.stringContaining("Attach the media from a public HTTPS address instead."),
    ]);
    expect(texts(input({ media: [remote] }, [threads!]))).toEqual([]);
    expect(texts(input({ media: [remote] }, [bluesky!]))).toEqual([
      expect.stringContaining("uploaded files"),
    ]);
    expect(texts(input({ media: [upload("a"), upload("b", "video")] }, [bluesky!]))).toEqual([
      expect.stringContaining("without mixing them"),
    ]);
  });

  it("accept uploads on Threads and Instagram when the Host can give them a public address", () => {
    const instagram = { ...account("instagram"), accountType: "professional" } as SocialAccount;
    const value = input({ media: [upload("a"), remote] }, [threads!, instagram]);
    expect(draftProblems(value).map(({ accountId }) => accountId)).toEqual([
      "threads",
      "instagram",
    ]);
    value.snapshot!.publicMediaUploads = true;
    expect(texts(value)).toEqual([]);
  });

  it("ask for a board and one file, and allow no repeat, on Pinterest", () => {
    expect(texts(input({ media: [upload("a")] }, [pinterest!]))).toEqual([
      expect.stringContaining("Choose a Pinterest board."),
    ]);
    const ready = { platform: { pinterest: { pinterest: { boardId: "123" } } } };
    expect(texts(input({ ...ready, media: [upload("a")] }, [pinterest!]))).toEqual([]);
    expect(texts(input(ready, [pinterest!]))).toEqual([
      expect.stringContaining("one image or one"),
    ]);
    expect(
      texts(
        input(
          {
            ...ready,
            media: [upload("a")],
            repeat: { every: "day", minMinutes: 120, maxMinutes: 300, totalPosts: 3 },
          },
          [pinterest!],
        ),
      ),
    ).toEqual([expect.stringContaining("Turn off repeat for Pins.")]);
  });

  it("keep board, title and per-account alt text through save and reopen", () => {
    const value = input(
      {
        media: [upload("a")],
        platform: {
          pinterest: {
            pinterest: { boardId: "123", boardName: "Moda", title: " Atkı " },
            altText: { a: "Kırmızı atkı" },
          },
          bluesky: {},
        },
      },
      [bluesky!, pinterest!],
    );
    const variants = buildVariants(value);
    expect(variants[0]!.media).toEqual([{ kind: "image", uploadId: "a" }]);
    expect(variants[1]).toMatchObject({
      pinterest: { boardId: "123", boardName: "Moda", title: "Atkı" },
      media: [{ kind: "image", uploadId: "a", alt: "Kırmızı atkı" }],
    });
    const reopened = draftFromCampaign(
      {
        id: "c1",
        name: "Atkı",
        projectIds: ["p1"],
        variants,
        revision: 1,
        paused: false,
        createdAt: 1,
      } as SocialCampaign,
      [bluesky!, pinterest!],
    );
    expect(reopened.platform.pinterest).toEqual({
      altText: { a: "Kırmızı atkı" },
      pinterest: { boardId: "123", boardName: "Moda", title: "Atkı" },
    });
    expect(buildDraftVariants({ ...value, draft: reopened })).toEqual(variants);
    const changed = {
      ...reopened,
      platform: {
        ...reopened.platform,
        pinterest: { ...reopened.platform.pinterest, altText: { a: "Yeni" } },
      },
    };
    expect(buildDraftVariants({ ...value, draft: changed })[1]!.media[0]!.alt).toBe("Yeni");
  });

  it("save a board, but not a title, in a set", () => {
    expect(
      setOptions({ pinterest: { boardId: "123", boardName: "Moda", title: "Tek gönderi" } }),
    ).toEqual({ pinterest: { boardId: "123", boardName: "Moda" } });
  });
});
