import { afterEach, describe, expect, it } from "vitest";
import { HostStore } from "../store";
import { HostSprints } from "./sprints";
import { createSprintView } from "../domains/sprints/visibility";
import { createWorkAccess } from "../domains/projects/work-visibility";
import {
  sprintProjectKey,
  type SprintCreateInput,
  type SprintTaskSnapshot,
} from "../../src/features/tasks/model/hostSprints";

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});
async function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  let time = 1000;
  const sprints = new HostSprints(store, () => time);
  const projects = [
    { environmentId: "pc", projectId: "a", cwd: "/a", name: "A" },
    { environmentId: "mac", projectId: "b", cwd: "/b", name: "B" },
  ];
  const input: SprintCreateInput = {
    id: "one",
    requestId: "create",
    name: "Sprint 1",
    projects,
    capacityPoints: 20,
    projectCapacities: { [sprintProjectKey(projects[0])]: 10 },
  };
  const task = (
    id: string,
    projectId: string,
    status: SprintTaskSnapshot["status"] = "todo",
  ): SprintTaskSnapshot => ({ id, projectId, title: id, status, updatedAt: time });
  await sprints.ingest({
    environmentId: "pc",
    cursor: 0,
    snapshot: { cursor: 0, tasks: [task("same", "a")] },
  });
  await sprints.ingest({
    environmentId: "mac",
    cursor: 0,
    snapshot: { cursor: 0, tasks: [task("same", "b")] },
  });
  return {
    store,
    sprints,
    input,
    task,
    advance: (value: number) => {
      time = value;
    },
  };
}

