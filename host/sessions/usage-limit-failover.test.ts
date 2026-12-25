import { afterEach, expect, it, vi } from "vitest";
import type { HostModelCatalog } from "../../src/features/connections/model/protocol";
import { RESUME_PROMPT } from "../../src/features/sessions/model/userPromptText";
import type { ModelRoutingService } from "../domains/model-routing/ports";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { HostLimits } from "../limits";
import { saveOperatorLimit } from "../operator/operator-limit";
import type { HostProviderAccountCatalog } from "../providers/provider-accounts";
import type { UsageLimitsReport } from "../usage/limits-report";
import { createUsageLimitFailover, type UsageLimitFailoverPorts } from "./usage-limit-failover";

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

const account = (id: string, kind?: "personal" | "work") => ({
  id,
  label: id === "default" ? "Host default" : `Account ${id}`,
  color: "#000000",
  ...(kind ? { kind } : {}),
});
const accounts: HostProviderAccountCatalog = {
  codex: [account("default"), account("work")],
};
const reading = (leftPercent: number) => ({
  usedPercent: 100 - leftPercent,
  leftPercent,
  regainPercent: 100 - leftPercent,
  windowMinutes: 300,
  resetsAt: null,
  timeLeftPercent: null,
  pace: null,
});
const report = (left: Record<string, number>): UsageLimitsReport => ({
  environmentId: "test",
  sampledAt: 0,
  source: "host-provider-api",
  providers: [
    {
      provider: "codex",
      cards: [
        {
          key: "session",
          kind: "session",
          model: null,
          best: reading(100),
          accounts: Object.entries(left).map(([id, percent]) => ({
            ...account(id),
            reading: reading(percent),
          })),
        },
      ],
      accounts: Object.keys(left).map((id) => ({
        ...account(id),
        status: "ok" as const,
        error: null,
        resetCredits: null,
      })),
    },
  ],
});
const catalog = {
  models: {
    codex: [{ id: "codex:test", harness: "codex", name: "Test", settings: [] }],
    claude: [{ id: "claude:next", harness: "claude", name: "Next", settings: [] }],
  },
  errors: {},
} as unknown as HostModelCatalog;
const noRouting = {
  get: async () => ({ entries: [] }),
  status: async () => [],
  resolve: async () => ({ ok: false, reason: "notConfigured", skipped: [] }),
} as unknown as ModelRoutingService;

/** A chat on account `work` whose first turn just stopped at a usage limit. */
async function limitedChat(
  mode: "off" | "account" | "order",
  overrides: Partial<UsageLimitFailoverPorts> = {},
  modelSettings: Record<string, string> = {},
) {
  const fixture = await setup();
  const { engine, store, id, turns, waitForTurnStart } = fixture;
  const stored = await store.session(id);
  await store.save(
    {
      ...stored,
      revision: stored.revision + 1,
      session: {
        ...stored.session,
        providerAccountId: "work",
        modelSettings: { ...stored.session.modelSettings, ...modelSettings },
      },
    },
    { type: "test.account" },
  );
  await new HostLimits(store).save({
    agentDefaults: { usageLimitFailover: mode },
    expectedAgentDefaultsVersion: 0,
  });
  const receipt = await engine.command({
    type: "send",
    commandId: "first",
    sessionId: id,
    text: "Work",
    resumeAtReset: false,
  });
  await waitForTurnStart();
  turns[0]!.input.onEvent({ type: "usage.limited", resetsAt: Date.now() + 3_600_000 });
  turns[0]!.finish();
  await engine.waitForRun(id, receipt.runId);
  const failover = createUsageLimitFailover({
    engine,
    withWriters: (_id, run) => run(),
    workRecords: async () => [],
    accounts: async () => accounts,
    limits: async () => report({ default: 40, work: 0 }),
    models: async () => catalog,
    routing: () => noRouting,
    ...overrides,
  });
  return { ...fixture, failover };
}

const notes = (blocks: { role: string; text?: string }[]) =>
  blocks.filter((block) => block.role === "system").map((block) => block.text);

it("keeps a model-credit refusal on its selected account for an explicit model change", async () => {
  const { failover, store, id, provider } = await limitedChat("account");
  const value = await store.session(id);
  await store.save(
    {
      ...value,
      revision: value.revision + 1,
      session: { ...value.session, usageLimit: { reason: "model-credits" } },
    },
    { type: "test.model-credits" },
  );
  await failover.settled(id, {});
  expect(provider.send).toHaveBeenCalledTimes(1);
  expect((await store.session(id)).session.providerAccountId).toBe("work");
});

it("moves to another account with quota and resumes there once", async () => {
  const { failover, store, id, turns, waitForTurnStart, provider } = await limitedChat("account");

  await failover.settled(id, {});
  await waitForTurnStart(2);

  expect(provider.send).toHaveBeenCalledTimes(2);
  expect(turns[1]!.input.text).toContain(RESUME_PROMPT);
  const { session } = await store.session(id);
  expect(session.providerAccountId).toBeUndefined();
  expect(session.usageLimit).toBeUndefined();
  expect(notes(session.blocks)).toContain("Continuing on Host default · Test.");
  turns[1]!.finish();
});

