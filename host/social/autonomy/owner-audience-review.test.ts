import { afterEach, expect, it, vi } from "vitest";
import { fixture, runCleanups } from "../social-test-support";
import { personFor, setAutonomy } from "../outreach/outreach-test-support";
import type { OwnerChatApproval } from "./owner-chat-operations";
import type { AutonomyLevel } from "../../../src/features/social/model/autonomy";
import type { SocialList, CaptureRule } from "../../../src/features/social/model/audience";
import type { Sequence } from "../../../src/features/social/model/outreach";
import type { SocialDraft, SocialJob } from "../../../src/features/social/model/social";
import { socialApproval } from "../../../src/features/notifications/model/socialApprovalDetails";
import { managementFields } from "../../../src/features/notifications/model/managementApprovalDetails";
afterEach(runCleanups);

async function setup(level: AutonomyLevel = "approve") {
  const s = await fixture(),
    { principal } = await s.session(),
    account = await s.account();
  const store = s.social.audience;
  await s.enable();
  await setAutonomy(store, account.id, { audience: level, outreach: level, message: level });
  const ask = vi.fn<OwnerChatApproval>(async () => true);
  s.social.ownerChatApproval = ask;
  const collection = vi.fn(async () => ({
    people: [{ platformId: "fan2", name: "Fan", kind: "comment" as const, at: s.clock.value }],
  }));
  s.adapters.x.collectAudience = collection;
  const listInput = { name: "Newsletter", kind: "static", projectIds: [s.a.id] };
  const list = await s.call<SocialList>("lists.save", listInput);
  const person = personFor("p1", account.id, "fan", "contact", { projectIds: [s.a.id] });
  await store.putPerson(person);
  const source = { accountId: account.id, kind: "own_post_comments" };
  const capture = { name: "Commenters", source, targetListId: list.id, filter: {}, enabled: false };
  const rule = await s.call<CaptureRule>("captureRules.save", capture);
  const fields = {
    name: "Welcome",
    listId: list.id,
    steps: ["First", "Second"].map((template, index) => ({
      id: "step" + index,
      accountId: account.id,
      channel: "dm",
      template,
      delayHours: index * 24,
      personalize: false,
    })),
    pacing: { perHour: 3, perDay: 9, warmupDays: 2 },
  };
  const saved = await s.call<Sequence>("sequences.save", fields);
  const paused = await s.call<Sequence>("sequences.save", { ...fields, status: "paused" });
  const input: Record<string, Record<string, unknown>> = {
    "lists.save": { ...listInput, name: "Created" },
    "lists.addMembers": { listId: list.id, personIds: [person.id] },
    "audience.collect": { source, targetListId: list.id },
    "captureRules.save": capture,
    "captureRules.update": { ...capture, id: rule.id, name: "Updated" },
    "captureRules.setEnabled": { id: rule.id, enabled: true },
    "captureRules.delete": { id: rule.id },
    "sequences.save": fields,
    "sequences.start": { sequenceId: saved.id },
    "sequences.resume": { sequenceId: paused.id },
  };
  let index = 0;
  const run = async (action: string, data: Record<string, unknown> = input[action]) =>
    s.call<{ completed: boolean; results: { result: unknown; error?: string }[] }>(
      "owner.run",
      { operations: [{ action, input: data }] },
      principal,
      "owner-test-" + index++,
    );
  return {
    s,
    principal,
    account,
    ask,
    store,
    list,
    person,
    rule,
    fields,
    saved,
    paused,
    input,
    run,
    collection,
  };
}

