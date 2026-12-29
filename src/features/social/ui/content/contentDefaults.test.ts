import { describe, expect, it } from "vitest";
import type { CampaignVariant, SocialAccount, SocialSnapshot } from "../../model/social";
import { defaultProgram, type ProgramDetail, type SocialProgram } from "../../model/socialProgram";
import { newPostDraft } from "./contentDefaults";
import { DEFAULT_REPEAT, emptyDraft, type RepeatDraft } from "./contentDraft";
import { draftFromProgram } from "./contentProgramDraft";
import { repeatSchedule } from "./contentRepeat";

const account = (id: string, platform: SocialAccount["platform"], patch = {}) =>
  ({
    id,
    platform,
    name: id,
    connection: "oauth",
    connected: true,
    scopes: [],
    grants: { p1: ["draft", "publish"] },
    ...patch,
  }) as unknown as SocialAccount;
const variant = (accountId: string, patch: Partial<CampaignVariant> = {}): CampaignVariant => ({
  accountId,
  text: "Last week's post",
  media: [],
  scheduledAt: 1,
  factIds: [],
  ...patch,
});
const campaign = (createdAt: number, variants: CampaignVariant[], projectId = "p1") => ({
  id: `c${createdAt}`,
  revision: 1,
  name: "Post",
  projectIds: [projectId],
  variants,
  paused: false,
  createdAt,
});
const snapshot = (accounts: SocialAccount[], campaigns: unknown[] = []) =>
  ({
    accounts,
    campaigns,
    jobs: [],
    capabilities: Object.fromEntries(
      accounts.map(({ id }) => [
        id,
        [{ operation: "publish", status: "available", reasonCode: "api.ready" }],
      ]),
    ),
  }) as unknown as SocialSnapshot;

