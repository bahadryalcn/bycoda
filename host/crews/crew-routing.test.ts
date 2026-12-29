import { wireCrewSourceTasks, wireCrewWorkEngine } from "./crew-source-task.fixture";
import { afterEach, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { HostCrews, CrewRoutingWait } from "./crews";
import type { HostTasks } from "../tasks/tasks";
import type { HostTask } from "../../src/features/tasks/model/hostTasks";
import type { HostEngine } from "../engine";
import type { HostModelCatalog } from "../../src/features/connections/model/protocol";
import {
  defaultCrewPolicy,
  type CrewCandidate,
  type CrewDefinition,
} from "../../src/features/crews/model/crew";
import {
  EMPTY_MODEL_ROUTING,
  type ModelRoutingEntry,
} from "../../src/shared/model/host-contracts/model-routing";
import { createModelRoutingService } from "../model-routing/service";
import { hostModelRoutingService } from "../model-routing/runtime";
import { readCrewRun } from "./crew-scheduler-projection";
import { saveModelRouting, readModelRouting } from "../model-routing/storage";
vi.mock("../model-routing/runtime", () => ({ hostModelRoutingService: vi.fn() }));
const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});
const candidate = (model: string, harness: "codex" | "claude" = "codex"): CrewCandidate => ({
  id: model,
  model,
  harness,
  modelSettings: {},
  capabilities: {},
});
const entry = (model: string, harness: "codex" | "claude" = "codex"): ModelRoutingEntry => ({
  id: model,
  model,
  harness,
  modelSettings: {},
  unknownLimit: "use",
});
async function setup(entries: ModelRoutingEntry[]) {
  const store = new HostStore(":memory:");
  stores.push(store);
  await store.ready;
  const project = await store.addProject("/crew-routing", "Crew routing");
  const models: HostModelCatalog = {
    models: {
      codex: ["fallback", "worker", "vision"].map((id) => ({ id, harness: "codex", name: id })),
      claude: [{ id: "review", harness: "claude", name: "Review" }],
    },
    errors: {},
  } as HostModelCatalog;
  const tasks = {
    list: vi.fn(async () => []),
    get: vi.fn(async () => undefined),
    listCrewRun: vi.fn(async () => []),
    save: vi.fn(async (task) => task),
    tick: vi.fn(),
  };
  const session = {
    revision: 1,
    updatedAt: 1000,
    projectId: project.id,
    status: "idle",
    runId: undefined as string | undefined,
    session: {
      id: "lead-session",
      cwd: project.cwd,
      harness: "codex",
      model: "fallback",
      modelSettings: {},
      runtimeMode: "supervised",
      title: "Lead",
      blocks: [],
    },
  };
  vi.spyOn(store, "session").mockResolvedValue(
    session as Awaited<ReturnType<HostStore["session"]>>,
  );
  const engine = {
    command: vi.fn(async (raw: unknown) => {
      const command = raw as { type: string; commandId: string };
      if (command.type === "send") session.runId = `${command.commandId}-run`;
      return { commandId: command.commandId, sessionId: "lead-session", revision: 1 };
    }),
    updateSession: vi.fn(),
  };
  wireCrewWorkEngine(store, engine as unknown as HostEngine);
  let left = 100;
  let resetsAt: number | undefined = 5000;
  let now = 1000;
  const routing = createModelRoutingService({
    store,
    accounts: async () => ({}),
    catalog: async () => models,
    signals: async () => ({
      available: () => true,
      signedIn: () => true,
      accountKind: () => undefined,
      quota: () => ({ leftPercent: left, resetsAt }),
    }),
  });
  vi.mocked(hostModelRoutingService).mockReturnValue(routing);
  const crews = new HostCrews(
    store,
    engine as unknown as HostEngine,
    tasks as unknown as HostTasks,
    async () => models,
    () => now,
    async (target) => target.model === "vision",
  );
  wireCrewSourceTasks(crews, tasks as unknown as HostTasks, store);
  await crews.ready;
  const current = await readModelRouting(store);
  await saveModelRouting(
    store,
    () => ({
      ...structuredClone(EMPTY_MODEL_ROUTING),
      entries,
      delegation: { global: { crossAdvisor: "codex:advisor" }, providers: {}, accounts: {} },
    }),
    current.version,
    1,
  );
  const definition: CrewDefinition = {
    id: "crew",
    name: "Team",
    projectId: project.id,
    updatedAt: 0,
    policy: defaultCrewPolicy,
    agents: [
      {
        id: "lead",
        name: "Lead",
        role: "coordinator",
        instructions: "",
        selection: "fixed",
        candidates: [candidate("fallback")],
      },
      {
        id: "worker",
        name: "Worker",
        role: "specialist",
        instructions: "",
        selection: "automatic",
        modelChoice: { kind: "order" },
        candidates: [candidate("fallback")],
      },
      {
        id: "reviewer",
        name: "Reviewer",
        role: "reviewer",
        instructions: "",
        selection: "fixed",
        candidates: [candidate("review", "claude")],
      },
    ],
  };
  await crews.save(definition);
  const principal = { projectId: project.id, sessionId: "lead-session" };
  const start = () => crews.startRun(project.id, "crew", "Work", "run", "supervised", principal);
  const assign = (required: string[] = []) =>
    crews.assign(
      project.id,
      {
        runId: "run",
        requestId: "assignment",
        memberId: "worker",
        title: "Build",
        prompt: "Build it",
        required,
      },
      principal,
    );
  return {
    store,
    project,
    crews,
    routing,
    tasks,
    engine,
    definition,
    start,
    assign,
    setLeft: (value: number) => {
      left = value;
    },
    setResetsAt: (value: number | undefined) => {
      resetsAt = value;
    },
    setNow: (value: number) => {
      now = value;
    },
  };
}
it("resolves automatic members through routing with capability predicate and preserves account/delegation", async () => {
  const f = await setup([entry("worker"), { ...entry("vision"), providerAccountId: "account" }]);
  await f.start();
  const assignment = await f.assign(["vision"]);
  expect(assignment.candidate.model).toBe("vision");
  expect(f.tasks.save).toHaveBeenCalledWith(
    expect.objectContaining({
      model: "vision",
      providerAccountId: "account",
      modelSettings: expect.objectContaining({ crossAdvisor: "codex:advisor" }),
    }),
  );
  expect(
    (
      await f.routing.resolve({
        role: "crew.member",
        choice: { kind: "order" },
        eligible: (target) => target.model === "vision",
      })
    ).skipped,
  ).toEqual([{ entryId: "worker", reason: "missingCapability" }]);
});
it("retries worker selection when its first pick conflicts with fixed reviewer", async () => {
  const f = await setup([entry("review", "claude"), entry("worker")]);
  await f.start();
  expect((await f.assign()).candidate.model).toBe("worker");
  expect(f.tasks.save).toHaveBeenCalledWith(
    expect.objectContaining({
      model: "worker",
      reviewerConfig: expect.objectContaining({ model: "review" }),
    }),
  );
});
it("keeps fixed candidate identity and model despite routing priority", async () => {
  const f = await setup([entry("vision")]);
  const run = await f.start();
  expect(run.coordinatorCandidate).toMatchObject({
    id: "fallback",
    model: "fallback",
    modelSettings: { crossAdvisor: "codex:advisor" },
  });
});
it("holds exhausted coordinator without session creation and retries with same request identity", async () => {
  const f = await setup([{ ...entry("worker"), minRemainingPercent: 50 }]);
  f.setLeft(10);
  const saved = await f.crews.save(
    {
      ...f.definition,
      agents: f.definition.agents.map((agent) =>
        agent.id === "lead"
          ? { ...agent, selection: "automatic", modelChoice: { kind: "order" } }
          : agent,
      ),
    },
    1000,
  );
  expect(saved.agents[0]!.selection).toBe("automatic");
  const start = () => f.crews.startRun(f.project.id, "crew", "Work", "waiting", "supervised");
  const held = await start();
  expect(held.routingWait).toEqual({ nextResetAt: 5000 });
  expect(held.status).toBe("active");
  expect(held.coordinatorSessionId).toBeUndefined();
  await start();
  await f.crews.tick();
  expect(f.engine.command).not.toHaveBeenCalled();
  await expect(
    f.routing.resolve({ role: "crew.member", choice: { kind: "order" } }),
  ).resolves.toMatchObject({ ok: false, reason: "noEligibleEntry" });
  f.setLeft(100);
  f.setNow(5000);
  await f.crews.tick();
  const resumed = await readCrewRun(f.store, "waiting");
  expect(resumed!.routingWait).toBeUndefined();
  expect(resumed!.coordinatorCandidate!.model).toBe("worker");
  expect(resumed!.coordinatorSessionId).toBe("lead-session");
});
it("backs off repeated unknown or elapsed coordinator waits, honors a later reset, and clears on routing change", async () => {
  const f = await setup([{ ...entry("worker"), minRemainingPercent: 50 }]);
  f.setLeft(10);
  f.setResetsAt(undefined);
  await f.crews.save(
    {
      ...f.definition,
      agents: f.definition.agents.map((agent) =>
        agent.id === "lead"
          ? { ...agent, selection: "automatic", modelChoice: { kind: "order" } }
          : agent,
      ),
    },
    1000,
  );
  const resolve = vi.spyOn(f.routing, "resolve");
  await f.crews.startRun(f.project.id, "crew", "Work", "waiting-backoff", "supervised");
  resolve.mockClear();

  // Absent reset: 10 ticks across 15s should stay sparse (at most 1 retry, not 10).
  let clock = 1000;
  for (let i = 0; i < 10; i++) {
    clock += 1500;
    f.setNow(clock);
    await f.crews.tick();
  }
  expect(resolve.mock.calls.length).toBeLessThanOrEqual(1);

  // Elapsed reset returned on the next allowed attempt stays backed off for 30s.
  resolve.mockClear();
  f.setResetsAt(clock - 1000);
  for (let i = 0; i < 20; i++) {
    clock += 1500;
    f.setNow(clock);
    await f.crews.tick();
  }
  expect(resolve.mock.calls.length).toBeLessThanOrEqual(1);

  // Newly returned future reset is honored and persisted without probing before it.
  resolve.mockClear();
  const futureReset = clock + 120_000;
  f.setResetsAt(futureReset);
  clock += 60_000;
  f.setNow(clock);
  await f.crews.tick();
  expect(resolve).toHaveBeenCalledTimes(1);
  expect((await readCrewRun(f.store, "waiting-backoff"))?.routingWait).toEqual({
    nextResetAt: futureReset,
  });

  resolve.mockClear();
  for (let i = 0; i < 10; i++) {
    clock += 5000;
    f.setNow(clock);
    await f.crews.tick();
  }
  expect(resolve).not.toHaveBeenCalled();

  // Reaching the future reset with available quota launches once.
  f.setLeft(100);
  f.setNow(futureReset);
  await f.crews.tick();
  await f.crews.tick();
  const launched = await readCrewRun(f.store, "waiting-backoff");
  expect(launched?.routingWait).toBeUndefined();
  expect(launched?.coordinatorSessionId).toBe("lead-session");
  expect(
    f.engine.command.mock.calls.filter(([cmd]) => (cmd as { type?: string }).type === "create"),
  ).toHaveLength(1);

  // Relevant routing change clears backoff immediately on a fresh waiting run.
  f.setLeft(10);
  f.setResetsAt(undefined);
  await f.crews.startRun(f.project.id, "crew", "Work 2", "waiting-routing-change", "supervised");
  resolve.mockClear();
  f.setNow(futureReset + 1500);
  await f.crews.tick();
  expect(resolve).not.toHaveBeenCalled();
  const routingState = await readModelRouting(f.store);
  await saveModelRouting(
    f.store,
    () => ({
      ...routingState,
      entries: [{ ...entry("worker"), minRemainingPercent: 0 }],
    }),
    routingState.version,
    futureReset + 2000,
  );
  f.setLeft(100);
  f.setNow(futureReset + 2500);
  await f.crews.tick();
  expect(resolve).toHaveBeenCalledTimes(1);
  expect((await readCrewRun(f.store, "waiting-routing-change"))?.coordinatorSessionId).toBe(
    "lead-session",
  );
});
it("does not create assignments when all routing entries are ineligible", async () => {
  const f = await setup([{ ...entry("worker"), minRemainingPercent: 50 }]);
  await f.start();
  f.setLeft(10);
  await expect(f.assign()).rejects.toBeInstanceOf(CrewRoutingWait);
  expect(f.tasks.save).toHaveBeenCalledTimes(1); // Canonical source task, not an assignment.
  await expect(f.assign()).rejects.toBeInstanceOf(CrewRoutingWait);
  expect(
    (await readCrewRun(f.store, "run"))!.messages.filter(
      (message) => message.id === "routing:assignment",
    ),
  ).toHaveLength(1);
  await expect(
    f.crews.assign(
      f.project.id,
      {
        runId: "run",
        requestId: "assignment",
        memberId: "worker",
        title: "Changed",
        prompt: "Changed",
      },
      { projectId: f.project.id, sessionId: "lead-session" },
    ),
  ).rejects.toThrow("different input");
  // The coordinator's canonical source owns this live run; the synthetic
  // source must reflect its admitted generation before a notification turn.
  const source = (await (f.tasks as unknown as HostTasks).list()).find(
    (task: HostTask) => task.crewExecutionId === "run",
  )!;
  expect(source).toBeTruthy();
  source.status = "running";
  source.sessionId = "lead-session";
  f.setLeft(100);
  f.setNow(5000);
  await f.crews.tick();
  await f.crews.tick();
  expect(f.engine.command).toHaveBeenCalledTimes(1);
  expect((await f.assign()).candidate.model).toBe("worker");
  expect(
    (await readCrewRun(f.store, "run"))!.messages.find(
      (message) => message.id === "routing:assignment",
    )!.resolvedAt,
  ).toBe(5000);
});
it("backs off assignment routing waits without blocking explicit retries or unrelated notices", async () => {
  const f = await setup([{ ...entry("worker"), minRemainingPercent: 50 }]);
  await f.start();
  const source = (await (f.tasks as unknown as HostTasks).list()).find(
    (task: HostTask) => task.crewExecutionId === "run",
  )!;
  source.status = "running";
  source.sessionId = "lead-session";
  f.setLeft(10);
  f.setResetsAt(undefined);
  await expect(f.assign()).rejects.toBeInstanceOf(CrewRoutingWait);
  const resolve = vi.spyOn(f.routing, "resolve");
  resolve.mockClear();
  f.engine.command.mockClear();

  // Unrelated notice still delivers immediately while assignment wait is backed off.
  await f.crews.call(
    "crews.request",
    { runId: "run", requestId: "owner-note", text: "Unrelated question" },
    f.project.id,
  );
  let clock = 2500;
  f.setNow(clock);
  await f.crews.tick();
  expect(resolve).not.toHaveBeenCalled();
  expect(f.engine.command).toHaveBeenCalledTimes(1);
  expect(f.engine.command).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "send",
      text: expect.stringContaining("Unrelated question"),
    }),
  );

  // Explicit assign retry is never blocked by scheduler backoff.
  await expect(f.assign()).rejects.toBeInstanceOf(CrewRoutingWait);
  expect(resolve).toHaveBeenCalled();

  // Sparse scheduler attempts across absent and elapsed resets.
  resolve.mockClear();
  for (let i = 0; i < 10; i++) {
    clock += 1500;
    f.setNow(clock);
    await f.crews.tick();
  }
  expect(resolve.mock.calls.length).toBeLessThanOrEqual(2);

  // Newly returned future reset is honored until it arrives, then one retry notice is sent.
  resolve.mockClear();
  const futureReset = clock + 120_000;
  f.setResetsAt(futureReset);
  clock += 60_000;
  f.setNow(clock);
  await f.crews.tick();
  expect(resolve).toHaveBeenCalled();
  resolve.mockClear();
  for (let i = 0; i < 10; i++) {
    clock += 5000;
    f.setNow(clock);
    await f.crews.tick();
  }
  expect(resolve).not.toHaveBeenCalled();

  f.engine.command.mockClear();
  f.setLeft(100);
  f.setNow(futureReset);
  await f.crews.tick();
  await f.crews.tick();
  expect(f.engine.command).toHaveBeenCalledTimes(1);
  expect(f.engine.command).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "send",
      text: expect.stringContaining("Model routing is ready to retry now."),
    }),
  );
});

