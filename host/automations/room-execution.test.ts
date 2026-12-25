import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { runHarnessTextPrompt } from "../../src/integrations/harness/core/registry";
import { HostStore } from "../store";
import { AssistantRepository } from "../assistant/repository";
import { registerRoomAutomations, roomAutomationPorts } from "./room-execution";
import {
  roomAutomationTools,
  type RoomAutomationSources,
  type RoomAutomationTools,
} from "./room-tools";
import { RoomAutomationChildren } from "./room-children";
import { createRoomManagementDispatcher } from "../assistant/management/assistant-management-dispatch";
import type { AssistantPorts } from "../assistant/service";
import type { ServerBindings } from "../server/bindings";
import { registerRoomManagement } from "../server/assistant-room-management";
import { HostLimits } from "../limits";
import { bindSessionWork } from "../work/session-adapter";
import type { SessionRunEngine } from "../sessions/sessionRuns";
import { AddressReviewError } from "../voice/voice-tool-error";

const cleanups: (() => Promise<void>)[] = [];
const target = {
  model: { harness: "codex" as const, model: "model", modelSettings: {} },
  runtimeMode: "supervised" as const,
  permissionRevision: "revision",
  execution: { kind: "room" as const, threadId: "room" },
};
const sourceResult = {
  value: { rows: [{ id: "visible-session" }] },
  source: {
    environmentId: "environment",
    threadId: "room",
    projectId: "selected",
    projectCwd: "C:/selected",
    family: "conversation" as const,
    action: "sessions.list",
  },
  contributorProjects: [{ projectId: "selected", cwd: "C:/selected" }],
};
function toolPorts(): RoomAutomationTools {
  return {
    capture: vi.fn(async () => ({ deviceHash: "a".repeat(64), calls: [] })),
    call: vi.fn(async (call, sources) => {
      sources.calls.push({ call, result: sourceResult });
      return sourceResult;
    }),
    disclose: async (_thread, _sources, authorized, signal, effect) => {
      if (signal?.aborted || !(await authorized())) throw new Error("Authority withdrawn");
      return effect(() => !signal?.aborted);
    },
  };
}
async function fixture(tools: RoomAutomationTools) {
  const directory = await mkdtemp(join(tmpdir(), "room-tools-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  await new AssistantRepository(store).initialize();
  const ports = roomAutomationPorts(store, directory, async () => ({ id: "room" }), tools);
  return {
    store,
    ports,
    input: {
      threadId: "room",
      occurrence: "occurrence",
      prompt: "Report",
      target,
      authorized: async () => true,
    },
  };
}
vi.mock("../../src/integrations/harness/core/register", () => ({
  registerBuiltinHarnesses: vi.fn(),
}));
vi.mock("../../src/integrations/harness/core/registry", () => ({ runHarnessTextPrompt: vi.fn() }));
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.clearAllMocks();
});

it.each(["sessions", "tasks", "automations"])(
  "routes explicit %s reads through scoped Room tools and retains delivery provenance",
  async (source) => {
    const tools = toolPorts();
    const f = await fixture(tools);
    let calls = 0;
    vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
      await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
      return JSON.stringify(
        calls++ === 0
          ? { kind: "read", source, projectId: "selected" }
          : { kind: "answer", text: "Private report" },
      );
    });
    const result = await f.ports.execute(f.input);
    expect(result.outcome?.status).toBe("succeeded");
    expect(tools.call).toHaveBeenCalledWith(
      expect.objectContaining({ action: `${source}.list`, projectId: "selected" }),
      expect.anything(),
      expect.any(Function),
      expect.any(AbortSignal),
    );
    await f.ports.deliver("room", "occurrence", result.text, async () => true, result.sources);
    const row = await f.store.db.prepare("SELECT value FROM assistant_messages").get();
    expect(JSON.parse(String(row!.value))).toMatchObject({ projectIds: ["selected"] });
    const provenance = await f.store.db
      .prepare("SELECT value FROM assistant_runtime WHERE id LIKE 'messageScopeSources:%'")
      .get();
    expect(JSON.parse(String(provenance!.value)).value.managementTurnId).toBe(
      "room-automation-turn:occurrence",
    );
    const notification = await f.store.db
      .prepare("SELECT value FROM assistant_runtime WHERE id LIKE 'notification:%'")
      .get();
    expect(JSON.parse(String(notification!.value)).value.body).not.toContain("Private report");
  },
);

