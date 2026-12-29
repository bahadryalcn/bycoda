import { describe, expect, it } from "vitest";
import type { Capability, SocialAccount, SocialCampaign, SocialPolicies } from "../../model/social";
import {
  draftFromCampaign,
  emptyDraft,
  withUtm,
  type ContentDraft,
  type ContentMedia,
} from "./contentDraft";
import {
  accountAvailability,
  buildVariants,
  characterCount,
  characterLimit,
  draftProblems,
  mediaProblems,
  redditProblems,
  reelProblems,
  tiktokProblems,
  youtubeProblems,
  type RuleInput,
} from "./contentRules";

const NOW = Date.UTC(2026, 10, 7, 9, 0);

function account(
  patch: Partial<SocialAccount> & { id: string; platform: SocialAccount["platform"] },
): SocialAccount {
  return {
    platformId: `${patch.id}-platform`,
    name: `${patch.platform} account`,
    accountType: "member",
    scopes: [],
    accessApproved: true,
    connected: true,
    connection: "oauth",
    paused: false,
    executorId: "exec",
    grants: { p1: ["read", "draft", "publish"] },
    createdAt: 1,
    ...patch,
  } as SocialAccount;
}

function capability(status: Capability["status"], reasonCode = "api.ready"): Capability {
  return { operation: "publish", status, reason: "", reasonCode, scopes: [], source: "test" };
}

function video(probe: ContentMedia["probe"] = {}): ContentMedia {
  return { localId: "v1", name: "clip.mp4", media: { kind: "video", uploadId: "v1" }, probe };
}

function image(id: string): ContentMedia {
  return { localId: id, name: `${id}.jpg`, media: { kind: "image", uploadId: id } };
}

function input(
  draft: Partial<ContentDraft>,
  accounts: SocialAccount[],
  extra: Partial<RuleInput> = {},
): RuleInput {
  const base = {
    ...emptyDraft(),
    text: "Hello",
    accountIds: accounts.map((item) => item.id),
    ...draft,
  };
  return {
    draft: base,
    projectId: "p1",
    accounts,
    snapshot: {
      capabilities: Object.fromEntries(
        accounts.map((item) => [item.id, [capability("available")]]),
      ),
      policies: { global: {}, platforms: {} } as SocialPolicies,
    },
    now: NOW,
    ...extra,
  };
}

