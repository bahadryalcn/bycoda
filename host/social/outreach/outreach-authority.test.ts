import { afterEach, it, expect, vi } from "vitest";
import { fixture, runCleanups, owner } from "../social-test-support";
import type { Sequence, SequenceEnrollment } from "../../../src/features/social/model/outreach";
import type { CaptureRule, SocialList } from "../../../src/features/social/model/audience";
import { holdStep } from "../store/outreach-recovery";
import { runOutreachTick } from "./outreach-tick";
import { emailAccount, personFor, setAutonomy } from "./outreach-test-support";

afterEach(runCleanups);
async function setup(delayHours = 0, postRef?: string) {
  const s = await fixture();
  const account = await s.account();
  await s.enable();
  await s.call("autonomy.set", {
    accountId: account.id,
    policy: { levels: { message: "autonomous" } },
    confirm: "ENABLE_AUTONOMY",
  });
  const makeList = (name: string) =>
    s.call<SocialList>("lists.save", { name, kind: "static", projectIds: [s.a.id] });
  const list = await makeList("original");
  const fields = {
    name: "Hello",
    listId: list.id,
    steps: [
      {
        id: "one",
        channel: "dm",
        accountId: account.id,
        delayHours,
        template: "Hi {name}",
        personalize: true,
      },
    ],
    pacing: { perHour: 10, perDay: 20, warmupDays: 0 },
  };
  const saved = await s.call<Sequence>("sequences.save", fields);
  const target = { sequenceId: saved.id };
  const { sequence } = await s.call<{ sequence: Sequence }>("sequences.start", target);
  const rule = await s.call<CaptureRule>("captureRules.save", {
    name: "collect",
    targetListId: list.id,
    source: {
      kind: postRef ? "own_post_comments" : "dm_senders",
      accountId: account.id,
      ...(postRef ? { postRef } : {}),
    },
    filter: {},
    action: { kind: "enroll", ...target },
    enabled: true,
  });
  const store = s.social.audience;
  const members = async () => (await store.listMembers(list.id)).personIds;
  const rows = async () => (await store.listEnrollments(target)).items;
  const tick = async (interrupt?: () => Promise<unknown>) =>
    runOutreachTick({
      service: s.social,
      store,
      now: s.clock.value,
      personalize: async () => {
        await interrupt?.();
        return JSON.stringify({ text: "personalized" });
      },
    });
  const remove = async () => {
    await s.call("captureRules.delete", { id: rule.id });
    await s.call("sequences.delete", target);
  };
  const ingest = (text: string, options: { draftOnly?: true; at?: number; postId?: string } = {}) =>
    s.social.ingest(
      account.id,
      [
        {
          threadId: "t",
          eventId: text,
          at: options.at ?? s.clock.value,
          kind: postRef ? "comment" : "message",
          text,
          contactId: "person",
          contactName: "name",
          postId: options.postId,
        },
      ],
      { draftOnly: options.draftOnly },
    );
  s.clock.value++;
  return {
    s,
    account,
    fields,
    target,
    rule,
    sequence,
    store,
    members,
    rows,
    tick,
    remove,
    ingest,
    makeList,
  };
}