it.each(["suggest", "approve", "autonomous"] as const)(
  "checks every audience and sequence write at %s",
  async (level) => {
    const { s, principal, ask, input, run, store, list, saved, paused, collection } =
      await setup(level);
    for (const [name, data] of Object.entries(input)) {
      const action = name === "captureRules.update" ? "captureRules.save" : name;
      const direct = () => s.call(action, data, principal);
      if (level === "autonomous") await direct();
      else {
        await expect(direct(), name).rejects.toThrow();
        if (level === "suggest")
          await expect(run(action, data), name).rejects.toThrow("Only prepares");
        else {
          const result = await run(action, data);
          expect(result.completed, JSON.stringify(result)).toBe(true);
        }
      }
    }
    expect(ask).toHaveBeenCalledTimes(level === "approve" ? 10 : 0);
    expect(collection).toHaveBeenCalledTimes(level === "suggest" ? 0 : 1);
    expect((await store.listMembers(list.id)).personIds).toHaveLength(level === "suggest" ? 0 : 2);
    expect((await store.listEnrollments({ sequenceId: saved.id })).items).toHaveLength(
      level === "suggest" ? 0 : 2,
    );
    expect((await store.listEnrollments({ sequenceId: paused.id })).items).toHaveLength(0);
    if (level === "approve") {
      const rendered = ask.mock.calls.map(
        ([, request]) =>
          managementFields(request.fields).find((field) => field.key === "operations")!.value,
      );
      expect(JSON.parse(rendered[1])[0].current).toMatchObject({
        list: { name: "Newsletter" },
        peopleAdded: 1,
      });
      expect(JSON.parse(rendered[2])[0].current).toMatchObject({ peopleAdded: 1, collected: 1 });
      expect(JSON.parse(rendered[8])[0].current).toMatchObject({
        sequence: {
          steps: [{ template: "First" }, { template: "Second", delayHours: 24 }],
          pacing: { perDay: 9 },
        },
        enrollments: { added: 2 },
        accounts: [{ name: "Account" }],
      });
      expect(JSON.parse(rendered[9])[0].current.enrollments).toMatchObject({
        added: 0,
        resumeExistingOnly: true,
      });
    }
  },
);

it("reviews restored and removed list members with only their names and handles", async () => {
  const { ask, run, person, list, s, store } = await setup();
  await store.putPerson({ ...person, notes: "Private note", name: "Ada" });
  await run("lists.addMembers");
  const change = { id: list.id, name: "Newsletter", projectIds: [s.a.id] };
  await run("lists.save", { ...change, kind: "dynamic", filter: { tags: ["vip"] } });
  await run("lists.save", { ...change, kind: "static" });
  const cards = ask.mock.calls.map(
    ([, question]) =>
      socialApproval({
        action: "social.manage",
        project: { kind: "application" },
        input: question.fields,
      })![0].summary,
  );
  expect(JSON.stringify(cards)).not.toContain("Private note");
  expect(cards[0].people[0]).toMatchObject({ label: "Joining", names: ["Ada @user_fan"] });
  expect(cards[1].people[0]).toMatchObject({ label: "Leaving", count: 1 });
  expect(cards[1].facts).toEqual(
    expect.arrayContaining([
      { label: "Before", value: "1" },
      { label: "Removed", value: "1" },
      { label: "After", value: "0" },
    ]),
  );
  expect(cards[2].facts).toEqual(
    expect.arrayContaining([
      { label: "Before", value: "0" },
      { label: "Added", value: "1" },
      { label: "After", value: "1" },
    ]),
  );
});

it("counts comments and people separately in the question and receipt", async () => {
  const { ask, run, collection, s } = await setup();
  collection.mockResolvedValueOnce({
    people: ["one", "two"].map((ref) => ({
      platformId: "fan2",
      ref,
      name: "Fan",
      kind: "comment" as const,
      at: s.clock.value,
    })),
  });
  const receipt = await run("audience.collect");
  const counts = { people: 1, comments: 2, collected: 2 };
  expect(ask.mock.calls[0][1].fields.operations).toMatchObject([
    { current: { ...counts, peopleAdded: 1, summary: { people: [{ names: ["Fan"] }] } } },
  ]);
  expect(receipt.results[0].result).toMatchObject(counts);
});

