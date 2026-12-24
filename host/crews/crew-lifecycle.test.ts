import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { HostStore } from "../store";
import { HostEngine } from "../engine";
import { HostTasks } from "../tasks/tasks";
import { HostCrews } from "./crews";
import { crewCoordinatorWorkWait } from "./coordinator-work";
import { WorkStorage } from "../work/storage";
import { getSessionWork } from "../work/session-adapter";
import type { CrewRun } from "../../src/features/crews/model/crew";
import type { HostProvider } from "../providers/providers";
import { defaultCrewPolicy } from "../../src/features/crews/model/crew";

// Exercise real Git and crew state transitions without Windows' intentional
// one-second launch spacing; the gate's timing has its own dedicated tests.
vi.mock("../git/git-start-gate", async (importOriginal) => {
  const original = await importOriginal<typeof import("../git/git-start-gate")>();
  return { ...original, hostGitStarts: new original.GitStartGate(0) };
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

// Each stage runs real Git and starts a distinct provider session. Await the
// complete tick before testing its deadline: vi.waitFor can expire while its
// async callback is still settling, racing fixture teardown with the last tick.
async function waitForReview(tasks: HostTasks, store: HostStore, taskId: string) {
  const started = Date.now();
  const deadline = started + 45_000;
  while (true) {
    await tasks.tick();
    await tasks.idle();
    const task = await tasks.get(taskId);
    if (task?.status === "review") return;
    if (task?.status === "blocked" || Date.now() >= deadline) {
      const stages = {
        status: task?.status,
        error: task?.error,
        worker: task?.sessionId ? (await store.session(task.sessionId)).status : undefined,
        reviewer: task?.reviewer?.sessionId
          ? (await store.session(task.reviewer.sessionId)).status
          : undefined,
      };
      throw new Error(
        `Crew fixture did not reach review after ${Date.now() - started}ms: ${JSON.stringify(stages)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
async function setup(delayAssignment = false, failingReviews = 0) {
  const root = resolve("temp/test-results");
  mkdirSync(root, { recursive: true });
  const directory = mkdtempSync(join(root, "crew-lifecycle-"));
  const cwd = join(directory, "project");
  mkdirSync(cwd);
  execFileSync("git", ["init", "-q"], { cwd, windowsHide: true });
  writeFileSync(join(cwd, "backend.ts"), "export const value = 1;\n");
  writeFileSync(join(cwd, "ui.ts"), "export const view = 1;\n");
  const store = new HostStore(join(directory, "host.db"));
  const project = await store.addProject(cwd, "Crew lifecycle");
  const worker: HostProvider = {
    send: vi.fn(async (input) => {
      input.onEvent({ type: "message.delta", text: "Implementation complete" });
      input.onEvent({ type: "message.completed" });
    }),
    cancel: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    bind: vi.fn(),
    approve: vi.fn(),
    answer: vi.fn(),
  };
  const reviewer: HostProvider = {
    ...worker,
    send: vi.fn(async (input) => {
      const verdict = failingReviews-- > 0 ? "FAIL: backend.ts lacks the requested change" : "PASS";
      input.onEvent({
        type: "message.delta",
        text: `Checked the assigned files.\nVERDICT: ${verdict}`,
      });
      input.onEvent({ type: "message.completed" });
    }),
  };
  const engine = new HostEngine(store, { codex: worker, claude: reviewer });
  const tasks = new HostTasks(store, engine);
  tasks.repairDelegation = {
    call: vi.fn(async () => ({
      runId: "repair-advisor",
      status: "succeeded",
      result: "Correct the reviewed finding.",
    })),
  } as unknown as HostTasks["repairDelegation"];
  const crews = new HostCrews(store, engine, tasks, async () => ({
    models: {
      codex: [{ id: "codex:test", name: "Worker", harness: "codex" }],
      claude: [{ id: "claude:test", name: "Reviewer", harness: "claude" }],
    },
    errors: {},
  }));
  cleanups.push(async () => {
    crews.stop();
    tasks.stop();
    await tasks.idle();
    await engine.close();
    await store.close();
    if (!resolve(directory).startsWith(`${root}\\`) && !resolve(directory).startsWith(`${root}/`))
      throw new Error("Unexpected fixture path");
    rmSync(directory, { recursive: true, force: true });
  });
  const agent = (id: string, role: "coordinator" | "specialist" | "reviewer") => ({
    id,
    name: id,
    role,
    selection: "fixed",
    instructions: "",
    candidates: [
      {
        id,
        harness: role === "reviewer" ? "claude" : "codex",
        model: role === "reviewer" ? "claude:test" : "codex:test",
        modelSettings: {},
        capabilities: {},
      },
    ],
  });
  await crews.save({
    id: "crew",
    name: "Crew",
    projectId: project.id,
    updatedAt: 0,
    policy: defaultCrewPolicy,
    agents: [
      agent("lead", "coordinator"),
      agent("backend", "specialist"),
      agent("reviewer", "reviewer"),
    ],
  });
  const lead = await engine.command({
    type: "create",
    commandId: randomUUID(),
    projectId: project.id,
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
    modelSettings: {},
  });
  const principal = { projectId: project.id, sessionId: lead.sessionId };
  await crews.startRun(project.id, "crew", "Implement backend", "run", "supervised", principal);
  const launchGate = Promise.withResolvers<void>();
  let permit = true;
  if (delayAssignment) {
    const tick = tasks.tick.bind(tasks);
    vi.spyOn(tasks, "tick").mockImplementationOnce(async () => {
      await launchGate.promise;
      return tick();
    });
  }
  const assign = () =>
    crews.assign(
      project.id,
      {
        runId: "run",
        requestId: "backend",
        memberId: "backend",
        title: "Backend",
        prompt: "Implement backend",
        files: ["backend.ts"],
      },
      principal,
    );
  const assignment = delayAssignment
    ? await store.db.withAuthorization(async () => permit, assign)
    : await assign();
  if (delayAssignment) {
    permit = false;
    launchGate.resolve();
  }
  await waitForReview(tasks, store, assignment.taskId);
  return { crews, tasks, project, principal, assignment, cwd, reviewer, worker, store, engine };
}

it("runs accepted Crew assignment after its originating project permit closes", async () => {
  const f = await setup(true);
  const task = await f.tasks.get(f.assignment.taskId);
  expect(task?.status).toBe("review");
  expect(task?.crewRunId).toBe("run");
  expect(task?.sessionId).toBeTruthy();
  expect(task?.reviewerConfig?.harness).toBe("claude");
  expect(f.worker.send).toHaveBeenCalled();
  expect(f.reviewer.send).toHaveBeenCalled();
}, 90000);

it("corrects a failed crew review in place instead of blocking the assignment", async () => {
  const f = await setup(false, 1);
  const task = await f.tasks.get(f.assignment.taskId);
  expect(task).toMatchObject({ status: "review", repairAttempts: 1 });
  expect(task?.attemptHistory?.map((attempt) => attempt.verdict)).toEqual(["fail", "pass"]);
  await vi.waitFor(() => expect(f.worker.send).toHaveBeenCalledTimes(2), {
    timeout: 15000,
  });
}, 90000);

it("runs a distinct selected reviewer and accepts scoped results despite unrelated edits", async () => {
  const f = await setup();
  expect(f.reviewer.send).toHaveBeenCalledOnce();
  expect((await f.tasks.get(f.assignment.taskId))?.reviewerConfig?.harness).toBe("claude");
  await expect(f.tasks.move(f.assignment.taskId, "done")).rejects.toThrow("crew coordinator");
  expect((await f.tasks.get(f.assignment.taskId))?.status).toBe("review");
  writeFileSync(join(f.cwd, "ui.ts"), "export const view = 2;\n");
  await f.crews.call(
    "crews.accept",
    { runId: "run", taskId: f.assignment.taskId },
    f.project.id,
    f.principal,
  );
  expect((await f.tasks.get(f.assignment.taskId))?.status).toBe("done");
}, 90000);

it("invalidates stale review when owned content changes and requires an independent recheck", async () => {
  const f = await setup();
  writeFileSync(join(f.cwd, "backend.ts"), "export const value = 2;\n");
  await expect(f.tasks.move(f.assignment.taskId, "done")).rejects.toThrow("crew coordinator");
  expect((await f.tasks.get(f.assignment.taskId))?.status).toBe("review");
  await expect(
    f.crews.call(
      "crews.accept",
      { runId: "run", taskId: f.assignment.taskId },
      f.project.id,
      f.principal,
    ),
  ).rejects.toThrow("changed");
  expect((await f.tasks.get(f.assignment.taskId))?.status).toBe("blocked");
  await f.tasks.recheckReview(f.assignment.taskId);
  await waitForReview(f.tasks, f.store, f.assignment.taskId);
  await f.crews.call(
    "crews.accept",
    { runId: "run", taskId: f.assignment.taskId },
    f.project.id,
    f.principal,
  );
  expect(f.reviewer.send).toHaveBeenCalledTimes(2);
}, 90000);

it("starts one independent coordinator on a retried owner launch", async () => {
  const f = await setup();
  const first = await f.crews.startRun(
    f.project.id,
    "crew",
    "New deliverable",
    "new-run",
    "supervised",
  );
  const second = await f.crews.startRun(
    f.project.id,
    "crew",
    "New deliverable",
    "new-run",
    "supervised",
  );
  expect(first.coordinatorSessionId).toBe(second.coordinatorSessionId);
  expect(first.coordinatorSessionId).not.toBe(f.principal.sessionId);
  expect(first.sourceTaskId).toBeTruthy();
  // A launch the Host defers is retried by its scheduler tick, which this fixture must drive itself.
  const deadline = Date.now() + 45_000;
  while (vi.mocked(f.worker.send).mock.calls.length < 2) {
    if (Date.now() >= deadline) {
      const task = await f.tasks.get(first.sourceTaskId!);
      const run = (await f.crews.list(f.project.id)).runs.find((entry) => entry.id === first.id);
      throw new Error(
        `The coordinator never received its request: ${JSON.stringify({ task: task?.status, taskError: task?.error, run: run?.status, runError: run?.error })}`,
      );
    }
    await f.tasks.tick();
    await f.tasks.idle();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await vi.waitFor(
    async () => expect((await f.store.session(first.coordinatorSessionId!)).status).toBe("idle"),
    { timeout: 15000 },
  );
  expect(f.worker.send).toHaveBeenCalledTimes(2);
}, 90000);

const crewTask = (projectId: string, prompt: string, status: "todo" | "queued" = "todo") => ({
  id: "crew-task",
  projectId,
  title: "Crew task",
  prompt,
  harness: "codex" as const,
  model: "codex:test",
  modelSettings: {},
  runtimeMode: "supervised" as const,
  maxRunMinutes: 0,
  isolate: false,
  review: false,
  executor: { kind: "crew" as const, crewDefinitionId: "crew" },
  status,
});

/** Runs `during` after the coordinator launched and before the task records it. */
function interruptCrewLaunch(tasks: HostTasks, during: () => Promise<unknown>) {
  const runner = tasks.crewRunner!;
  const start = runner.start.bind(runner);
  return vi.spyOn(runner, "start").mockImplementationOnce(async (task) => {
    const coordinator = await start(task);
    await during();
    return coordinator;
  });
}

it("keeps the launched crew when the owner presses Start again during the launch", async () => {
  const f = await setup();
  await f.tasks.save(crewTask(f.project.id, "Deliver the page"));
  const starts = interruptCrewLaunch(f.tasks, () => f.tasks.startTask("crew-task"));
  await f.tasks.startTask("crew-task");
  await vi.waitFor(async () => expect((await f.tasks.get("crew-task"))?.status).toBe("running"), {
    timeout: 15000,
  });
  const task = (await f.tasks.get("crew-task"))!;
  const runs = (await f.crews.list(f.project.id)).runs.filter((run) => run.id !== "run");
  expect(runs).toMatchObject([{ id: task.crewExecutionId, status: "active" }]);
  expect(starts).toHaveBeenCalledTimes(1);
}, 90000);

it("starts a new crew when the task is edited while its first crew launches", async () => {
  const f = await setup();
  await f.tasks.save(crewTask(f.project.id, "Deliver the page"));
  let replaced: string | undefined;
  interruptCrewLaunch(f.tasks, async () => {
    replaced = (await f.tasks.get("crew-task"))!.crewExecutionId;
    await f.tasks.save(crewTask(f.project.id, "Deliver the revised page", "queued"));
  });
  await f.tasks.startTask("crew-task");
  await vi.waitFor(
    async () => {
      await f.tasks.tick();
      expect((await f.tasks.get("crew-task"))?.status).toBe("running");
    },
    { timeout: 15000 },
  );
  const task = (await f.tasks.get("crew-task"))!;
  expect(replaced).toBeTruthy();
  expect(task.crewExecutionId).not.toBe(replaced);
  const runs = new Map((await f.crews.list(f.project.id)).runs.map((run) => [run.id, run]));
  expect(runs.get(replaced!)?.status).toBe("paused");
  expect(runs.get(task.crewExecutionId!)?.status).toBe("active");
  await vi.waitFor(
    () =>
      expect(
        vi.mocked(f.worker.send).mock.calls.some(([input]) => input.text.includes("revised page")),
      ).toBe(true),
    { timeout: 15000 },
  );
}, 90000);

it("lets an agent launch a separate coordinator and reuses host-wide crews in another project", async () => {
  const f = await setup();
  const run = await f.crews.startRun(
    f.project.id,
    "crew",
    "Separate work",
    "separate",
    "supervised",
    f.principal,
    true,
  );
  expect(run.coordinatorSessionId).not.toBe(f.principal.sessionId);
  const replay = await f.crews.startRun(
    f.project.id,
    "crew",
    "Separate work",
    "separate",
    "supervised",
    f.principal,
    true,
  );
  expect(replay.coordinatorSessionId).toBe(run.coordinatorSessionId);
  await expect(
    f.crews.call("crews.get", { runId: run.id }, f.project.id, f.principal),
  ).resolves.toMatchObject({ id: run.id });
  await expect(
    f.crews.call("crews.finish", { runId: run.id }, f.project.id, f.principal),
  ).rejects.toThrow();
  const definition = (await f.crews.list(f.project.id)).definitions[0]!;
  await f.crews.save({ ...definition, id: "shared", projectId: undefined, updatedAt: 0 });
  const otherCwd = join(f.cwd, "other");
  mkdirSync(otherCwd);
  const other = await f.store.addProject(otherCwd, "Other");
  expect((await f.crews.list(other.id)).definitions.map((d) => d.id)).toEqual(["shared"]);
  const remoteRun = await f.crews.startRun(
    other.id,
    "shared",
    "Other work",
    "other-run",
    "supervised",
  );
  expect(remoteRun.sourceTaskId).toBeTruthy();
  let coordinatorSessionId = remoteRun.coordinatorSessionId;
  await vi.waitFor(
    async () => {
      await f.tasks.tick();
      await f.tasks.idle();
      const current = (await f.crews.list(other.id)).runs.find(
        (entry) => entry.id === remoteRun.id,
      );
      const source = await f.tasks.get(remoteRun.sourceTaskId!);
      expect(source?.status, `Coordinator source: ${source?.error ?? "no error"}`).not.toBe(
        "blocked",
      );
      coordinatorSessionId = current?.coordinatorSessionId;
      expect(coordinatorSessionId).toBeTruthy();
    },
    { timeout: 15000 },
  );
  expect((await f.store.session(coordinatorSessionId!)).projectId).toBe(other.id);
}, 90000);

it("runs crew tasks with one worker slot and completes only after crew acceptance", async () => {
  const f = await setup();
  await f.crews.call(
    "crews.accept",
    { runId: "run", taskId: f.assignment.taskId },
    f.project.id,
    f.principal,
  );
  await f.crews.call("crews.finish", { runId: "run" }, f.project.id, f.principal);
  await f.tasks.limits.save({ maxRunningTasks: 1 });
  await f.tasks.save({
    id: "parent",
    projectId: f.project.id,
    title: "Team deliverable",
    prompt: "Implement backend",
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
    maxRunMinutes: 0,
    isolate: false,
    review: false,
    continueUntilDone: false,
    executor: { kind: "crew", crewDefinitionId: "crew" },
    status: "queued",
  });
  await f.tasks.tick();
  await f.tasks.idle();
  const parent = (await f.tasks.get("parent"))!;
  expect(parent.status).toBe("running");
  expect(parent.crewExecutionId).toBeTruthy();
  expect(parent.sessionId).not.toBe(f.principal.sessionId);
  await vi.waitFor(
    async () => expect((await f.store.session(parent.sessionId!)).status).toBe("idle"),
    {
      timeout: 15000,
    },
  );
  await f.tasks.tick();
  expect((await f.tasks.get("parent"))?.status).toBe("running");
  await expect(f.tasks.move("parent", "done")).rejects.toThrow();
  const principal = { projectId: f.project.id, sessionId: parent.sessionId! };
  await expect(
    f.crews.call("crews.finish", { runId: parent.crewExecutionId }, f.project.id, principal),
  ).rejects.toThrow("Delegate");
  const child = await f.crews.assign(
    f.project.id,
    {
      runId: parent.crewExecutionId,
      requestId: "child",
      memberId: "backend",
      title: "Child",
      prompt: "Implement",
      files: ["backend.ts"],
    },
    principal,
  );
  await waitForReview(f.tasks, f.store, child.taskId);
  await f.crews.call(
    "crews.accept",
    { runId: parent.crewExecutionId, taskId: child.taskId },
    f.project.id,
    principal,
  );
  await f.crews.call("crews.finish", { runId: parent.crewExecutionId }, f.project.id, principal);
  await vi.waitFor(
    async () => {
      await f.tasks.tick();
      await f.tasks.idle();
      const current = await f.tasks.get("parent");
      expect(current?.status, `Parent completion: ${current?.error ?? "no error"}`).toBe("done");
    },
    { timeout: 15000 },
  );
}, 90000);

it("admits a third crew after idle coordinators retire and retries a stopped task", async () => {
  const f = await setup();
  await f.crews.call(
    "crews.accept",
    { runId: "run", taskId: f.assignment.taskId },
    f.project.id,
    f.principal,
  );
  await f.crews.call("crews.finish", { runId: "run" }, f.project.id, f.principal);
  await f.tasks.limits.save({ maxRunningTasks: 2 });
  for (const id of ["one", "two"])
    await f.tasks.save({
      id,
      projectId: f.project.id,
      title: id,
      prompt: "Implement",
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      maxRunMinutes: 0,
      isolate: false,
      review: false,
      continueUntilDone: false,
      executor: { kind: "crew", crewDefinitionId: "crew" },
      status: "queued",
    });
  await f.tasks.tick();
  await f.tasks.idle();
  const first = (await f.tasks.get("one"))!;
  const second = (await f.tasks.get("two"))!;
  expect(first.status).toBe("running");
  expect(second.status).toBe("running");
  expect(first.crewExecutionId).not.toBe(second.crewExecutionId);
  expect(first.sessionId).not.toBe(second.sessionId);
  for (const parent of [first, second]) {
    await vi.waitFor(
      async () => expect((await f.store.session(parent.sessionId!)).status).toBe("idle"),
      { timeout: 15000 },
    );
  }
  const work = getSessionWork(f.store);
  await work.reconcile();
  for (const parent of [first, second]) {
    const coordinator = (await work.list()).find(
      (item) =>
        item.source.kind === "crew.coordinator" && item.source.id === parent.crewExecutionId,
    );
    expect(coordinator?.state).toBe("completed");
  }
  await f.tasks.save({
    id: "three",
    projectId: f.project.id,
    title: "three",
    prompt: "Implement",
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
    maxRunMinutes: 0,
    isolate: false,
    review: false,
    continueUntilDone: false,
    executor: { kind: "crew", crewDefinitionId: "crew" },
    status: "queued",
  });
  await vi.waitFor(
    async () => {
      await f.tasks.tick();
      await f.tasks.idle();
      const third = await f.tasks.get("three");
      expect(third?.status, `Third crew: ${third?.error ?? "no error"}`).toBe("running");
      expect(third?.crewExecutionId).toBeTruthy();
    },
    { timeout: 15000 },
  );
  expect((await f.tasks.get("one"))?.status).toBe("running");
  expect((await f.tasks.get("two"))?.status).toBe("running");
  await f.tasks.move("one", "blocked");
  expect((await f.tasks.get("one"))?.status).toBe("blocked");
  expect(
    (await f.crews.list(f.project.id)).runs.find((r) => r.id === first.crewExecutionId)?.status,
  ).toBe("paused");
  expect(
    (await f.crews.list(f.project.id)).runs.find((r) => r.id === second.crewExecutionId)?.status,
  ).toBe("active");
  const original = (await work.list()).find(
    (item) => item.source.kind === "crew.coordinator" && item.source.id === first.crewExecutionId,
  );
  expect(original?.receipt).toBeTruthy();
  await f.engine.waitForRun(original!.receipt!.sessionId, original!.receipt!.runId);
  await work.reconcile();
  await f.tasks.move("one", "queued");
  await vi.waitFor(
    async () => {
      await f.tasks.tick();
      await f.tasks.idle();
      const retried = await f.tasks.get("one");
      expect(retried?.crewExecutionId).not.toBe(first.crewExecutionId);
      expect(retried?.status, `Retry failed: ${retried?.error ?? "no error"}`).toBe("running");
    },
    { timeout: 15000 },
  );
}, 90000);

it("classifies the exact capacity wait separately from unknown coordinator dispatch", async () => {
  const f = await setup();
  const storage = new WorkStorage(f.store, Date.now);
  const run = { id: "held-coordinator", notifications: {} } as CrewRun;
  const work = await storage.submit({
    source: { kind: "crew.coordinator", id: run.id, occurrence: "0" },
    projectId: f.project.id,
    payload: {},
  });
  await storage.save({
    ...work,
    state: "waiting",
    wait: { code: "capacity", message: "Shared Work capacity is full." },
  });
  expect(await crewCoordinatorWorkWait(f.store, run)).toEqual({
    reason: "Shared Work capacity is full.",
    unstarted: true,
  });
  await storage.save({ ...work, state: "unknown", reserved: true, dispatchStarted: true });
  const list = vi.spyOn(WorkStorage.prototype, "list");
  expect(await crewCoordinatorWorkWait(f.store, run)).toEqual({
    reason: "Coordinator dispatch outcome is unknown; waiting for recovery.",
    unstarted: false,
  });
  // The exact occurrence is read by its key, never by parsing the whole Work history.
  expect(list).not.toHaveBeenCalled();
  list.mockRestore();
}, 90000);
