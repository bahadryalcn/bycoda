import { expect, it } from "vitest";
import type { SocialAccount } from "../../model/social";
import {
  emptyFollowUpForm,
  followUpAccountIssue,
  followUpActionIssue,
  followUpInput,
  type FollowUpForm,
} from "./followUpRuleModel";

const account = (patch: Partial<SocialAccount>) =>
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
    grants: { p1: ["publish", "comment"] },
    createdAt: 1,
    ...patch,
  }) as SocialAccount;

const form = (patch: Partial<FollowUpForm> = {}): FollowUpForm => ({
  ...emptyFollowUpForm([account({})], "p1"),
  threshold: "10",
  text: "Thanks",
  ...patch,
});

const blocker = (value: FollowUpForm, accounts = [account({})]) => {
  const built = followUpInput("Rule", value, accounts);
  return "blocker" in built ? built.blocker : undefined;
};

it("refuses the accounts the Host refuses, with its reason", () => {
  const noMetrics = "This account has no official post metrics, so a rule cannot run.";
  expect(followUpAccountIssue(account({}))).toBeUndefined();
  expect(followUpAccountIssue(account({ connection: "browser" }))).toBe(noMetrics);
  expect(followUpAccountIssue(account({ platform: "reddit" }))).toBe(noMetrics);
  expect(followUpActionIssue(account({ platform: "facebook" }), "repost")).toBe(
    "This platform or connection cannot repost its own posts.",
  );
  // Saving gives the project what the rule needs, so missing access does not stop the person.
  expect(blocker(form(), [account({ grants: { p1: ["publish"] } })])).toBeUndefined();
});

it("starts with an account that can run a rule", () => {
  const accounts = [account({ id: "b", connection: "browser" }), account({ id: "ok" })];
  expect(emptyFollowUpForm(accounts, "p1").accountId).toBe("ok");
});

it("accepts whole numbers inside the Host's limits only", () => {
  expect(blocker(form())).toBeUndefined();
  for (const threshold of ["", "0", "1.5", "1000000001", "many"])
    expect(blocker(form({ threshold })), threshold).toBeDefined();
  for (const windowDays of ["0", "31", ""])
    expect(blocker(form({ windowDays })), windowDays).toBeDefined();
  expect(blocker(form({ text: "  " }))).toBe("Write the comment to send.");
  expect(blocker(form({ metric: "impressions" }))).toBe(
    "This platform does not report this number.",
  );
});

it("sends no comment text with a repost", () => {
  expect(followUpInput(" Rule ", form({ action: "repost" }), [account({})], "b1")).toEqual({
    input: {
      id: "b1",
      name: "Rule",
      projectId: "p1",
      accountId: "a1",
      metric: "likes",
      threshold: 10,
      action: { kind: "repost" },
      windowDays: 7,
    },
  });
});
