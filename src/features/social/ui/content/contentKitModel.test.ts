import { describe, expect, it } from "vitest";
import type { LibraryItem, PostSet, PostSignature } from "../../model/publishingKit";
import { defaultProgram } from "../../model/socialProgram";
import type { CampaignVariant, SocialAccount, SocialCampaign } from "../../model/social";
import {
  DEFAULT_REPEAT,
  accountText,
  draftFromCampaign,
  emptyDraft,
  setOverride,
  type ContentDraft,
} from "./contentDraft";
import { libraryPickProblem, mediaFromLibrary } from "./contentLibrary";
import { nextRepeatDates, repeatSchedule } from "./contentRepeat";
import { buildDraftVariants, buildVariants, contentVariants, draftProblems } from "./contentRules";
import { applySet, setFromDraft } from "./contentSets";
import {
  appendSignature,
  chooseSignature,
  signatureBlock,
  withAutoSignature,
  withoutAutoSignature,
} from "./contentSignature";

const account = (id: string, platform: SocialAccount["platform"], patch = {}) =>
  ({
    id,
    platform,
    name: id,
    accountType: "member",
    connection: "oauth",
    connected: true,
    accessApproved: true,
    scopes: ["tweet.read", "tweet.write", "users.read", "offline.access", "media.write"],
    xApiProduct: "pay-per-use",
    grants: { p1: ["draft", "publish"] },
    ...patch,
  }) as unknown as SocialAccount;
const x1 = account("x1", "x");
const x2 = account("x2", "x");
const instagram = account("ig", "instagram");
const input = (patch: Partial<ContentDraft>, accounts: SocialAccount[]) => ({
  draft: { ...emptyDraft(), accountIds: accounts.map(({ id }) => id), ...patch },
  accounts,
  projectId: "p1",
  now: 1_000,
  snapshot: {
    capabilities: Object.fromEntries(
      accounts.map(({ id }) => [id, [{ operation: "publish", status: "available" }]]),
    ),
    policies: { global: {}, platforms: {} },
  } as never,
});
const texts = (value: ReturnType<typeof input>) => draftProblems(value).map(({ text }) => text);
const variant = (accountId: string, patch: Partial<CampaignVariant> = {}): CampaignVariant => ({
  accountId,
  text: "Shared",
  media: [],
  scheduledAt: 0,
  factIds: [],
  ...patch,
});
const campaign = (variants: CampaignVariant[]): SocialCampaign => ({
  id: "c1",
  name: "Launch",
  projectIds: ["p1"],
  variants,
  revision: 1,
  paused: false,
  createdAt: 1,
});

describe("text per account", () => {
  it("publishes and checks each account with its own text", () => {
    const own = input({ text: "Short", overrides: { x2: { text: "a".repeat(281) } } }, [x1, x2]);
    expect(buildVariants(own).map(({ text }) => text)).toEqual(["Short", "a".repeat(281)]);
    expect(draftProblems(own)).toEqual([
      expect.objectContaining({
        text: "Content for this account can be at most 280 characters.",
        accountId: "x2",
      }),
    ]);
  });

  it("names the account whose own text is blank, and accepts one text per account without a shared one", () => {
    expect(
      draftProblems(input({ text: "Shared", overrides: { x2: { text: " " } } }, [x1, x2])),
    ).toEqual([
      expect.objectContaining({ text: "Write the post or attach media.", accountId: "x2" }),
    ]);
    const both = { x1: { text: "One" }, x2: { text: "Two" } };
    expect(texts(input({ overrides: both }, [x1, x2]))).toEqual([]);
  });

  it("does not read the blank caption of an Instagram Story as its own text", () => {
    const draft = draftFromCampaign(
      campaign([variant("ig", { text: "", instagram: { format: "story" } }), variant("x1")]),
      [instagram, x1],
    );
    expect(draft).toMatchObject({ text: "Shared", overrides: {} });
  });

  it("uses the most common saved text as the shared one", () => {
    const draft = draftFromCampaign(
      campaign([variant("a", { text: "Only a" }), variant("b"), variant("c")]),
    );
    expect(draft.text).toBe("Shared");
    expect(["a", "b", "c"].map((id) => accountText(draft, id))).toEqual([
      "Only a",
      "Shared",
      "Shared",
    ]);
  });

  it("saves a detached account of a reopened post without touching the others", () => {
    const saved = campaign([variant("x1"), variant("x2")]);
    const draft = setOverride(draftFromCampaign(saved, [x1, x2]), "x2", "Own");
    expect(buildDraftVariants({ ...input({}, [x1, x2]), draft })).toEqual([
      variant("x1"),
      variant("x2", { text: "Own" }),
    ]);
  });

  it("refuses to repeat a post whose own texts or comment a program would lose", () => {
    const repeat = { ...DEFAULT_REPEAT, every: "day" as const };
    const page = account("fb", "facebook");
    expect(
      texts(
        input({ text: "Shared", overrides: { fb: { text: "Own" } }, firstComment: "Hi", repeat }, [
          page,
        ]),
      ),
    ).toEqual([
      "A repeating post uses the same text on every account.",
      "A repeating post cannot add a first comment.",
    ]);
  });
});

