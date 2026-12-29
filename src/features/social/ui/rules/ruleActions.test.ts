import { describe, expect, it, vi } from "vitest";
import type { SocialRequest } from "../../model/aiPermissions";
import type { SocialPermission } from "../../model/social";
import type { RuleAccess } from "../../model/socialActions";
import { deleteRule, letSeriesSend, ruleAccess, turnRuleOff, turnRuleOn } from "./ruleActions";
import { ruleRows, type RulesInput } from "./ruleRows";
import {
  account,
  collectRule,
  feed,
  followUp,
  input,
  repeat,
  replyRule,
  series,
} from "./rulesTestKit";

const reader = account({ grants: { p1: ["read"] } });
/** Records each Host write; `accounts.grants` answers with nothing, as the callers ignore it. */
function recorder(fail?: string, need?: RuleAccess[]) {
  const calls: [string, unknown][] = [];
  /** The activations the Host was asked about. */
  const asked: unknown[] = [];
  const request = vi.fn(async (action: string, value?: Record<string, unknown>) => {
    if (action === "accounts.list") return [reader];
    if (action === "accounts.changeAccess") throw new Error("Unsupported social operation.");
    if (action === "programs.status")
      return {
        program: { revision: 4 },
        occurrences: [{ id: "first", revision: 2, programRevision: 4 }],
      };
    if (action === "rules.access") {
      if (!need) throw new Error("Unsupported social operation.");
      asked.push(value);
      return need;
    }
    calls.push([action, value]);
    if (action === fail) throw new Error("Refused.");
    return { sequence: {}, id: "x" };
  }) as unknown as SocialRequest;
  return { calls, asked, request };
}
const row = (patch: Partial<RulesInput>) => ruleRows(input(patch))[0];

describe("the switch", () => {
  const cases: [string, Partial<RulesInput>, SocialPermission[], unknown, unknown][] = [
    [
      "a reply rule",
      { reply: [replyRule()] },
      ["read", "draft", "reply"],
      [
        "automations.activate",
        { id: "r1", confirm: "ENABLE_AUTOMATIC_REPLIES", expectedVersion: 1 },
      ],
      ["automations.pause", { id: "r1", expectedVersion: 1 }],
    ],
    [
      "a message series",
      { series: [series()] },
      ["read", "draft", "message"],
      ["sequences.start", { sequenceId: "s1", expectedVersion: 1 }],
      ["sequences.pause", { sequenceId: "s1", expectedVersion: 1 }],
    ],
    [
      "a repeating post",
      { repeats: [repeat()] },
      ["read", "draft", "publish"],
      [
        "programs.activate",
        {
          id: "g1",
          expectedRevision: 4,
          expectedOccurrenceId: "first",
          expectedOccurrenceRevision: 2,
          confirm: true,
        },
      ],
      ["programs.pause", { id: "g1" }],
    ],
    [
      "a follow-up",
      { followUps: [followUp()] },
      ["read", "publish", "comment"],
      [
        "boosts.setEnabled",
        {
          id: "b1",
          enabled: true,
          confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS",
          expectedUpdatedAt: 9,
        },
      ],
      ["boosts.setEnabled", { id: "b1", enabled: false }],
    ],
    [
      "a feed",
      { feeds: [feed()] },
      ["read", "draft"],
      ["feeds.setEnabled", { id: "f1", enabled: true, expectedUpdatedAt: feed().updatedAt }],
      ["feeds.setEnabled", { id: "f1", enabled: false, expectedUpdatedAt: feed().updatedAt }],
    ],
  ];
  it.each(cases)(
    "turns %s on with its access in one call",
    async (_name, patch, needed, on, off) => {
      const [action, fields] = on as [string, object];
      const add = needed.filter((permission) => permission !== "read");
      const access = [{ accountId: "a1", projectId: "p1", add }];
      const { calls, request } = recorder();
      // What this screen knows itself stands on a Host that cannot say.
      const review = await ruleAccess(request, row(patch), [reader]);
      expect(review.access).toEqual(access);
      const complete = await ruleAccess(request, row(patch), [account()]);
      expect(complete.access).toEqual([]);
      await turnRuleOn(request, row(patch), review);
      expect(calls).toEqual([[action, { ...fields, access }]]);
      calls.length = 0;
      await turnRuleOn(request, row(patch), complete);
      expect(calls).toEqual([on]);
      calls.length = 0;
      // Turning off asks for nothing and grants nothing.
      await turnRuleOff(request, row(patch));
      expect(calls).toEqual([off]);
      // The Host's answer counts, and it is asked about exactly the call that follows.
      const host = recorder(undefined, [{ accountId: "a2", projectId: "p2", add: ["draft"] }]);
      expect((await ruleAccess(host.request, row(patch), [reader])).access).toEqual([
        { accountId: "a2", projectId: "p2", add: ["draft"] },
      ]);
      expect(host.asked).toEqual([{ action, input: fields }]);
    },
  );

  it("switches a collect rule", async () => {
    const { calls, request } = recorder();
    await turnRuleOff(request, row({ collect: [collectRule()] }));
    expect(calls).toEqual([
      ["captureRules.setEnabled", { id: "c1", enabled: false, expectedVersion: 1 }],
    ]);
  });

  it("stops a feed on an older Host too, with every other field kept", async () => {
    const calls: [string, unknown][] = [];
    const request = (async (action: string, value?: unknown) => {
      if (action === "feeds.setEnabled") throw new Error("Unsupported social operation.");
      calls.push([action, value]);
    }) as unknown as SocialRequest;
    await turnRuleOff(request, row({ feeds: [feed({ instructions: "Short" })] }));
    expect(calls).toEqual([
      [
        "feeds.save",
        {
          id: "f1",
          name: "Blog",
          url: "https://example.com/feed.xml",
          projectId: "p1",
          accountIds: ["a1"],
          mode: "template",
          template: "{title}",
          instructions: "Short",
          enabled: false,
        },
      ],
    ]);
  });
});

describe("delete", () => {
  it("is one write for a running series, also when the Host refuses", async () => {
    const refused = recorder("sequences.delete");
    await expect(deleteRule(refused.request, row({ series: [series()] }))).rejects.toThrow(
      "Refused.",
    );
    expect(refused.calls).toEqual([["sequences.delete", { sequenceId: "s1", expectedVersion: 1 }]]);
  });
});

describe("Let it send", () => {
  it("raises the named levels and touches no access", async () => {
    const { calls, request } = recorder();
    await letSeriesSend(request, [
      { accountId: "a1", action: "message" },
      { accountId: "a1", action: "comment" },
    ]);
    expect(calls).toMatchObject([
      ["autonomy.set", { accountId: "a1", policy: { levels: { message: "autonomous" } } }],
      ["autonomy.set", { accountId: "a1", policy: { levels: { comment: "autonomous" } } }],
    ]);
  });

  it("reports the Host's refusal instead of claiming success", async () => {
    const { request } = recorder("autonomy.set");
    await expect(letSeriesSend(request, [{ accountId: "a1", action: "message" }])).rejects.toThrow(
      "Refused.",
    );
  });
});