it("rejects different-list collection on create, edit and activation", async () => {
  const { s, rule, makeList, store } = await setup();
  const targetListId = (await makeList("other")).id;
  const { name, source, filter, action } = rule;
  for (const id of [undefined, rule.id])
    await expect(
      s.call("captureRules.save", { id, name, source, filter, action, targetListId }),
    ).rejects.toThrow("same list");
  await store.putRecord("capture-rule", rule.id, { ...rule, targetListId, enabled: false });
  await expect(s.call("captureRules.setEnabled", { id: rule.id, enabled: true })).rejects.toThrow(
    "same list",
  );
  expect((await store.getRecord("capture-rule", rule.id))?.enabled).toBe(false);
});
it("applies collector and series access only on a current activation", async () => {
  const { s, account, rule, target } = await setup();
  const change = { accountId: account.id, projectId: s.a.id };
  await s.call("accounts.grants", { ...change, permissions: [] });
  const disabled = await s.call<CaptureRule>("captureRules.setEnabled", {
    id: rule.id,
    enabled: false,
  });
  const paused = await s.call<Sequence>("sequences.pause", target);
  for (const [action, input, version, add] of [
    ["captureRules.setEnabled", { id: rule.id, enabled: true }, disabled.version, ["read"]],
    ["sequences.resume", target, paused.version, ["draft", "message"]],
  ] as const) {
    const access = [{ ...change, add }];
    await expect(s.call(action, { ...input, access, expectedVersion: 0 })).rejects.toThrow(
      "changed",
    );
    expect((await s.social.account(account.id)).grants[s.a.id]).not.toContain(add[0]);
    await s.call(action, { ...input, access, expectedVersion: version });
    expect((await s.social.account(account.id)).grants[s.a.id]).toContain(add[0]);
  }
});
it("refuses a stale sender grant after a list changes project", async () => {
  const { s, sequence, target, account, store } = await setup();
  const paused = await s.call<Sequence>("sequences.pause", target);
  await s.call("accounts.grants", {
    accountId: account.id,
    projectId: s.a.id,
    permissions: ["read"],
  });
  const input = { ...target, expectedVersion: paused.version };
  const access = await s.call("rules.access", { action: "sequences.resume", input });
  const list = await store.getList(sequence.listId);
  await s.call("lists.save", {
    id: list!.id,
    name: list!.name,
    projectIds: [s.b.id],
    kind: "static",
  });
  await expect(s.call("sequences.resume", { ...input, access })).rejects.toThrow(
    "RULE_ACCESS_CHANGED",
  );
  expect((await s.social.account(account.id)).grants[s.a.id]).toEqual(["read"]);
  expect((await store.getRecord("sequence", sequence.id))?.status).toBe("paused");
});

it("leaves a positively bound job alone when an old cancellation has no matching recipient", async () => {
  const { s, account, tick, rows } = await setup();
  await s.thread(account);
  await tick();
  const [row] = await rows();
  const current = await s.call<import("../../../src/features/social/model/social").SocialJob>(
    "jobs.status",
    { id: row.lastJobId },
  );
  await s.social.writeJob({
    ...current,
    id: "historic",
    status: "cancelled",
    dedupeKey: "historic",
    contactId: "unrelated",
    outreach: undefined,
    createdAt: s.clock.value - 86400000,
  });
  await s.social.setSetting("sending", "false");
  s.clock.value += 300;
  await s.restart();
  expect(await s.social.audience.getEnrollment(row.id)).toMatchObject({
    status: "active",
    lastJobId: row.lastJobId,
  });
  expect(await s.call("jobs.status", { id: row.lastJobId })).toMatchObject({ status: "queued" });
});

it("uses the actual deterministic variant for a held unsent step", async () => {
  const { s, store, sequence, account, rows, tick } = await setup();
  const step = {
    ...sequence.steps[0],
    template: "Base message",
    personalize: false,
    variants: [{ id: "B", text: "Variant offer" }],
  };
  await store.putRecord("sequence", sequence.id, { ...sequence, steps: [step] });
  await s.thread(account);
  const [row] = await rows();
  const held = await store.putEnrollment(
    holdStep({ ...row, stepIndex: 1 }, s.clock.value, "Older reservation", false),
  );
  expect(held.reviewMessage).toBe("Variant offer");
  await s.call("enrollments.continue", { id: row.id, reviewId: held.reviewId });
  await tick();
  await s.social.tick();
  await vi.waitFor(() => expect(s.send.mock.calls[0][1].payload.text).toBe(held.reviewMessage));
});

