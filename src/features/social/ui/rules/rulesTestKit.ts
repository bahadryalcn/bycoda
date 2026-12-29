/** Records of every kind of rule for the Rules tests, all of them working unless a test changes one. */
import type { CaptureRule, SocialList } from "../../model/audience";
import { DEFAULT_AUTONOMY, type AutonomyLevel, type AutonomyPolicy } from "../../model/autonomy";
import type { EmailAccount, Sequence } from "../../model/outreach";
import type { BoostRule, SocialFeed } from "../../model/publishingKit";
import type { SocialAccount, SocialPermission, SocialRule } from "../../model/social";
import type { SocialProgram } from "../../model/socialProgram";
import type { RulesInput } from "./ruleRows";

const EVERYTHING: SocialPermission[] = ["read", "draft", "publish", "reply", "message", "comment"];

export const account = (patch: Partial<SocialAccount> = {}) =>
  ({
    id: "a1",
    name: "Studio",
    platform: "x",
    platformId: "1",
    accountType: "member",
    connection: "oauth",
    xApiProduct: "payg",
    scopes: ["tweet.read", "tweet.write", "users.read"],
    accessApproved: true,
    connected: true,
    paused: false,
    executorId: "e1",
    grants: { p1: EVERYTHING },
    createdAt: 1,
    ...patch,
  }) as SocialAccount;

export const replyRule = (patch: Partial<SocialRule> = {}): SocialRule => ({
  id: "r1",
  name: "Answer messages on Studio",
  accountId: "a1",
  projectId: "p1",
  mode: "automatic",
  trigger: "message",
  topics: [],
  dailyLimit: 100,
  enabled: true,
  stopWords: [],
  answers: [],
  replyTo: "all",
  version: 1,
  ...patch,
});

export const list = (patch: Partial<SocialList> = {}): SocialList => ({
  id: "l1",
  name: "Fans",
  kind: "static",
  projectIds: ["p1"],
  createdAt: 1,
  ...patch,
});

export const collectRule = (patch: Partial<CaptureRule> = {}): CaptureRule => ({
  id: "c1",
  name: "Collect: Fans",
  enabled: true,
  source: { kind: "own_post_comments", accountId: "a1" },
  filter: {},
  targetListId: "l1",
  createdAt: 1,
  version: 1,
  ...patch,
});

export const series = (patch: Partial<Sequence> = {}): Sequence => ({
  id: "s1",
  name: "Welcome",
  listId: "l1",
  steps: [
    {
      id: "st1",
      channel: "dm",
      accountId: "a1",
      delayHours: 0,
      template: "Hi {name}",
      personalize: false,
    },
  ],
  status: "active",
  stopOnReply: true,
  pacing: { perHour: 10, perDay: 50, warmupDays: 3 },
  createdAt: 1,
  version: 1,
  ...patch,
});

export const repeat = (patch: Partial<SocialProgram> = {}) =>
  ({
    id: "g1",
    name: "Morning tip",
    projectId: "p1",
    accountIds: ["a1"],
    revision: 4,
    enabled: true,
    approval: { mode: "automatic", steps: [] },
    schedule: { mode: "times", days: [1, 2, 3, 4, 5, 6, 7], times: ["09:00"] },
    nextAt: 5_000,
    ...patch,
  }) as SocialProgram;

export const feed = (patch: Partial<SocialFeed> = {}): SocialFeed => ({
  id: "f1",
  name: "Blog",
  url: "https://example.com/feed.xml",
  projectId: "p1",
  accountIds: ["a1"],
  mode: "template",
  template: "{title}",
  enabled: true,
  createdDrafts: 2,
  lastCheckedAt: 3_000,
  createdAt: 1,
  updatedAt: 1,
  ...patch,
});

export const followUp = (patch: Partial<BoostRule> = {}): BoostRule => ({
  id: "b1",
  name: "Thank fans",
  projectId: "p1",
  accountId: "a1",
  metric: "likes",
  threshold: 100,
  action: { kind: "comment", text: "Thanks!" },
  windowDays: 7,
  enabled: true,
  fired: 1,
  lastFiredAt: 4_000,
  createdAt: 1,
  updatedAt: 9,
  ...patch,
});

export const email = (patch: Partial<EmailAccount> = {}): EmailAccount => ({
  id: "m1",
  kind: "smtp",
  from: "hi@example.com",
  name: "Newsletter",
  unsubscribeUrl: "https://example.com/stop",
  createdAt: 1,
  ...patch,
});

/** A policy with every action at one level. */
export const policy = (
  accountId: string,
  level: AutonomyLevel,
  patch: Partial<AutonomyPolicy> = {},
): AutonomyPolicy => ({
  ...DEFAULT_AUTONOMY,
  accountId,
  levels: Object.fromEntries(
    Object.keys(DEFAULT_AUTONOMY.levels).map((action) => [action, level]),
  ) as AutonomyPolicy["levels"],
  updatedAt: 1,
  updatedBy: "owner",
  ...patch,
});

export const input = (patch: Partial<RulesInput> = {}): RulesInput => ({
  accounts: [account()],
  capabilities: {
    a1: [
      { operation: "message.start", status: "available" },
      { operation: "comment", status: "available" },
      { operation: "publish", status: "available" },
    ],
  },
  policies: { global: { agent: { provider: "claude", model: "m" } }, platforms: {} },
  jobs: [],
  emails: [],
  emailsRead: true,
  lists: [list()],
  listsRead: true,
  levels: { a1: policy("a1", "autonomous") },
  stats: {},
  reply: [],
  collect: [],
  series: [],
  seriesRead: true,
  repeats: [],
  nextPosts: {},
  feeds: [],
  followUps: [],
  now: 10_000,
  ...patch,
});