describe("HostSprints", () => {
  it("identifies a read-only partial sprint without disclosing its other project", async () => {
    const { sprints, input } = await setup();
    const sprint = await sprints.create(input);
    const access = createWorkAccess(
      async () => ({ projectIds: new Set<string>(), folders: new Set<string>() }),
      { authorized: async () => true },
    );
    await access.admit();
    const view = createSprintView({ environmentId: "mac" }, access);
    const board = await view.board(await sprints.list());
    expect(board.sprints).toMatchObject([{ partial: true, projects: [input.projects[0]] }]);
    expect((await view.report(await sprints.report("one"))).sprint).toEqual(board.sprints[0]);
    expect(() => view.requireWhole(sprint)).toThrow();
  });
  it("allows removing a project only after its last planned task was deleted", async () => {
    const { sprints, input } = await setup();
    await sprints.create(input);
    await sprints.plan({
      environmentId: "mac",
      projectId: "b",
      taskId: "same",
      sprintId: "one",
      expectedRevision: 0,
      requestId: "plan",
    });
    const update = { projects: [input.projects[0]], expectedRevision: 1, requestId: "remove" };
    await expect(sprints.update("one", update)).rejects.toThrow("Remove this project's tasks");
    await sprints.ingest({
      environmentId: "mac",
      cursor: 1,
      events: [
        {
          sequence: 1,
          projectId: "b",
          taskId: "same",
          status: "todo",
          deleted: true,
          effectiveAt: 1100,
        },
      ],
    });
    expect((await sprints.update("one", update)).projects).toEqual(update.projects);
    expect((await sprints.report("one")).tasks).toEqual([]);
  });
  it("archives an unstarted plan once, preserving estimates and releasing epic context", async () => {
    const { sprints, input } = await setup();
    await sprints.create(input);
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      storyPoints: 5,
      expectedRevision: 0,
      requestId: "plan",
    });
    await sprints.setEpicContext({
      environmentId: "pc",
      epicId: "goal",
      sprintId: "one",
      expectedRevision: 0,
      requestId: "epic",
    });
    const command = { requestId: "archive", expectedRevision: 1 };
    const archived = await sprints.archive("one", command);
    expect(archived.state).toBe("archived");
    expect(archived.completedAt).toBeUndefined();
    expect(await sprints.archive("one", command)).toEqual(archived);
    expect(await sprints.list()).toMatchObject({
      planning: [{ sprintId: null, storyPoints: 5, revision: 2 }],
      contexts: [{ sprintId: null, revision: 2 }],
    });
    expect(await sprints.report("one")).toMatchObject({
      frozen: true,
      tasks: [{ storyPoints: 5 }],
    });
  });
  it("preserves UTC calendar days and distinguishes the start baseline from same-time scope changes", async () => {
    const { sprints, input } = await setup();
    const dates = { startsAt: Date.UTC(2026, 11, 28), endsAt: Date.UTC(2027, 0, 1) };
    await sprints.create({ ...input, ...dates });
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      storyPoints: 5,
      expectedRevision: 0,
      requestId: "plan",
    });
    await sprints.start("one", { expectedRevision: 1, requestId: "start" });
    const report = await sprints.report("one");
    expect(report.sprint).toMatchObject(dates);
    const scope = report.ledger.find((entry) => entry.kind === "scope")!;
    const start = report.ledger.find((entry) => entry.kind === "start")!;
    expect(scope.at).toBe(start.at);
    expect(scope.sequence).toBeLessThan(start.sequence);
    await expect(
      sprints.archive("one", { requestId: "archive", expectedRevision: 2 }),
    ).rejects.toThrow("Complete");
  });
  it("requires exact source cursor to recover a history gap and marks reseeded history incomplete", async () => {
    const { sprints, input, task, advance } = await setup();
    await sprints.create(input);
    advance(5000);
    await expect(
      sprints.ingest({
        environmentId: "pc",
        fromCursor: 1,
        historyGap: true,
        cursor: 7,
        snapshot: { cursor: 7, tasks: [task("same", "a", "done")], historyAvailableFrom: 4000 },
      }),
    ).rejects.toThrow("cursor gap");
    await sprints.ingest({
      environmentId: "pc",
      fromCursor: 0,
      historyGap: true,
      cursor: 7,
      snapshot: { cursor: 7, tasks: [task("same", "a", "done")], historyAvailableFrom: 4000 },
    });
    const source = (await sprints.report("one")).sources.find(
      (entry) => entry.environmentId === "pc",
    );
    expect(source).toMatchObject({ cursor: 7, historyAvailableFrom: 5000 });
  });
  it("marks delayed effective times as incomplete history instead of inventing exact earlier totals", async () => {
    const { sprints, input, advance } = await setup();
    await sprints.create(input);
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      storyPoints: 5,
      expectedRevision: 0,
      requestId: "plan",
    });
    advance(2000);
    await sprints.start("one", { expectedRevision: 1, requestId: "start" });
    await sprints.ingest({
      environmentId: "pc",
      cursor: 1,
      events: [
        {
          sequence: 1,
          projectId: "a",
          taskId: "same",
          status: "done",
          effectiveAt: 1500,
          deleted: false,
        },
      ],
    });
    const report = await sprints.report("one"),
      event = report.ledger.at(-1)!;
    expect(event).toMatchObject({ at: 2000, effectiveAt: 1500 });
    expect(
      report.sources.find((source) => source.environmentId === "pc")?.historyAvailableFrom,
    ).toBe(2000);
    expect(report.totals.completedPoints).toBe(5);
  });
  it("blocks lifecycle and planning until paged sources catch up inside the sprint's project scope", async () => {
    const { sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.ingest({ environmentId: "pc", cursor: 0, events: [], caughtUp: false });
    await expect(
      sprints.start("one", { expectedRevision: 1, requestId: "pending-start" }),
    ).rejects.toThrow("Refresh all");
    await expect(
      sprints.plan({
        environmentId: "pc",
        projectId: "a",
        taskId: "same",
        sprintId: "one",
        expectedRevision: 0,
        requestId: "pending-plan",
      }),
    ).rejects.toThrow("Refresh the task");
    await sprints.ingest({
      environmentId: "pc",
      cursor: 0,
      visibleProjectIds: [],
      snapshot: { cursor: 0, tasks: [] },
      caughtUp: true,
    });
    await expect(
      sprints.start("one", { expectedRevision: 1, requestId: "wrong-scope" }),
    ).rejects.toThrow("Refresh all");
    await sprints.ingest({
      environmentId: "pc",
      cursor: 0,
      visibleProjectIds: ["a"],
      snapshot: { cursor: 0, tasks: [task("same", "a")] },
      caughtUp: true,
    });
    expect(
      (await sprints.start("one", { expectedRevision: 1, requestId: "ready-start" })).state,
    ).toBe("active");
  });
  it("preserves omitted optional fields and explicitly clears goal and dates over JSON", async () => {
    const { sprints, input } = await setup();
    await sprints.create({ ...input, goal: "Original goal", startsAt: 1000, endsAt: 5000 });
    const retained = await sprints.update("one", {
      expectedRevision: 1,
      requestId: "rename",
      name: "Renamed",
    });
    expect(retained).toMatchObject({ goal: "Original goal", startsAt: 1000, endsAt: 5000 });
    const cleared = await sprints.update(
      "one",
      JSON.parse(
        JSON.stringify({
          expectedRevision: 2,
          requestId: "clear",
          goal: null,
          startsAt: null,
          endsAt: null,
        }),
      ),
    );
    expect(cleared.goal).toBeUndefined();
    expect(cleared.startsAt).toBeUndefined();
    expect(cleared.endsAt).toBeUndefined();
    expect((await sprints.get("one"))?.name).toBe("Renamed");
  });
  it("keeps cross-machine identities separate and replays commands without double changes", async () => {
    const { sprints, input } = await setup();
    const created = await sprints.create(input);
    expect(await sprints.create(input)).toEqual(created);
    await expect(sprints.create({ ...input, name: "Different" })).rejects.toThrow(
      "different sprint changes",
    );
    const a = {
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      expectedRevision: 0,
      requestId: "plan-a",
      storyPoints: 3,
    };
    await sprints.plan(a);
    await sprints.plan(a);
    await sprints.plan({
      ...a,
      environmentId: "mac",
      projectId: "b",
      requestId: "plan-b",
      storyPoints: 5,
    });
    expect((await sprints.report("one")).totals).toMatchObject({
      tasks: 2,
      points: 8,
      remainingPoints: 8,
    });
    await expect(sprints.plan({ ...a, requestId: "stale" })).rejects.toThrow("planning changed");
    await expect(
      sprints.update("one", { expectedRevision: 0, requestId: "stale-sprint", name: "No" }),
    ).rejects.toThrow("Sprint changed");
  });
  it("journals completion, reopening, deletion and duplicate source delivery exactly once", async () => {
    const { sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      storyPoints: 8,
      expectedRevision: 0,
      requestId: "plan",
    });
    await sprints.start("one", { expectedRevision: 1, requestId: "start" });
    const event = {
      sequence: 1,
      projectId: "a",
      taskId: "same",
      status: "done" as const,
      effectiveAt: 1100,
      deleted: false,
      task: task("same", "a", "done"),
    };
    await sprints.ingest({ environmentId: "pc", cursor: 1, events: [event] });
    const report = await sprints.report("one");
    expect(report.totals.completedPoints).toBe(8);
    await sprints.ingest({ environmentId: "pc", cursor: 1, events: [event] });
    expect((await sprints.report("one")).ledger).toHaveLength(report.ledger.length);
    await sprints.ingest({
      environmentId: "pc",
      cursor: 2,
      events: [{ ...event, sequence: 2, status: "review", effectiveAt: 1200 }],
    });
    expect((await sprints.report("one")).totals.remainingPoints).toBe(8);
    await sprints.ingest({
      environmentId: "pc",
      cursor: 3,
      events: [{ ...event, sequence: 3, deleted: true, effectiveAt: 1300 }],
    });
    expect((await sprints.report("one")).totals).toMatchObject({
      points: 0,
      completedPoints: 0,
      deleted: 1,
    });
  });
  it("rolls back cursor gaps and freezes completed reports after future source changes", async () => {
    const { sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      storyPoints: 5,
      expectedRevision: 0,
      requestId: "plan",
    });
    await expect(
      sprints.ingest({
        environmentId: "pc",
        cursor: 2,
        events: [
          {
            sequence: 2,
            projectId: "a",
            taskId: "same",
            status: "done",
            effectiveAt: 1200,
            deleted: false,
          },
        ],
      }),
    ).rejects.toThrow("cursor gap");
    expect(
      (await sprints.list()).sources.find((source) => source.environmentId === "pc")?.cursor,
    ).toBe(0);
    await sprints.start("one", { expectedRevision: 1, requestId: "start" });
    await sprints.complete("one", { expectedRevision: 2, requestId: "finish" });
    const frozen = await sprints.report("one");
    await sprints.ingest({
      environmentId: "pc",
      cursor: 1,
      events: [
        {
          sequence: 1,
          projectId: "a",
          taskId: "same",
          status: "done",
          effectiveAt: 2000,
          deleted: false,
          task: task("same", "a", "done"),
        },
      ],
    });
    expect(await sprints.report("one")).toEqual(frozen);
    expect(frozen.frozen).toBe(true);
  });
  it("refuses stale source lifecycle and task planning without mutating execution tables", async () => {
    const { store, sprints, input, advance } = await setup();
    await sprints.create(input);
    advance(62000);
    await expect(sprints.start("one", { expectedRevision: 1, requestId: "start" })).rejects.toThrow(
      "Refresh all",
    );
    await expect(
      sprints.plan({
        environmentId: "pc",
        projectId: "a",
        taskId: "same",
        sprintId: "one",
        expectedRevision: 0,
        requestId: "plan",
      }),
    ).rejects.toThrow("Refresh the task");
    expect(
      await store.db.prepare("SELECT name FROM sqlite_master WHERE name='tasks'").get(),
    ).toBeUndefined();
    expect((await sprints.get("one"))?.state).toBe("planned");
  });
  it("atomically carries unfinished selected work to backlog and preserves frozen membership", async () => {
    const { sprints, input } = await setup();
    await sprints.create(input);
    const planned = await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      storyPoints: 3,
      expectedRevision: 0,
      requestId: "plan",
    });
    await sprints.start("one", { expectedRevision: 1, requestId: "start" });
    const { sprintTaskKey } = await import("../../src/features/tasks/model/hostSprints");
    await expect(
      sprints.complete("one", {
        expectedRevision: 2,
        requestId: "bad-finish",
        rollover: { taskKeys: ["missing"], targetSprintId: null },
      }),
    ).rejects.toThrow("unfinished");
    expect((await sprints.get("one"))?.state).toBe("active");
    await sprints.complete("one", {
      expectedRevision: 2,
      requestId: "finish",
      rollover: { taskKeys: [sprintTaskKey(planned)], targetSprintId: null },
    });
    expect((await sprints.list()).planning[0]).toMatchObject({ sprintId: null, revision: 2 });
    expect((await sprints.report("one")).tasks[0].sprintId).toBe("one");
  });
  it("advances filtered source pages while requiring explicit scope snapshots", async () => {
    const { sprints, task } = await setup();
    await sprints.ingest({
      environmentId: "pc",
      cursor: 3,
      visibleProjectIds: ["a"],
      snapshot: { cursor: 3, tasks: [task("same", "a")] },
    });
    await sprints.ingest({
      environmentId: "pc",
      fromCursor: 3,
      cursor: 6,
      visibleProjectIds: ["a"],
      events: [
        {
          sequence: 5,
          projectId: "a",
          taskId: "same",
          status: "done",
          effectiveAt: 2000,
          deleted: false,
        },
      ],
    });
    expect(
      (await sprints.list()).sources.find((source) => source.environmentId === "pc")?.cursor,
    ).toBe(6);
    await expect(
      sprints.ingest({
        environmentId: "pc",
        fromCursor: 6,
        cursor: 9,
        visibleProjectIds: ["a"],
        events: [
          {
            sequence: 8,
            projectId: "a",
            taskId: "same",
            status: "done",
            effectiveAt: 2000,
            deleted: false,
          },
          {
            sequence: 7,
            projectId: "a",
            taskId: "same",
            status: "review",
            effectiveAt: 2000,
            deleted: false,
          },
        ],
      }),
    ).rejects.toThrow("strictly ordered");
    await expect(
      sprints.ingest({
        environmentId: "pc",
        fromCursor: 5,
        cursor: 7,
        visibleProjectIds: ["a"],
        events: [],
      }),
    ).rejects.toThrow("cursor gap");
    await expect(
      sprints.ingest({
        environmentId: "pc",
        fromCursor: 6,
        cursor: 7,
        visibleProjectIds: ["a", "b"],
        events: [],
      }),
    ).rejects.toThrow("scoped snapshot");
  });
  it("inherits epic context only for newly discovered tasks inside sprint project scope", async () => {
    const { sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.setEpicContext({
      environmentId: "pc",
      epicId: "goal",
      sprintId: "one",
      requestId: "context",
      expectedRevision: 0,
    });
    await sprints.ingest({
      environmentId: "pc",
      cursor: 1,
      events: [
        {
          sequence: 1,
          projectId: "a",
          taskId: "generated",
          status: "todo",
          deleted: false,
          effectiveAt: 1100,
          task: { ...task("generated", "a"), epicId: "goal" },
        },
      ],
    });
    expect((await sprints.list()).planning).toMatchObject([
      { taskId: "generated", sprintId: "one", storyPoints: null },
    ]);
    await expect(
      sprints.plan({
        environmentId: "pc",
        projectId: "a",
        taskId: "generated",
        sprintId: "one",
        expectedRevision: 1,
        requestId: "points",
        storyPoints: 4,
      }),
    ).rejects.toThrow("supported story point");
  });
  it("reconciles epic context creation races without overriding explicit backlog decisions", async () => {
    const { sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.ingest({
      environmentId: "pc",
      cursor: 1,
      events: [
        {
          sequence: 1,
          projectId: "a",
          taskId: "race",
          status: "todo",
          effectiveAt: 1000,
          deleted: false,
          task: { ...task("race", "a"), epicId: "late-context" },
        },
      ],
    });
    await sprints.setEpicContext({
      environmentId: "pc",
      epicId: "late-context",
      sprintId: "one",
      requestId: "late",
      expectedRevision: 0,
    });
    expect((await sprints.list()).planning.find((item) => item.taskId === "race")?.sprintId).toBe(
      "one",
    );
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "race",
      sprintId: null,
      requestId: "explicit-backlog",
      expectedRevision: 1,
    });
    await sprints.setEpicContext({
      environmentId: "pc",
      epicId: "late-context",
      sprintId: "one",
      requestId: "again",
      expectedRevision: 1,
    });
    expect(
      (await sprints.list()).planning.find((item) => item.taskId === "race")?.sprintId,
    ).toBeNull();
  });
  it("forgets a deleted epic's sprint context on this Host and keeps earlier delete hooks", async () => {
    const { store, sprints, input } = await setup();
    await sprints.create({
      ...input,
      projects: [{ ...input.projects[0], environmentId: store.environmentId }],
      projectCapacities: {},
    });
    const context = (epicId: string, requestId: string) =>
      sprints.setEpicContext({
        environmentId: store.environmentId,
        epicId,
        sprintId: "one",
        requestId,
        expectedRevision: 0,
      });
    await context("gone", "gone-context");
    await context("kept", "kept-context");
    const earlier: string[] = [];
    const epics: { onDelete?: (epic: { id: string }) => void } = {
      onDelete: (epic) => earlier.push(epic.id),
    };
    sprints.bindEpics(epics);
    epics.onDelete!({ id: "gone" });
    await expect
      .poll(async () => (await sprints.list()).contexts?.map((item) => item.epicId))
      .toEqual(["kept"]);
    expect(earlier).toEqual(["gone"]);
    // A recreated epic with the same identity starts a fresh context revision.
    await expect(context("gone", "recreated")).resolves.toMatchObject({ revision: 1 });
  });
  it("defaults an omitted rollover to the next planned sprint, else the backlog", async () => {
    const { sprints, input, task } = await setup();
    await sprints.ingest({
      environmentId: "pc",
      cursor: 1,
      events: [
        {
          sequence: 1,
          projectId: "a",
          taskId: "finished",
          status: "done",
          effectiveAt: 1000,
          deleted: false,
          task: task("finished", "a", "done"),
        },
      ],
    });
    await sprints.create(input);
    await sprints.create({ ...input, id: "later", requestId: "later", startsAt: 9000 });
    await sprints.create({ ...input, id: "next", requestId: "next", startsAt: 5000 });
    for (const taskId of ["same", "finished"])
      await sprints.plan({
        environmentId: "pc",
        projectId: "a",
        taskId,
        sprintId: "one",
        expectedRevision: 0,
        requestId: `plan-${taskId}`,
      });
    await sprints.start("one", { expectedRevision: 1, requestId: "start" });
    await sprints.complete("one", { expectedRevision: 2, requestId: "finish" });
    const planning = (await sprints.list()).planning;
    expect(planning.find((item) => item.taskId === "same")?.sprintId).toBe("next");
    expect(planning.find((item) => item.taskId === "finished")?.sprintId).toBe("one");
    expect((await sprints.report("one")).tasks.map((item) => item.sprintId)).toEqual([
      "one",
      "one",
    ]);

    await sprints.start("next", { expectedRevision: 1, requestId: "start-next" });
    await sprints.update("later", {
      expectedRevision: 1,
      requestId: "drop-a",
      projects: [input.projects[1]],
      projectCapacities: {},
    });
    await sprints.complete("next", { expectedRevision: 2, requestId: "finish-next" });
    expect(
      (await sprints.list()).planning.find((item) => item.taskId === "same")?.sprintId,
    ).toBeNull();
  });
  it("keeps every unfinished task in the sprint when the owner deselects all of them", async () => {
    const { sprints, input } = await setup();
    await sprints.create(input);
    await sprints.create({ ...input, id: "next", requestId: "next" });
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      expectedRevision: 0,
      requestId: "plan",
    });
    await sprints.start("one", { expectedRevision: 1, requestId: "start" });
    await sprints.complete("one", {
      expectedRevision: 2,
      requestId: "finish",
      rollover: { taskKeys: [], targetSprintId: null },
    });
    expect((await sprints.list()).planning[0]?.sprintId).toBe("one");
  });
  it("tombstones absent tasks only inside a rehydrated visible project scope", async () => {
    const { sprints, input, task, advance } = await setup();
    await sprints.create(input);
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "same",
      sprintId: "one",
      storyPoints: 5,
      expectedRevision: 0,
      requestId: "plan",
    });
    await sprints.ingest({
      environmentId: "pc",
      cursor: 1,
      visibleProjectIds: [],
      snapshot: { cursor: 1, tasks: [] },
    });
    expect((await sprints.report("one")).totals.points).toBe(5);
    advance(2000);
    await sprints.ingest({
      environmentId: "pc",
      cursor: 3,
      visibleProjectIds: ["a"],
      snapshot: { cursor: 3, tasks: [] },
    });
    const report = await sprints.report("one");
    expect(report.totals).toMatchObject({ points: 0, completedPoints: 0, deleted: 1 });
    expect(
      report.sources.find((source) => source.environmentId === "pc")?.historyAvailableFrom,
    ).toBe(2000);
    expect(report.tasks[0]).toMatchObject({ title: task("same", "a").title, deleted: true });
  });
  const created = (
    task: (id: string, projectId: string) => SprintTaskSnapshot,
    id: string,
    sprintIntent: SprintTaskSnapshot["sprintIntent"],
    sequence = 1,
  ) => ({
    environmentId: "pc",
    cursor: sequence,
    events: [
      {
        sequence,
        projectId: "a",
        taskId: id,
        status: "todo" as const,
        deleted: false,
        effectiveAt: 1100,
        task: { ...task(id, "a"), sprintIntent },
      },
    ],
  });
  it("clears an earlier failed intent when the epic puts the task in a sprint", async () => {
    const { store, sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.ingest(
      created((id, projectId) => ({ ...task(id, projectId), epicId: "goal" }), "child", {
        environmentId: store.environmentId,
        sprintId: "missing",
      }),
    );
    expect((await sprints.list()).intentFailures).toHaveLength(1);
    await sprints.setEpicContext({
      environmentId: "pc",
      epicId: "goal",
      sprintId: "one",
      expectedRevision: 0,
      requestId: "context",
    });
    expect(await sprints.list()).toMatchObject({
      planning: [{ taskId: "child", sprintId: "one" }],
      intentFailures: [],
    });
  });
  it("applies a created task's sprint intent on ingest, once", async () => {
    const { store, sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.ingest(
      created(task, "composed", {
        environmentId: store.environmentId,
        sprintId: "one",
        storyPoints: 3,
      }),
    );
    expect((await sprints.list()).planning).toMatchObject([
      { taskId: "composed", sprintId: "one", storyPoints: 3, revision: 1 },
    ]);
    expect((await sprints.report("one")).tasks.map((item) => item.taskId)).toEqual(["composed"]);
    // The owner's later decision wins over the intent the task still carries.
    await sprints.plan({
      environmentId: "pc",
      projectId: "a",
      taskId: "composed",
      sprintId: null,
      requestId: "owner-backlog",
      expectedRevision: 1,
    });
    await sprints.ingest({
      environmentId: "pc",
      cursor: 1,
      snapshot: {
        cursor: 1,
        tasks: [
          task("same", "a"),
          {
            ...task("composed", "a"),
            sprintIntent: { environmentId: store.environmentId, sprintId: "one" },
          },
        ],
      },
    });
    expect(
      (await sprints.list()).planning.find((item) => item.taskId === "composed")?.sprintId,
    ).toBeNull();
    expect((await sprints.list()).intentFailures ?? []).toEqual([]);
  });
  it("keeps a failed sprint intent visible with its reason until it lands", async () => {
    const { store, sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.ingest(
      created(task, "early", { environmentId: store.environmentId, sprintId: "two" }),
    );
    expect((await sprints.list()).planning).toEqual([]);
    expect((await sprints.list()).intentFailures).toEqual([
      {
        environmentId: "pc",
        projectId: "a",
        taskId: "early",
        sprintId: "two",
        reason: "sprint_missing",
      },
    ]);
    await sprints.create({ ...input, id: "two", requestId: "create-two" });
    await sprints.ingest({
      environmentId: "pc",
      cursor: 1,
      snapshot: {
        cursor: 1,
        tasks: [
          task("same", "a"),
          {
            ...task("early", "a"),
            sprintIntent: { environmentId: store.environmentId, sprintId: "two" },
          },
        ],
      },
    });
    expect((await sprints.list()).planning).toMatchObject([{ taskId: "early", sprintId: "two" }]);
    expect((await sprints.list()).intentFailures).toEqual([]);
  });
  it("records a closed sprint or a project outside it as a visible intent failure", async () => {
    const { store, sprints, input, task } = await setup();
    // An intent addressed to another sprint Host is not this Host's to apply or report.
    await sprints.ingest(created(task, "elsewhere", { environmentId: "other", sprintId: "one" }));
    expect((await sprints.list()).intentFailures).toEqual([]);
    await sprints.create({ ...input, projects: [input.projects[1]], projectCapacities: {} });
    await sprints.ingest(
      created(task, "outside", { environmentId: store.environmentId, sprintId: "one" }, 2),
    );
    expect((await sprints.list()).intentFailures?.[0]?.reason).toBe("project_outside");
    await sprints.create({ ...input, id: "done", requestId: "create-done" });
    await sprints.start("done", { requestId: "start-done", expectedRevision: 1 });
    await sprints.complete("done", { requestId: "complete-done", expectedRevision: 2 });
    await sprints.ingest(
      created(task, "late", { environmentId: store.environmentId, sprintId: "done" }, 3),
    );
    expect(
      (await sprints.list()).intentFailures?.find((item) => item.taskId === "late")?.reason,
    ).toBe("sprint_closed");
  });
  it("moves an epic's settled unfinished tasks when its sprint context changes (B09)", async () => {
    const { sprints, input, task } = await setup();
    await sprints.create(input);
    await sprints.create({ ...input, id: "two", requestId: "create-two" });
    await sprints.setEpicContext({
      environmentId: "pc",
      epicId: "epic",
      sprintId: "one",
      requestId: "context-one",
      expectedRevision: 0,
    });
    await sprints.ingest({
      environmentId: "pc",
      cursor: 2,
      events: [
        {
          sequence: 1,
          projectId: "a",
          taskId: "open",
          status: "todo",
          deleted: false,
          effectiveAt: 1100,
          task: { ...task("open", "a"), epicId: "epic" },
        },
        {
          sequence: 2,
          projectId: "a",
          taskId: "finished",
          status: "done",
          deleted: false,
          effectiveAt: 1100,
          task: { ...task("finished", "a", "done"), epicId: "epic" },
        },
      ],
    });
    await sprints.setEpicContext({
      environmentId: "pc",
      epicId: "epic",
      sprintId: "two",
      requestId: "context-two",
      expectedRevision: 1,
    });
    const sprintOf = async (taskId: string) =>
      (await sprints.list()).planning.find((item) => item.taskId === taskId)?.sprintId;
    expect(await sprintOf("open")).toBe("two");
    expect(await sprintOf("finished")).toBe("one");
    await sprints.setEpicContext({
      environmentId: "pc",
      epicId: "epic",
      sprintId: null,
      requestId: "context-none",
      expectedRevision: 2,
    });
    expect(await sprintOf("open")).toBeNull();
  });
});