describe("Instagram API publication drafts", () => {
  const story = account({ id: "story", platform: "instagram", instagramAccountType: "BUSINESS" });
  const feed = account({ id: "feed", platform: "instagram", instagramAccountType: "CREATOR" });
  const browser = account({ id: "web", platform: "instagram", connection: "browser" });
  const remote = (id: string, kind: "image" | "video" = "image"): ContentMedia => ({
    localId: id,
    name: id,
    media: { kind, url: `https://media.example.com/${id}` },
  });

  it("accepts 20 mixed public media items and preserves the browser media limits", () => {
    const media = Array.from({ length: 20 }, (_, index) =>
      remote(`asset-${index}`, index % 2 ? "video" : "image"),
    );
    expect(draftProblems(input({ media }, [feed]))).toEqual([]);
    expect(draftProblems(input({ media: [...media, remote("extra")] }, [feed]))).toEqual([
      expect.objectContaining({ accountId: feed.id, text: expect.stringContaining("one and 20") }),
    ]);
    expect(
      draftProblems(input({ media }, [feed, browser])).map((problem) => problem.accountId),
    ).toEqual([browser.id, browser.id]);
    expect(draftProblems(input({ media: [image("local")] }, [feed]))).toEqual([
      expect.objectContaining({
        accountId: feed.id,
        text: expect.stringContaining("public HTTPS"),
      }),
    ]);
  });

  it("keeps Story and feed metadata isolated across review and reopening", () => {
    const media = [remote("cover")];
    const target = input(
      {
        text: "Feed caption",
        link: "https://example.com",
        media,
        platform: {
          [story.id]: {
            instagram: { format: "story", locationId: "123", altText: { cover: "Old alt" } },
          },
          [feed.id]: { instagram: { collaborators: ["peer"], altText: { cover: "A new cover." } } },
        },
      },
      [story, feed],
    );
    expect(draftProblems(target)).toEqual([]);
    const variants = buildVariants(target);
    expect(variants[0]).toMatchObject({
      text: "",
      instagram: { format: "story" },
      media: [media[0].media],
    });
    expect(variants[0].link).toBeUndefined();
    expect(variants[0].instagram?.locationId).toBeUndefined();
    expect(variants[0].media[0].alt).toBeUndefined();
    expect(variants[1]).toMatchObject({
      text: "Feed caption",
      link: "https://example.com",
      media: [{ alt: "A new cover." }],
    });
    const reopened = draftFromCampaign(
      {
        id: "draft",
        name: "Shared campaign",
        projectIds: ["p1"],
        variants,
        revision: 1,
        paused: false,
        createdAt: NOW,
      },
      [story, feed],
    );
    expect(buildVariants({ ...target, draft: reopened })).toEqual(variants);
  });

  it("holds a removed tag target for correction instead of moving it to the next item", () => {
    const first = remote("first");
    const second = remote("second", "video");
    const target = input(
      {
        media: [first, second],
        platform: {
          [feed.id]: {
            instagram: { userTags: [{ id: "tag", localMediaId: "second", username: "peer" }] },
          },
        },
      },
      [feed],
    );
    expect(draftProblems(target)).toEqual([]);
    expect(buildVariants(target)[0].instagram?.userTags?.[0].mediaIndex).toBe(1);
    target.draft.media = [second];
    expect(buildVariants(target)[0].instagram?.userTags?.[0].mediaIndex).toBe(0);
    target.draft.media = [first];
    expect(draftProblems(target)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining("Choose an attachment") }),
      ]),
    );
  });
});

describe("Snapchat publication formats", () => {
  const snapchat = account({
    id: "snapchat-1",
    platform: "snapchat",
    accountType: "public_profile",
    platformId: "c3a5321a-1a0a-4f01-8603-b8473750cd9d",
  });

  it("builds a scheduled Public Story photo with its selected expiry", () => {
    const post = input(
      {
        text: "",
        media: [image("photo")],
        when: "later",
        scheduledAt: "2026-12-01T12:00",
        platform: { [snapchat.id]: { snapchat: { target: "story", storyTtl: "TWO_DAYS" } } },
      },
      [snapchat],
    );
    expect(draftProblems(post)).toEqual([]);
    expect(buildVariants(post)[0]).toMatchObject({
      scheduledAt: new Date("2026-12-01T12:00").getTime(),
      text: "",
      snapchat: { target: "story", storyTtl: "TWO_DAYS" },
    });
  });

  it("keeps exact Saved Story sources in the draft and strips the editable input from the wire", () => {
    const post = input(
      {
        platform: {
          [snapchat.id]: {
            snapchat: {
              target: "saved_story",
              sourceText: "snap:story_12345, spotlight:spotlight_12345",
            },
          },
        },
      },
      [snapchat],
    );
    expect(draftProblems(post)).toEqual([]);
    const variant = buildVariants(post)[0]!;
    expect(variant.snapchat).toMatchObject({
      target: "saved_story",
      savedStorySources: [
        { kind: "snap", id: "story_12345" },
        { kind: "spotlight", id: "spotlight_12345" },
      ],
    });
    expect(variant.snapchat).not.toHaveProperty("sourceText");
    expect(
      draftFromCampaign({ projectIds: ["p1"], variants: [variant] } as unknown as SocialCampaign)
        .platform[snapchat.id]?.snapchat,
    ).toMatchObject({
      target: "saved_story",
      savedStorySources: variant.snapchat?.savedStorySources,
    });
  });
});