it("preserves the original dispatch across edits and permits only removal after the step disappears", async () => {
  const { s, store, sequence, account, rows } = await setup();
  await s.thread(account);
  const [row] = await rows();
  const held = await store.putEnrollment(
    holdStep(
      { ...row, stepIndex: 1, dispatchMessage: "Original personalized words" },
      s.clock.value,
      "Delivery uncertain",
    ),
  );
  const edited = {
    ...sequence,
    version: (sequence.version ?? 0) + 1,
    steps: [{ ...sequence.steps[0], template: "Edited" }],
  };
  await store.putRecord("sequence", sequence.id, edited);
  const [changed] = await rows();
  expect(changed.reviewMessage).toBe("Original personalized words");
  expect(changed.reviewId).not.toBe(held.reviewId);
  await store.putRecord("sequence", sequence.id, {
    ...edited,
    version: edited.version + 1,
    steps: [{ ...edited.steps[0], id: "replacement" }],
  });
  const [missing] = await rows();
  expect(missing).toMatchObject({
    reviewState: "missing",
    reviewMessage: "Original personalized words",
  });
  await s.restart();
  await s.restart();
  expect((await s.social.audience.getEnrollment(row.id))?.reviewId).toBe(missing.reviewId);
  const decision = { id: row.id, reviewId: missing.reviewId };
  await expect(s.call("enrollments.continue", { ...decision, confirm: true })).rejects.toThrow(
    "changed",
  );
  expect(await s.call("enrollments.remove", decision)).toMatchObject({ status: "stopped" });
});

it("refreshes the pending quote and decision if a placeholder value changes", async () => {
  const { s, account, store, rows } = await setup();
  await s.thread(account);
  const [row] = await rows();
  const held = await store.putEnrollment(
    holdStep({ ...row, stepIndex: 1 }, s.clock.value, "Older reservation", false),
  );
  const person = (await store.getPerson(row.personId))!;
  await store.putPerson({ ...person, name: "Different name" });
  const [updated] = await rows();
  expect(updated).toMatchObject({ reviewMessage: "Hi Different name", reviewPersonalize: true });
  expect(updated.reviewId).not.toBe(held.reviewId);
  await expect(
    s.call("enrollments.continue", { id: row.id, reviewId: held.reviewId }),
  ).rejects.toThrow("changed");
});
it("rotates a held message after an edit and follows its stable step when reordered", async () => {
  const { s, account, store, rows, fields, target } = await setup();
  await s.thread(account);
  const [row] = await rows();
  const held = await store.putEnrollment(
    holdStep({ ...row, stepIndex: 1 }, s.clock.value, "Older reservation", false),
  );
  await s.call("sequences.pause", target);
  const first = fields.steps[0];
  await s.call("sequences.save", {
    ...fields,
    id: target.sequenceId,
    steps: [
      { ...first, id: "inserted" },
      { ...first, template: "Updated reply" },
    ],
  });
  await s.call("sequences.resume", target);
  const [current] = await rows();
  expect(current).toMatchObject({
    stepIndex: 1,
    reviewStepId: "one",
    reviewMessage: "Updated reply",
  });
  expect(current.reviewId).not.toBe(held.reviewId);
  for (const action of ["enrollments.remove", "enrollments.continue"])
    await expect(s.call(action, { id: row.id, reviewId: held.reviewId })).rejects.toThrow(
      "changed",
    );
  expect(s.send).not.toHaveBeenCalled();
  expect(
    await s.call("enrollments.continue", { id: row.id, reviewId: current.reviewId }),
  ).toMatchObject({ status: "active", stepIndex: 1 });
});