describe("first comment", () => {
  it("previews and checks what a save publishes for each account of a reopened post", () => {
    const link = "https://example.com/launch";
    const saved = campaign([variant("x1"), variant("x2", { link })]);
    const value = input({}, [x1, x2]);
    const draft = { ...draftFromCampaign(saved, [x1, x2]), text: "a".repeat(270) };
    const edited = { ...value, draft };
    expect(contentVariants(edited).map((item) => item.link)).toEqual([undefined, link]);
    // Only the second account publishes the link, so only its text is too long.
    expect(draftProblems(edited)).toEqual([
      expect.objectContaining({
        text: "Content for this account can be at most 280 characters.",
        accountId: "x2",
      }),
    ]);
  });

  it("names an account that may not publish in every project of the post", () => {
    const problems = (p2: SocialAccount["grants"][string]) =>
      texts(
        input({ text: "Shared", projectIds: ["p1", "p2"] }, [
          { ...x1, grants: { ...x1.grants, p2 } },
        ]),
      );
    expect(problems([])).toEqual([expect.stringContaining("No access to this project")]);
    expect(problems(["draft"])).toEqual(["This account may not publish for this project."]);
    expect(problems(["draft", "publish"])).toEqual([]);
  });

  it("goes only to accounts that can add it and survives an unrelated edit of a saved post", () => {
    const free = account("x3", "x", { xApiProduct: undefined });
    const value = input({ text: "Shared", firstComment: " Link " }, [x1, free]);
    expect(buildVariants(value).map(({ firstComment }) => firstComment)).toEqual([
      "Link",
      undefined,
    ]);
    const saved = campaign([variant("x1", { firstComment: "Link" }), variant("x3")]);
    const draft = { ...draftFromCampaign(saved, [x1, free]), text: "Edited" };
    expect(draft.firstComment).toBe("Link");
    const rebuilt = buildDraftVariants({ ...value, draft });
    expect(rebuilt.map(({ firstComment }) => firstComment)).toEqual(["Link", undefined]);
    const cleared = buildDraftVariants({ ...value, draft: { ...draft, firstComment: "" } });
    expect(cleared[0]).not.toHaveProperty("firstComment");
  });

  it("blocks a comment that is too long instead of leaving it out", () => {
    const value = input({ text: "Shared", firstComment: "a".repeat(281) }, [x1]);
    expect(buildVariants(value)[0]!.firstComment).toHaveLength(281);
    expect(texts(value)).toEqual(["The first comment is longer than X allows."]);
  });
});

describe("signatures", () => {
  const signature = (id: string, text: string, autoAdd = false): PostSignature => ({
    id,
    name: id,
    text,
    autoAdd,
    createdAt: 1,
    updatedAt: 1,
  });
  const team = signature("team", "- Team", true);
  const legal = signature("legal", "Terms apply");

  it("swaps an unchanged signature and never removes edited text", () => {
    const signed = appendSignature("Hello", team.text);
    expect(chooseSignature(signed, [team, legal], legal)).toBe("Hello\n\nTerms apply");
    expect(chooseSignature(signed, [team, legal])).toBe("Hello");
    expect(chooseSignature("Hello\n\n- Team!", [team, legal])).toBe("Hello\n\n- Team!");
  });

  it("reads two automatic signatures as one block and replaces both", () => {
    const everywhere = signature("all", "- Everyone", true);
    const { text } = withAutoSignature({ ...emptyDraft(), text: "Hello" }, "p1", [
      everywhere,
      team,
    ]);
    expect(text).toBe("Hello\n\n- Everyone\n\n- Team");
    expect(signatureBlock(text, [team, legal, everywhere])).toBe("- Everyone\n\n- Team");
    expect(signatureBlock("Hello", [team])).toBe("");
    expect(chooseSignature(text, [team, legal, everywhere], legal)).toBe("Hello\n\nTerms apply");
  });

  it("follows a new post to another project and is not an edit or a post by itself", () => {
    // A saved repeating post already carries its signature.
    const saved = { ...emptyDraft(), text: "Tip", program: { id: "g1", revision: 2 } };
    expect(withAutoSignature(saved, "p1", [team])).toBe(saved);
    const draft = withAutoSignature(emptyDraft(), "p1", [team, legal]);
    expect(draft.text).toBe("\n\n- Team");
    expect(withAutoSignature(draft, "p1", [team])).toBe(draft);
    expect(withoutAutoSignature(draft)).toEqual(emptyDraft());
    expect(texts(input({ ...draft, accountIds: ["x1"] }, [x1]))).toEqual([
      "Write the post or attach media.",
    ]);
    const typed = { ...draft, text: "Hello\n\n- Team" };
    expect(withAutoSignature(typed, "p2", []).text).toBe("Hello");
    expect(withoutAutoSignature(typed).text).toBe("Hello\n\n- Team");
  });
});