describe("newPostDraft", () => {
  it("starts from the accounts and options of the project's newest post, never its content", () => {
    const draft = newPostDraft(
      snapshot(
        [account("x", "x"), account("tt", "tiktok")],
        [
          campaign(1, [variant("x")]),
          campaign(3, [variant("x")], "p2"),
          campaign(2, [
            variant("tt", {
              tiktok: {
                privacy: "PUBLIC_TO_EVERYONE",
                allowComment: true,
                consent: true,
                durationSeconds: 9,
              } as never,
            }),
          ]),
        ],
      ),
      "p1",
    );
    expect(draft).toMatchObject({ accountIds: ["tt"], text: "", media: [], when: "now" });
    expect(draft.platform.tt!.tiktok).toMatchObject({ allowComment: true });
    // TikTok wants both answered for every post.
    expect(draft.platform.tt!.tiktok?.privacy).toBeUndefined();
    expect(draft.platform.tt!.tiktok?.consent).not.toBe(true);
  });

  it("carries only what is the same for every post, on every platform", () => {
    const all = {
      instagram: {
        format: "story",
        userTags: [{ username: "guest", x: 0.5, y: 0.5 }],
        collaborators: ["partner"],
        locationId: "123",
        isAiGenerated: true,
      },
      youtube: {
        format: "short",
        title: "Old title",
        privacy: "public",
        madeForKids: true,
        containsSyntheticMedia: true,
        categoryId: "22",
        publishAt: 5,
      },
      tiktok: {
        mediaType: "photo",
        mode: "direct",
        allowComment: true,
        allowDuet: false,
        allowStitch: false,
        photoTitle: "Old title",
        photoCoverIndex: 2,
        autoAddMusic: true,
        privacy: "PUBLIC_TO_EVERYONE",
        durationSeconds: 9,
        brandContent: true,
        brandOrganic: true,
        isAigc: true,
        consent: true,
      },
      facebook: { target: "reel", durationSeconds: 9, width: 1080, height: 1920, frameRate: 30 },
      snapchat: {
        target: "spotlight",
        locale: "tr_TR",
        storyTtl: "ONE_WEEK",
        durationSeconds: 9,
        width: 1080,
        height: 1920,
        linkStickerText: "Look",
        linkStickerPlacement: { centerX: 0.5, centerY: 0.5 },
        captionCenterY: 0.5,
        savedStorySources: [{ kind: "snap", id: "s" }],
      },
      x: {
        quotePostId: "1",
        communityId: "2",
        poll: { options: ["a", "b"], durationMinutes: 60 },
        thread: ["more"],
      },
      linkedin: { kind: "article", source: "https://example.com", title: "Old title" },
      reddit: { subreddits: ["news"], title: "Old title", kind: "self", flairId: "f" },
      pinterest: { boardId: "b", boardName: "Board", title: "Old title" },
    };
    const platforms = Object.keys(all) as (keyof typeof all)[];
    const draft = newPostDraft(
      snapshot(
        platforms.map((platform) => account(platform, platform)),
        [
          campaign(
            1,
            platforms.map((platform) =>
              variant(platform, {
                media: [{ kind: "image", uploadId: "u", alt: "Old picture" }],
                link: "https://example.com",
                firstComment: "Old comment",
                [platform === "linkedin" ? "linkedinFormat" : platform]: all[platform],
              } as never),
            ),
          ),
        ],
      ),
      "p1",
    );
    expect(draft.platform).toEqual({
      instagram: { instagram: { format: "story" } },
      youtube: { youtube: { format: "short" } },
      tiktok: {
        tiktok: {
          mediaType: "photo",
          mode: "direct",
          allowComment: true,
          allowDuet: false,
          allowStitch: false,
        },
      },
      facebook: { facebook: { target: "reel" } },
      snapchat: { snapchat: { target: "spotlight", locale: "tr_TR", storyTtl: "ONE_WEEK" } },
    });
    expect(draft).toEqual({
      ...emptyDraft(),
      accountIds: platforms,
      platform: draft.platform,
    });
  });

  it("picks the only usable account, and leaves the choice open between two", () => {
    // X refuses the same post twice, so Repeat does not start with a mistake.
    const repeating = { ...emptyDraft(), repeat: { ...DEFAULT_REPEAT, every: "week" as const } };
    const two = snapshot([account("x", "x"), account("fb", "facebook")]);
    expect(newPostDraft(two, "p1", repeating)).toMatchObject({
      accountIds: ["fb"],
      repeat: { every: "week" },
    });
    const closed = account("fb", "facebook", { grants: {} });
    expect(newPostDraft(snapshot([account("x", "x"), closed]), "p1").accountIds).toEqual(["x"]);
    expect(
      newPostDraft(snapshot([account("x", "x"), account("fb", "facebook")]), "p1").accountIds,
    ).toEqual([]);
  });

  it("keeps the time of the calendar day the post was started from", () => {
    const base = { ...emptyDraft(), when: "later" as const, scheduledAt: "2099-01-05T09:00" };
    expect(newPostDraft(snapshot([account("x", "x")]), "p1", base)).toMatchObject({
      accountIds: ["x"],
      when: "later",
      scheduledAt: "2099-01-05T09:00",
    });
  });
});