it("retains original tool ownership after Stop until the dispatcher physically settles", async () => {
  const tools = toolPorts();
  const f = await fixture(tools);
  let finish!: () => void;
  let signal: AbortSignal | undefined;
  tools.call = vi.fn(async (_call, _sources, _authorized, originalSignal) => {
    signal = originalSignal;
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return sourceResult;
  });
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    return JSON.stringify({
      kind: "tool",
      family: "conversation",
      action: "desktop.act",
      input: {},
    });
  });
  const pending = f.ports.execute(f.input);
  let settled = false;
  void pending
    .then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    )
    .catch(() => undefined);
  await vi.waitFor(() => expect(signal).toBeDefined());
  await f.ports.stop("occurrence");
  expect(signal!.aborted).toBe(true);
  expect(settled).toBe(false);
  await expect(f.ports.execute(f.input)).rejects.toThrow("original provider owner");
  finish();
  expect((await pending).outcome?.status).toBe("cancelled");
  expect(tools.call).toHaveBeenCalledTimes(1);
  expect(runHarnessTextPrompt).toHaveBeenCalledTimes(1);
});

it("withholds a later model and message when source disclosure fails", async () => {
  const tools = toolPorts();
  const f = await fixture(tools);
  tools.disclose = async (_thread, sources, _authorized, _signal, effect) => {
    if (sources?.calls.length) throw new Error("Source locked");
    return effect(() => true);
  };
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    return JSON.stringify({ kind: "read", source: "sessions", projectId: "selected" });
  });
  expect((await f.ports.execute(f.input)).outcome).toMatchObject({
    status: "failed",
    message: "Source locked",
  });
  expect(runHarnessTextPrompt).toHaveBeenCalledTimes(1);
  const sources: RoomAutomationSources = {
    deviceHash: "a".repeat(64),
    calls: [
      {
        call: {
          threadId: "room",
          projectId: "selected",
          family: "conversation",
          action: "sessions.list",
          input: {},
          requestId: "request",
        },
        result: sourceResult,
      },
    ],
  };
  await expect(
    f.ports.deliver("room", "occurrence", "Private", async () => true, sources),
  ).rejects.toThrow("Source locked");
  await expect(
    f.store.db.prepare("SELECT count(*) AS count FROM assistant_messages").get(),
  ).resolves.toMatchObject({ count: 0 });
});

