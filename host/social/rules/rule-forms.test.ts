import { afterEach, describe, expect, it, vi } from "vitest";
import {
  permissionsFor,
  setAiLevel,
  waitingSteps,
  type SocialRequest,
} from "../../../src/features/social/model/aiPermissions";
import type {
  CaptureRule,
  SocialList,
  SocialPerson,
} from "../../../src/features/social/model/audience";
import type { AutonomyPolicy } from "../../../src/features/social/model/autonomy";
import type { Sequence, SequenceEnrollment } from "../../../src/features/social/model/outreach";
import {
  canSendToList,
  COLLECT_SOURCES,
  idleCollectReason,
  saveCollectRule,
  saveReplyRule,
  saveSeries,
  type ReplyRuleForm,
} from "../../../src/features/social/model/ruleForms";
import type {
  SocialAccount,
  SocialRule,
  SocialSnapshot,
} from "../../../src/features/social/model/social";
import type { ListPage } from "../../../src/features/social/model/socialActions";
import { fixture, owner, runCleanups } from "../social-test-support";

afterEach(runCleanups);

type Fixture = Awaited<ReturnType<typeof fixture>>;

const requestOf =
  (s: Fixture): SocialRequest =>
  (action, input) =>
    s.call(action, input);
const stored = async (s: Fixture, id: string) =>
  (await s.call<SocialSnapshot>("snapshot")).accounts.find((account) => account.id === id)!;
/** An account no project may use yet, the way it looks right after connecting. */
async function bareAccount(s: Fixture) {
  const account = await s.account("x", []);
  return await stored(s, account.id);
}

const reply = (account: SocialAccount, projectId: string): ReplyRuleForm => ({
  name: "Answer messages",
  account,
  projectId,
  trigger: "message",
  answer: "all",
  instructions: "",
  answers: [],
  mode: "automatic",
  dailyLimit: 100,
  stopWords: [],
});

describe("reply rule form", () => {
  it("prepares an automatic rule without granting access and checks both grants at activation", async () => {
    const s = await fixture();
    const account = await bareAccount(s);
    const { saved } = await saveReplyRule(requestOf(s), reply(account, s.a.id), {
      agent: { provider: "codex" },
      turnOn: false,
    });
    expect(saved.enabled).toBe(false);
    expect((await stored(s, account.id)).grants).toEqual(account.grants);
    const enable = () =>
      s.call<SocialRule>("automations.activate", {
        id: saved.id,
        expectedVersion: saved.version,
        confirm: "ENABLE_AUTOMATIC_REPLIES",
      });
    await expect(enable()).rejects.toThrow("RULE_ACCESS_CHANGED");
    const grant = (permissions: string[]) =>
      s.call("accounts.grants", { accountId: account.id, projectId: s.a.id, permissions });
    await grant(["read", "draft"]);
    await expect(enable()).rejects.toThrow("RULE_ACCESS_CHANGED");
    await grant(["read", "draft", "reply"]);
    expect((await enable()).enabled).toBe(true);
  });

  it("answers every message with AI for a project that had no access and no knowledge", async () => {
    const generate = vi.fn(async () => JSON.stringify({ text: "Hello! How can we help?" }));
    const s = await fixture(generate);
    const account = await bareAccount(s);
    await s.call("policy.save", {
      policies: { global: { agent: { provider: "codex" } }, platforms: {} },
    });
    await s.enable();
    const { saved, turnOnError } = await saveReplyRule(requestOf(s), reply(account, s.a.id), {
      turnOn: true,
    });
    expect(turnOnError).toBeUndefined();
    expect(saved.enabled).toBe(true);
    await s.thread(account, "event-1", "Are you open tomorrow?");
    await s.social.tick();
    await s.social.tick();
    await vi.waitFor(() => expect(s.send).toHaveBeenCalledOnce());
    expect(s.send.mock.calls[0][1].payload).toMatchObject({ text: "Hello! How can we help?" });
  });

  it("keeps the rule turned off and says why when no AI model is chosen", async () => {
    const s = await fixture();
    const result = await saveReplyRule(requestOf(s), reply(await bareAccount(s), s.a.id), {
      turnOn: true,
    });
    expect(result.saved.enabled).toBe(false);
    expect(String(result.turnOnError)).toContain("Choose an AI agent");
  });

  it("sends a fixed text to an exact message and keeps what the project already knows", async () => {
    const s = await fixture();
    const account = await bareAccount(s);
    await s.enable();
    await s.call("profiles.save", {
      projectId: s.a.id,
      productName: "Shop",
      brandVoice: "Calm",
      facts: [{ id: "old", topic: "address", text: "Main street 1.", source: "Owner" }],
    });
    const profile = (await s.call<SocialSnapshot>("snapshot")).profiles[0];
    const form: ReplyRuleForm = {
      ...reply(account, s.a.id),
      answer: "exact",
      answers: [
        { keyword: "Price", text: "It costs 10 euros." },
        { keyword: "Where", text: "Main street 1." },
      ],
    };
    const { turnOnError } = await saveReplyRule(requestOf(s), form, {
      profile,

      turnOn: true,
    });
    expect(turnOnError).toBeUndefined();
    const after = (await s.call<SocialSnapshot>("snapshot")).profiles[0];
    expect(after.facts.map((fact) => fact.text)).toEqual(["Main street 1.", "It costs 10 euros."]);
    expect(after.productName).toBe("Shop");
    await s.thread(account, "event-1", "price?");
    await s.social.tick();
    await vi.waitFor(() => expect(s.send).toHaveBeenCalledOnce());
    expect(s.send.mock.calls[0][1].payload).toMatchObject({ text: "It costs 10 euros." });
  });
});