describe("media rules per platform", () => {
  it("allows up to four X images or one video, never a mix", () => {
    const x = account({ id: "x1", platform: "x" });
    expect(mediaProblems(x.platform, [image("a"), image("b"), image("c"), image("d")])).toEqual([]);
    expect(
      mediaProblems(x.platform, [image("a"), image("b"), image("c"), image("d"), image("e")]),
    ).toHaveLength(1);
    expect(mediaProblems(x.platform, [video(), image("a")])).toHaveLength(1);
    expect(mediaProblems(x.platform, [video()])).toEqual([]);
  });

  it("keeps TikTok and YouTube to exactly one video", () => {
    expect(mediaProblems("tiktok", [])).toHaveLength(1);
    expect(mediaProblems("youtube", [image("a")])).toHaveLength(1);
    expect(mediaProblems("youtube", [video()])).toEqual([]);
  });

  it("limits Instagram and Facebook to one video or four images", () => {
    expect(mediaProblems("instagram", [video(), video()])).toHaveLength(1);
    expect(
      mediaProblems("facebook", [image("a"), image("b"), image("c"), image("d"), image("e")]),
    ).toHaveLength(1);
    expect(mediaProblems("instagram", [image("a")])).toEqual([]);
  });
});

describe("Facebook Reel rules", () => {
  it("does nothing for a feed post", () => {
    expect(reelProblems(undefined, [])).toEqual([]);
    expect(reelProblems({ target: "feed" }, [])).toEqual([]);
  });

  it("accepts one 9:16 video of 4 to 60 seconds with a frame rate of at least 23", () => {
    const media = [video({ durationSeconds: 30, width: 1080, height: 1920 })];
    expect(reelProblems({ target: "reel", frameRate: 30 }, media)).toEqual([]);
  });

  it("names each broken rule", () => {
    expect(reelProblems({ target: "reel", frameRate: 30 }, [])).toHaveLength(1);
    expect(
      reelProblems({ target: "reel", frameRate: 30 }, [
        video({ durationSeconds: 2, width: 1080, height: 1920 }),
      ]),
    ).toHaveLength(1);
    expect(
      reelProblems({ target: "reel", frameRate: 30 }, [
        video({ durationSeconds: 30, width: 1920, height: 1080 }),
      ]),
    ).toHaveLength(1);
    expect(
      reelProblems({ target: "reel", frameRate: 22 }, [
        video({ durationSeconds: 30, width: 1080, height: 1920 }),
      ]),
    ).toHaveLength(1);
    expect(
      reelProblems({ target: "reel" }, [video({ durationSeconds: 30, width: 1080, height: 1920 })]),
    ).toHaveLength(1);
  });
});

describe("TikTok privacy and consent", () => {
  it("requires an explicit privacy choice and consent, never a default", () => {
    const media = [video({ durationSeconds: 20 })];
    const problems = tiktokProblems({}, media);
    expect(problems.join(" ")).toContain("Choose who can see");
    expect(problems.join(" ")).toContain("consent");
    expect(tiktokProblems({ privacy: "SELF_ONLY", consent: true }, media)).toEqual([]);
  });

  it("rejects privacy the creator does not offer and videos longer than the account allows", () => {
    const creator = {
      nickname: "n",
      privacyOptions: ["SELF_ONLY"],
      commentDisabled: false,
      duetDisabled: false,
      stitchDisabled: false,
      maxDurationSeconds: 60,
    };
    expect(
      tiktokProblems(
        { privacy: "PUBLIC_TO_EVERYONE", consent: true },
        [video({ durationSeconds: 20 })],
        creator,
      ),
    ).toHaveLength(1);
    expect(
      tiktokProblems(
        { privacy: "SELF_ONLY", consent: true },
        [video({ durationSeconds: 90 })],
        creator,
      ),
    ).toHaveLength(1);
  });

  it("needs a readable video length", () => {
    expect(tiktokProblems({ privacy: "SELF_ONLY", consent: true }, [video({})])).toHaveLength(1);
  });
});