describe("draftFromProgram", () => {
  it("starts at the next post the Host has not sent, not after the ones it planned ahead", () => {
    const day = 86_400_000;
    const { program } = detail({ every: "day" }, { nextAt: startsAt + 5 * day });
    const post = (scheduledAt: number, status: string, programRevision = 3) => ({
      programRevision,
      scheduledAt,
      targets: [{ accountId: "fb", status }],
    });
    const draft = draftFromProgram(
      {
        program,
        occurrences: [
          post(startsAt, "succeeded"),
          post(startsAt + day, "queued", 2),
          // Moved by hand, so it does not say when the schedule goes on.
          post(startsAt + 2 * day + 3_600_000, "ready"),
          post(startsAt + 3 * day, "ready"),
          post(startsAt + 4 * day, "pending"),
        ],
      } as unknown as ProgramDetail,
      [page],
      startsAt,
    );
    expect(draft).toMatchObject({ scheduledAt: "2099-01-08T09:30", repeat: { every: "day" } });
  });

  it("moves on to the next date of the schedule when it was off past the last one", () => {
    const day = 86_400_000;
    const now = startsAt + 8 * day;
    expect(draftFromProgram(detail({ every: "week" }), [page], now)).toMatchObject({
      when: "later",
      scheduledAt: "2099-01-19T09:30",
    });
    const custom = { every: "custom" as const, minMinutes: 60, maxMinutes: 90 };
    expect(draftFromProgram(detail(custom), [page], now)).toMatchObject({
      when: "now",
      scheduledAt: "",
    });
  });

  it("reopens a post for the 31st in a month without one, at the next 31st", () => {
    const start = new Date(2099, 0, 31, 9, 30).getTime();
    const base = defaultProgram("p1", start);
    const schedule = repeatSchedule(base.schedule, { ...DEFAULT_REPEAT, every: "month" }, start);
    const nextAt = new Date(2099, 1, 28, 9, 30).getTime();
    const now = new Date(2099, 1, 2).getTime();
    expect(draftFromProgram(detail({}, { schedule, nextAt }), [page], now)).toMatchObject({
      scheduledAt: "2099-03-31T09:30",
      repeat: { every: "month" },
    });
  });

  const startsAt = new Date(2099, 0, 5, 9, 30).getTime();
  const page = account("fb", "facebook", { accountType: "page" });
  const detail = (
    repeat: Partial<RepeatDraft>,
    patch: Partial<SocialProgram> = {},
  ): ProgramDetail => {
    const base = defaultProgram("p1", startsAt);
    const program = {
      ...base,
      name: "Weekly tip",
      accountIds: ["fb"],
      brief: { ...base.brief, description: "Tip of the week", link: "https://example.com" },
      strategy: "repeat",
      totalPosts: 4,
      schedule: repeatSchedule(base.schedule, { ...DEFAULT_REPEAT, ...repeat }, startsAt),
      id: "program",
      revision: 3,
      nextAt: startsAt,
      createdAt: 1,
      ...patch,
    } as unknown as SocialProgram;
    return { program, occurrences: [] };
  };

  it.each([
    { every: "day" as const },
    { every: "week" as const },
    { every: "month" as const },
    { every: "custom" as const, minMinutes: 60, maxMinutes: 90 },
  ])("reopens a post repeated by $every so that saving revises it", (repeat) => {
    expect(draftFromProgram(detail(repeat), [page])).toMatchObject({
      program: { id: "program", revision: 3 },
      projectIds: ["p1"],
      name: "Weekly tip",
      text: "Tip of the week",
      link: "https://example.com",
      accountIds: ["fb"],
      when: "later",
      scheduledAt: "2099-01-05T09:30",
      repeat: { ...repeat, totalPosts: 4 },
    });
  });

  it("shows the post that is really sent, not the brief it was made from", () => {
    const { program } = detail({ every: "week" });
    const target = { accountId: "fb", variant: variant("fb", { text: "Approved words" }) };
    const firstSample = { programRevision: 3, targets: [target] };
    expect(
      draftFromProgram({ program, occurrences: [], firstSample } as unknown as ProgramDetail, [
        page,
      ])?.text,
    ).toBe("Approved words");
  });

  it.each<[string, Partial<SocialProgram>]>([
    ["AI writes anew each time", { strategy: "unique" }],
    ["has no end", { totalPosts: null }],
    ["is cancelled", { cancelled: true }],
    [
      "runs on chosen weekdays",
      { schedule: { ...defaultProgram("", startsAt).schedule, days: [1, 3] } },
    ],
  ])("leaves out a post that %s, which this editor would change", (_name, patch) => {
    expect(draftFromProgram(detail({ every: "week" }, patch), [page])).toBeUndefined();
  });
});
