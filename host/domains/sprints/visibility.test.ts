import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../../store";
import { HostSprints } from "../../sprints/sprints";
import { createHostSprintsService } from "./service";

const refused = { delivery: "not-sent" };
const context = { authorized: async () => true };
let root: string, store: HostStore, service: ReturnType<typeof createHostSprintsService>;
let visible: Set<string> | undefined;
const ref = (projectId: string) => ({
  environmentId: "pc",
  projectId,
  cwd: `/${projectId}`,
  name: projectId,
});
const sprint = (id: string, projects: string[]) => ({
  input: {
    id,
    requestId: `create-${id}`,
    name: id,
    projects: projects.map(ref),
    capacityPoints: null,
    projectCapacities: Object.fromEntries(
      projects.map((project) => [JSON.stringify(["pc", project]), 5]),
    ),
  },
});
const plan = (projectId: string, taskId: string, sprintId = "mixed") => ({
  input: {
    environmentId: "pc",
    projectId,
    taskId,
    sprintId,
    storyPoints: 5,
    expectedRevision: 0,
    requestId: `plan-${taskId}`,
  },
});
const epicContext = (epicId: string, sprintId: string | null) => ({
  input: { environmentId: "pc", epicId, sprintId, expectedRevision: 0, requestId: `ctx-${epicId}` },
});
const task = (id: string, projectId: string) => ({
  id,
  projectId,
  title: `title ${id}`,
  status: "todo" as const,
  updatedAt: 1,
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bycoda-sprints-visibility-"));
  store = new HostStore(join(root, "host.db"));
  visible = undefined;
  const sprints = new HostSprints(store);
  const epics: Record<string, { projectIds: string[]; leadProjectId: string }> = {
    open: { projectIds: ["a"], leadProjectId: "a" },
    wide: { projectIds: ["a", "b"], leadProjectId: "a" },
  };
  service = createHostSprintsService({
    sprints,
    environmentId: "pc",
    epic: async (id) => epics[id],
    tasks: async () => [
      { id: "ta", projectId: "a" },
      { id: "tw", projectId: "a", epicId: "wide" },
    ],
    visibility: async () =>
      visible && { projectIds: visible, folders: new Set([...visible].map((id) => `/${id}`)) },
  });
  await service.ingest(
    {
      input: {
        environmentId: "pc",
        cursor: 0,
        visibleProjectIds: ["a", "b"],
        snapshot: { cursor: 0, tasks: [task("ta", "a"), task("tb", "b"), task("tw", "a")] },
      },
    },
    context,
  );
  await service.create(sprint("mixed", ["a", "b"]), context);
  await service.create(sprint("secret", ["b"]), context);
  await service.create(sprint("plain", ["a"]), context);
  for (const input of [plan("a", "ta"), plan("b", "tb"), plan("a", "tw")])
    await service.plan(input, context);
  await service.setEpicContext(epicContext("wide", "mixed"), context);
  visible = new Set(["a"]);
});
afterEach(async () => {
  await store.close();
  await rm(root, { recursive: true, force: true });
});

it("lists only visible projects, tasks and epics", async () => {
  const board = await service.list({}, context);
  expect(board.sprints.map(({ id }) => id).sort()).toEqual(["mixed", "plain"]);
  expect(board.planning.map(({ taskId }) => taskId)).toEqual(["ta"]);
  expect(board.contexts).toEqual([]);
  expect(JSON.stringify(board)).not.toMatch(/\/b|"b"|\\"b\\"|tb/);
  expect(await service.get({ id: "secret" }, context)).toBeNull();
  expect((await service.get({ id: "mixed" }, context))?.projects).toEqual([ref("a")]);
  visible = undefined;
  expect((await service.list({}, context)).sprints).toHaveLength(3);
});

it("reports only the visible part, with totals of that part", async () => {
  const report = await service.report({ id: "mixed" }, context);
  expect(report.tasks.map(({ taskId }) => taskId)).toEqual(["ta"]);
  expect(report.totals).toMatchObject({ tasks: 1, points: 5 });
  expect(JSON.stringify(report)).not.toMatch(/\/b|"b"|\\"b\\"|title t[bw]/);
  await expect(service.report({ id: "secret" }, context)).rejects.toMatchObject(refused);
});

it("refuses writes that reference a hidden project, task or epic", async () => {
  const command = { expectedRevision: 1, requestId: "command" };
  const writes = [
    () => service.create(sprint("new", ["a", "b"]), context),
    () => service.update({ id: "mixed", input: { ...command, name: "x" } }, context),
    () => service.update({ id: "plain", input: { ...command, projects: [ref("b")] } }, context),
    () => service.start({ id: "secret", input: command }, context, { legacy: true }),
    () => service.complete({ id: "mixed", input: command }, context),
    () => service.archive({ id: "mixed", input: command }, context),
    () => service.plan(plan("b", "tb", "plain"), context),
    () => service.plan(plan("a", "tw", "plain"), context),
    () => service.plan(plan("a", "ta", "secret"), context),
    () => service.setEpicContext(epicContext("wide", null), context),
    () => service.setEpicContext(epicContext("missing", null), context),
    () => service.setEpicContext(epicContext("open", "secret"), context),
    () => service.ingest({ input: { environmentId: "pc", cursor: 0 } }, context),
    () =>
      service.ingest(
        { input: { environmentId: "pc", cursor: 0, visibleProjectIds: ["a", "b"] } },
        context,
      ),
  ];
  for (const write of writes) await expect(write()).rejects.toMatchObject(refused);
  await expect(
    service.update({ id: "plain", input: { ...command, name: "renamed" } }, context),
  ).resolves.toMatchObject({ name: "renamed" });
  await expect(service.setEpicContext(epicContext("open", "plain"), context)).resolves.toBeTruthy();
});