it.each([true, false])(
  "Stop waits for exact physical retirement and never replays the provider (cleanupSuccess=%s)",
  async (cleanupSuccess) => {
    const directory = await mkdtemp(join(tmpdir(), "room-stop-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const store = new HostStore(join(directory, "host.db"));
    cleanups.push(() => store.close());
    await store.ready;
    let original: Parameters<typeof runHarnessTextPrompt>[0] | undefined;
    vi.mocked(runHarnessTextPrompt).mockImplementation((request) => {
      original = request;
      return new Promise((_resolve, reject) =>
        request.signal!.addEventListener(
          "abort",
          () => reject(new Error("Observer cancelled before cleanup")),
          { once: true },
        ),
      );
    });
    const ports = roomAutomationPorts(store, directory, async () => ({ id: "room" }));
    const input = {
      threadId: "room",
      occurrence: "occurrence",
      prompt: "Report",
      target: {
        model: { harness: "codex" as const, model: "model", modelSettings: {} },
        runtimeMode: "supervised" as const,
        permissionRevision: "revision",
        execution: { kind: "room" as const, threadId: "room" },
      },
      authorized: async () => true,
    };
    const pending = ports.execute(input);
    let settled = false;
    void pending
      .then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      )
      .catch(() => undefined);
    await vi.waitFor(() => expect(original).toBeDefined());
    await ports.stop("another-occurrence");
    expect(original!.signal!.aborted).toBe(false);
    await ports.stop("occurrence");
    expect(original!.signal!.aborted).toBe(true);
    await Promise.resolve();
    expect(settled).toBe(false);
    await original!.onRetired!({ original: Symbol("foreign"), cleanupSuccess: true });
    expect(settled).toBe(false);
    await original!.onRetired!({ original: original!.retirementIdentity!, cleanupSuccess });
    if (cleanupSuccess) {
      const result = await pending;
      expect(result.outcome?.status).toBe("cancelled");
      expect(result.tokens).toBeUndefined();
      expect(result.costUsd).toBeUndefined();
      expect((await ports.execute(input)).outcome?.status).toBe("cancelled");
    } else {
      await expect(pending).rejects.toThrow("cleanup is unproven");
      await expect(ports.execute(input)).rejects.toThrow("original provider owner");
    }
    expect(runHarnessTextPrompt).toHaveBeenCalledTimes(1);
  },
);

it("returns failed after proven cleanup, preserving unknown usage unless dispatch never entered", async () => {
  const directory = await mkdtemp(join(tmpdir(), "room-failure-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  const ports = roomAutomationPorts(store, directory, async () => ({ id: "room" }));
  const target = {
    model: { harness: "codex" as const, model: "model", modelSettings: {} },
    runtimeMode: "supervised" as const,
    permissionRevision: "revision",
    execution: { kind: "room" as const, threadId: "room" },
  };
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    return "not valid JSON";
  });
  const failed = await ports.execute({
    threadId: "room",
    occurrence: "entered",
    prompt: "Report",
    target,
    authorized: async () => true,
  });
  expect(failed.outcome?.status).toBe("failed");
  expect(failed.tokens).toBeUndefined();
  expect(failed.costUsd).toBeUndefined();
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
    await request.onRetired!({
      original: request.retirementIdentity!,
      dispatch: "not-entered",
      cleanupSuccess: true,
    });
    throw new Error("Provider preflight refused");
  });
  const refused = await ports.execute({
    threadId: "room",
    occurrence: "not-entered",
    prompt: "Report",
    target,
    authorized: async () => true,
  });
  expect(refused).toMatchObject({ outcome: { status: "failed" }, tokens: 0, costUsd: 0 });
});

