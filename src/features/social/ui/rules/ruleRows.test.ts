import { describe, expect, it } from "vitest";
import { ruleRows, visibleRules, type RulesInput } from "./ruleRows";
import {
  account,
  collectRule,
  email,
  feed,
  followUp,
  input,
  list,
  policy,
  repeat,
  replyRule,
  series,
} from "./rulesTestKit";

const only = (patch: Partial<RulesInput>) => {
  const rows = ruleRows(input(patch));
  expect(rows).toHaveLength(1);
  return rows[0];
};

describe("what a row says", () => {
  it("names each kind of rule in one sentence, with its state and result", () => {
    const rows = ruleRows(
      input({
        reply: [replyRule()],
        jobs: [
          { ruleId: "r1", createdAt: 2_000, status: "succeeded" },
          { ruleId: "r1", createdAt: 9_000, status: "cancelled" },
        ],
        collect: [collectRule()],
        series: [series()],
        stats: { s1: { sent: 3, replied: 1, positive: 0, optedOut: 0, failed: 0 } },
        repeats: [repeat()],
        nextPosts: { g1: 7_000 },
        feeds: [feed()],
        followUps: [followUp()],
      }),
    );
    expect(
      rows.map(({ kind, sentence, enabled, mode, result, reason }) => ({
        kind,
        sentence,
        enabled,
        mode,
        result,
        reason,
      })),
    ).toEqual([
      {
        kind: "reply",
        sentence: "Answer every message with AI",
        enabled: true,
        mode: "By itself",
        result: { text: "Last answer", at: 2_000 },
        reason: undefined,
      },
      {
        kind: "collect",
        sentence: "Add people who comment on my posts to Fans",
        enabled: true,
        mode: undefined,
        result: undefined,
        reason: undefined,
      },
      {
        kind: "series",
        sentence: "Send 1 message to Fans",
        enabled: true,
        mode: undefined,
        result: { text: "3 sent, 1 replied" },
        reason: undefined,
      },
      {
        kind: "repeat",
        sentence: "Post every day at 09:00",
        enabled: true,
        mode: "By itself",
        result: { text: "Next post", at: 7_000 },
        reason: undefined,
      },
      {
        kind: "feed",
        sentence: "Turn new items into drafts",
        enabled: true,
        mode: undefined,
        result: { text: "Last checked", at: 3_000 },
        reason: undefined,
      },
      {
        kind: "follow-up",
        sentence: "When a post reaches 100 (Likes): Comments on the post",
        enabled: true,
        mode: "By itself",
        result: { text: "Last run", at: 4_000 },
        reason: undefined,
      },
    ]);
  });

  it("puts answers that wait for the person before the last answer", () => {
    const row = only({
      reply: [replyRule({ mode: "approval" })],
      jobs: [{ ruleId: "r1", createdAt: 2_000, status: "succeeded" }],
      waiting: { r1: 1, other: 4 },
    });
    expect(row.mode).toBe("Asks me");
    expect(row.result).toEqual({ text: "1 answer waits for you" });
  });

  it("does not repeat a name that is already the sentence", () => {
    expect(only({ reply: [replyRule({ name: "Answer every message with AI" })] }).sentence).toBe(
      undefined,
    );
  });
});

describe("why a rule that is on does nothing", () => {
  const reasons: [string, Partial<RulesInput>, string, unknown][] = [
    [
      "its account is gone",
      { accounts: [], reply: [replyRule()] },
      "Its account was removed.",
      { kind: "edit" },
    ],
    [
      "its account is disconnected",
      { accounts: [account({ connected: false })], reply: [replyRule()] },
      "Studio must be connected again.",
      { kind: "account", accountId: "a1" },
    ],
    [
      "its account is paused",
      { accounts: [account({ paused: true })], feeds: [feed()] },
      "Studio is paused.",
      { kind: "resume", accountId: "a1" },
    ],
    [
      "its project may not answer",
      { accounts: [account({ grants: { p1: ["read", "draft"] } })], reply: [replyRule()] },
      "Its project may not use Studio for this.",
      { kind: "access" },
    ],
    [
      "its project may publish but not prepare posts",
      { accounts: [account({ grants: { p1: ["read", "publish"] } })], repeats: [repeat()] },
      "Its project may not use Studio for this.",
      { kind: "access" },
    ],
    [
      "no AI model is chosen",
      { policies: { global: {}, platforms: {} }, reply: [replyRule()] },
      "No AI model is chosen.",
      { kind: "model" },
    ],
    [
      "conversations go to nobody",
      {
        accounts: [
          account({ grants: { p1: ["read", "draft", "reply"], p2: ["read", "draft", "reply"] } }),
        ],
        reply: [replyRule()],
      },
      "New conversations on Studio do not go to its project.",
      { kind: "access-view", accountId: "a1" },
    ],
    [
      "a rule cannot run its source",
      { collect: [collectRule({ source: { kind: "own_followers", accountId: "a1" } as never })] },
      "A rule cannot collect these people.",
      { kind: "find-people" },
    ],
    [
      "it wants a follower count nobody has",
      { collect: [collectRule({ filter: { minFollowers: 10 } })] },
      "It adds nobody: follower counts of new people are unknown.",
      { kind: "edit" },
    ],
    [
      "it wants a language nobody has",
      { collect: [collectRule({ filter: { language: "tr" } })] },
      "It adds nobody new: the language of new people is unknown.",
      { kind: "edit" },
    ],
    [
      "its list is gone",
      { lists: [], collect: [collectRule()] },
      "Its list was deleted.",
      { kind: "edit" },
    ],
    [
      "the series list has no project",
      { lists: [list({ projectIds: [] })], series: [series()] },
      "Its list has no project.",
      { kind: "edit" },
    ],
    [
      "the account cannot start messages",
      {
        capabilities: { a1: [{ operation: "publish", status: "available" }] },
        series: [series()],
      },
      "Studio cannot start messages.",
      { kind: "edit" },
    ],
    [
      "the level holds the series back",
      { levels: { a1: policy("a1", "suggest") }, series: [series()] },
      "Waiting: AI may not send messages from Studio by itself.",
      { kind: "let-send", waits: [{ accountId: "a1", action: "message" }] },
    ],
    [
      "the email level only asks",
      {
        emails: [email()],
        levels: { m1: policy("m1", "approve") },
        series: [series({ steps: [{ ...series().steps[0], channel: "email", accountId: "m1" }] })],
      },
      "Waiting: AI may not send email from Newsletter by itself.",
      { kind: "let-send", waits: [{ accountId: "m1", action: "email" }] },
    ],
    [
      "the last check failed",
      { feeds: [feed({ lastError: "404" })] },
      "The last check failed.",
      { kind: "check" },
    ],
    [
      "the last follow-up failed",
      { followUps: [followUp({ lastError: "refused" })] },
      "The last run failed.",
      undefined,
    ],
    [
      "the platform reports no numbers",
      { accounts: [account({ connection: "browser" })], followUps: [followUp()] },
      "This account has no official post metrics, so a rule cannot run.",
      { kind: "edit" },
    ],
  ];
  it.each(reasons)("%s", (_name, patch, text, fix) => {
    const { reason } = only(patch);
    expect(reason?.text).toBe(text);
    expect(reason?.fix).toEqual(fix);
  });

  it("says that a series it feeds is turned off", () => {
    const [collect] = ruleRows(
      input({
        collect: [collectRule({ action: { kind: "enroll", sequenceId: "s1" } })],
        series: [series({ status: "paused" })],
      }),
    );
    expect(collect.reason?.text).toBe("People are added, but Welcome is turned off.");
  });
});