it("keeps equal fixed worker and reviewer models usable as separate sessions", async () => {
  const f = await setup([entry("vision")]);
  await f.crews.save(
    {
      ...f.definition,
      agents: f.definition.agents.map((agent) => ({
        ...agent,
        selection: "fixed",
        candidates: [candidate("fallback")],
      })),
    },
    1000,
  );
  await f.start();
  expect((await f.assign()).candidate.model).toBe("fallback");
  expect(f.tasks.save).toHaveBeenCalledWith(
    expect.objectContaining({ reviewerConfig: expect.objectContaining({ model: "fallback" }) }),
  );
});

it("does not start a held task-owned coordinator after its task is no longer queued or running", async () => {
  const f = await setup([{ ...entry("worker"), minRemainingPercent: 50 }]);
  f.setLeft(10);
  await f.crews.save(
    {
      ...f.definition,
      agents: f.definition.agents.map((agent) =>
        agent.id === "lead"
          ? { ...agent, selection: "automatic", modelChoice: { kind: "order" } }
          : agent,
      ),
    },
    1000,
  );
  await f.crews.startRun(
    f.project.id,
    "crew",
    "Work",
    "task-waiting",
    "supervised",
    undefined,
    false,
    "task",
  );
  f.setNow(5000);
  f.setLeft(100);
  await f.crews.tick();
  expect(f.engine.command).not.toHaveBeenCalled();
  expect((await readCrewRun(f.store, "task-waiting"))!.routingWait).toBeDefined();
});