it("repairs older writers on every startup without shifting existing cutoffs", async () => {
  const { s, rule, sequence, store } = await setup();
  await store.putRecord("capture-rule", rule.id, {
    ...rule,
    version: undefined,
    activatedAt: undefined,
  });
  await store.putRecord("sequence", sequence.id, { ...sequence, version: undefined });
  s.clock.value += 30000;
  await s.restart();
  expect(await s.social.audience.getRecord("capture-rule", rule.id)).toMatchObject({
    version: 0,
    activatedAt: s.clock.value,
  });
  expect(await s.social.audience.getRecord("sequence", sequence.id)).toMatchObject({
    version: 0,
    activatedAt: sequence.activatedAt,
  });
});
it.each(["linked", "unmatched", "terminal", "ambiguous"])(
  "holds the chain when a legacy send is cancelled (%s)",
  async (mode) => {
    const { s, account, tick, rows, store, sequence } = await setup();
    await s.thread(account);
    await tick();
    const [row] = await rows();
    await store.putRecord("sequence", sequence.id, {
      ...sequence,
      steps: [...sequence.steps, { ...sequence.steps[0], id: "two", template: "Second" }],
    });
    await s.store.db
      .prepare("UPDATE social_jobs SET value=json_remove(value,'$.outreach') WHERE id=?")
      .run(row.lastJobId!);
    await store.putEnrollment({
      ...row,
      lastJobId: mode === "unmatched" ? undefined : row.lastJobId,
      status: mode === "terminal" ? "done" : "active",
      nextAt: s.clock.value + 500,
    });
    if (mode === "ambiguous")
      await store.putEnrollment({
        ...row,
        id: "another",
        personId: "other",
        nextAt: s.clock.value + 500,
      });
    s.clock.value += 1000;
    await s.restart();
    expect(await s.call("jobs.status", { id: row.lastJobId })).toMatchObject({
      status: "cancelled",
    });
    const held = await s.social.audience.getEnrollment(row.id);
    expect(held).toMatchObject({
      status: "failed",
      reviewReason: expect.any(String),
      deliveryUncertain: mode === "ambiguous" || mode === "unmatched",
    });
    if (mode === "ambiguous")
      expect(await s.social.audience.getEnrollment("another")).toMatchObject({
        status: "failed",
        deliveryUncertain: true,
      });
    await s.restart();
    expect(await s.social.audience.getEnrollment(row.id)).toEqual(held);
    if (mode === "linked") {
      expect(
        await s.call("enrollments.continue", { id: row.id, reviewId: held!.reviewId }),
      ).toMatchObject({ stepIndex: 0, status: "active" });
    }
    expect(s.send).not.toHaveBeenCalled();
  },
);
it.each(["dm", "email"] as const)(
  "recovers an incomplete %s reservation after restart",
  async (channel) => {
    const { s, account, rows, store, sequence } = await setup();
    await s.thread(account);
    const [row] = await rows();
    await store.putRecord("sequence", sequence.id, {
      ...sequence,
      steps: [{ ...sequence.steps[0], channel }],
    });
    await store.putEnrollment({ ...row, stepIndex: 1, nextAt: undefined });
    await s.restart();
    const current = await s.social.audience.getEnrollment(row.id);
    if (channel === "email")
      expect(current).toMatchObject({ status: "failed", reviewReason: expect.any(String) });
    else
      expect(
        current?.nextAt !== undefined ||
          current?.lastJobId !== undefined ||
          current?.status === "done",
      ).toBe(true);
  },
);
it.each(["continue", "remove", "restart", "legacy"] as const)(
  "binds an uncertain social send to the reviewed message (%s)",
  async (mode) => {
    const { s, account, sequence, store, tick, target } = await setup();
    const first = sequence.steps[0];
    await store.putRecord("sequence", sequence.id, {
      ...sequence,
      steps: [first, { ...first, id: "two", template: "Second", delayHours: 1 }],
    });
    await s.thread(account);
    await tick();
    s.send.mockRejectedValue(new Error("socket hang up"));
    await s.social.tick();
    const read = async () =>
      (await s.call<{ items: SequenceEnrollment[] }>("enrollments.list", target)).items[0];
    await vi.waitFor(async () => expect((await read()).reviewId).toBeTruthy());
    const held = await read();
    expect(held).toMatchObject({
      reviewVersion: sequence.version,
      reviewStepId: "one",
      reviewMessage: "personalized",
      deliveryUncertain: true,
    });
    if (mode === "legacy")
      await s.store.db
        .prepare(
          "UPDATE social_enrollments SET value=' ' || json_remove(value,'$.reviewVersion','$.reviewStepId','$.reviewMessage') WHERE id=?",
        )
        .run(held.id);
    if (mode === "restart" || mode === "legacy") await s.restart();
    const current = await read();
    expect(current).toMatchObject({
      reviewVersion: sequence.version,
      reviewStepId: "one",
      reviewMessage: "personalized",
    });
    if (mode === "restart") expect(current.reviewId).toBe(held.reviewId);
    if (mode === "legacy") {
      expect(current.reviewId).not.toBe(held.reviewId);
      await expect(
        s.call("enrollments.remove", { id: held.id, reviewId: held.reviewId }),
      ).rejects.toThrow("changed");
    }
    const decision = { id: current.id, reviewId: current.reviewId };
    const result =
      mode === "remove"
        ? await s.call("enrollments.remove", decision)
        : await s.call("enrollments.continue", { ...decision, confirm: true });
    expect(result).toMatchObject({
      status: mode === "remove" ? "stopped" : "active",
      stepIndex: 1,
    });
    await expect(s.call("enrollments.remove", decision)).rejects.toThrow("changed");
    expect(s.send).toHaveBeenCalledOnce();
  },
);
it.each(["continue", "remove", "reply"])(
  "requires an owner decision after an uncertain delivery (%s)",
  async (action) => {
    const { s, account, tick, rows, target } = await setup();
    await s.thread(account);
    await tick();
    const [row] = await rows();
    await s.store.db
      .prepare(
        "UPDATE social_jobs SET status='review',value=json_set(value,'$.status','review','$.dispatchedAt',?) WHERE id=?",
      )
      .run(s.clock.value, row.lastJobId!);
    await s.call("sequences.pause", target);
    const [held] = await rows();
    expect(held).toMatchObject({
      status: "failed",
      deliveryUncertain: true,
      reviewId: expect.any(String),
      reviewReason: expect.any(String),
    });
    const input = { id: held.id, reviewId: held.reviewId };
    const { principal } = await s.session();
    for (const operation of ["enrollments.continue", "enrollments.remove"])
      await expect(s.call(operation, input, principal)).rejects.toThrow("owner");
    await expect(s.call("enrollments.continue", input)).rejects.toThrow("Confirm");
    if (action === "reply") await s.thread(account, "after-hold");
    else if (action === "remove") await s.call("enrollments.remove", input);
    else await s.call("enrollments.continue", { ...input, confirm: true });
    await expect(s.call("enrollments.remove", input)).rejects.toThrow("changed");
    await s.call("sequences.resume", target);
    await tick();
    await s.social.tick();
    expect((await rows())[0].status).toBe(
      action === "reply" ? "replied" : action === "remove" ? "stopped" : "done",
    );
    expect(s.send).not.toHaveBeenCalled();
  },
);
it("keeps an unstarted step resumable", async () => {
  const { s, account, tick, rows, target } = await setup();
  await s.thread(account);
  await tick();
  await s.call("sequences.pause", target);
  expect((await rows())[0]).toMatchObject({
    status: "active",
    stepIndex: 0,
    nextAt: expect.any(Number),
  });
  await s.call("sequences.resume", target);
  await tick();
  await s.social.tick();
  await vi.waitFor(() => expect(s.send).toHaveBeenCalledOnce());
});
it("a delayed reply after resume still stops its own enrollment", async () => {
  const { s, ingest, rows, target } = await setup();
  await ingest("hello");
  const at = ++s.clock.value;
  s.clock.value += 100;
  await s.call("sequences.pause", target);
  await s.call("sequences.resume", target);
  await ingest("late", { at });
  expect((await rows())[0].status).toBe("replied");
});
it.each([
  "stop",
  "level",
  "hours",
  "sending",
  "pause",
  "address",
  "uncertain",
  "uncertain-remove",
  "uncertain-restart",
  "uncertain-legacy",
])("handles a change during email delivery (%s)", async (mode) => {
  const s = await fixture();
  await s.enable();
  const store = s.social.audience;
  await store.putPerson(
    personFor("p1", "a1", "sender", "contact", {
      projectIds: [s.a.id],
      emails: [{ address: "p1@example.org", source: "import", verified: true }],
    }),
  );
  await store.putRecord("email-account", "mail-1", emailAccount());
  await setAutonomy(store, "mail-1", { email: "autonomous" });
  const list = await s.call<SocialList>("lists.save", {
    name: "mail",
    kind: "static",
    projectIds: [s.a.id],
  });
  await store.addMembers(list.id, ["p1"], { source: "manual", at: s.clock.value });
  const series = await s.call<Sequence>("sequences.save", {
    name: "mail",
    listId: list.id,
    steps: [
      {
        id: "mail",
        channel: "email",
        accountId: "mail-1",
        delayHours: 0,
        template: "Subject: Welcome\n\nWelcome",
        personalize: false,
      },
    ],
    pacing: { perHour: 10, perDay: 20, warmupDays: 0 },
  });
  const { sequence } = await s.call<{ sequence: Sequence }>("sequences.start", {
    sequenceId: series.id,
  });
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ id: "mock" })));
  if (mode.startsWith("uncertain")) fetch.mockRejectedValueOnce(new Error("connection lost"));
  try {
    await runOutreachTick({
      service: s.social,
      store,
      now: s.clock.value,
      emailSecrets: {
        get: async () => {
          if (mode === "stop") await s.call("ai.stop", {});
          if (mode === "pause") await s.call("sequences.pause", { sequenceId: series.id });
          if (mode === "address")
            await store.putPerson({
              ...(await store.getPerson("p1"))!,
              emails: [{ address: "new@example.org", source: "import", verified: true }],
            });
          if (mode === "sending") await s.social.setSetting("sending", "false");
          if (mode === "level") await setAutonomy(store, "mail-1", { email: "suggest" });
          if (mode === "hours")
            await s.call("autonomy.set", {
              accountId: "mail-1",
              policy: {
                workingHours: { days: [1], timeZone: "UTC", start: "00:00", end: "01:00" },
              },
              confirm: "ENABLE_AUTONOMY",
            });
          return JSON.stringify({ apiKey: "test-only" });
        },
        set: async () => {},
        delete: async () => {},
      },
    });
    const row = (await store.listEnrollments({ sequenceId: series.id })).items[0];
    if (mode.startsWith("uncertain")) {
      expect(fetch).toHaveBeenCalledOnce();
      expect(row).toMatchObject({
        status: "failed",
        stepIndex: 1,
        deliveryUncertain: true,
        reviewId: expect.any(String),
        reviewVersion: sequence.version,
        reviewStepId: "mail",
        reviewMessage: expect.stringContaining(series.steps[0].template),
      });
      if (mode === "uncertain-legacy")
        await s.store.db
          .prepare(
            "UPDATE social_enrollments SET value=json_remove(value,'$.reviewState','$.reviewStepId','$.reviewMessage') WHERE id=?",
          )
          .run(row.id);
      if (mode === "uncertain-restart" || mode === "uncertain-legacy") await s.restart();
      const current = await s.social.audience.getEnrollment(row.id);
      expect(current).toMatchObject({
        reviewVersion: sequence.version,
        reviewStepId: "mail",
        ...(mode === "uncertain-legacy"
          ? {}
          : { reviewMessage: expect.stringContaining(series.steps[0].template) }),
      });
      if (mode === "uncertain-restart") expect(current!.reviewId).toBe(row.reviewId);
      if (mode === "uncertain-legacy") {
        expect(current!.reviewId).not.toBe(row.reviewId);
        expect(current!.reviewMessage).toBeUndefined();
      }
      const decision = { id: row.id, reviewId: current!.reviewId };
      await expect(s.call("enrollments.continue", decision)).rejects.toThrow("Confirm");
      const result =
        mode === "uncertain-remove"
          ? await s.call("enrollments.remove", decision)
          : await s.call("enrollments.continue", { ...decision, confirm: true });
      expect(result).toMatchObject({ status: mode === "uncertain-remove" ? "stopped" : "done" });
      expect(fetch).toHaveBeenCalledOnce();
    } else {
      expect(fetch).not.toHaveBeenCalled();
      expect(row).toMatchObject({ status: "active", stepIndex: 0, nextAt: expect.any(Number) });
    }
  } finally {
    fetch.mockRestore();
  }
});
it("migrates already active records once and rejects earlier events", async () => {
  const { s, rule, sequence, store, account } = await setup();
  await store.putRecord("capture-rule", rule.id, {
    ...rule,
    version: undefined,
    activatedAt: undefined,
  });
  await store.putRecord("sequence", sequence.id, {
    ...sequence,
    version: undefined,
    activatedAt: undefined,
  });
  await store.putSetting("schema.social-rule-versions", "0");
  const boundary = (s.clock.value += 5000);
  await s.restart();
  await s.social.ingest(account.id, [
    {
      threadId: "t",
      eventId: "before",
      at: boundary - 1,
      kind: "message",
      text: "hello",
      contactId: "person",
      contactName: "name",
    },
  ]);
  expect((await s.social.audience.listMembers(sequence.listId)).personIds).toEqual([]);
  s.clock.value += 5000;
  await s.restart();
  await s.social.snapshot(owner);
  expect(await s.social.audience.getRecord("capture-rule", rule.id)).toMatchObject({
    version: 0,
    activatedAt: boundary,
  });
  expect(await s.social.audience.getRecord("sequence", sequence.id)).toMatchObject({
    version: 0,
    activatedAt: boundary,
  });
});
it("honors the first delay and never starts from a backlog", async () => {
  const { s, ingest, rows, members } = await setup(24);
  await ingest("old", { at: s.clock.value - 3600000 });
  expect(await members()).toEqual([]);
  await ingest("new");
  expect(await rows()).toMatchObject([{ status: "active", nextAt: s.clock.value + 86400000 }]);
});
it("records draft-only people and honors opt-outs even on old comments", async () => {
  const { s, ingest, rows, members, store, account } = await setup(0, "A");
  await ingest("hello", { draftOnly: true, postId: "A" });
  expect(await members()).toEqual([]);
  await ingest("please remove me from this", {
    draftOnly: true,
    at: s.clock.value - 3600000,
    postId: "A",
  });
  const person = await store.findPersonByHandle(account.id, "person");
  expect(person?.stage).toBe("opted_out");
  expect(await store.listInteractions(person!.id)).toHaveLength(2);
  expect(await store.findSuppressions({ personId: person!.id })).not.toHaveLength(0);
  expect(await rows()).toEqual([]);
});
it("does not collect after an opt-out hook failure", async () => {
  const { store, ingest, members } = await setup();
  vi.spyOn(store, "closeRecipient").mockRejectedValueOnce(new Error("hook failed"));
  await ingest("hi");
  expect(await members()).toEqual([]);
});
it("matches only the restricted post", async () => {
  const { ingest, members } = await setup(0, "A");
  await ingest("other", { postId: "B" });
  await ingest("unknown");
  expect(await members()).toEqual([]);
  await ingest("match", { postId: "A" });
  expect(await members()).toHaveLength(1);
});
it("reports an unresolved post and collects nobody", async () => {
  const { rule, ingest, members, store } = await setup(0, "https://example.invalid/unknown");
  await ingest("other", { postId: "B" });
  expect(await members()).toEqual([]);
  expect((await store.getRecord("capture-rule", rule.id))?.statusReason).toMatch(/post/i);
});
it.each(["delete", "reply", "change-list", "pause"])(
  "stops %s while personalizing",
  async (scenario) => {
    const { s, account, rows, tick, remove, fields, makeList, target } = await setup();
    await s.thread(account);
    const interrupt = vi.fn(async () => {
      if (scenario === "delete") return remove();
      if (scenario === "reply") return s.thread(account, "second", "hi again");
      await s.call("sequences.pause", target);
      if (scenario === "change-list") {
        await s.call("sequences.save", {
          ...fields,
          id: target.sequenceId,
          listId: (await makeList("empty")).id,
        });
        await s.call("sequences.start", target);
      }
    });
    await tick(interrupt);
    expect(interrupt).toHaveBeenCalledOnce();
    expect((await s.social.snapshot(owner)).jobs).toHaveLength(0);
    expect((await rows())[0].status).toBe(
      scenario === "pause" ? "active" : scenario === "reply" ? "replied" : "stopped",
    );
    await s.social.tick();
    expect(s.send).not.toHaveBeenCalled();
  },
);
it.each(["delete", "reply", "pause"])("cancels a queued last step on %s", async (scenario) => {
  const { s, account, tick, remove, target } = await setup();
  await s.thread(account);
  await tick();
  expect((await s.social.snapshot(owner)).jobs[0].status).toBe("queued");
  if (scenario === "delete") await remove();
  else if (scenario === "reply") await s.thread(account, "second");
  else await s.call("sequences.pause", target);
  expect((await s.social.snapshot(owner)).jobs[0].status).toBe("cancelled");
  await s.social.tick();
  expect(s.send).not.toHaveBeenCalled();
});
it("a refused delete and resume never enroll new members", async () => {
  const { s, account, target, rule, rows, store, sequence } = await setup();
  await s.call("captureRules.setEnabled", { id: rule.id, enabled: false });
  await s.thread(account);
  const person = await store.findPersonByHandle(account.id, "recipient-1");
  await store.addMembers(sequence.listId, [person!.id], { source: "manual", at: s.clock.value });
  await expect(s.call("sequences.delete", target)).rejects.toThrow("adds people");
  expect((await store.getRecord("sequence", sequence.id))?.status).toBe("active");
  const paused = await s.call<Sequence>("sequences.pause", target);
  await expect(
    s.call("sequences.resume", { ...target, expectedVersion: sequence.version }),
  ).rejects.toThrow("changed");
  expect(
    await s.call("sequences.resume", { ...target, expectedVersion: paused.version }),
  ).toMatchObject({ enrolled: 0, sequence: { status: "active" } });
  expect(await rows()).toEqual([]);
});