describe("YouTube and Reddit", () => {
  it("accepts square and portrait Shorts up to three minutes", () => {
    const options = {
      title: "Launch",
      privacy: "public",
      madeForKids: false,
      format: "short",
    } as const;
    expect(youtubeProblems(options, { width: 1080, height: 1080, durationSeconds: 180 })).toEqual(
      [],
    );
    expect(youtubeProblems(options, { width: 1080, height: 1920, durationSeconds: 150 })).toEqual(
      [],
    );
    expect(
      youtubeProblems(options, { width: 1920, height: 1080, durationSeconds: 20 }),
    ).toHaveLength(1);
    expect(
      youtubeProblems(options, { width: 1080, height: 1920, durationSeconds: 181 }),
    ).toHaveLength(1);
    expect(youtubeProblems(options)).toHaveLength(1);
    // A reopened saved Short never stored its size, which is not the same as unreadable.
    expect(youtubeProblems(options, { restored: true })).toEqual([]);
  });
  it("requires a title up to 100 characters, privacy and an answer on made-for-kids", () => {
    expect(youtubeProblems({})).toHaveLength(3);
    expect(
      youtubeProblems({ title: "x".repeat(101), privacy: "public", madeForKids: false }),
    ).toHaveLength(1);
    expect(youtubeProblems({ title: "Launch", privacy: "public", madeForKids: false })).toEqual([]);
  });

  it("requires a Reddit destination and title and carries a profile link post into the campaign", () => {
    expect(redditProblems(undefined)).toHaveLength(1);
    expect(redditProblems({ subreddit: "a b", flair: "" })[0]).toContain("Choose one subreddit");
    expect(redditProblems({ subreddit: "launches", flair: "" })).toEqual(["Enter a title."]);
    const reddit = account({ id: "r1", platform: "reddit", connection: "browser" });
    const draft = input(
      {
        text: "",
        link: "https://example.com/releases",
        platform: {
          r1: { reddit: { subreddit: "u_bycoda", title: " Release notes ", flair: "" } },
        },
      },
      [reddit],
    );
    expect(draftProblems(draft)).toEqual([]);
    const variants = buildVariants(draft);
    expect(variants[0]?.reddit).toEqual({
      subreddits: ["u_bycoda"],
      title: "Release notes",
      kind: "link",
    });
    const reopened = draftFromCampaign({
      id: "c1",
      name: "Release",
      projectIds: ["p1"],
      variants,
    } as SocialCampaign);
    expect(reopened.platform.r1?.reddit).toEqual({
      subreddit: "u_bycoda",
      title: "Release notes",
      flair: "",
    });
  });
});

describe("characters and links", () => {
  it("counts Telegram channel bot posts in UTF-16 units and X posts using weighted length", () => {
    const bot = account({
      id: "t1",
      platform: "telegram",
      accountType: "channel",
      connection: "token",
    });
    const web = account({ id: "x1", platform: "x" });
    expect(characterCount(bot, "😀")).toBe(2);
    expect(characterCount(web, "😀")).toBe(2);
  });

  it("applies the Facebook Reel and Telegram media caps", () => {
    const fb = account({ id: "f1", platform: "facebook" });
    const bot = account({
      id: "t1",
      platform: "telegram",
      accountType: "channel",
      connection: "token",
    });
    const policies = { global: { maxContentCharacters: 5000 }, platforms: {} } as SocialPolicies;
    expect(characterLimit(fb, policies, { reel: true })).toBe(2200);
    expect(characterLimit(bot, policies, { hasMedia: true })).toBe(1024);
    expect(characterLimit(bot, policies, { hasMedia: false })).toBe(4096);
  });

  it("adds UTM parameters to a valid link only", () => {
    const utm = { source: "bycoda", medium: "social", campaign: "launch" };
    expect(withUtm("https://example.com/a", utm)).toBe(
      "https://example.com/a?utm_source=bycoda&utm_medium=social&utm_campaign=launch",
    );
    expect(withUtm("not a url", utm)).toBe("not a url");
    expect(withUtm("", utm)).toBe("");
  });
});

