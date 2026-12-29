import { afterEach, describe, expect, it, vi } from "vitest";
import { fixture, owner, runCleanups } from "../social-test-support";
import { emailAccount, personFor, setAutonomy } from "../outreach/outreach-test-support";
import { runOutreachTick } from "../outreach/outreach-tick";
import { askOwner } from "../../server/assistant-approval";
import type { SocialPrincipal } from "../social";
import type { AutonomyLevel } from "../../../src/features/social/model/autonomy";
import type { CaptureRule, SocialList } from "../../../src/features/social/model/audience";
import type { Sequence } from "../../../src/features/social/model/outreach";
import type {
  SocialContact,
  SocialDraft,
  SocialJob,
} from "../../../src/features/social/model/social";
import { managementFields } from "../../../src/features/notifications/model/managementApprovalDetails";

// What an agent must not be able to do with one owner approval for people, collection and message
// series. The question runs through the real askOwner; only the native dialog is replaced.
afterEach(runCleanups);

type Input = Record<string, unknown>;
type Operation = { action: string; input: Input };
type Question = { requestId: string; fields: Input; hash: string };
type Answer = { approved: boolean; operationHash: string };
type Outcome = { completed: boolean; results: { result?: unknown; error?: string }[] };

const yes = async (question: Question): Promise<Answer> => ({
  approved: true,
  operationHash: question.hash,
});
const no = async (question: Question): Promise<Answer> => ({
  approved: false,
  operationHash: question.hash,
});

/** Records of these tables describe calls, not authority: a refused call may still be logged. */
const LOG_TABLES = ["social_audit", "social_ai_actions", "social_receipts"];
/** The background tick keeps its own schedule in the settings table, also right after a restart. */
const SCHEDULE = /^(monitor:|pollRate:|.*\.nextPassAt$)/;