it("binds the first send, AI rewriting, and approval level to the reviewed recipients", async () => {
  const { s, account, fields, run, store, list, person, ask } = await setup();
  await s.call("autonomy.set", {
    accountId: account.id,
    policy: { levels: { message: "autonomous" } },
    confirm: "ENABLE_AUTONOMY",
  });
  await store.addMembers(list.id, [person.id], { source: "manual", at: s.clock.value });
  const saved = await s.call<Sequence>("sequences.save", {
    ...fields,
    steps: [{ ...fields.steps[0], personalize: true, template: "Hi {name}, thank you." }],
  });
  await run("sequences.start", { sequenceId: saved.id });
  const fieldsShown = ask.mock.calls[0][1].fields;
  const [card] = socialApproval({
    action: "social.manage",
    project: { kind: "application" },
    input: fieldsShown,
  })!;
  expect(card.steps[0].template).toBe("Hi {name}, thank you.");
  expect(card.summary.messages[0]).toMatchObject({
    level: "autonomous",
    personalize: true,
    delayHours: 0,
  });
  expect(card.summary.timing).toEqual([{ step: 1, people: 1, delayHours: 0 }]);
  expect(card.summary.people[0]).toMatchObject({ label: "Joining", count: 1 });
});

it("names missing grants before asking and only proposes the exact set", async () => {
  const { s, run, ask, account, saved } = await setup();
  await s.call("accounts.grants", {
    accountId: account.id,
    projectId: s.a.id,
    permissions: ["read"],
  });
  for (const action of ["sequences.start", "sequences.resume"])
    await expect(run(action)).rejects.toThrow('"add":["draft","message"]');
  expect(ask).not.toHaveBeenCalled();
  const access = await s.call("rules.access", {
    action: "sequences.start",
    input: { sequenceId: saved.id },
  });
  expect((await run("sequences.start", { sequenceId: saved.id, access })).completed).toBe(true);
  const fields = ask.mock.calls[0][1].fields;
  expect(fields.operations).toMatchObject([{ input: { access } }]);
  expect(
    socialApproval({
      action: "social.manage",
      project: { kind: "application" },
      input: fields,
    })?.[0].summary.access[0].permissions,
  ).toEqual(["Create drafts", "Send messages"]);
});

it("shows the selected post and explains list-only collection while paused", async () => {
  const { s, run, ask, account, paused, list, store } = await setup();
  const base = { name: "Specific post", enabled: true, targetListId: list.id, filter: {} };
  const latest = () =>
    socialApproval({
      action: "social.manage",
      project: { kind: "application" },
      input: ask.mock.calls.at(-1)![1].fields,
    })![0].summary;
  for (const postRef of ["post-A", "post-B"]) {
    expect(
      (
        await run("captureRules.save", {
          ...base,
          source: { kind: "own_post_comments", accountId: account.id, postRef },
        })
      ).completed,
    ).toBe(true);
    expect(latest().facts).toContainEqual({ label: "Post", value: postRef });
  }
  const rules = await s.call<{ items: CaptureRule[] }>("captureRules.list", {});
  expect(rules.items.map((r) => r.postLabel)).toEqual(expect.arrayContaining(["post-A", "post-B"]));
  expect(
    (
      await run("captureRules.save", {
        ...base,
        source: { kind: "dm_senders", accountId: account.id },
        action: { kind: "enroll", sequenceId: paused.id },
      })
    ).completed,
  ).toBe(true);
  expect(latest().facts).toContainEqual(
    expect.objectContaining({ value: expect.stringContaining("Resuming skips them") }),
  );
  s.clock.value += 1000;
  await s.thread(account);
  expect((await store.listMembers(list.id)).personIds).toHaveLength(1);
  await s.call("sequences.resume", { sequenceId: paused.id });
  expect((await store.listEnrollments({ sequenceId: paused.id })).items).toHaveLength(0);
});