it("keeps stored fallback and applies delegation when routing is not configured", async () => {
  const f = await setup([]);
  await f.start();
  expect((await f.assign()).candidate).toMatchObject({
    model: "fallback",
    modelSettings: { crossAdvisor: "codex:advisor" },
  });
});

it("keeps an explicit stored model fixed when the item has no routing choice", async () => {
  const f = await setup([entry("worker")]);
  const current = (await f.crews.list(f.project.id)).definitions.find(
    (item) => item.id === "crew",
  )!;
  const definition = {
    ...current,
    agents: current.agents.map((agent) => {
      const { modelChoice: _choice, ...explicit } = agent;
      return explicit;
    }),
  };
  await f.crews.save(definition, current.updatedAt);
  await f.start();
  expect((await f.assign()).candidate.model).toBe("fallback");
});

it("allows one retry past a future nextResetAt after a routing revision change or Host restart without busy looping", async () => {
  const f = await setup([{ ...entry("worker"), minRemainingPercent: 50 }]);
  f.setLeft(10);
  f.setResetsAt(60_000);
  await f.crews.save(
    {
      ...f.definition,
      agents: f.definition.agents.map((agent) =>
        agent.id === "lead"
          ? { ...agent, selection: "automatic", modelChoice: { kind: "order" } }
          : agent,
      ),
    },
    1000,
  );
  const resolve = vi.spyOn(f.routing, "resolve");
  await f.crews.startRun(f.project.id, "crew", "Work", "future-reset-run", "supervised");
  expect((await readCrewRun(f.store, "future-reset-run"))?.routingWait).toEqual({
    nextResetAt: 60_000,
  });

  // Before any routing change, ticks before nextResetAt do not probe.
  resolve.mockClear();
  f.setNow(2500);
  await f.crews.tick();
  expect(resolve).not.toHaveBeenCalled();

  // Revision change while still exhausted allows exactly one attempt past the old reset, then waits normally.
  f.setResetsAt(90_000);
  let state = await readModelRouting(f.store);
  await saveModelRouting(
    f.store,
    () => ({
      ...state,
      entries: [{ ...entry("worker"), minRemainingPercent: 60 }],
    }),
    state.version,
    3000,
  );
  f.setNow(3500);
  await f.crews.tick();
  expect(resolve).toHaveBeenCalledTimes(1);
  expect((await readCrewRun(f.store, "future-reset-run"))?.routingWait).toEqual({
    nextResetAt: 90_000,
  });

  // Subsequent ticks at the same revision must NOT busy-loop.
  resolve.mockClear();
  for (let i = 1; i <= 5; i++) {
    f.setNow(3500 + i * 1500);
    await f.crews.tick();
  }
  expect(resolve).not.toHaveBeenCalled();

  // Simulated Host restart (fresh HostCrews with empty retry gate) while still exhausted:
  // allows one check, then returns to normal waiting without busy-looping.
  const models: HostModelCatalog = {
    models: {
      codex: ["fallback", "worker", "vision"].map((id) => ({ id, harness: "codex", name: id })),
      claude: [{ id: "review", harness: "claude", name: "Review" }],
    },
    errors: {},
  } as HostModelCatalog;
  let restartedNow = 12_000;
  const restartedCrews = new HostCrews(
    f.store,
    f.engine as unknown as HostEngine,
    f.tasks as unknown as HostTasks,
    async () => models,
    () => restartedNow,
    async (target) => target.model === "vision",
  );
  wireCrewSourceTasks(restartedCrews, f.tasks as unknown as HostTasks, f.store);
  await restartedCrews.ready;
  resolve.mockClear();
  await restartedCrews.tick();
  expect(resolve).toHaveBeenCalledTimes(1);
  resolve.mockClear();
  for (let i = 1; i <= 5; i++) {
    restartedNow += 1500;
    await restartedCrews.tick();
  }
  expect(resolve).not.toHaveBeenCalled();

  // Another routing revision change makes a model available: launches immediately despite nextResetAt=90_000.
  state = await readModelRouting(f.store);
  await saveModelRouting(
    f.store,
    () => ({
      ...state,
      entries: [{ ...entry("worker"), minRemainingPercent: 0 }],
    }),
    state.version,
    20_000,
  );
  f.setLeft(100);
  restartedNow = 21_000;
  await restartedCrews.tick();
  expect(resolve).toHaveBeenCalledTimes(1);
  const launched = await readCrewRun(f.store, "future-reset-run");
  expect(launched?.routingWait).toBeUndefined();
  expect(launched?.coordinatorSessionId).toBe("lead-session");

  // Assignment wait with future nextResetAt also allows one retry after a routing revision change.
  f.setLeft(10);
  f.setResetsAt(120_000);
  state = await readModelRouting(f.store);
  await saveModelRouting(
    f.store,
    () => ({
      ...state,
      entries: [{ ...entry("worker"), minRemainingPercent: 50 }],
    }),
    state.version,
    22_000,
  );
  restartedNow = 22_500;
  await expect(
    restartedCrews.assign(
      f.project.id,
      {
        runId: "future-reset-run",
        requestId: "assign-future-reset",
        memberId: "worker",
        title: "Build",
        prompt: "Build it",
      },
      { projectId: f.project.id, sessionId: "lead-session" },
    ),
  ).rejects.toBeInstanceOf(CrewRoutingWait);
  const source = (await (f.tasks as unknown as HostTasks).list()).find(
    (task: HostTask) => task.crewExecutionId === "future-reset-run",
  )!;
  source.status = "running";
  source.sessionId = "lead-session";

  resolve.mockClear();
  f.engine.command.mockClear();
  restartedNow = 24_000;
  await restartedCrews.tick();
  expect(resolve).not.toHaveBeenCalled();

  // Change routing to make worker eligible before 120_000 -> notifies coordinator immediately.
  state = await readModelRouting(f.store);
  await saveModelRouting(
    f.store,
    () => ({
      ...state,
      entries: [{ ...entry("worker"), minRemainingPercent: 0 }],
    }),
    state.version,
    25_000,
  );
  f.setLeft(100);
  restartedNow = 25_500;
  await restartedCrews.tick();
  expect(f.engine.command).toHaveBeenCalledTimes(1);
  expect(f.engine.command).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "send",
      text: expect.stringContaining("Model routing is ready to retry now."),
    }),
  );
  await restartedCrews.close();
});