describe("a rule that is off", () => {
  it("needs no reason when the person turned it off", () => {
    const rows = ruleRows(
      input({
        accounts: [account({ connected: false })],
        reply: [replyRule({ enabled: false, pausedReason: "Paused by user/session." })],
        collect: [collectRule({ enabled: false, filter: { minFollowers: 1 } })],
        series: [series({ status: "paused" })],
        repeats: [repeat({ enabled: false })],
        feeds: [feed({ enabled: false, lastError: "404" })],
        followUps: [followUp({ enabled: false, lastError: "refused" })],
      }),
    );
    expect(rows.map((row) => row.reason)).toEqual(rows.map(() => undefined));
  });

  it("says why it turned itself off", () => {
    expect(
      only({
        reply: [
          replyRule({ enabled: false, pausedReason: "A configured stop condition matched." }),
        ],
      }).reason?.text,
    ).toBe("Turned off: someone wrote one of its stop words.");
    expect(
      only({ reply: [replyRule({ enabled: false, pausedReason: "Fact changed." })] }).reason,
    ).toEqual({
      text: "Turned off: its answer is no longer valid.",
      details: "Fact changed.",
      fix: { kind: "edit" },
    });
    expect(only({ repeats: [repeat({ enabled: false, reason: "Model gone." })] }).reason).toEqual({
      text: "It stopped.",
      details: "Model gone.",
      fix: { kind: "edit" },
    });
  });
});

it("claims nothing about records it could not read", () => {
  const rows = ruleRows(
    input({
      lists: [],
      listsRead: false,
      emailsRead: false,
      seriesRead: false,
      levels: {},
      collect: [collectRule({ action: { kind: "enroll", sequenceId: "s1" } })],
      series: [series()],
    }),
  );
  expect(rows.map((row) => row.reason)).toEqual([undefined, undefined]);
});

describe("which rows show", () => {
  const builtIn = collectRule({
    id: "system-commenters-capture",
    system: "commenters",
    source: { kind: "own_post_comments", accountId: "" },
    enabled: false,
  });

  it("does not count the built-in rule as something the person made until it is on", () => {
    expect(visibleRules(ruleRows(input({ collect: [builtIn] })), {})).toEqual([]);
    const [row] = visibleRules(ruleRows(input({ collect: [{ ...builtIn, enabled: true }] })), {});
    expect(row).toMatchObject({ name: "Collect everyone who comments", fixed: true });
    expect(
      visibleRules(ruleRows(input({ reply: [replyRule()], collect: [builtIn] })), {}),
    ).toHaveLength(2);
  });

  it("filters by account, project and kind, and keeps rules for every account", () => {
    const rows = ruleRows(
      input({
        accounts: [account(), account({ id: "a2", name: "Shop" })],
        reply: [replyRule(), replyRule({ id: "r2", accountId: "a2", projectId: "p2" })],
        collect: [{ ...builtIn, enabled: true }],
      }),
    );
    const ids = (filter: Parameters<typeof visibleRules>[1]) =>
      visibleRules(rows, filter).map((row) => row.id);
    expect(ids({ accountId: "a2" })).toEqual(["r2", "system-commenters-capture"]);
    expect(ids({ projectId: "p1" })).toEqual(["r1", "system-commenters-capture"]);
    expect(ids({ kind: "reply" })).toEqual(["r1", "r2"]);
  });

  it("leaves out a repeating post that was ended", () => {
    expect(ruleRows(input({ repeats: [repeat({ cancelled: true })] }))).toEqual([]);
  });
});
