import { afterEach, it, expect, vi } from "vitest";
import { fixture, runCleanups, owner } from "../social-test-support";
import { generateQueuedDraftOnce } from "./social-ingest";
import type { SocialRule } from "../../../src/features/social/model/social";
afterEach(runCleanups);
async function setup() {
  const generate = vi.fn(async () => JSON.stringify({ text: "old answer" }));
  const s = await fixture(generate);
  const account = await s.account();
  await s.enable();
  const fields = {
    accountId: account.id,
    projectId: s.a.id,
    name: "test",
    dailyLimit: 10,
    agent: { provider: "codex" },
    replyTo: "all",
    mode: "automatic",
    trigger: "message",
    instructions: "old",
  };
  const { id } = await s.call<SocialRule>("automations.create", fields);
  const activate = () =>
    s.call<SocialRule>("automations.activate", { id, confirm: "ENABLE_AUTOMATIC_REPLIES" });
  const rule = await activate();
  return { s, account, id, fields, activate, generate, rule };
}
it("cannot reactivate a deleted rule after an awaited policy read", async () => {
  const { s, id, account, activate } = await setup();
  const before = s.social.policy.bind(s.social);
  vi.spyOn(s.social, "policy").mockImplementationOnce(async (...args) => {
    expect(await s.call("automations.delete", { id })).toEqual({ deleted: true });
    return before(...args);
  });
  await expect(activate()).rejects.toThrow();
  expect((await s.social.snapshot(owner)).rules).toHaveLength(0);
  await s.thread(account);
  await s.social.tick();
  await s.social.tick();
  expect(s.send).not.toHaveBeenCalled();
});
it.each(["prepared", "queued", "deleted", "paused"])(
  "rejects a stale %s answer even with a frozen clock",
  async (stage) => {
    const { s, account, id, fields, activate, generate } = await setup();
    await s.thread(account);
    if (stage !== "prepared") await generateQueuedDraftOnce(s.social);
    expect(s.send).not.toHaveBeenCalled();
    if (stage === "deleted") await s.call("automations.delete", { id });
    else if (stage === "paused") await s.call("automations.pause", { id });
    else {
      await s.call("automations.update", { ...fields, id, instructions: "new" });
      await activate();
    }
    const snapshot = await s.social.snapshot(owner);
    expect(snapshot.drafts[0].generation?.status).toBe("review");
    if (stage !== "prepared") expect(snapshot.jobs[0].status).toBe("cancelled");
    await s.social.tick();
    await s.social.tick();
    if (stage === "prepared") expect(generate).not.toHaveBeenCalled();
    expect(s.send).not.toHaveBeenCalled();
  },
);
it("rolls back access on a stale or refused activation", async () => {
  const { s, account, id, rule } = await setup();
  const paused = await s.call<SocialRule>("automations.pause", { id });
  const target = { accountId: account.id, projectId: s.a.id };
  await s.call("accounts.grants", { ...target, permissions: ["read"] });
  const input = {
    id,
    access: [{ ...target, add: ["draft", "reply"] }],
    expectedVersion: paused.version,
  };
  await expect(s.call("automations.activate", input)).rejects.toThrow("authorization");
  await expect(
    s.call("automations.activate", { ...input, expectedVersion: rule.version }),
  ).rejects.toThrow("changed");
  expect((await s.social.account(account.id)).grants[s.a.id]).toEqual(["read"]);
  await s.call("automations.activate", { ...input, confirm: "ENABLE_AUTOMATIC_REPLIES" });
  expect((await s.social.account(account.id)).grants[s.a.id]).toContain("reply");
});
it("rejects unrelated grants, policies and an incomplete delta before any change", async () => {
  const { s, account, id } = await setup();
  const other = await s.account();
  const paused = await s.call<SocialRule>("automations.pause", { id });
  const target = { accountId: account.id, projectId: s.a.id };
  await s.call("accounts.grants", { ...target, permissions: ["read"] });
  const input = { id, expectedVersion: paused.version, confirm: "ENABLE_AUTOMATIC_REPLIES" };
  const grant = { ...target, add: ["draft", "reply"] };
  expect(await s.call("rules.access", { action: "automations.activate", input })).toEqual([grant]);
  for (const access of [
    [],
    [grant, grant],
    [{ ...grant, policy: { levels: { publish: "autonomous" } } }],
    [{ ...grant, remove: [] }],
    [{ accountId: other.id, projectId: s.b.id, add: ["publish"] }],
  ]) {
    await expect(s.call("automations.activate", { ...input, access })).rejects.toThrow(
      "RULE_ACCESS_CHANGED",
    );
  }
  expect((await s.social.account(account.id)).grants[s.a.id]).toEqual(["read"]);
  expect((await s.social.account(other.id)).grants[s.b.id] ?? []).not.toContain("publish");
});
it("rejects a missing or changed reviewed answer until explicitly replaced", async () => {
  const { s, id, account } = await setup();
  const fact = { id: "answer", topic: "offer", source: "owner", text: "Expired offer" };
  const profile = { projectId: s.a.id, productName: "Store", brandVoice: "Calm" };
  const fields = {
    id,
    name: "Renamed",
    accountId: account.id,
    projectId: s.a.id,
    mode: "automatic",
    trigger: "message",
    dailyLimit: 10,
    topics: ["offer"],
    answers: [{ keyword: "hello", factId: fact.id, expectedText: fact.text }],
  };
  for (const facts of [[], [{ ...fact, text: "Replacement" }]]) {
    await s.call("profiles.save", { ...profile, facts });
    await expect(s.call("automations.update", fields)).rejects.toThrow();
    expect((await s.social.snapshot(owner)).profiles[0].facts.map((f) => f.text)).toEqual(
      facts.map((f) => f.text),
    );
  }
  await s.call("automations.update", {
    ...fields,
    profileFacts: [{ ...fact, id: "new", text: "New offer" }],
    answers: [{ keyword: "hello", factId: "new" }],
  });
});
it("merges only new facts and rolls them back on refusal", async () => {
  const { s, id, fields, rule } = await setup();
  const fact = { id: "new", topic: "price", text: "20", source: "owner" };
  await s.call("profiles.save", {
    projectId: s.a.id,
    productName: "Current",
    brandVoice: "Current voice",
    facts: [{ ...fact, id: "existing" }],
  });
  const update = { ...fields, id, profileFacts: [fact], expectedVersion: rule.version };
  await expect(s.call("automations.update", { ...update, expectedVersion: 0 })).rejects.toThrow(
    "changed",
  );
  await expect(s.call("automations.update", { ...update, dailyLimit: 0 })).rejects.toThrow();
  expect((await s.social.snapshot(owner)).profiles[0].facts).toHaveLength(1);
  await s.call("automations.update", update);
  expect((await s.social.snapshot(owner)).profiles[0]).toMatchObject({
    productName: "Current",
    brandVoice: "Current voice",
    facts: [{ id: "existing" }, fact],
  });
});
it("counts waiting answers past page one and excludes dismissed, superseded, automatic and queued answers", async () => {
  const { s, account, id } = await setup();
  await s.thread(account);
  const [auto] = (await s.social.snapshot(owner)).drafts;
  const draft = {
    ...auto,
    id: "waiting",
    ruleId: undefined,
    sourceRuleId: id,
    generation: undefined,
    text: "ready",
    reviewReason: undefined,
  };
  await s.social.put("draft", draft.id, draft);
  for (let i = 0; i < 102; i++)
    await s.social.put("draft", "extra" + i, { ...auto, id: "extra" + i, generation: undefined });
  const waiting = (dismissed: string[] = []) => s.call("automations.waiting", { dismissed });
  expect(await waiting()).toEqual({ [id]: 1 });
  expect(await waiting([draft.id])).toEqual({});
  await s.thread(account, "later");
  expect(await waiting()).toEqual({});
  const thread = (await s.social.snapshot(owner)).threads[0];
  const next = { ...draft, id: "next", inboundEventId: thread.events.at(-1)!.id };
  await s.social.put("draft", next.id, next);
  expect(await waiting()).toEqual({ [id]: 1 });
  await s.approveDraft(next.id);
  await s.call("replies.send", { id: next.id });
  await s.social.put("draft", next.id, next);
  expect(await waiting()).toEqual({});
});
it("checks the reviewed version on every mutation", async () => {
  const { s, rule, fields, id } = await setup();
  const expectedVersion = rule.version;
  const paused = await s.call<SocialRule>("automations.pause", { id, expectedVersion });
  expect(paused.version).toBeGreaterThan(expectedVersion!);
  for (const action of ["pause", "activate", "delete", "update"]) {
    await expect(
      s.call("automations." + action, {
        ...(action === "update" ? fields : {}),
        ...(action === "activate" ? { confirm: "ENABLE_AUTOMATIC_REPLIES" } : {}),
        id,
        expectedVersion,
      }),
    ).rejects.toThrow(/changed/);
  }
  expect((await s.social.snapshot(owner)).rules[0]).toMatchObject(paused);
});