it("falls back to plain review for an incomplete group or an excessive review", async () => {
  const { run, ask } = await setup();
  await run("lists.addMembers");
  const details = {
    action: "social.manage",
    project: { kind: "application" as const },
    input: ask.mock.calls[0][1].fields,
  };
  const summary = socialApproval(details)![0].summary;
  const changed = (patch: object) => {
    const operations = details.input.operations as { current: Record<string, unknown> }[];
    return socialApproval({
      ...details,
      input: {
        operations: [
          {
            ...operations[0],
            current: { ...operations[0].current, summary: { ...summary, ...patch } },
          },
        ],
      },
    });
  };
  expect(changed({ people: [] })).toBeUndefined();
  expect(changed({ people: [{ label: "Joining", count: 2, names: ["a", "b"] }] })).toBeUndefined();
  expect(
    changed({ facts: [...summary.facts, { label: "Extra", value: "X".repeat(34000) }] }),
  ).toBeUndefined();
});

it("refusal leaves every reviewed operation, page and grant untouched", async () => {
  const { s, ask, run, input, account, store, list, rule, saved, collection } = await setup();
  await s.call("accounts.grants", {
    accountId: account.id,
    projectId: s.a.id,
    permissions: ["read"],
  });
  input["sequences.start"].access = [
    { accountId: account.id, projectId: s.a.id, add: ["draft", "message"] },
  ];
  input["sequences.resume"].access = input["sequences.start"].access;
  ask.mockResolvedValue(false);
  for (const [name, data] of Object.entries(input))
    await expect(
      run(name === "captureRules.update" ? "captureRules.save" : name, data),
    ).rejects.toThrow("did not approve");
  expect(await store.getRecord("capture-rule", rule.id)).toEqual(rule);
  expect(await store.getRecord("sequence", saved.id)).toEqual(saved);
  expect((await store.listMembers(list.id)).personIds).toEqual([]);
  expect(await store.findPersonByHandle(account.id, "fan2")).toBeUndefined();
  expect(collection).toHaveBeenCalledOnce();
  expect((await s.social.account(account.id)).grants[s.a.id]).toEqual(["read"]);
  expect(JSON.stringify(ask.mock.calls[8][1])).toContain('"add":["draft","message"]');
});

it.each(["members", "version", "policy", "recipient"] as const)(
  "rejects stale %s even with a frozen clock",
  async (mode) => {
    const { s, ask, run, store, list, person, saved, fields, account } = await setup();
    ask.mockImplementationOnce(async () => {
      if (mode === "members")
        await store.addMembers(list.id, [person.id], { at: s.clock.value, source: "other" });
      if (mode === "version")
        await s.call("sequences.save", { ...fields, id: saved.id, name: "Edited" });
      if (mode === "policy") await setAutonomy(store, account.id, { outreach: "suggest" });
      if (mode === "recipient") await store.putPerson({ ...person, name: "Changed" });
      return true;
    });
    await expect(
      run(mode === "recipient" ? "lists.addMembers" : "sequences.start"),
    ).rejects.toThrow();
    expect((await store.getRecord("sequence", saved.id))?.status).toBe("draft");
    expect((await store.listEnrollments({ sequenceId: saved.id })).items).toEqual([]);
  },
);

it("filters follow-up reads by account and project", async () => {
  const { s, account, principal } = await setup();
  const other = await s.account("x", [s.b.id]);
  for (const [accountId, projectId] of [
    [account.id, s.a.id],
    [other.id, s.b.id],
    [account.id, s.b.id],
  ]) {
    await s.call("boosts.save", {
      accountId,
      projectId,
      name: "Views",
      metric: "views",
      threshold: 3,
      action: { kind: "comment", text: "Thanks" },
      windowDays: 7,
    });
  }
  const read = (accountId: string) =>
    s.call("owner.read", { action: "boosts.list", input: { accountId } }, principal);
  await expect(read(account.id)).resolves.toMatchObject([
    { accountId: account.id, projectId: s.a.id },
  ]);
  await expect(read(other.id)).rejects.toThrow();
});