describe("account availability", () => {
  it("lets only a repeat on a linked project defer draft and publish access to activation", () => {
    const linked = account({ id: "li", platform: "linkedin", grants: { p1: ["read"] } });
    const once = input({ accountIds: ["li"] }, [linked]);
    const repeat = {
      ...once,
      draft: { ...once.draft, repeat: { ...once.draft.repeat, every: "day" as const } },
    };
    expect(accountAvailability(linked, once).disabled).toBe(true);
    expect(accountAvailability(linked, repeat).disabled).toBe(false);
    expect(accountAvailability({ ...linked, grants: {} }, repeat).disabled).toBe(true);
    expect(draftProblems(repeat).filter((problem) => problem.fix === "accounts")).toEqual([]);
  });
  it("disables an account without draft access or publish capability, with the reason", () => {
    const noAccess = account({ id: "a", platform: "linkedin", grants: {} });
    expect(
      accountAvailability(noAccess, { projectId: "p1", snapshot: input({}, [noAccess]).snapshot }),
    ).toEqual({
      disabled: true,
      reason: "No access to this project.",
    });
    const unavailable = account({ id: "b", platform: "linkedin" });
    const snapshot = {
      capabilities: { b: [capability("unsupported", "unsupported.not_yet")] },
      policies: undefined,
    };
    expect(accountAvailability(unavailable, { projectId: "p1", snapshot })).toEqual({
      disabled: true,
      reason: "Not available yet",
    });
  });
});

describe("draftProblems", () => {
  it("allows choosing a draft-only account but explains why this project cannot publish", () => {
    const x = account({ id: "x1", platform: "x", name: "QA", grants: { p1: ["read", "draft"] } });
    const rules = input({}, [x]);

    expect(accountAvailability(x, rules)).toEqual({ disabled: false });
    expect(draftProblems(rules)).toEqual([
      {
        accountId: "x1",
        kind: "wrong",
        text: "This account may not publish for this project.",
        fix: "accounts",
      },
    ]);
  });

  it("asks for a project, an account and content before anything else", () => {
    const x = account({ id: "x1", platform: "x" });
    const problems = draftProblems(
      input({ text: "", accountIds: [] }, [x], { projectId: undefined }),
    ).map((p) => p.text);
    expect(problems).toEqual([
      "Choose a project first.",
      "Choose at least one account.",
      "Write the post or attach media.",
    ]);
  });

  it("names the account when its character limit is exceeded", () => {
    const x = account({ id: "x1", platform: "x" });
    const draft = input({ text: "a".repeat(281) }, [x]);
    draft.snapshot!.policies = {
      global: { maxContentCharacters: 280 },
      platforms: {},
    } as SocialPolicies;
    const problems = draftProblems(draft);
    expect(problems).toHaveLength(1);
    expect(problems[0]!.accountId).toBe("x1");
    expect(problems[0]!.text).toContain("280");
  });

  it("rejects a schedule in the past and an incomplete repeat", () => {
    const x = account({ id: "x1", platform: "x" });
    const past = draftProblems(input({ when: "later", scheduledAt: "2020-01-01T10:00" }, [x]));
    expect(past.map((p) => p.text)).toContain("Pick a time in the future.");
    const repeat = draftProblems(
      input({ repeat: { every: "custom", minMinutes: 300, maxMinutes: 120, totalPosts: 3 } }, [x]),
    );
    expect(repeat.map((p) => p.text)).toContain(
      "Repeat: the longest interval must be at least the shortest.",
    );
  });

  it("stops a post whose chosen account is gone instead of publishing without it", () => {
    const x = account({ id: "x1", platform: "x" });
    expect(draftProblems(input({ accountIds: ["x1", "gone"] }, [x]))).toEqual([
      expect.objectContaining({
        text: "A chosen account is no longer available.",
        accountId: "gone",
      }),
    ]);
  });

  it("is empty for a valid X post", () => {
    expect(draftProblems(input({}, [account({ id: "x1", platform: "x" })]))).toEqual([]);
  });
});