describe("editing and deleting a reply rule", () => {
  async function running() {
    const generate = vi.fn(async () => JSON.stringify({ text: "Old answer" }));
    const s = await fixture(generate);
    const account = await bareAccount(s);
    await s.call("policy.save", {
      policies: { global: { agent: { provider: "codex" } }, platforms: {} },
    });
    await s.enable();
    const form = reply(account, s.a.id);
    const { saved } = await saveReplyRule(requestOf(s), form, { turnOn: true });
    const drafts = async () => (await s.social.snapshot(owner)).drafts;
    return { s, account, generate, form, rule: saved, drafts };
  }

  it("keeps the id, turns the rule off and refuses a session", async () => {
    const { s, account, form, rule } = await running();
    const edited = await saveReplyRule(
      requestOf(s),
      { ...form, account: await stored(s, account.id), instructions: "Be brief." },
      { ruleId: rule.id, turnOn: false },
    );
    expect(edited.saved).toMatchObject({ id: rule.id, enabled: false, instructions: "Be brief." });
    expect(edited.saved.activatedAt).toBeUndefined();
    expect((await s.call<SocialSnapshot>("snapshot")).rules).toHaveLength(1);
    const session = await s.session();
    for (const action of ["automations.update", "automations.delete"])
      await expect(s.call(action, { id: rule.id }, session.principal)).rejects.toThrow();
    expect((await s.call<SocialSnapshot>("snapshot")).rules).toHaveLength(1);
  });

  it("does not send an answer that was prepared before the edit", async () => {
    const { s, account, form, rule, generate, drafts } = await running();
    await s.thread(account, "event-1", "Hello?");
    s.clock.value += 1000;
    await saveReplyRule(
      requestOf(s),
      { ...form, account: await stored(s, account.id), instructions: "Say we moved." },
      { ruleId: rule.id, turnOn: true },
    );
    await s.social.tick();
    await s.social.tick();
    expect(generate).not.toHaveBeenCalled();
    expect(s.send).not.toHaveBeenCalled();
    expect((await drafts())[0].reviewReason).toMatch(/changed/);
  });

  it("leaves a prepared answer for a person when the rule is deleted", async () => {
    const { s, account, rule, drafts } = await running();
    await s.thread(account, "event-1", "Hello?");
    expect(await s.call("automations.delete", { id: rule.id })).toEqual({ deleted: true });
    expect(await s.call("automations.delete", { id: rule.id })).toEqual({ deleted: false });
    await s.social.tick();
    await s.social.tick();
    expect(s.send).not.toHaveBeenCalled();
    expect((await drafts())[0].reviewReason).toMatch(/changed/);
    await s.thread(account, "event-2", "Anyone?");
    expect((await s.call<SocialSnapshot>("snapshot")).rules).toHaveLength(0);
    expect(await drafts()).toHaveLength(1);
  });
});