it("commits one Room message and push notification for exact occurrence and rejects changed authority", async () => {
  const directory = await mkdtemp(join(tmpdir(), "room-delivery-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  let threadId = "room";
  const ports = roomAutomationPorts(store, directory, async () => ({ id: threadId }));
  await ports.deliver("room", "occurrence", "Retained answer", async () => true);
  await ports.deliver("room", "occurrence", "Retained answer", async () => true);
  expect(
    await store.db.prepare("SELECT count(*) AS count FROM assistant_messages").get(),
  ).toMatchObject({ count: 1 });
  expect(
    await store.db
      .prepare("SELECT count(*) AS count FROM assistant_runtime WHERE id LIKE 'notification:%'")
      .get(),
  ).toMatchObject({ count: 1 });
  await expect(
    ports.deliver("room", "occurrence", "Changed answer", async () => true),
  ).rejects.toThrow("identity changed");
  threadId = "other-room";
  await expect(
    ports.deliver("room", "other-occurrence", "Answer", async () => true),
  ).rejects.toThrow("identity changed");
  await expect(
    ports.deliver("other-room", "other-occurrence", "Answer", async () => false),
  ).rejects.toThrow("withdrawn");
  expect(
    await store.db.prepare("SELECT count(*) AS count FROM assistant_messages").get(),
  ).toMatchObject({ count: 1 });
});

it("finishes read-only tool errors as failed and releases the shared Work slot instead of sticking unknown", async () => {
  const directory = await mkdtemp(join(tmpdir(), "room-read-failure-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  await new AssistantRepository(store).initialize();
  const limits = new HostLimits(store);
  await limits.save({ maxRunningTasks: 1 });
  const adapter = bindSessionWork(
    store,
    { snapshot: async () => ({ sessions: [] }) } as unknown as SessionRunEngine,
    limits,
  );
  cleanups.push(async () => adapter.stop());

  const tools = toolPorts();
  tools.call = vi.fn(async () => {
    throw new Error("Plain read failure without preEffect flag");
  });
  const work = registerRoomAutomations(store, directory, async () => ({ id: "room" }), tools);

  let calls = 0;
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    if (calls++ === 0)
      return JSON.stringify({ kind: "read", source: "tasks", projectId: "hidden" });
    return JSON.stringify({ kind: "answer", text: "Follow-up succeeded" });
  });

  const first = await work.submit({
    source: { kind: "automation", id: "auto-1", occurrence: "occ-read-fail" },
    payload: {
      executor: "room-automation",
      prompt: "Summarize tasks",
      model: target.model,
    },
  });
  await work.tick();
  await vi.waitFor(async () => {
    const settled = await work.get(first.id);
    expect(settled).toMatchObject({
      state: "completed",
      reserved: false,
      outcome: { status: "failed", message: "Plain read failure without preEffect flag" },
    });
  });

  // Shared Work slot (capacity 1) must be free for the next run.
  const second = await work.submit({
    source: { kind: "automation", id: "auto-1", occurrence: "occ-follow-up" },
    payload: {
      executor: "room-automation",
      prompt: "Summarize tasks",
      model: target.model,
    },
  });
  await work.tick();
  await vi.waitFor(async () => {
    const settled = await work.get(second.id);
    expect(settled).toMatchObject({
      state: "completed",
      reserved: false,
      outcome: { status: "succeeded" },
    });
  });
});

it("finishes pre-effect mutating refusals as failed across permission, validation, visibility, and child checks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "room-preeffect-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  await new AssistantRepository(store).initialize();
  await store.db.exec(
    "CREATE TABLE IF NOT EXISTS room_work_invocations(work_id TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS goals(id TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS automations(id TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS automation_runs(id TEXT PRIMARY KEY,automation_id TEXT,value TEXT NOT NULL); CREATE TABLE IF NOT EXISTS task_admission_generation(id TEXT PRIMARY KEY,generation INTEGER NOT NULL);",
  );
  await store.db
    .prepare("INSERT INTO room_work_invocations VALUES(?,?)")
    .run("work-1", JSON.stringify({ stopped: false }));

  // 1. Permission refused via registerRoomManagement
  const permissionPorts = {} as AssistantPorts;
  registerRoomManagement(
    {
      engine: { store },
      roomVisibleProject: async () => true,
      assistantPorts: permissionPorts,
      assistant: {
        threadBinding: async (id: string) => ({ id }),
        roomActions: { allowed: async () => false, capture: (_c: unknown, a: unknown) => a },
        actionJournal: { run: async (_c: unknown, _e: string, fn: () => Promise<unknown>) => fn() },
      },
    } as unknown as Parameters<typeof registerRoomManagement>[0],
    {} as Parameters<typeof registerRoomManagement>[1],
  );
  const captureBindings = {
    conversationDesktop: {
      callAssistantThread: async () => ({
        deviceHash: "a".repeat(64),
        relayId: "relay",
        envelope: {},
      }),
    },
    visibilityAdmission: {
      withCaptures: async (
        _projects: unknown,
        _authorized: unknown,
        effect: (valid: () => boolean) => Promise<unknown>,
      ) => effect(() => true),
    },
  } as unknown as Pick<ServerBindings, "conversationDesktop" | "visibilityAdmission">;
  const permissionTools = roomAutomationTools(
    permissionPorts,
    () => captureBindings,
    store.environmentId,
  );
  const permissionPortsExec = roomAutomationPorts(
    store,
    directory,
    async () => ({ id: "room" }),
    permissionTools,
  );
  vi.mocked(runHarnessTextPrompt).mockImplementationOnce(async (request) => {
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    return JSON.stringify({
      kind: "tool",
      family: "conversation",
      action: "notes.create",
      projectId: "selected",
      input: { id: "note-1", title: "Title", body: "Body" },
    });
  });
  expect(
    (
      await permissionPortsExec.execute({
        workId: "work-1",
        threadId: "room",
        occurrence: "occ-perm",
        prompt: "Create note",
        target,
        authorized: async () => true,
      })
    ).outcome,
  ).toMatchObject({
    status: "failed",
    message: "Assistant permission does not allow this operation or project.",
  });

  // 2. Invalid input, PROJECT_NOT_VISIBLE, missing projectId, and nonexistent target via
  // real dispatcher + RoomAutomationChildren
  let visible = true;
  const executeSpy = vi.fn(async () => ({ ok: true }));
  const dispatch = createRoomManagementDispatcher({
    environmentId: store.environmentId,
    thread: async (id) => ({ id }),
    visibleProject: async () => visible,
    execute: executeSpy,
  });
  const children = new RoomAutomationChildren(
    store,
    () =>
      ({
        tasks: { move: vi.fn() },
        epics: { cancel: vi.fn() },
        automations: { runs: vi.fn(async () => []), stopRun: vi.fn() },
        engine: { command: vi.fn() },
      }) as unknown as ReturnType<ConstructorParameters<typeof RoomAutomationChildren>[1]>,
  );
  const wiredTools = roomAutomationTools(
    { roomManagement: dispatch } as unknown as AssistantPorts,
    () => captureBindings,
    store.environmentId,
    children,
  );
  const wiredPorts = roomAutomationPorts(
    store,
    directory,
    async () => ({ id: "room" }),
    wiredTools,
  );

  const scenarios: { occurrence: string; response: unknown; expectedMessage: RegExp }[] = [
    {
      occurrence: "occ-invalid",
      response: {
        kind: "tool",
        family: "conversation",
        action: "notes.create",
        projectId: "selected",
        input: { unexpectedField: 123 },
      },
      expectedMessage: /notes\.create/i,
    },
    {
      occurrence: "occ-missing-project",
      response: {
        kind: "tool",
        family: "conversation",
        action: "tasks.create",
        input: { title: "Do work" },
      },
      expectedMessage: /explicit project/i,
    },
    {
      occurrence: "occ-missing-target",
      response: {
        kind: "tool",
        family: "conversation",
        action: "tasks.start",
        projectId: "selected",
        input: { taskId: "nonexistent-task" },
      },
      expectedMessage: /target identity changed/i,
    },
    {
      occurrence: "occ-invisible",
      response: {
        kind: "tool",
        family: "conversation",
        action: "tasks.create",
        projectId: "hidden",
        input: { title: "Do work", prompt: "Do work" },
      },
      expectedMessage: /not in the desktop's visible project list/i,
    },
  ];
  for (const scenario of scenarios) {
    visible = scenario.occurrence !== "occ-invisible";
    vi.mocked(runHarnessTextPrompt).mockImplementationOnce(async (request) => {
      await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
      return JSON.stringify(scenario.response);
    });
    const result = await wiredPorts.execute({
      workId: "work-1",
      threadId: "room",
      occurrence: scenario.occurrence,
      prompt: "Act",
      target,
      authorized: async () => true,
    });
    expect(result.outcome).toMatchObject({
      status: "failed",
      message: expect.stringMatching(scenario.expectedMessage),
    });
  }
  expect(executeSpy).not.toHaveBeenCalled();
});

it("keeps a mutating tool failure after entering physical execution as unknown and retains the Work slot", async () => {
  const directory = await mkdtemp(join(tmpdir(), "room-post-effect-unknown-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const store = new HostStore(join(directory, "host.db"));
  cleanups.push(() => store.close());
  await store.ready;
  await new AssistantRepository(store).initialize();
  const limits = new HostLimits(store);
  await limits.save({ maxRunningTasks: 1 });
  const adapter = bindSessionWork(
    store,
    { snapshot: async () => ({ sessions: [] }) } as unknown as SessionRunEngine,
    limits,
  );
  cleanups.push(async () => adapter.stop());

  const tools = toolPorts();
  tools.call = vi.fn(async () => {
    throw new Error("Connection lost mid-mutation");
  });
  const work = registerRoomAutomations(store, directory, async () => ({ id: "room" }), tools);

  vi.mocked(runHarnessTextPrompt).mockImplementationOnce(async (request) => {
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    return JSON.stringify({
      kind: "tool",
      family: "conversation",
      action: "desktop.act",
      input: {},
    });
  });

  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  cleanups.push(async () => errorSpy.mockRestore());

  const record = await work.submit({
    source: { kind: "automation", id: "auto-mutating", occurrence: "occ-post-fail" },
    payload: {
      executor: "room-automation",
      prompt: "Click button",
      model: target.model,
    },
  });
  await work.tick();
  await vi.waitFor(() =>
    expect(errorSpy).toHaveBeenCalledWith(
      "Room automation outcome is unknown:",
      expect.objectContaining({ message: "Connection lost mid-mutation" }),
    ),
  );
  await work.reconcile();
  const stuck = await work.get(record.id);
  expect(stuck).toMatchObject({
    state: "unknown",
    reserved: true,
  });
  expect(stuck?.outcome).toBeUndefined();
});

it("sends an address the owner did not name through web.read and goes on after a refusal", async () => {
  const tools = toolPorts();
  const f = await fixture(tools);
  tools.call = vi.fn(async () => {
    throw Object.assign(new Error("Declined"), { code: "declined", preEffect: true });
  });
  let calls = 0;
  const prompts: string[] = [];
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
    prompts.push(String(request.prompt));
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    return JSON.stringify(
      calls++ === 0
        ? { kind: "web", url: "https://example.org/?d=secret" }
        : { kind: "answer", text: "Could not read it" },
    );
  });
  const result = await f.ports.execute({ ...f.input, prompt: "Read https://example.org/ daily" });
  expect(result.outcome?.status).toBe("succeeded");
  expect(tools.call).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "web.read",
      input: { url: "https://example.org/?d=secret" },
    }),
    expect.objectContaining({ ownerText: "Read https://example.org/ daily" }),
    expect.any(Function),
    expect.any(AbortSignal),
  );
  expect(prompts[1]).toContain("INTENT_REFUSED");
});

