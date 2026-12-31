import { describe, expect, it, vi } from "vitest";
import {
  EMPTY_MODEL_ROUTING,
  type ModelRoutingState,
} from "../../../src/shared/model/host-contracts/model-routing";
import type { AssistantProfile } from "../../../src/shared/model/host-contracts/assistant";
import { selectModelRouting } from "../../model-routing/selector";
import { createModelRoutingService, type ModelRoutingService } from "../../model-routing/service";
import {
  createAssistantModelSelector,
  chooseAssistantExecution,
} from "./assistant-model-execution";
import { modelHoldRecord, modelHoldNotification } from "../work/assistant-model-hold";
import { classifyVoiceJob, voiceRouteKey } from "./voice-job-routing";
import type { DecisionService } from "../../decision-models/decision-types";

const profile = {
  execution: {
    harness: "codex",
    model: "profile-model",
    modelSettings: {},
    runtimeMode: "supervised",
    maxRunMinutes: 42,
  },
} as AssistantProfile;
const state = (): ModelRoutingState => ({
  ...structuredClone(EMPTY_MODEL_ROUTING),
  version: 1,
  updatedAt: 1,
  entries: ["a", "b"].map((id) => ({
    id,
    harness: "codex",
    model: id,
    providerAccountId: "work",
    modelSettings: { effort: "high" },
    minRemainingPercent: 20,
    unknownLimit: "use",
  })),
  pools: [{ id: "replies", name: "Replies", entryIds: ["b"] }],
  roles: {
    "assistant.reply": { kind: "pool", poolId: "replies" },
    "assistant.chief": {
      kind: "fixed",
      target: { harness: "claude", model: "chief", modelSettings: {} },
    },
  },
});
function setup(draft = state(), limited = false) {
  const resolve = vi.fn(async (input) =>
    selectModelRouting(
      draft,
      input.voicePriorityFor
        ? { ...input, voicePriority: await input.voicePriorityFor(draft) }
        : input,
      {
        available: () => true,
        signedIn: () => true,
        accountKind: () => undefined,
        quota: () => ({ leftPercent: limited ? 0 : 100, resetsAt: 5000 }),
      },
    ),
  );
  return {
    selector: createAssistantModelSelector({
      routing: () => ({ resolve }) as unknown as ModelRoutingService,
    }),
    resolve,
  };
}
it("overlaps voice classification and account checks on one routing snapshot", async () => {
  vi.useFakeTimers();
  try {
    const draft = state();
    draft.roles["voice.reply"] = { kind: "pool", poolId: "replies" };
    const get = vi.fn(async () => ({ value: JSON.stringify(draft) }));
    const routing = createModelRoutingService({
      store: {
        ready: Promise.resolve(),
        db: { readScope: (read: () => unknown) => read(), prepare: () => ({ get }) },
      } as never,
      accounts: async () => ({}),
      catalog: async () => undefined,
      signals: async () => {
        await new Promise((done) => setTimeout(done, 150));
        return {
          available: () => true,
          signedIn: () => true,
          accountKind: () => undefined,
          quota: () => ({ leftPercent: 100 }),
        };
      },
    });
    const selector = createAssistantModelSelector({
      routing: () => routing,
      repository: {
        get: async () => ({ id: voiceRouteKey("job"), value: "pending", version: 1 }),
        put: async () => {},
      } as never,
      decisions: () => ({
        decide: async () => {
          await new Promise((done) => setTimeout(done, 200));
          return {
            answers: {
              workload: { value: "fast", confidence: 0.97, sourceId: "local", model: "test" },
            },
            durationMs: 200,
            sourceChain: ["local"],
          };
        },
      }),
    });
    const start = Date.now();
    const run = selector("worker", profile, undefined, {
      id: "job",
      request: "Review tickets",
      cwds: [],
    }).then((choice) => ({ choice, elapsed: Date.now() - start }));
    await vi.advanceTimersByTimeAsync(350);
    const result = await run;
    expect(result.choice).toMatchObject({ rowId: "b", reason: "voice:fast" });
    expect(result.elapsed).toBe(200);
    expect(get).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

describe("assistant routing", () => {
  it("shares a pending job decision across callers but resolves each account independently", async () => {
    const draft = state();
    draft.roles["voice.reply"] = { kind: "pool", poolId: "replies" };
    const { resolve } = setup(draft);
    const decide = vi.fn<DecisionService["decide"]>().mockResolvedValue({
      answers: { workload: { value: "fast", confidence: 0.97, sourceId: "local", model: "test" } },
      durationMs: 90,
      sourceChain: ["local"],
    });
    const put = vi.fn();
    const selector = createAssistantModelSelector({
      routing: () => ({ resolve }) as unknown as ModelRoutingService,
      decisions: () => ({ decide }),
      repository: {
        get: async () => ({ id: voiceRouteKey("job"), value: "pending", version: 1 }),
        put,
      } as never,
    });
    const run = () =>
      selector("worker", profile, undefined, { id: "job", request: "Review tickets", cwds: [] });
    const choices = await Promise.all([run(), run()]);
    expect(choices.map((choice) => choice && "rowId" in choice && choice.rowId)).toEqual([
      "b",
      "b",
    ]);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(decide).toHaveBeenCalledOnce();
    expect(put).toHaveBeenCalledOnce();
    await run();
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it("skips local inference when both speed and depth keep the same model order", async () => {
    vi.useFakeTimers();
    try {
      const draft = state();
      draft.entries[0].model = draft.entries[1].model = "gpt-6-astra";
      const { resolve } = setup(draft);
      const decide = vi.fn(async () => {
        await new Promise((done) => setTimeout(done, 350));
        return { answers: {}, durationMs: 350, sourceChain: [] };
      });
      const selector = createAssistantModelSelector({
        routing: () => ({ resolve }) as unknown as ModelRoutingService,
        decisions: () => ({ decide }),
        repository: {
          get: async () => ({ id: voiceRouteKey("job"), value: "pending", version: 1 }),
          put: async () => {},
        } as never,
      });
      const start = Date.now();
      const elapsed = selector("worker", profile, undefined, {
        id: "job",
        request: "Review tickets",
        cwds: [],
      }).then(() => Date.now() - start);
      await vi.advanceTimersByTimeAsync(400);
      expect(await elapsed).toBe(0);
      expect(decide).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("uses local advice once per voice job, keeps other jobs in order and honors fixed choices", async () => {
    const draft = state();
    draft.entries[0].model = "gpt-6-astra";
    draft.entries[1].model = "gpt-6-luna";
    const records = new Map<string, unknown>();
    for (const job of ["short", "long", "fixed", "ambiguous"]) {
      const id = voiceRouteKey(job);
      records.set(id, { id, value: "pending", version: 1 });
    }
    const fast: Awaited<ReturnType<DecisionService["decide"]>> = {
      answers: { workload: { value: "fast", confidence: 0.97, sourceId: "local", model: "test" } },
      durationMs: 20,
      sourceChain: ["local"],
    };
    const decide = vi.fn<DecisionService["decide"]>().mockResolvedValue(fast);
    const { resolve } = setup(draft);
    const selector = createAssistantModelSelector({
      routing: () => ({ resolve }) as unknown as ModelRoutingService,
      decisions: () => ({ decide }),
      repository: {
        get: async (_table: string, id: string) => records.get(id),
        put: async (_table: string, row: { id: string }) => {
          records.set(row.id, row);
        },
      } as never,
    });
    const run = (id: string, request: string) =>
      selector("worker", profile, undefined, { id, request, cwds: ["/one", "/two"] });
    decide.mockResolvedValueOnce(fast);
    decide.mockResolvedValueOnce({
      answers: { workload: { value: "deep", confidence: 0.97, sourceId: "local", model: "test" } },
      durationMs: 20,
      sourceChain: ["local"],
    });
    const [short, long] = await Promise.all([
      run("short", "Kısaca özetle"),
      run("long", "Kök nedenini araştır"),
    ]);
    expect(short).toMatchObject({ rowId: "b", reason: "voice:fast" });
    expect(long).toMatchObject({ rowId: "a", reason: "voice:deep" });
    expect(resolve).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/one", additionalCwds: ["/two"] }),
    );
    expect(await run("other", "Kısaca özetle")).toMatchObject({ rowId: "a" });
    expect(decide).toHaveBeenCalledTimes(2);
    decide.mockClear();
    for (let attempt = 0; attempt < 2; attempt++)
      expect(await run("ambiguous", "Review tickets")).toMatchObject({ rowId: "b" });
    expect(decide).toHaveBeenCalledOnce();
    expect(decide).toHaveBeenCalledWith(
      expect.objectContaining({
        firstLocalOnly: true,
        personalData: true,
        timeoutMs: 200,
        state: { request: "Review tickets" },
      }),
    );
    draft.pools.push({ id: "worker", name: "Worker", entryIds: ["a"] });
    draft.roles["assistant.worker"] = { kind: "pool", poolId: "worker" };
    draft.roles["voice.reply"] = { kind: "pool", poolId: "replies" };
    const single = voiceRouteKey("single");
    records.set(single, { id: single, value: "pending", version: 1 });
    expect(await run("single", "Review tickets")).toMatchObject({
      rowId: "b",
      reason: "voice:fast",
    });
    expect(decide).toHaveBeenCalledTimes(2);
    decide.mockClear();
    draft.roles["assistant.worker"] = draft.roles["assistant.chief"];
    expect(await run("fixed", "Review sign-in")).toMatchObject({
      rowId: "fixed",
      execution: { model: "chief" },
    });
    expect(decide).not.toHaveBeenCalled();
  });
  it("never infers priority from the words in a voice job", async () => {
    const decide = vi.fn().mockResolvedValue({ answers: {} });
    for (const command of ["Word’ü aç", "Bu buton neden mavi?", "Kısaca özetle"]) {
      expect(await classifyVoiceJob(command)).toBeUndefined();
      expect(await classifyVoiceJob(command, { decide })).toBeUndefined();
    }
    expect(decide).toHaveBeenCalledTimes(3);
  });
  it("never waits on a cold classifier or accepts a below-threshold recommendation", async () => {
    vi.useFakeTimers();
    try {
      const cold = classifyVoiceJob("Review tickets", { decide: () => new Promise(() => {}) });
      await vi.advanceTimersByTimeAsync(400);
      expect(await cold).toBeUndefined();
      expect(
        await classifyVoiceJob("Check tickets", {
          decide: async () => ({
            answers: { workload: { error: "below_threshold" } },
            durationMs: 30,
            sourceChain: ["local"],
          }),
        }),
      ).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
  it("keeps quota and pool restrictions when a voice preference points outside them", async () => {
    const draft = state();
    draft.entries[0].model = "gpt-6-astra";
    draft.entries[1].model = "gpt-6-luna";
    const signals = {
      available: () => true,
      signedIn: () => true,
      accountKind: () => undefined,
      quota: ({ id }: { id: string }) => ({ leftPercent: id === "b" ? 0 : 100 }),
    };
    const input = { role: "assistant.worker", voicePriority: "fast" } as const;
    expect(selectModelRouting(draft, input, signals)).toMatchObject({
      ok: true,
      target: { model: "gpt-6-astra" },
    });
    draft.roles["assistant.worker"] = { kind: "pool", poolId: "replies" };
    expect(selectModelRouting(draft, input, signals)).toMatchObject({
      ok: false,
      reason: "noEligibleEntry",
    });
  });
  it("resolves order, per-role pool and fixed binding, retaining profile permissions and deadline", async () => {
    const { selector } = setup();
    expect(await selector("worker", profile)).toMatchObject({
      rowId: "a",
      execution: {
        model: "a",
        providerAccountId: "work",
        runtimeMode: "supervised",
        maxRunMinutes: 42,
      },
    });
    expect(await selector("reply", profile)).toMatchObject({
      rowId: "b",
      execution: { model: "b" },
    });
    expect(await selector("chief", profile)).toMatchObject({
      rowId: "fixed",
      execution: { model: "chief" },
    });
    expect(await selector("planning", profile)).toMatchObject({ execution: { model: "a" } });
  });
  it("unconfigured routing keeps profile role execution", async () => {
    const draft = state();
    draft.entries = [];
    draft.roles = {};
    expect(await setup(draft).selector("worker", profile)).toBeNull();
  });
  it("noEligibleEntry feeds the existing hold and stable notification identity", async () => {
    const { selector } = setup(state(), true);
    expect(await selector("worker", profile)).toEqual({
      held: "limits",
      nextResetAt: 5000,
      reason: "noEligibleEntry",
    });
    try {
      await chooseAssistantExecution(selector, "worker", profile);
      throw new Error("expected hold");
    } catch (error) {
      expect(error).toMatchObject({ name: "AssistantModelsHeldError", nextResetAt: 5000 });
      const one = modelHoldNotification(
        { id: "job", title: "Job" },
        modelHoldRecord(error as never, 10),
      );
      const two = modelHoldNotification(
        { id: "job", title: "Job" },
        modelHoldRecord(error as never, 20),
      );
      expect(one.id).toBe(two.id);
      expect(one.body).toContain("No eligible model");
    }
  });
  it("never resolves an existing provider thread again, including an existing thread", async () => {
    const { selector, resolve } = setup();
    expect(await selector("chief", profile, "old-thread")).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
  });
  it("persists a concrete target before reusing a Chief provider thread", async () => {
    const records = new Map<string, unknown>();
    const routing = setup();
    const selector = createAssistantModelSelector({
      routing: () => ({ resolve: routing.resolve }) as unknown as ModelRoutingService,
      repository: {
        get: async (_table: string, id: string) => records.get(id),
        put: async (_table: string, row: { id: string }) => {
          records.set(row.id, row);
        },
      } as never,
    });
    const choice = await chooseAssistantExecution(selector, "chief", profile);
    await selector.rememberThread!("thread", choice!);
    routing.resolve.mockClear();
    expect(await selector("chief", profile, "thread")).toEqual(choice);
    expect(routing.resolve).not.toHaveBeenCalled();
  });
});