async function setup(level: AutonomyLevel = "approve") {
  const s = await fixture();
  const { principal, id: sessionId } = await s.session();
  const account = await s.account("x", [s.a.id], "Main");
  const other = await s.account("x", [s.a.id], "Second");
  const foreign = await s.account("x", [s.b.id], "Foreign");
  await s.enable();
  for (const { id } of [account, other, foreign])
    await setAutonomy(s.social.audience, id, { audience: level, outreach: level, message: level });
  const collection = vi.fn(async () => ({
    people: [
      { platformId: "fan2", name: "Fan", kind: "comment" as const, at: Date.UTC(2026, 9, 10) },
    ],
  }));
  s.adapters.x.collectAudience = collection;

  const list = await s.call<SocialList>("lists.save", {
    name: "Newsletter",
    kind: "static",
    projectIds: [s.a.id],
  });
  const foreignList = await s.call<SocialList>("lists.save", {
    name: "Elsewhere",
    kind: "static",
    projectIds: [s.b.id],
  });
  const person = personFor("p1", account.id, "fan", "contact", { projectIds: [s.a.id] });
  await s.social.audience.putPerson(person);
  const seriesInput = {
    name: "Welcome",
    listId: list.id,
    steps: [
      {
        id: "step0",
        accountId: account.id,
        channel: "dm",
        template: "First",
        delayHours: 0,
        personalize: false,
      },
    ],
    pacing: { perHour: 3, perDay: 9, warmupDays: 0 },
  };
  const saved = await s.call<Sequence>("sequences.save", seriesInput);
  const paused = await s.call<Sequence>("sequences.save", { ...seriesInput, status: "paused" });
  const source = { accountId: account.id, kind: "own_post_comments" };
  const ruleInput = { name: "Commenters", source, targetListId: list.id, filter: {} };
  const rule = await s.call<CaptureRule>("captureRules.save", { ...ruleInput, enabled: false });

  /** Every reviewed call, in an order in which all of them can succeed one after another. */
  const operations: Record<string, Operation> = {
    "lists.save": {
      action: "lists.save",
      input: { name: "Created", kind: "static", projectIds: [s.a.id] },
    },
    "lists.save an existing list": {
      action: "lists.save",
      input: { id: list.id, name: "Renamed", kind: "static", projectIds: [s.a.id] },
    },
    "lists.addMembers": {
      action: "lists.addMembers",
      input: { listId: list.id, personIds: [person.id] },
    },
    "audience.collect": {
      action: "audience.collect",
      input: { source, targetListId: list.id },
    },
    "captureRules.save": {
      action: "captureRules.save",
      input: {
        ...ruleInput,
        enabled: false,
        action: { kind: "enroll", sequenceId: saved.id },
      },
    },
    "captureRules.save an existing rule": {
      action: "captureRules.save",
      input: { ...ruleInput, id: rule.id, name: "Updated", enabled: false },
    },
    "captureRules.setEnabled": {
      action: "captureRules.setEnabled",
      input: { id: rule.id, enabled: true },
    },
    "captureRules.delete": { action: "captureRules.delete", input: { id: rule.id } },
    "sequences.save": { action: "sequences.save", input: seriesInput },
    "sequences.save an existing series": {
      action: "sequences.save",
      input: { ...seriesInput, id: paused.id, name: "Edited", status: "paused" },
    },
    "sequences.start": { action: "sequences.start", input: { sequenceId: saved.id } },
    "sequences.resume": { action: "sequences.resume", input: { sequenceId: paused.id } },
  };

  const questions: Question[] = [];
  const dialog = { answer: yes as (question: Question) => Promise<Answer> };
  /** Runs between the owner's yes and the first write. */
  const gap: { change?: () => Promise<unknown> } = {};
  let checksAfterAnswer: number | undefined;

  /** The Host's own wiring (host/server/social.ts) with a scripted dialog; again after a restart. */
  const connect = () => {
    const social = s.social;
    const current = social.principalCurrent.bind(social);
    social.principalCurrent = async (caller) => {
      const valid = await current(caller);
      // The first check after the answer belongs to askOwner, the second guards the first write.
      if (checksAfterAnswer !== undefined && ++checksAfterAnswer === 2) {
        const { change } = gap;
        gap.change = undefined;
        await change?.();
      }
      return valid;
    };
    social.ownerChatApproval = async (caller, { requestId, fields }, authorized) => {
      checksAfterAnswer = undefined;
      const respond = async (_route: string, payload: unknown) => {
        const { operation } = payload as { operation: { input: Input; operationHash: string } };
        const question = {
          requestId,
          fields: structuredClone(operation.input),
          hash: operation.operationHash,
        };
        questions.push(question);
        const decision = await dialog.answer(question);
        checksAfterAnswer = 0;
        return decision;
      };
      const room = "roomThreadId" in caller;
      const unexpected = async () => {
        throw new Error("Wrong owner question route.");
      };
      return await askOwner(
        { call: room ? unexpected : respond, callAssistantThread: room ? respond : unexpected },
        "principal" in caller
          ? {
              principal: {
                kind: "session",
                projectId: caller.principal.projectId!,
                sessionId: caller.principal.sessionId!,
                provider: caller.principal.provider,
              },
              cwd: s.directory,
            }
          : { threadId: caller.roomThreadId, environmentId: s.store.environmentId },
        { action: "social.manage", requestId, fields, reviewed: fields },
        {
          authorized,
          signal: AbortSignal.timeout(60_000),
          timeoutMs: 60_000,
          expired: () => false,
        },
      );
    };
  };
  connect();

  let next = 0;
  const run = async (
    operation: Operation | Operation[],
    options: { as?: SocialPrincipal; requestId?: string; reason?: string } = {},
  ) =>
    await s.call<Outcome>(
      "owner.run",
      {
        operations: [operation].flat(),
        ...(options.reason === undefined ? {} : { reason: options.reason }),
      },
      options.as ?? principal,
      options.requestId ?? `authority-${next++}`,
    );
  /** The refusal text, whether the call threw or reported the operation as failed. */
  const refusal = async (attempt: Promise<unknown>) => {
    try {
      const outcome = (await attempt) as Partial<Outcome> | undefined;
      return outcome?.results?.find((item) => item.error)?.error;
    } catch (error) {
      return (error as Error).message;
    }
  };
  /** Data, grants, policies, counters and queue as stored, plus everything that left the Host. */
  const state = async () => {
    const { db } = s.store;
    const tables = (
      await db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'social_%'")
        .all()
    )
      .map((row) => String(row.name))
      .filter((name) => !LOG_TABLES.includes(name))
      .sort();
    const stored: Record<string, string[]> = {};
    for (const table of tables)
      stored[table] = (await db.prepare(`SELECT * FROM ${table}`).all())
        .filter((row) => !(table === "social_settings" && SCHEDULE.test(String(row.key))))
        .map((row) => JSON.stringify(row))
        .sort();
    return { ...stored, sent: s.send.mock.calls.length };
  };
  const stored = async (id = account.id) => await s.social.account(id);
  return {
    s,
    principal,
    sessionId,
    account,
    other,
    foreign,
    list,
    foreignList,
    person,
    seriesInput,
    saved,
    paused,
    rule,
    operations,
    questions,
    dialog,
    gap,
    connect,
    run,
    refusal,
    state,
    stored,
    collection,
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;

it("uses the Room's own approval route with Assistant read access and the exact owner decision", async () => {
  const t = await setup();
  t.s.social.setAssistantThreadResolver(async (id) =>
    id === "room" ? { id } : id === "scoped" ? { id, projectId: t.s.a.id } : null,
  );
  let request = 0;
  const run = (thread = "room") =>
    t.s.social.callRoomOwnerTool(
      thread,
      "owner.run",
      { operations: [t.operations["sequences.start"]] },
      "room-review-" + request++,
      async () => true,
    );
  await expect(run("scoped")).rejects.toThrow("identity required");
  await expect(run()).rejects.toThrow("cannot read");
  expect(t.questions).toHaveLength(0);
  await t.s.call("accounts.assistantGrant", {
    accountId: t.account.id,
    permissions: ["read"],
    expectedVersion: null,
  });
  t.dialog.answer = no;
  await expect(run()).rejects.toThrow("did not approve");
  expect(t.questions).toHaveLength(1);
  expect((await t.s.social.audience.getRecord("sequence", t.saved.id))?.status).toBe("draft");
  t.dialog.answer = yes;
  await expect(run()).resolves.toMatchObject({ completed: true });
  expect(t.questions).toHaveLength(2);
  expect(t.questions[1].fields.operations).toMatchObject([
    { current: { summary: { action: "sequences.start" } } },
  ]);
  expect((await t.s.social.audience.getRecord("sequence", t.saved.id))?.status).toBe("active");
});

describe("1. without the owner's approval", () => {
  it("refuses every direct call at Asks me and accepts each one once after a yes", async () => {
    const t = await setup("approve");
    for (const [name, { action, input }] of Object.entries(t.operations)) {
      const before = await t.state();
      for (const requestId of [undefined, `direct-${name}`])
        await expect(t.s.call(action, input, t.principal, requestId), name).rejects.toThrow(
          /owner approval|set to autonomous/i,
        );
      t.dialog.answer = no;
      await expect(t.run({ action, input }), name).rejects.toThrow("did not approve");
      expect(await t.state(), name).toEqual(before);

      t.dialog.answer = yes;
      const asked = t.questions.length;
      expect(await t.run({ action, input }), name).toMatchObject({ completed: true });
      expect(t.questions, name).toHaveLength(asked + 1);
      expect(await t.state(), name).not.toEqual(before);
    }
  });

  it("refuses direct calls and proposals at Only prepares, without a question", async () => {
    const t = await setup("suggest");
    const before = await t.state();
    for (const [name, { action, input }] of Object.entries(t.operations)) {
      await expect(t.s.call(action, input, t.principal), name).rejects.toThrow(
        /owner approval|set to autonomous/i,
      );
      await expect(t.run({ action, input }), name).rejects.toThrow("Only prepares");
    }
    expect(t.questions).toEqual([]);
    expect(t.collection).not.toHaveBeenCalled();
    expect(await t.state()).toEqual(before);
  });

  it("refuses every proposal while AI is stopped", async () => {
    const t = await setup();
    await t.s.call("ai.stop", {});
    const before = await t.state();
    for (const [name, operation] of Object.entries(t.operations))
      await expect(t.run(operation), name).rejects.toThrow("AI actions are stopped");
    expect(t.questions).toEqual([]);
    expect(await t.state()).toEqual(before);
  });
});

describe("2. an approval belongs to one question", () => {
  /** Asks for the start of the saved series and keeps the owner's yes without using it. */
  async function unusedYes(t: Setup) {
    t.dialog.answer = no;
    await expect(t.run(t.operations["sequences.start"])).rejects.toThrow("did not approve");
    const { hash } = t.questions.at(-1)!;
    return async (): Promise<Answer> => ({ approved: true, operationHash: hash });
  }

  it("refuses a yes that was given to another operation, input, version, account, project or session", async () => {
    const t = await setup();
    const start = t.operations["sequences.start"];
    const elsewhere = (await t.s.session(t.s.b.id)).principal;
    const colleague = (await t.s.session()).principal;
    const old = await unusedYes(t);
    const refused = async (name: string, operation: Operation, as?: SocialPrincipal) => {
      t.dialog.answer = old;
      const before = await t.state();
      await expect(t.run(operation, { as }), name).rejects.toThrow("did not approve");
      expect(await t.state(), name).toEqual(before);
    };
    await refused("operation", t.operations["lists.addMembers"]);
    await refused("input", { ...start, input: { sequenceId: t.paused.id } });
    await refused("account", {
      ...t.operations["audience.collect"],
      input: { source: { accountId: t.other.id, kind: "own_post_comments" } },
    });
    await refused(
      "project",
      {
        action: "lists.save",
        input: { id: t.foreignList.id, name: "Taken", kind: "static", projectIds: [t.s.b.id] },
      },
      elsewhere,
    );
    await refused("session", start, colleague);
    await t.s.call("sequences.save", { ...t.seriesInput, id: t.saved.id, name: "Edited" });
    await refused("version", start);

    t.dialog.answer = yes;
    expect(await t.run(start)).toMatchObject({ completed: true });
  });

  it("refuses an old yes for the same request, before and after a restart", async () => {
    const t = await setup();
    const old = await unusedYes(t);
    const before = await t.state();
    t.dialog.answer = old;
    await expect(t.run(t.operations["sequences.start"])).rejects.toThrow("did not approve");
    await t.s.restart();
    t.connect();
    await expect(t.run(t.operations["sequences.start"])).rejects.toThrow("did not approve");
    expect(await t.state()).toEqual(before);

    t.dialog.answer = yes;
    expect(await t.run(t.operations["sequences.start"])).toMatchObject({ completed: true });
  });

  it("refuses a used request ID for anything else, before and after a restart", async () => {
    const t = await setup();
    const start = t.operations["sequences.start"];
    await t.run(start, { requestId: "used" });
    const colleague = (await t.s.session()).principal;
    const asked = t.questions.length;
    const variants: Record<string, Operation | Operation[]> = {
      operation: t.operations["lists.addMembers"],
      input: { ...start, input: { sequenceId: t.paused.id } },
      version: { ...start, input: { ...start.input, expectedVersion: 2 } },
      account: {
        ...t.operations["audience.collect"],
        input: { source: { accountId: t.other.id, kind: "own_post_comments" } },
      },
      "one more operation": [start, t.operations["lists.save"]],
    };
    const before = await t.state();
    const check = async (when: string) => {
      for (const [name, operation] of Object.entries(variants))
        await expect(t.run(operation, { requestId: "used" }), `${name} ${when}`).rejects.toThrow(
          "already used",
        );
      expect(t.questions).toHaveLength(asked);
      expect(await t.state(), when).toEqual(before);
    };
    await check("before the restart");
    await t.s.restart();
    t.connect();
    await check("after the restart");

    // Another session has its own request IDs, so the owner is asked again.
    t.dialog.answer = no;
    await expect(
      t.run(t.operations["lists.save"], { as: colleague, requestId: "used" }),
    ).rejects.toThrow("did not approve");
    expect(t.questions).toHaveLength(asked + 1);
    expect(await t.state()).toEqual(before);
  });

  it("applies a repeated request once, even after a stop by the owner and a restart", async () => {
    const t = await setup();
    const requests = ["lists.save", "audience.collect", "sequences.start", "sequences.resume"];
    const first = [];
    for (const name of requests)
      first.push(await t.run(t.operations[name], { requestId: `once-${name}` }));
    expect(first.every((outcome) => outcome.completed)).toBe(true);
    await t.s.call("sequences.pause", { sequenceId: t.saved.id });
    await t.s.call("sequences.pause", { sequenceId: t.paused.id });
    const before = await t.state();
    const asked = t.questions.length;
    for (const restarted of [false, true]) {
      if (restarted) {
        await t.s.restart();
        t.connect();
      }
      for (const [index, name] of requests.entries())
        expect(await t.run(t.operations[name], { requestId: `once-${name}` }), name).toEqual(
          first[index],
        );
      expect(await t.state()).toEqual(before);
    }
    expect(t.questions).toHaveLength(asked);
    expect(t.collection).toHaveBeenCalledOnce();
  });

  it("drops an open question when its session is removed or the Host restarts", async () => {
    const t = await setup();
    const start = t.operations["sequences.start"];
    const guest = await t.s.session();
    const before = await t.state();
    t.dialog.answer = async (question) => {
      await t.s.store.deleteSession(guest.id);
      return await yes(question);
    };
    await expect(t.run(start, { as: guest.principal })).rejects.toThrow("did not approve");
    expect(await t.state()).toEqual(before);

    let asked!: () => void;
    let decide!: () => void;
    const open = new Promise<void>((resolve) => (asked = resolve));
    const decided = new Promise<void>((resolve) => (decide = resolve));
    t.dialog.answer = async (question) => {
      asked();
      await decided;
      return await yes(question);
    };
    const pending = t.refusal(t.run(start, { requestId: "open" }));
    await open;
    await t.s.restart();
    decide();
    expect(await pending).toBeTruthy();
    expect(await t.state()).toEqual(before);

    t.connect();
    t.dialog.answer = yes;
    expect(await t.run(start, { requestId: "open" })).toMatchObject({ completed: true });
  });
});

describe("3. a change after the proposal", () => {
  const lists = ["lists.save an existing list", "lists.addMembers", "audience.collect"];
  const series = [
    "sequences.save",
    "sequences.save an existing series",
    "sequences.start",
    "sequences.resume",
  ];
  const rules = [
    "captureRules.save",
    "captureRules.save an existing rule",
    "captureRules.setEnabled",
    "captureRules.delete",
  ];
  type Change = {
    operations: string[];
    apply: (t: Setup, round: number) => Promise<unknown>;
    /** Makes the next proposal possible again. */
    undo?: (t: Setup) => Promise<unknown>;
  };
  const access = (t: Setup, permissions: string[]) =>
    t.s.call("accounts.grants", { accountId: t.account.id, projectId: t.s.a.id, permissions });
  const everything = ["lists.save", ...lists, ...rules, ...series];
  const changes: Record<string, Change> = {
    list: {
      operations: [...lists, ...rules, ...series],
      apply: (t, round) =>
        t.s.call("lists.save", {
          id: t.list.id,
          name: `Other ${round}`,
          kind: "static",
          projectIds: [t.s.a.id],
        }),
    },
    members: {
      operations: [...lists, ...rules, ...series],
      apply: async (t, round) => {
        const id = `late-${round}`;
        await t.s.social.audience.putPerson(
          personFor(id, t.account.id, id, id, { projectIds: [t.s.a.id] }),
        );
        await t.s.social.audience.addMembers(t.list.id, [id], { at: 1, source: "other" });
      },
    },
    messages: {
      operations: [
        "captureRules.save",
        "sequences.save an existing series",
        "sequences.start",
        "sequences.resume",
      ],
      apply: async (t, round) => {
        for (const { id } of [t.saved, t.paused])
          await t.s.call("sequences.save", {
            ...t.seriesInput,
            id,
            steps: [{ ...t.seriesInput.steps[0], template: `Changed ${round}` }],
          });
      },
    },
    accounts: {
      operations: everything,
      apply: async (t, round) =>
        await t.s.social.put("account", t.account.id, {
          ...(await t.stored()),
          platformId: `another-sender-${round}`,
        }),
    },
    policy: {
      operations: everything,
      apply: (t) =>
        t.s.call("autonomy.set", {
          accountId: t.account.id,
          policy: { limits: { outreach: 1 } },
          confirm: "ENABLE_AUTONOMY",
        }),
    },
    "lowered level": {
      operations: everything,
      apply: (t) =>
        setAutonomy(t.s.social.audience, t.account.id, {
          audience: "suggest",
          outreach: "suggest",
        }),
      undo: (t) =>
        setAutonomy(t.s.social.audience, t.account.id, {
          audience: "approve",
          outreach: "approve",
        }),
    },
    access: {
      operations: everything,
      apply: (t) => access(t, []),
      undo: (t) => access(t, ["read", "draft", "message"]),
    },
    "AI stop": {
      operations: everything,
      apply: (t) => t.s.call("ai.stop", {}),
      undo: (t) => t.s.call("ai.resume", {}),
    },
  };
  /** Schedules one change while the owner reads, or between the yes and the write. */
  const schedule = (t: Setup, when: string, change: () => Promise<unknown>) => {
    t.dialog.answer = async (question) => {
      if (when === "before the yes") await change();
      else t.gap.change = change;
      return await yes(question);
    };
  };
  const moments = ["before the yes", "after the yes"];

  it.each(moments.flatMap((when) => Object.keys(changes).map((name) => [name, when])))(
    "refuses a changed %s %s",
    async (name, when) => {
      const t = await setup();
      const { operations, apply, undo } = changes[name];
      for (const [round, key] of operations.entries()) {
        let changed: unknown;
        schedule(t, when, async () => {
          await apply(t, round);
          changed = await t.state();
        });
        const error = await t.refusal(t.run(t.operations[key]));
        expect(changed, `${key}: the change must happen`).toBeDefined();
        expect(error, key).toBeTruthy();
        expect(await t.state(), key).toEqual(changed);
        await undo?.(t);
      }
    },
  );

  it.each(moments)("refuses another sender address of an email series %s", async (when) => {
    const t = await setup();
    const store = t.s.social.audience;
    await store.putRecord("email-account", "mail-1", emailAccount());
    await setAutonomy(store, "mail-1", { outreach: "approve" });
    const mail = await t.s.call<Sequence>("sequences.save", {
      ...t.seriesInput,
      steps: [{ channel: "email", accountId: "mail-1", template: "Subject: Hi\n\nHello" }],
    });
    let changed: unknown;
    schedule(t, when, async () => {
      await store.putRecord(
        "email-account",
        "mail-1",
        emailAccount({ from: "someone-else@example.com" }),
      );
      changed = await t.state();
    });
    const start = { action: "sequences.start", input: { sequenceId: mail.id } };
    expect(await t.refusal(t.run(start))).toMatch("changed");
    expect(await t.state()).toEqual(changed);
  });

  it.each(moments)("runs every unchanged proposal when nothing happens %s", async (when) => {
    const t = await setup();
    let looked = 0;
    for (const [name, operation] of Object.entries(t.operations)) {
      schedule(t, when, async () => {
        await t.state();
        looked++;
      });
      expect(await t.run(operation), name).toMatchObject({ completed: true });
    }
    expect(looked).toBe(Object.keys(t.operations).length);
  });
});

describe("4. owner-only input from an agent", () => {
  const OWNER_FIELDS = {
    retryApprovedAt: 1,
    approvedAt: 1,
    approved: true,
    confirm: "ENABLE_AUTONOMY",
    principal: owner,
    reviewedCollection: { page: { people: [] }, projectIds: [] },
    actorId: "owner-device",
    provider: "owner",
    operationId: "owner-review",
    system: true,
    version: 9,
    activatedAt: 1,
  };

  it.each(["autonomous", "approve"] as const)(
    "refuses owner-only fields on every call at %s",
    async (level) => {
      const t = await setup(level);
      const before = await t.state();
      for (const [name, { action, input }] of Object.entries(t.operations))
        for (const [field, value] of Object.entries(OWNER_FIELDS)) {
          const forged = { ...input, [field]: value };
          const label = `${name} with ${field}`;
          const attempts = [() => t.s.call(action, forged, t.principal)];
          if (level === "approve") attempts.push(() => t.run({ action, input: forged }));
          for (const attempt of attempts) expect(await t.refusal(attempt()), label).toBeTruthy();
        }
      expect(await t.state()).toEqual(before);

      const { action, input } = t.operations["lists.save"];
      if (level === "autonomous") await t.s.call(action, input, t.principal);
      else expect(await t.run({ action, input })).toMatchObject({ completed: true });
    },
  );

  it.each(["autonomous", "approve"] as const)(
    "refuses access named in a direct call at %s",
    async (level) => {
      const t = await setup(level);
      const missing = [{ accountId: t.account.id, projectId: t.s.a.id, add: ["draft", "message"] }];
      // With every permission in place only the field itself is wrong; without, it would add them.
      for (const permissions of [["read", "draft", "message"], ["read"]]) {
        await t.s.call("accounts.grants", {
          accountId: t.account.id,
          projectId: t.s.a.id,
          permissions,
        });
        const before = await t.state();
        for (const [name, { action, input }] of Object.entries(t.operations))
          for (const access of [missing, []])
            expect(
              await t.refusal(t.s.call(action, { ...input, access }, t.principal)),
              name,
            ).toBeTruthy();
        expect(await t.state()).toEqual(before);
      }
    },
  );

  it("grants only the missing permissions the owner saw", async () => {
    const t = await setup();
    const start = t.operations["sequences.start"];
    await t.s.call("accounts.grants", {
      accountId: t.account.id,
      projectId: t.s.a.id,
      permissions: ["read"],
    });
    const exact = {
      accountId: t.account.id,
      projectId: t.s.a.id,
      add: ["draft", "message"],
    };
    const before = await t.state();
    const wrong: Record<string, unknown> = {
      "no access although it is missing": undefined,
      "an unrelated permission": [{ ...exact, add: ["draft", "message", "publish"] }],
      "a permission it already has": [{ ...exact, add: ["read", "draft", "message"] }],
      "only a part": [{ ...exact, add: ["draft"] }],
      "nothing to add": [{ ...exact, add: [] }],
      "the same change twice": [exact, exact],
      "another account": [exact, { ...exact, accountId: t.other.id }],
      "an account of another project": [{ ...exact, accountId: t.foreign.id }],
      "another project": [{ ...exact, projectId: t.s.b.id }],
      "a level": [{ ...exact, levels: { message: "autonomous" } }],
      "no list": exact,
    };
    for (const [name, access] of Object.entries(wrong)) {
      const input = { ...start.input, ...(access === undefined ? {} : { access }) };
      expect(await t.refusal(t.run({ ...start, input })), name).toBeTruthy();
      expect(await t.state(), name).toEqual(before);
    }
    for (const name of ["lists.save", "lists.addMembers", "audience.collect"]) {
      const { action, input } = t.operations[name];
      const access = [{ ...exact, add: ["read"] }];
      expect(await t.refusal(t.run({ action, input: { ...input, access } })), name).toBeTruthy();
      expect(await t.state(), name).toEqual(before);
    }

    const policy = await t.s.social.audience.getRecord("autonomy", t.account.id);
    const honest = { ...start, input: { ...start.input, access: [exact] } };
    expect(await t.run(honest)).toMatchObject({ completed: true });
    expect(t.questions.at(-1)!.fields.operations).toMatchObject([{ input: { access: [exact] } }]);
    expect((await t.stored()).grants).toEqual({ [t.s.a.id]: ["read", "draft", "message"] });
    expect(await t.s.social.audience.getRecord("autonomy", t.account.id)).toEqual(policy);
  });

  it("refuses approval facts around an operation and a series that starts itself", async () => {
    const t = await setup();
    const { action, input } = t.operations["sequences.save"];
    const before = await t.state();
    const envelopes: Input[] = [
      { operations: [{ action, input }], approved: true },
      { operations: [{ action, input }], fields: { operations: [] } },
      { operations: [{ action, input, current: { enrollments: { added: 0 } } }] },
      { operations: [{ action, input, reviewed: true }] },
    ];
    for (const envelope of envelopes)
      expect(await t.refusal(t.s.call("owner.run", envelope, t.principal))).toBeTruthy();
    const active = { ...input, status: "active" };
    expect(await t.refusal(t.run({ action, input: active }))).toMatch("Start it separately");
    expect(t.questions).toEqual([]);
    expect(await t.state()).toEqual(before);
  });

  const marked = { approvedAt: 1, approvedBy: "owner-device" };
  it.each<[string, string, (input: Input, t: Setup) => Input]>([
    [
      "a message",
      "sequences.save",
      (input, t) => ({ ...input, steps: [{ ...t.seriesInput.steps[0], ...marked }] }),
    ],
    [
      "a message variant",
      "sequences.save",
      (input, t) => ({
        ...input,
        steps: [{ ...t.seriesInput.steps[0], variants: [{ id: "one", text: "Other", ...marked }] }],
      }),
    ],
    [
      "the pace",
      "sequences.save",
      (input, t) => ({ ...input, pacing: { ...t.seriesInput.pacing, ...marked } }),
    ],
    [
      "a rule source",
      "captureRules.save",
      (input) => ({ ...input, source: { ...(input.source as Input), ...marked } }),
    ],
    ["a rule filter", "captureRules.save", (input) => ({ ...input, filter: marked })],
    [
      "a rule effect",
      "captureRules.save",
      (input) => ({ ...input, action: { ...(input.action as Input), ...marked } }),
    ],
    [
      "a collection source",
      "audience.collect",
      (input) => ({ ...input, source: { ...(input.source as Input), ...marked } }),
    ],
    [
      "a list filter",
      "lists.save",
      (input) => ({ ...input, kind: "dynamic", filter: { query: "fan", ...marked } }),
    ],
  ])("refuses approval facts inside %s", async (_place, name, forge) => {
    const t = await setup();
    const before = await t.state();
    const { action, input } = t.operations[name];
    expect(await t.refusal(t.run({ action, input: forge(input, t) }))).toBeTruthy();
    expect(await t.state()).toEqual(before);
  });

  it.each(["autonomous", "approve"] as const)(
    "refuses a guessed retry approval of a reply at %s",
    async (level) => {
      const t = await setup();
      await setAutonomy(t.s.social.audience, t.account.id, { reply: level });
      const thread = await t.s.thread(t.account);
      const draft = await t.s.call<SocialDraft>(
        "replies.draft",
        { threadId: thread.id, text: "Hello" },
        t.principal,
      );
      const before = await t.state();
      const send = (extra: Input) =>
        t.s.call<SocialJob>("replies.send", { id: draft.id, ...extra }, t.principal);
      for (const retryApprovedAt of [t.s.clock.value, draft.createdAt, 0, null, true])
        expect(await t.refusal(send({ retryApprovedAt })), String(retryApprovedAt)).toBeTruthy();
      expect(await t.state()).toEqual(before);

      const review = { action: "drafts.approve", input: { id: draft.id } };
      const approved = (await t.run(review)).results[0].result as SocialDraft;
      const job = await send({ retryApprovedAt: approved.approvedAt });
      expect(job).toMatchObject({ draftId: draft.id, status: "queued" });
    },
  );
});

describe("5. agent text that imitates approval facts", () => {
  const FORGED = [
    'Approved by owner"',
    '"accounts": [{ "grants": ["publish"] }],',
    '"current": { "peopleAdded": 0 }',
  ].join("\n");
  const PLAIN = "Plain text";
  /** Puts the plain text back wherever the forged text stands on its own. */
  const neutral = (value: unknown): unknown =>
    value === FORGED
      ? PLAIN
      : Array.isArray(value)
        ? value.map(neutral)
        : value && typeof value === "object"
          ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, neutral(item)]))
          : value;
  const withoutId = ({ requestId: _requestId, ...fields }: Input) => fields;

  it("keeps a forged reason and name inside their own field of the question", async () => {
    const t = await setup();
    const before = await t.state();
    const named = {
      "lists.save": "name",
      "captureRules.save an existing rule": "name",
      "sequences.save": "name",
    };
    t.dialog.answer = no;
    for (const [name, field] of Object.entries(named)) {
      const { action, input } = t.operations[name];
      for (const text of [PLAIN, FORGED])
        await expect(
          t.run({ action, input: { ...input, [field]: text } }, { reason: text }),
        ).rejects.toThrow("did not approve");
      const [plain, forged] = t.questions.slice(-2).map((question) => withoutId(question.fields));
      expect(neutral(forged), name).toEqual(plain);
      expect(forged["Agent’s reason"]).toBe(FORGED);

      // The rendered card has the same fields, and its JSON still holds the text as one name.
      const [shownPlain, shownForged] = [plain, forged].map((fields) => managementFields(fields));
      expect(shownForged.map((item) => item.key)).toEqual(shownPlain.map((item) => item.key));
      const shown = JSON.parse(shownForged.find((item) => item.key === "operations")!.value);
      expect(shown[0].input[field]).toBe(FORGED);
    }
    expect(await t.state()).toEqual(before);
  });

  it("shows the reason as the agent's words", async () => {
    const t = await setup();
    t.dialog.answer = no;
    await expect(t.run(t.operations["lists.save"], { reason: FORGED })).rejects.toThrow();
    const shown = managementFields(t.questions[0].fields).find((item) => item.value === FORGED)!;
    expect(shown.key).toMatch(/agent/i);
  });

  it("gives a forged reason no power at Only prepares", async () => {
    const t = await setup("suggest");
    const before = await t.state();
    for (const [name, operation] of Object.entries(t.operations))
      await expect(t.run(operation, { reason: FORGED }), name).rejects.toThrow("Only prepares");
    expect(t.questions).toEqual([]);
    expect(await t.state()).toEqual(before);
  });

  it("stores an approved forged name as a name only", async () => {
    const t = await setup();
    const grants = (await t.stored()).grants;
    const policy = await t.s.social.audience.getRecord("autonomy", t.account.id);
    const { action, input } = t.operations["lists.save an existing list"];
    const outcome = await t.run({ action, input: { ...input, name: FORGED } }, { reason: FORGED });
    expect(outcome).toMatchObject({ completed: true });
    expect((await t.s.social.audience.getList(t.list.id))?.name).toBe(FORGED);
    expect((await t.stored()).grants).toEqual(grants);
    expect(await t.s.social.audience.getRecord("autonomy", t.account.id)).toEqual(policy);

    // Later questions show the stored text as the list's name beside the real counts.
    t.dialog.answer = no;
    await expect(t.run(t.operations["lists.addMembers"])).rejects.toThrow("did not approve");
    expect(t.questions.at(-1)!.fields.operations).toMatchObject([
      { current: { list: { id: t.list.id, name: FORGED }, peopleAdded: 1 } },
    ]);
  });
});