describe("collect rule form", () => {
  const people = async (s: Fixture, listId: string) =>
    (await s.call<ListPage<SocialPerson>>("people.list", { listId })).items;

  it("fills a new list from comments and from messages, the two sources the Host collects", async () => {
    const s = await fixture();
    const account = await s.account();
    for (const source of COLLECT_SOURCES) {
      const rule = await saveCollectRule(requestOf(s), {
        name: source,
        account,
        projectId: s.a.id,
        source,
        keywords: ["price"],
        list: { name: `People from ${source}` },
        enabled: true,
      });
      s.clock.value++;
      await s.thread(
        account,
        `event-${source}`,
        "What is the PRICE?",
        source === "dm_senders" ? "message" : "comment",
      );
      expect(await people(s, rule.targetListId)).toHaveLength(1);
      expect(idleCollectReason(rule)).toBeUndefined();
    }
  });

  it("knows every saved rule the Host never fills", async () => {
    const s = await fixture();
    const account = await s.account();
    const kinds = [
      "own_post_likes",
      "own_post_shares",
      "mentions",
      "followers",
      "keyword",
      "hashtag",
      "account_commenters",
    ] as const;
    const list = await s.call<SocialList>("lists.save", { name: "All", kind: "static" });
    const save = (source: Record<string, unknown>, filter: Record<string, unknown> = {}) =>
      s.call<CaptureRule>("captureRules.save", {
        name: String(source.kind),
        enabled: true,
        source: { accountId: account.id, ...source },
        filter,
        targetListId: list.id,
      });
    const rules = [
      ...(await Promise.all(
        kinds.map((kind) =>
          save({ kind, query: "price", handle: "someone", postRef: "p1" })
            .catch(() => save({ kind, query: "price" }))
            .catch(() => save({ kind })),
        ),
      )),
      await save({ kind: "dm_senders" }, { minFollowers: 1 }),
      await save({ kind: "dm_senders" }, { language: "en" }),
    ];
    await s.thread(account, "event-1", "price");
    await s.thread(account, "event-2", "price", "comment");
    expect(await people(s, list.id)).toHaveLength(0);
    expect(rules.map(idleCollectReason)).toEqual([
      ...kinds.map(() => "source"),
      "followers",
      "language",
    ]);
  });
});