it("does not continue an Operator message's work with more access than was approved", async () => {
  const { failover, store, id, provider } = await limitedChat("account");
  const value = await store.session(id);
  const sender = { ...value.session, id: "sender" };
  expect(await saveOperatorLimit(store, sender, value.session, "op")).toBe(true);
  const author = {
    kind: "conversation",
    id: "sender",
    name: "Sender",
    reason: "message",
    operationId: "op",
  } as const;
  await store.save(
    {
      ...value,
      revision: value.revision + 1,
      session: {
        ...value.session,
        // The owner raised it after the limit stopped the turn.
        runtimeMode: "full-access",
        blocks: value.session.blocks.map((block) =>
          block.role === "user" ? { ...block, author } : block,
        ),
      },
    },
    { type: "test.limit" },
  );

  await failover.settled(id, {});

  const { session } = await store.session(id);
  expect(provider.send).toHaveBeenCalledOnce();
  expect(session.providerAccountId).toBe("work");
  expect(session.usageLimit).toBeDefined();
  expect(notes(session.blocks)).toContainEqual(expect.stringContaining("more access or folders"));
});

it("follows the model order across providers and skips the limited account", async () => {
  const resolve = vi.fn<ModelRoutingService["resolve"]>(async (input) => {
    const candidates = [
      { harness: "codex" as const, model: "codex:test", providerAccountId: "work" },
      { harness: "claude" as const, model: "claude:next" },
    ];
    const target = candidates.find((entry) => input.eligible?.({ ...entry, modelSettings: {} }));
    return target
      ? {
          ok: true,
          target: { ...target, modelSettings: {} },
          source: { kind: "order", entryId: target.model },
          skipped: [],
        }
      : { ok: false, reason: "noEligibleEntry", skipped: [] };
  });
  const routing = { ...noRouting, resolve };
  const { failover, store, id, turns, waitForTurnStart } = await limitedChat("order", {
    routing: () => routing,
  });

  await failover.settled(id, {});
  await waitForTurnStart(2);

  const { session } = await store.session(id);
  expect(session.harness).toBe("claude");
  expect(session.model).toBe("claude:next");
  expect(resolve.mock.calls[0]![0].cwd).toBeTruthy();
  turns[1]!.finish();
});

it.each(["codex:test", "codex:other"])(
  "keeps the advisor and subagent limits when it moves to %s on another account",
  async (model) => {
    const delegation = {
      crossAdvisor: '{"harness":"claude","model":"claude:next","providerAccountId":"home"}',
      crossSubagents: "[]",
      crossSubagentMaxEffort: "medium",
      imageModels: "[]",
    };
    const target = { harness: "codex" as const, model };
    const { failover, store, id, turns, waitForTurnStart } = await limitedChat(
      "order",
      {
        models: async () => ({
          ...catalog,
          models: {
            ...catalog.models,
            codex: ["codex:test", "codex:other"].map((entry) => ({
              id: entry,
              harness: "codex" as const,
              name: entry,
              settings: [],
            })),
          },
        }),
        routing: () => ({
          ...noRouting,
          resolve: async () => ({
            ok: true,
            target: { ...target, modelSettings: {} },
            source: { kind: "order", entryId: model },
            skipped: [],
          }),
        }),
      },
      delegation,
    );

    await failover.settled(id, {});
    await waitForTurnStart(2);

    const { session } = await store.session(id);
    expect(session.model).toBe(model);
    expect(session.modelSettings).toMatchObject(delegation);
    turns[1]!.finish();
  },
);

it("says why and keeps waiting when no account has quota", async () => {
  const { failover, store, id, provider } = await limitedChat("account", {
    limits: async () => report({ default: 0, work: 0 }),
  });

  await failover.settled(id, {});

  expect(provider.send).toHaveBeenCalledTimes(1);
  const { session } = await store.session(id);
  expect(session.providerAccountId).toBe("work");
  expect(session.usageLimit).toBeDefined();
  expect(notes(session.blocks)).toContain(
    "No other account has quota left. Waiting for the usage limit to reset.",
  );
});

it("treats an unreadable quota as no headroom", async () => {
  const { failover, store, id, provider } = await limitedChat("account", {
    limits: async () => {
      throw new Error("offline");
    },
  });

  await failover.settled(id, {});

  expect(provider.send).toHaveBeenCalledTimes(1);
  expect((await store.session(id)).session.providerAccountId).toBe("work");
});

