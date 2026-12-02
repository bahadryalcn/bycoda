import { afterEach, expect, it } from "vitest";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { HostTasks } from "../tasks/service";
import { HostStewards } from "../stewards/stewards";
import { HostAutomations } from "./automations";
import { projectScanAutomationId } from "./steward-migration";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("migrates a stored steward's old schedule once without deleting definitions or proposals", async () => {
  const f = await setup();
  const tasks = new HostTasks(f.store, f.engine);
  const automations = new HostAutomations(f.store, f.engine);
  automations.bindTasks(tasks);
  const stewards = new HostStewards(f.store, f.engine, tasks);
  await stewards.ready;
  // A row written before the automation owned the schedule.
  const original = {
    id: "scan",
    projectId: f.project.id,
    enabled: false,
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
    focus: "Preserve this focus",
    maxProposals: 2,
    maxOpen: 5,
    autoStart: false,
    isolate: false,
    scheduleKind: "weekly",
    minute: 3,
    time: "09:00",
    dayOfWeek: 2,
    nextRunAt: 1_800_000_000_000,
    declined: [],
    createdAt: 1,
    updatedAt: 1,
  };
  await f.store.db
    .prepare("INSERT INTO stewards(id,value) VALUES(?,?)")
    .run(original.id, JSON.stringify(original));
  await stewards.bindAutomations(automations);
  const migrated = (await automations.list()).find(
    (item) => item.id === projectScanAutomationId(original.id),
  )!;
  expect(migrated).toMatchObject({
    template: { kind: "project-scan", sourceStewardId: original.id },
    nextRunAt: original.nextRunAt,
    enabled: original.enabled,
    scheduleKind: original.scheduleKind,
    time: original.time,
  });
  await stewards.bindAutomations(automations);
  expect(await automations.list()).toHaveLength(1);
  const archived = await f.store.db
    .prepare("SELECT original_value FROM steward_automation_migrations WHERE steward_id=?")
    .get(original.id);
  expect(JSON.parse(String(archived?.original_value))).toEqual(original);
  const stored = await f.store.db.prepare("SELECT value FROM stewards WHERE id=?").get(original.id);
  const definition = JSON.parse(String(stored?.value)) as Record<string, unknown>;
  expect(definition).toMatchObject({ focus: "Preserve this focus", maxOpen: 5 });
  for (const key of ["scheduleKind", "minute", "time", "dayOfWeek", "nextRunAt"])
    expect(definition).not.toHaveProperty(key);
  expect((await stewards.list())[0]).toMatchObject({
    scheduleKind: "weekly",
    minute: 3,
    time: "09:00",
    dayOfWeek: 2,
    nextRunAt: original.nextRunAt,
  });
  await stewards.runNow(original.id);
  const runs = await automations.runs(migrated.id);
  expect(runs).toHaveLength(1);
  expect(runs[0].taskId).toBeTruthy();
  expect((await tasks.get(runs[0].taskId!))?.prompt).toContain("Preserve this focus");
  expect(f.turns).toHaveLength(0);
  await stewards.close();
  await automations.close();
});

it("creates and edits a Project scan through its canonical steward", async () => {
  const f = await setup();
  const tasks = new HostTasks(f.store, f.engine);
  const automations = new HostAutomations(f.store, f.engine);
  automations.bindTasks(tasks);
  const stewards = new HostStewards(f.store, f.engine, tasks);
  await stewards.bindAutomations(automations);
  const created = await automations.save({
    id: "new-scan",
    template: { kind: "project-scan", sourceStewardId: "new" },
    name: "Test coverage scan",
    prompt: "Find missing tests",
    projectId: f.project.id,
    harness: "codex",
    model: "codex:test",
    modelSettings: {},
    runtimeMode: "supervised",
    scheduleKind: "weekly",
    minute: 3,
    time: "09:00",
    dayOfWeek: 2,
    maxRunMinutes: 25,
    maxRunsPerDay: 2,
    enabled: false,
  });
  expect(created.id).toBe(projectScanAutomationId("new-scan"));
  expect(created.template?.sourceStewardId).toBe("new-scan");
  expect(created).toMatchObject({
    name: "Test coverage scan",
    maxRunMinutes: 25,
    maxRunsPerDay: 2,
  });
  expect((await stewards.list())[0]).toMatchObject({ focus: "Find missing tests", time: "09:00" });
  const stored = await f.store.db.prepare("SELECT value FROM stewards WHERE id=?").get("new-scan");
  expect(JSON.parse(String(stored?.value))).not.toHaveProperty("time");
  const updated = await automations.save({
    ...created,
    name: "Project health scan",
    prompt: "Find security gaps",
    time: "10:00",
    maxRunMinutes: 15,
    maxRunsPerDay: 1,
    expectedConfiguration: created,
  });
  expect(updated).toMatchObject({ id: created.id, prompt: "Find security gaps", time: "10:00" });
  expect((await stewards.list())[0]).toMatchObject({ focus: "Find security gaps", time: "10:00" });
  expect(await automations.projectScan!.prepare("new-scan")).toContain("Find security gaps");
  await expect(
    automations.save({ ...updated, template: undefined, action: "plan" }),
  ).rejects.toThrow("Project scan runs a steward task.");
  await expect(
    automations.save({ ...created, prompt: "Stale edit", expectedConfiguration: created }),
  ).rejects.toThrow("Configuration changed");
  expect((await stewards.list())[0].focus).toBe("Find security gaps");
  const [steward] = await stewards.list();
  await stewards.save({ ...steward, focus: "Inspect failing tests", autoStart: true });
  expect((await automations.list())[0]).toMatchObject({
    id: created.id,
    name: "Project health scan",
    maxRunMinutes: 15,
    maxRunsPerDay: 1,
    prompt: "Inspect failing tests",
  });
  await stewards.close();
  await automations.close();
});