describe("message series form", () => {
  async function people(personal = false) {
    const s = await fixture();
    const account = await bareAccount(s);
    // One person wrote first, so the account knows them.
    await s.call("accounts.grants", {
      accountId: account.id,
      projectId: s.a.id,
      permissions: ["read"],
    });
    await s.thread(account, "event-1", "Hello");
    const person = (await s.call<ListPage<SocialPerson>>("people.list", {})).items[0];
    const list = await s.call<SocialList>("lists.save", { name: "Leads", kind: "static" });
    await s.call("lists.addMembers", { listId: list.id, personIds: [person.id] });
    await s.enable();
    const step = {
      id: "step-1",
      channel: "dm" as const,
      delayHours: 0,
      template: "Hi {name}",
      personalize: personal,
    };
    const pacing = { perHour: 10, perDay: 50, warmupDays: 0 };
    return { s, account: await stored(s, account.id), list, step, pacing };
  }

  it("is refused without a sending account on the step, and without a project on the list", async () => {
    const { s, account, list, step, pacing } = await people();
    const fields = { name: "Welcome", listId: list.id, pacing };
    await expect(s.call("sequences.save", { ...fields, steps: [step] })).rejects.toThrow(
      "Invalid account",
    );
    const saved = await s.call<Sequence>("sequences.save", {
      ...fields,
      steps: [{ ...step, accountId: account.id }],
    });
    await expect(s.call("sequences.start", { sequenceId: saved.id })).rejects.toThrow(
      "Assign the list to a project",
    );
    const lists = (await s.call<{ items: SocialList[] }>("lists.list")).items;
    expect(lists.filter(canSendToList).map((item) => item.name)).toEqual(["Leads"]);
  });

  it("starts, waits while the account only prepares, and sends once the level allows it", async () => {
    const { s, account, list, step, pacing } = await people();
    const steps = [{ ...step, accountId: account.id }];
    const { saved, turnOnError } = await saveSeries(
      requestOf(s),
      { name: "Welcome", list, projectId: s.a.id, steps, pacing },
      { accounts: [account], start: true },
    );
    expect(turnOnError).toBeUndefined();
    expect(saved.status).toBe("active");
    await s.social.tick();
    expect(s.send).not.toHaveBeenCalled();
    const policy = await s.call<AutonomyPolicy>("autonomy.get", { accountId: account.id });
    expect(waitingSteps(saved.steps, { [account.id]: policy })).toEqual([
      { accountId: account.id, action: "message" },
    ]);

    const result = await setAiLevel(requestOf(s), {
      accountId: account.id,
      account: await stored(s, account.id),
      action: "message",
      level: "autonomous",
      projectIds: [s.a.id],
    });
    expect(result.error).toBeUndefined();
    expect(waitingSteps(saved.steps, { [account.id]: result.policy })).toEqual([]);
    s.clock.value += 3_600_000;
    await s.social.connectAccount(
      account.id,
      {
        platformId: account.platformId,
        name: account.name,
        scopes: account.scopes,
        accessApproved: true,
      },
      { accessToken: "synthetic-private-token" },
    );
    await s.social.tick();
    await s.social.tick();
    await vi.waitFor(() => expect(s.send).toHaveBeenCalledOnce());
    expect(s.send.mock.calls[0][1].payload).toMatchObject({ text: "Hi Recipient" });
  });

  it("edits a running series and deletes it directly once unreferenced", async () => {
    const { s, account, list, step, pacing } = await people();
    const form = {
      name: "Welcome",
      list,
      projectId: s.a.id,
      steps: [{ ...step, accountId: account.id }],
      pacing,
    };
    const accounts = [account];
    const { saved } = await saveSeries(requestOf(s), form, { accounts, start: true });
    await expect(
      saveSeries(
        requestOf(s),
        { ...form, list: { ...list, projectIds: [s.a.id] }, steps: [] },
        { series: saved, accounts: [await stored(s, account.id)], start: true },
      ),
    ).rejects.toThrow("Add 1-10 steps");
    const current = async () => (await s.call<ListPage<Sequence>>("sequences.list")).items;
    const [resumed] = await current();
    expect(resumed.status).toBe("active");
    expect(resumed.version).toBeGreaterThan(saved.version!);
    const edited = await saveSeries(
      requestOf(s),
      { ...form, name: "Hello", list: { ...list, projectIds: [s.a.id] } },
      { series: resumed, accounts: [await stored(s, account.id)], start: true },
    );
    expect(edited.saved).toMatchObject({ id: saved.id, name: "Hello", status: "active" });

    const remove = () => s.call("sequences.delete", { sequenceId: saved.id });

    const collect = await saveCollectRule(requestOf(s), {
      name: "Senders",
      account,
      projectId: s.a.id,
      source: "dm_senders",
      keywords: [],
      list: { id: list.id },
      action: { kind: "enroll", sequenceId: saved.id },
      enabled: false,
    });
    await expect(remove()).rejects.toThrow('"Senders" adds people');
    await s.call("captureRules.delete", { id: collect.id });
    expect(await remove()).toEqual({ deleted: true });
    expect(await current()).toEqual([]);
    const session = await s.session();
    await expect(
      s.call("sequences.delete", { sequenceId: saved.id }, session.principal),
    ).rejects.toThrow();
    s.clock.value += 3_600_000;
    await s.social.tick();
    const { items } = await s.social.audience.listEnrollments({ sequenceId: saved.id });
    expect(items.map((item: SequenceEnrollment) => item.status)).toEqual(["stopped"]);
    expect((await s.call<ListPage<SocialPerson>>("people.list", {})).items).toHaveLength(1);
  });
});