it("sends a current step once and closes its enrollment only on delivery", async () => {
  const { s, account, tick, rows } = await setup();
  await s.thread(account);
  await tick();
  expect((await rows())[0]).toMatchObject({ status: "active", stepIndex: 1 });
  await s.social.tick();
  await vi.waitFor(() => expect(s.send).toHaveBeenCalledOnce());
  await vi.waitFor(async () => expect((await rows())[0]).toMatchObject({ status: "done" }));
  await tick();
  await s.social.tick();
  expect(s.send).toHaveBeenCalledOnce();
});
it("refuses delivery when an enrollment closes while credentials load", async () => {
  const { s, account, tick, rows } = await setup();
  await s.thread(account);
  await tick();
  vi.mocked(s.credentials.get).mockImplementationOnce(async (id) => {
    await s.thread(account, "another");
    return s.tokens.get(id);
  });
  await s.social.tick();
  expect((await rows())[0].status).toBe("replied");
  expect(s.send).not.toHaveBeenCalled();
});
it("respects a newer sequence activation than the collection rule", async () => {
  const { s, target, ingest, rows } = await setup();
  const earlier = s.clock.value;
  await s.call("sequences.pause", target);
  s.clock.value += 10;
  await s.call("sequences.resume", target);
  await ingest("earlier", { at: earlier });
  expect(await rows()).toEqual([]);
});
it("closes waiting jobs when someone leaves a list", async () => {
  const { s, account, tick, rows, store, sequence } = await setup();
  await s.thread(account);
  await tick();
  await store.removeMembers(sequence.listId, [(await rows())[0].personId]);
  expect((await s.social.snapshot(owner)).jobs[0].status).toBe("cancelled");
  expect((await rows())[0].status).toBe("stopped");
});

it("refuses stale mutations and never re-creates a deleted collector", async () => {
  const { s, rule, sequence, target } = await setup();
  const expectedVersion = rule.version;
  await s.call("captureRules.setEnabled", { id: rule.id, enabled: false, expectedVersion });
  await expect(s.call("captureRules.delete", { id: rule.id, expectedVersion })).rejects.toThrow(
    "changed",
  );
  await s.call("captureRules.delete", { id: rule.id });
  await expect(
    s.call("captureRules.save", {
      id: rule.id,
      name: rule.name,
      targetListId: rule.targetListId,
      source: rule.source,
      filter: {},
    }),
  ).rejects.toThrow("not found");
  await s.call("sequences.pause", target);
  await expect(
    s.call("sequences.delete", { ...target, expectedVersion: sequence.version }),
  ).rejects.toThrow("changed");
});