it("requires a new decision when a collector changes or the grant expands", async () => {
  const { s, account, run, ask, rule, input, store } = await setup();
  await expect(
    run("captureRules.setEnabled", { ...input["captureRules.setEnabled"], expectedVersion: 0 }),
  ).rejects.toThrow("changed");
  await expect(
    run("sequences.start", {
      ...input["sequences.start"],
      access: [{ projectId: s.a.id, accountId: account.id, add: ["publish"] }],
    }),
  ).rejects.toThrow("grants");
  expect(ask).not.toHaveBeenCalled();
  ask.mockImplementationOnce(async () => {
    await s.call("captureRules.save", { ...input["captureRules.update"], name: "Elsewhere" });
    return true;
  });
  await expect(run("captureRules.delete")).rejects.toThrow("changed");
  expect(await store.getRecord("capture-rule", rule.id)).toMatchObject({ name: "Elsewhere" });
});

it.each(["approve", "autonomous"] as const)(
  "resumes only the old recipients and keeps channel approvals at %s",
  async (level) => {
    const { s, principal, account, run, ask, store, saved, list, person } = await setup(level);
    const target = { sequenceId: saved.id };
    await store.addMembers(list.id, [person.id], { at: s.clock.value, source: "test" });
    await s.call("sequences.start", target);
    const paused = await s.call<Sequence>("sequences.pause", target);
    await store.putPerson({ ...person, id: "later", handles: [] });
    await store.addMembers(list.id, ["later"], { at: s.clock.value, source: "test" });
    const resume = { ...target, expectedVersion: paused.version };
    if (level === "approve") {
      const grant = { projectId: s.a.id, accountId: account.id };
      await s.call("accounts.grants", { ...grant, permissions: ["read"] });
      const outcome = await run("sequences.resume", {
        ...resume,
        access: [{ ...grant, add: ["draft", "message"] }],
      });
      expect(outcome.completed).toBe(true);
      expect((await s.social.account(account.id)).grants[s.a.id]).toContain("message");
      expect(ask.mock.calls[0][1].fields.operations).toMatchObject([
        { current: { enrollments: { active: 1, added: 0, scheduled: [{ step: 1, people: 1 }] } } },
      ]);
    } else await s.call("sequences.resume", resume, principal);
    expect((await store.listEnrollments(target)).items).toMatchObject([
      { personId: person.id, status: "active" },
    ]);
    expect((await store.getRecord("autonomy", account.id))?.levels.message).toBe(level);
  },
);

it("cannot bypass a suggest-only account or hide a changed sender behind a reference", async () => {
  const { s, run, ask, store } = await setup();
  const another = await s.account();
  await setAutonomy(store, another.id, { audience: "suggest" });
  await expect(run("lists.save")).rejects.toThrow("Only prepares");
  await expect(run("sequences.start", { sequenceId: "$1.id" })).rejects.toThrow();
  expect(ask).not.toHaveBeenCalled();
});

it("an agent cannot confer retry approval by supplying a timestamp", async () => {
  const { s, principal, account, run } = await setup();
  const thread = await s.thread(account);
  const draft = await s.call<SocialDraft>(
    "replies.draft",
    { threadId: thread.id, text: "Hello" },
    principal,
  );
  const send = (retryApprovedAt: number) =>
    s.call<SocialJob>("replies.send", { id: draft.id, retryApprovedAt }, principal);
  await expect(send(s.clock.value)).rejects.toThrow("approval");
  const approve = async () =>
    ((await run("drafts.approve", { id: draft.id })).results[0].result as SocialDraft).approvedAt!;
  const first = await approve();
  const job = await send(first);
  await s.call("jobs.cancel", { id: job.id });
  await expect(send(first)).rejects.toThrow(/approve/i);
  const second = await approve();
  await expect(send(first)).rejects.toThrow("approval");
  expect((await send(second)).id).not.toBe(job.id);
});