it("never moves to an account of the project's other scope", async () => {
  const scoped: HostProviderAccountCatalog = {
    codex: [account("default", "personal"), account("work", "work")],
  };
  const fixture = await limitedChat("account", {
    accounts: async () => scoped,
    routing: () => ({
      ...noRouting,
      get: async () => {
        const project = await fixture.store.project(
          (await fixture.store.session(fixture.id)).projectId,
        );
        const { modelRoutingProjectKey } = await import("../../src/shared/model/modelRoutingPools");
        return {
          entries: [],
          projectKinds: { [modelRoutingProjectKey(project.cwd)]: "work" },
        } as never;
      },
    }),
  });

  await fixture.failover.settled(fixture.id, {});

  expect(fixture.provider.send).toHaveBeenCalledTimes(1);
  const { session } = await fixture.store.session(fixture.id);
  expect(session.providerAccountId).toBe("work");
  // The other account has quota; saying it has none sent the owner looking in the wrong place.
  expect(notes(session.blocks)).toContain(
    "No other account may be used in a Work project. Waiting for the usage limit to reset.",
  );
});

it("says when the model order has only accounts of the other project type", async () => {
  const { failover, store, id } = await limitedChat("order", {
    routing: () => ({
      ...noRouting,
      resolve: async () => ({
        ok: false,
        reason: "noEligibleEntry",
        skipped: [{ entryId: "one", reason: "otherScope" }],
      }),
    }),
  });

  await failover.settled(id, {});

  expect(notes((await store.session(id)).session.blocks)).toContain(
    "No model in the model order may be used in a Personal project. Waiting for the usage limit to reset.",
  );
});

it("says in the chat when the switch fails, and stays where it was", async () => {
  const { failover, store, id, provider } = await limitedChat("account", {
    withWriters: async () => {
      throw new Error("held elsewhere");
    },
  });

  await expect(failover.settled(id, {})).rejects.toThrow("held elsewhere");

  expect(provider.send).toHaveBeenCalledTimes(1);
  const { session } = await store.session(id);
  expect(session.providerAccountId).toBe("work");
  expect(notes(session.blocks)).toContain(
    "Could not continue on Host default · Test. Waiting for the usage limit to reset.",
  );
});

it.each([
  ["the setting is off", "off", {}],
  ["the owner stopped the turn", "account", { cancelled: true }],
  ["the Host stopped the turn", "account", { interrupted: true }],
] as const)("does nothing when %s", async (_name, mode, outcome) => {
  const { failover, store, id, provider } = await limitedChat(mode);

  await failover.settled(id, outcome);

  expect(provider.send).toHaveBeenCalledTimes(1);
  const { session } = await store.session(id);
  expect(session.providerAccountId).toBe("work");
  expect(session.usageLimit).toBeDefined();
});

it("leaves a session named by a task or other work to its owner", async () => {
  const fixture = await limitedChat("account", {
    workRecords: async (id) => [{ id: "task", verification: { review: { sessionId: id } } }],
  });

  await fixture.failover.settled(fixture.id, {});

  expect(fixture.provider.send).toHaveBeenCalledTimes(1);
  expect((await fixture.store.session(fixture.id)).session.providerAccountId).toBe("work");
});

it("keeps the owner's answer when the limit changed during the quota read", async () => {
  const holder: { dismiss?: () => Promise<unknown> } = {};
  const fixture = await limitedChat("account", {
    limits: async () => {
      await holder.dismiss?.();
      return report({ default: 40, work: 0 });
    },
  });
  holder.dismiss = () =>
    fixture.engine.command({
      type: "usageLimit",
      commandId: "dismiss",
      sessionId: fixture.id,
      action: "dismiss",
    });

  await fixture.failover.settled(fixture.id, {});

  expect(fixture.provider.send).toHaveBeenCalledTimes(1);
  expect((await fixture.store.session(fixture.id)).session.providerAccountId).toBe("work");
});

it.each([
  ["a subagent message", false],
  ["a turn that resumed one", true],
])("stays and says why when the limit stopped %s", async (_name, resumed) => {
  const { failover, store, id, provider } = await limitedChat("account");
  const stored = await store.session(id);
  const blocks = stored.session.blocks.flatMap((block) =>
    block.role === "user"
      ? [
          {
            ...block,
            author: {
              kind: "subagent" as const,
              name: "Reviewer",
              blockId: "agent-row",
              address: { harness: "codex" as const, providerSessionId: "thread-1", id: "child-1" },
              reason: "message" as const,
            },
          },
          ...(resumed ? [{ id: "resume", role: "user" as const, text: RESUME_PROMPT }] : []),
        ]
      : [block],
  );
  await store.save(
    { ...stored, revision: stored.revision + 1, session: { ...stored.session, blocks } },
    { type: "test.relay" },
  );

  await failover.settled(id, {});

  expect(provider.send).toHaveBeenCalledTimes(1);
  const { session } = await store.session(id);
  expect(session.providerAccountId).toBe("work");
  expect(session.usageLimit).toBeDefined();
  expect(notes(session.blocks)).toContain(
    "The last turn has a message for a subagent that another account or model cannot reach. Waiting for the usage limit to reset.",
  );
});