describe("buildVariants", () => {
  it("builds the platform options the Host accepts, with the probe values and UTM link", () => {
    const tiktok = account({ id: "tt", platform: "tiktok" });
    const reel = account({ id: "fb", platform: "facebook" });
    const draft = input(
      {
        text: "  Ship it  ",
        link: "https://example.com",
        utm: { source: "bycoda", medium: "", campaign: "" },
        media: [video({ durationSeconds: 25, width: 1080, height: 1920 })],
        factIds: ["f1"],
        platform: {
          tt: { tiktok: { privacy: "SELF_ONLY", consent: true, allowComment: true } },
          fb: { facebook: { target: "reel", frameRate: 30 } },
        },
      },
      [tiktok, reel],
    );
    const [first, second] = buildVariants({ ...draft, now: NOW });
    expect(first!.text).toBe("Ship it");
    expect(first!.link).toBe("https://example.com/?utm_source=bycoda");
    expect(first!.factIds).toEqual(["f1"]);
    expect(first!.scheduledAt).toBe(NOW);
    expect(first!.tiktok).toMatchObject({
      privacy: "SELF_ONLY",
      durationSeconds: 25,
      consent: true,
      allowComment: true,
      allowDuet: false,
    });
    expect(second!.facebook).toEqual({
      target: "reel",
      durationSeconds: 25,
      width: 1080,
      height: 1920,
      frameRate: 30,
    });
  });

  it("keeps the YouTube and TikTok options that have no form control when a saved post is edited", () => {
    const campaign: SocialCampaign = {
      id: "c1",
      name: "Launch",
      projectIds: ["p1"],
      revision: 3,
      paused: false,
      createdAt: 1,
      variants: [
        {
          accountId: "yt1",
          text: "Hi",
          media: [{ kind: "video", uploadId: "v1" }],
          scheduledAt: NOW,
          factIds: [],
          youtube: {
            title: "T",
            privacy: "public",
            madeForKids: false,
            containsSyntheticMedia: false,
            categoryId: "22",
            publishAt: NOW + 3_600_000,
          },
        },
        {
          accountId: "tt1",
          text: "Hi",
          media: [{ kind: "video", uploadId: "v1" }],
          scheduledAt: NOW,
          factIds: [],
          tiktok: {
            privacy: "SELF_ONLY",
            durationSeconds: 20,
            allowComment: false,
            allowDuet: false,
            allowStitch: false,
            brandContent: false,
            brandOrganic: false,
            isAigc: false,
            consent: true,
            mode: "inbox",
            mediaType: "video",
            autoAddMusic: true,
          },
        },
      ],
    };
    const rules = input(draftFromCampaign(campaign), [
      account({ id: "yt1", platform: "youtube" }),
      account({ id: "tt1", platform: "tiktok" }),
    ]);
    // The YouTube variant comes first and has no size or length; the TikTok duration must still survive.
    expect(draftProblems(rules)).toEqual([]);
    const [youtube, tiktok] = buildVariants(rules);
    expect(youtube!.youtube).toEqual({
      title: "T",
      privacy: "public",
      madeForKids: false,
      containsSyntheticMedia: false,
      categoryId: "22",
      publishAt: NOW + 3_600_000,
    });
    expect(tiktok!.tiktok).toMatchObject({
      mode: "inbox",
      mediaType: "video",
      autoAddMusic: true,
      durationSeconds: 20,
      consent: true,
    });
  });

  it("keeps the upload identity when a saved campaign is loaded for editing", () => {
    const draft = draftFromCampaign({
      id: "c1",
      name: "Launch",
      projectIds: ["p1"],
      revision: 4,
      paused: false,
      createdAt: 1,
      variants: [
        {
          accountId: "x1",
          text: "Hi",
          media: [{ kind: "image", uploadId: "u1" }],
          scheduledAt: NOW,
          factIds: ["f1"],
        },
      ],
    });
    expect(draft.campaignId).toBe("c1");
    expect(draft.revision).toBe(4);
    expect(draft.media[0]!.localId).toBe("u1");
    expect(draft.factIds).toEqual(["f1"]);
  });
});