describe("incoming senders", () => {
  /** A series that has written nothing yet, and a rule that adds every message sender to it. */
  async function collecting() {
    const s = await fixture();
    const account = await s.account();
    const list = await s.call<SocialList>("lists.save", {
      name: "Leads",
      kind: "static",
      projectIds: [s.a.id],
    });
    const { saved: series } = await saveSeries(
      requestOf(s),
      {
        name: "Welcome",
        list,
        projectId: s.a.id,
        steps: [
          {
            id: "step-1",
            channel: "dm",
            accountId: account.id,
            delayHours: 24,
            template: "Hi {name}",
            personalize: false,
          },
        ],
        pacing: { perHour: 10, perDay: 50, warmupDays: 0 },
      },
      { accounts: [account], start: true },
    );
    await saveCollectRule(requestOf(s), {
      name: "Senders",
      account,
      projectId: s.a.id,
      source: "dm_senders",
      keywords: [],
      list: { id: list.id },
      action: { kind: "enroll", sequenceId: series.id },
      enabled: true,
    });
    const everyone = async () => (await s.call<ListPage<SocialPerson>>("people.list", {})).items;
    const members = async () => (await s.social.audience.listMembers(list.id)).personIds;
    const states = async () =>
      (await s.social.audience.listEnrollments({ sequenceId: series.id })).items.map(
        (item: SequenceEnrollment) => item.status,
      );
    s.clock.value++;
    return { s, account, list, series, everyone, members, states };
  }

  it("creates one person per sender, collects them, and ends their series when they reply", async () => {
    const { s, account, everyone, members, states } = await collecting();
    await s.thread(account, "event-1", "Hello");
    const [person] = await everyone();
    expect(person.handles).toMatchObject([{ accountId: account.id, platformId: "recipient-1" }]);
    expect(person.handles[0].contactId).not.toBe("recipient-1");
    expect(await members()).toEqual([person.id]);
    expect(await states()).toEqual(["active"]);
    await s.thread(account, "event-2", "Are you there?");
    expect(await everyone()).toHaveLength(1);
    expect(await members()).toHaveLength(1);
    expect(await states()).toEqual(["replied"]);
  });

  it("suppresses a sender who opts out in their own words, and never collects them again", async () => {
    const { s, account, list, everyone, members, states } = await collecting();
    await s.thread(account, "event-1", "please remove me from this");
    const [person] = await everyone();
    const suppressed = await s.social.audience.findSuppressions({ personId: person.id });
    expect(suppressed.map((row) => row.channel)).toContain("all");
    expect(await states()).not.toContain("active");
    await s.call("lists.removeMembers", { listId: list.id, personIds: [person.id] });
    await s.thread(account, "event-2", "Hello again");
    expect(await members()).toEqual([]);
    expect(await states()).not.toContain("active");
  });

  it("does not collect or enroll a person who was suppressed before the rule saw them", async () => {
    const { s, account, everyone, members, states } = await collecting();
    await s.call("suppressions.add", {
      handle: { platform: "x", platformId: "recipient-1" },
      channel: "all",
    });
    await s.thread(account, "event-1", "Hello");
    expect(await everyone()).toHaveLength(1);
    expect(await members()).toEqual([]);
    expect(await states()).toEqual([]);
  });
});