it.each([true, false])(
  "retains approval draft attribution without automatic authority (queued %s)",
  async (queued) => {
    const { s, account, id, fields } = await setup();
    await s.call("automations.update", { ...fields, id, mode: "approval" });
    const rule = await s.call<SocialRule>("automations.activate", { id });
    await s.thread(account);
    await generateQueuedDraftOnce(s.social);
    const draft = (await s.social.snapshot(owner)).drafts[0];
    expect(draft).toMatchObject({
      sourceRuleId: id,
      ruleVersion: rule.version,
      text: "old answer",
    });
    expect(draft.ruleId).toBeUndefined();
    expect(await s.call("automations.waiting", {})).toEqual({ [id]: 1 });
    await s.approveDraft(draft.id);
    if (queued) await s.call("replies.send", { id: draft.id });
    await s.call("automations.pause", { id });
    if (queued) expect((await s.social.snapshot(owner)).jobs[0].status).toBe("cancelled");
    await expect(s.call("replies.send", { id: draft.id })).rejects.toThrow(/changed/);
  },
);
it.each([true, false])(
  "accepts unversioned drafts only for untouched legacy rules (%s)",
  async (untouched) => {
    const { s, account, rule, generate } = await setup();
    await s.thread(account);
    const draft = (await s.social.snapshot(owner)).drafts[0];
    await s.social.put("rule", rule.id, {
      ...rule,
      version: 0,
      ...(untouched ? {} : { updatedAt: s.clock.value }),
    });
    await s.social.put("draft", draft.id, { ...draft, ruleVersion: undefined });
    await generateQueuedDraftOnce(s.social);
    expect(generate).toHaveBeenCalledTimes(untouched ? 1 : 0);
  },
);