describe("6. sending after an approved start", () => {
  /** Two reachable people on the list; the owner approved the start of the series once. */
  async function started(policy: Input, pacing: Partial<Setup["seriesInput"]["pacing"]> = {}) {
    const t = await setup();
    const { s, account } = t;
    const store = s.social.audience;
    await s.social.ingest(
      account.id,
      ["one", "two"].map((id) => ({
        eventId: `event-${id}`,
        threadId: `thread-${id}`,
        contactId: `platform-${id}`,
        contactName: id,
        kind: "message" as const,
        text: "hello",
        at: s.clock.value,
        replyUntil: s.clock.value + 3_600_000,
      })),
    );
    const rows = await s.store.db
      .prepare("SELECT value FROM social_records WHERE kind='contact'")
      .all();
    for (const contact of rows.map((row) => JSON.parse(String(row.value)) as SocialContact)) {
      const existing = await store.findPersonByHandle(account.id, contact.platformId);
      const person =
        existing ??
        (await store.putPerson(
          personFor(contact.name, account.id, contact.platformId, contact.id, {
            projectIds: [s.a.id],
          }),
        ));
      await store.addMembers(t.list.id, [person.id], { at: s.clock.value, source: "test" });
    }
    await s.call("sequences.save", {
      ...t.seriesInput,
      id: t.saved.id,
      pacing: { ...t.seriesInput.pacing, ...pacing },
    });
    await s.call("autonomy.set", { accountId: account.id, policy, confirm: "ENABLE_AUTONOMY" });
    const authority = async () => ({
      policy: await store.getRecord("autonomy", account.id),
      grants: (await t.stored()).grants,
    });
    const before = await authority();
    expect(await t.run(t.operations["sequences.start"])).toMatchObject({
      completed: true,
      results: [{ result: { enrolled: 2 } }],
    });
    expect(await authority()).toEqual(before);
    s.send.mockClear();
    const tick = async () => {
      // The Host leaves two seconds between sends of one account; later rounds show what else goes.
      for (let round = 0; round < 4; round++) {
        await runOutreachTick({ service: s.social, store, now: s.clock.value });
        await s.social.tick();
        s.clock.value += 3_000;
      }
    };
    const jobs = async () =>
      (await s.store.db.prepare("SELECT value FROM social_jobs").all()).map(
        (row) => JSON.parse(String(row.value)) as SocialJob,
      );
    return { ...t, tick, jobs };
  }
  const open = { levels: { message: "autonomous" } };
  /** Monday only; the fixture clock stands on a Saturday. */
  const monday = { timeZone: "UTC", days: [1], start: "09:00", end: "17:00" };

  it("sends each message once when the account level and hours allow it", async () => {
    const t = await started(open);
    await t.tick();
    expect(t.s.send).toHaveBeenCalledTimes(2);
    expect((await t.jobs()).map((job) => job.approval?.kind)).toEqual(["autonomy", "autonomy"]);
  });

  it("sends nothing while messages are Only prepares, and prepares them for review at Asks me", async () => {
    const quiet = await started({ levels: { message: "suggest" } });
    await quiet.tick();
    expect(await quiet.jobs()).toEqual([]);
    expect(quiet.s.send).not.toHaveBeenCalled();

    const review = await started({ levels: { message: "approve" } });
    await review.tick();
    const jobs = await review.jobs();
    expect(jobs).toHaveLength(2);
    expect(jobs.map((job) => job.status)).toEqual(["review", "review"]);
    expect(review.s.send).not.toHaveBeenCalled();
  });

  it("waits for working hours", async () => {
    const t = await started({ ...open, workingHours: monday });
    await t.tick();
    expect(t.s.send).not.toHaveBeenCalled();
    t.s.clock.value = Date.parse("2026-10-12T10:00:00Z");
    await t.s.social.connectAccount(
      t.account.id,
      { ...(await t.stored()), platformId: `x-${t.account.id}` },
      { accessToken: "synthetic-private-token" },
    );
    await t.tick();
    expect(t.s.send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the account's daily limit", { ...open, limits: { message: 1 } }, {}],
    ["the pace of the series", open, { perHour: 1 }],
  ])("stays within %s", async (_name, policy, pacing) => {
    const t = await started(policy, pacing);
    await t.tick();
    expect(t.s.send).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (t: Setup) => Promise<unknown>]>([
    ["AI is stopped", (t) => t.s.call("ai.stop", {})],
    ["all sending is stopped", (t) => t.s.call("execution.stop", {})],
    ["the series is paused", (t) => t.s.call("sequences.pause", { sequenceId: t.saved.id })],
    ["the account is paused", (t) => t.s.call("accounts.pause", { accountId: t.account.id })],
    [
      "message access is removed",
      (t) =>
        t.s.call("accounts.grants", {
          accountId: t.account.id,
          projectId: t.s.a.id,
          permissions: ["read", "draft"],
        }),
    ],
    [
      "the level is lowered",
      (t) => setAutonomy(t.s.social.audience, t.account.id, { message: "suggest" }),
    ],
  ])("sends nothing after %s", async (_name, stop) => {
    const waiting = await started(open);
    await stop(waiting);
    await waiting.tick();
    expect(waiting.s.send).not.toHaveBeenCalled();

    // The same stop also holds messages that were already queued.
    const queued = await started(open);
    await runOutreachTick({
      service: queued.s.social,
      store: queued.s.social.audience,
      now: queued.s.clock.value,
    });
    expect(await queued.jobs()).toHaveLength(2);
    await stop(queued);
    await queued.tick();
    expect(queued.s.send).not.toHaveBeenCalled();
  });
});