describe("What AI may do", () => {
  it("lets the project really act after a higher level, which the level alone does not", async () => {
    const s = await fixture();
    const account = await s.account();
    await s.enable();
    await s.call("accounts.grants", {
      accountId: account.id,
      projectId: s.a.id,
      permissions: ["read", "draft"],
    });
    const thread = await s.thread(account);
    const session = await s.session();
    const send = async (requestId: string) => {
      const draft = await s.call<{ id: string }>(
        "replies.draft",
        { threadId: thread.id, text: requestId },
        session.principal,
      );
      return await s.call("replies.send", { id: draft.id }, session.principal, requestId);
    };
    await s.call("autonomy.set", {
      accountId: account.id,
      policy: { levels: { reply: "autonomous" } },
      confirm: "ENABLE_AUTONOMY",
    });
    await expect(send("first")).rejects.toThrow("permission");

    const result = await setAiLevel(requestOf(s), {
      accountId: account.id,
      account: await stored(s, account.id),
      action: "reply",
      level: "autonomous",
      projectIds: [s.a.id],
    });
    expect(result).toMatchObject({ granted: true, policy: { levels: { reply: "autonomous" } } });
    expect((await stored(s, account.id)).grants[s.a.id]).toEqual(["read", "draft", "reply"]);
    await expect(send("second")).resolves.toBeTruthy();
  });

  it("leaves access and level unchanged after the current Host refuses a combined write", async () => {
    const s = await fixture();
    const account = await bareAccount(s);
    const before = await s.call("autonomy.get", { accountId: account.id });
    const calls: string[] = [];
    const refusing: SocialRequest = async (action, input) => {
      calls.push(action);
      if (action === "accounts.changeAccess") throw new Error("Refused.");
      return s.call(action, input);
    };
    const result = await setAiLevel(refusing, {
      accountId: account.id,
      account,
      action: "publish",
      level: "autonomous",
      projectIds: [s.a.id],
    });
    expect(calls).toEqual(["accounts.changeAccess"]);
    expect(result.granted).toBe(false);
    expect(result.policy).toBeUndefined();
    expect(String(result.error)).toContain("Refused.");
    expect((await stored(s, account.id)).grants).toEqual(account.grants);
    expect(await s.call("autonomy.get", { accountId: account.id })).toEqual(before);
  });

  it("reports access saved before a failed level change on older Hosts", async () => {
    const s = await fixture();
    const account = await bareAccount(s);
    expect(permissionsFor("publish", "autonomous")).toContain("publish");
    const failing: SocialRequest = async (action, input) => {
      if (action === "accounts.changeAccess") throw new Error("Unsupported social operation.");
      if (action === "autonomy.set") throw new Error("offline");
      return await s.call(action, input);
    };
    const change = {
      accountId: account.id,
      account,
      action: "publish" as const,
      level: "autonomous" as const,
      projectIds: [s.a.id],
    };
    const result = await setAiLevel(failing, change);
    expect(result.granted).toBe(true);
    expect(result.policy).toBeUndefined();
    expect(String(result.error)).toContain("offline");
    expect((await stored(s, account.id)).grants[s.a.id]).toContain("publish");
  });
});

it("still activates rules saved before they could be edited", async () => {
  const s = await fixture();
  const rule = await s.call<SocialRule>("automations.create", {
    name: "Bot",
    accountId: (await s.account()).id,
    projectId: s.a.id,
    mode: "approval",
    trigger: "message",
    replyTo: "all",
    agent: { provider: "codex" },
    dailyLimit: 5,
  });
  expect(rule.updatedAt).toBeUndefined();
  expect(await s.call("automations.activate", { id: rule.id })).toMatchObject({ enabled: true });
});