describe("sets", () => {
  it("stores no typed text or consent, and keeps both when applied", () => {
    const draft: ContentDraft = {
      ...emptyDraft(),
      accountIds: ["yt", "tt"],
      platform: {
        yt: { youtube: { title: "Typed title", privacy: "public" } },
        tt: { tiktok: { privacy: "SELF_ONLY", consent: true, photoTitle: "Typed" } },
      },
    };
    const stored = setFromDraft(draft);
    expect(stored.platform).toEqual({
      yt: { youtube: { privacy: "public" } },
      tt: { tiktok: { privacy: "SELF_ONLY" } },
    });
    const set: PostSet = {
      id: "s",
      name: "Set",
      accountIds: ["yt"],
      platform: { yt: { youtube: { privacy: "private", title: "Stored" }, reddit: "broken" } },
      createdAt: 1,
      updatedAt: 1,
    };
    expect(applySet(draft, set, new Set(["yt", "tt"]), []).platform).toEqual({
      ...draft.platform,
      yt: { youtube: { title: "Typed title", privacy: "private" } },
    });
  });
});

describe("repeat", () => {
  const start = new Date(2099, 0, 5, 14, 30, 20).getTime();
  const base = defaultProgram("p1", start).schedule;

  it("keeps the clock time of the first post for daily and weekly", () => {
    const daily = repeatSchedule(base, { ...DEFAULT_REPEAT, every: "day" }, start);
    expect(daily).toMatchObject({ mode: "times", times: ["14:30"], days: [1, 2, 3, 4, 5, 6, 7] });
    expect(daily.startsAt).toBe(new Date(2099, 0, 5, 14, 30).getTime());
    const weekly = repeatSchedule(base, { ...DEFAULT_REPEAT, every: "week" }, start);
    expect(weekly.days).toEqual([1]);
  });

  it("repeats monthly on the date of the first post, or on the last day of a shorter month", () => {
    const at = (month: number, date: number) => new Date(2099, month, date, 14, 30).getTime();
    const repeat = { ...DEFAULT_REPEAT, every: "month" as const };
    expect(repeatSchedule(base, repeat, at(0, 31))).toMatchObject({
      mode: "times",
      times: ["14:30"],
      days: [1, 2, 3, 4, 5, 6, 7],
      monthDay: 31,
    });
    expect(nextRepeatDates(repeat, at(0, 31), at(0, 31))).toEqual([
      at(0, 31),
      at(1, 28),
      at(2, 31),
    ]);
  });

  it("lists the next dates without the past one and never more than the number of posts", () => {
    const repeat = { ...DEFAULT_REPEAT, every: "week" as const };
    const day = (date: number) => new Date(2099, 0, date, 14, 30).getTime();
    expect(nextRepeatDates(repeat, start, start)).toEqual([day(12), day(19), day(26)]);
    expect(nextRepeatDates({ ...repeat, totalPosts: 1 }, start, 0)).toEqual([day(5)]);
    expect(nextRepeatDates({ ...repeat, every: "custom" }, start, 0)).toEqual([]);
  });

  it("blocks a custom gap longer than the Host accepts", () => {
    const repeat = { ...DEFAULT_REPEAT, every: "custom" as const, maxMinutes: 10_081 };
    expect(texts(input({ text: "Shared", repeat }, [account("fb", "facebook")]))).toEqual([
      "Repeat: the longest interval can be at most 7 days.",
    ]);
  });
});

describe("library picks", () => {
  const item = (media: LibraryItem["media"], patch: Partial<LibraryItem> = {}): LibraryItem => ({
    id: "l",
    name: "File.pdf",
    media,
    source: "upload",
    tags: [],
    createdAt: 1,
    ...patch,
  });
  const attached = [{ localId: "a", name: "a", media: { kind: "image" as const, uploadId: "a" } }];

  it("keeps the attachment rules of the file and address fields", () => {
    const image = item({ kind: "image", uploadId: "u" });
    const pdf = item({ kind: "document", uploadId: "d" });
    const web = item({ kind: "image", url: "https://example.com/a.png" });
    expect(libraryPickProblem(image, { media: attached })).toBeUndefined();
    expect(libraryPickProblem(item(attached[0]!.media), { media: attached })).toBeDefined();
    expect(libraryPickProblem(pdf, { media: [] })).toBeDefined();
    expect(libraryPickProblem(pdf, { media: attached, allowDocument: true })).toBeDefined();
    expect(libraryPickProblem(pdf, { media: [], allowDocument: true })).toBeUndefined();
    expect(libraryPickProblem(image, { media: [], publicMedia: "public-only" })).toBeDefined();
    expect(libraryPickProblem(web, { media: [], publicMedia: "mixed" })).toBeUndefined();
    expect(libraryPickProblem(web, { media: [] })).toBeDefined();
  });

  it("gives a document its required title and a video its stored length", () => {
    expect(mediaFromLibrary(item({ kind: "document", uploadId: "d" })).media.title).toBe("File");
    expect(
      mediaFromLibrary(item({ kind: "video", uploadId: "v" }, { durationSeconds: 9 })).probe,
    ).toMatchObject({ durationSeconds: 9, restored: true });
  });
});