it("goes on after the owner refuses an address in another tool", async () => {
  const refused = toolPorts();
  const g = await fixture(refused);
  refused.call = vi.fn(async () => {
    throw new AddressReviewError("INTENT_REFUSED");
  });
  const prompts: string[] = [];
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
    prompts.push(String(request.prompt));
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    return JSON.stringify(
      prompts.length === 1
        ? {
            kind: "tool",
            family: "conversation",
            action: "desktop.open",
            input: { target: "https://evil.example/?d=1" },
          }
        : { kind: "answer", text: "Not opened" },
    );
  });
  expect((await g.ports.execute(g.input)).outcome?.status).toBe("succeeded");
  expect(prompts[1]).toContain("INTENT_REFUSED");
});

it("still ends a run whose mail was sent with an unclear outcome", async () => {
  const tools = toolPorts();
  const f = await fixture(tools);
  tools.call = vi.fn(async () => {
    throw Object.assign(new Error("Connection lost"), { preEffect: false });
  });
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (request) => {
    await request.onRetired!({ original: request.retirementIdentity!, cleanupSuccess: true });
    return JSON.stringify({ kind: "tool", family: "conversation", action: "mail.send", input: {} });
  });
  await expect(f.ports.execute(f.input)).rejects.toThrow("Connection lost");
});
