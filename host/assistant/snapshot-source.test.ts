import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HostStore } from "../store";
import {
  runWithRequestTrace,
  slowRequestFields,
  startRequestTrace,
} from "../diagnostics/request-trace";
import { HostAssistant } from "./service";
import { AssistantActionJournal } from "./management/assistant-action-journal";
import type { RoomManagementAdmission } from "./management/assistant-management-turn";
import { AssistantRepository } from "./repository";
import { HostAssistantManualSessions } from "./sessions/assistant-manual-sessions";
import { modelHoldKey } from "./work/assistant-model-hold";
import { jobAfterKey } from "./work/assistant-job-after";

const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});

it("returns the snapshot when action history needs a Room source that is not open", async () => {
  const dir = mkdtempSync(join(tmpdir(), "assistant-snapshot-source-"));
  const store = new HostStore(join(dir, "host.db"));
  await store.ready;
  let disclosures = 0;
  const assistant = new HostAssistant(store, {
    withRoomResponseDisclosure: async () => {
      disclosures++;
      throw new Error("Open the Assistant Room on this Host");
    },
  });
  await assistant.ready;
  closes.push(async () => {
    await assistant.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const thread = (await assistant.request({ op: "threads.open" }, "owner")).thread!;
  const journal = new AssistantActionJournal(store, Date.now);
  const append = (requestId: string) =>
    journal.run(
      { threadId: thread.id, family: "conversation", action: "epics.create", requestId, input: {} },
      store.environmentId,
      async () => ({
        value: { status: "completed" },
        source: {
          environmentId: store.environmentId,
          threadId: thread.id,
          family: "conversation" as const,
          action: "epics.create",
        },
      }),
    );
  const admission: RoomManagementAdmission = {
    environmentId: store.environmentId,
    deviceHash: "device",
    authorized: async () => true,
  };

  const tracedSnapshot = async () => {
    const trace = startRequestTrace("ws");
    const response = await runWithRequestTrace(trace, () =>
      assistant.request({ op: "snapshot" }, "owner", admission),
    );
    return {
      snapshot: response.snapshot!,
      writerScopes: slowRequestFields(trace, { thresholdMs: 0, heldWaitMs: 0 }).writerScopes,
    };
  };
  await append("first");
  const bootstrap = await assistant.request(
    { op: "snapshot", omitActionHistory: true },
    "owner",
    admission,
  );
  expect(bootstrap.snapshot?.profile).toBeDefined();
  expect(disclosures).toBe(0);
  const first = await tracedSnapshot();
  // A full trash page must not acquire the writer once per message and thread.
  await store.db.scope(async () => {
    for (let index = 0; index < 40; index++) {
      const id = `deleted-${index}`;
      await store.db
        .prepare(
          "INSERT INTO assistant_messages(id,value,version,updated_at,deleted_at) VALUES(?,?,1,?,?)",
        )
        .run(id, JSON.stringify({ id, threadId: thread.id, role: "user", text: id }), index, index);
    }
  });
  for (let index = 0; index < 24; index++) await append(`request-${index}`);
  const { snapshot, writerScopes } = await tracedSnapshot();

  // The Room registers its source only after this snapshot loads, so failing here deadlocks it.
  expect(disclosures).toBe(2);
  expect(snapshot.trash).toHaveLength(40);
  expect(snapshot.trash[0]).toMatchObject({ title: "deleted-39", projectIds: [] });
  // Read-only trash, presence and owner-question rows stay off the writer queue.
  expect(writerScopes).toBeLessThanOrEqual(5);
  expect(writerScopes).toBe(first.writerScopes);
  expect(snapshot.profile).toBeDefined();
  expect(snapshot.activity.some((item) => item.kind.startsWith("action."))).toBe(false);
});

const SINGLE_RUNTIME_SQL = "SELECT value FROM assistant_runtime WHERE id=? AND deleted_at IS NULL";
const normalizeSql = (sql: string) => sql.trim().replace(/\s+/g, " ");
const execution = {
  harness: "codex" as const,
  model: "fixture-model",
  modelSettings: {},
  runtimeMode: "supervised" as const,
  maxRunMinutes: 60,
};

async function snapshotFixture(extra: ConstructorParameters<typeof HostAssistant>[1] = {}) {
  const dir = mkdtempSync(join(tmpdir(), "assistant-snapshot-reads-"));
  const store = new HostStore(join(dir, "host.db"));
  await store.ready;
  const project = await store.addProject(dir, "Fixture");
  const clock = { now: new Date(2026, 4, 1, 12, 0, 0).getTime() };
  const assistant = new HostAssistant(store, {
    now: () => clock.now,
    listProjects: async () => [{ id: project.id, path: dir, name: "Fixture" }],
    createEpic: async () => ({ epicId: "assistant-stub" }),
    ...extra,
  });
  await assistant.ready;
  const repository = new AssistantRepository(store);
  closes.push(async () => {
    await assistant.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const configure = async (patch: Record<string, unknown> = {}) => {
    const profile = (await assistant.request({ op: "profile.get" }, "owner")).profile!;
    await assistant.request(
      {
        op: "profile.update",
        expectedVersion: profile.version,
        patch: {
          name: "Fixture",
          setupComplete: true,
          enabled: true,
          dailyTokenBudget: 100_000,
          autonomy: "jobs",
          activeStart: 0,
          activeEnd: 23,
          execution,
          ...patch,
        },
      },
      "owner",
    );
  };
  return { dir, store, project, clock, assistant, repository, configure };
}

it("batches runtime reads and preserves disabled defaults, keep-awake freshness, and live updates", async () => {
  const keepAwake = vi.fn(async (requested: boolean) => ({
    supported: true,
    requested,
    active: requested,
  }));
  const f = await snapshotFixture({ keepAwake });
  const prepareSpy = vi.spyOn(f.store.db, "prepare");

  // Unconfigured (disabled default) background snapshot.
  prepareSpy.mockClear();
  const disabled = (
    await f.assistant.request({ op: "snapshot", limit: 100, omitActionHistory: true }, "owner")
  ).snapshot!;
  const disabledSql = prepareSpy.mock.calls.map(([sql]) => normalizeSql(sql));
  expect(disabledSql.filter((sql) => sql === SINGLE_RUNTIME_SQL)).toHaveLength(0);
  expect(disabledSql.length).toBeLessThanOrEqual(10);
  expect(disabled).toMatchObject({
    profile: { enabled: false, setupComplete: false, dailyTokenBudget: 0 },
    briefingSchedule: { enabled: true, time: "09:00" },
    manualPolicy: { enabled: false, version: 0, projectIds: [] },
    conversationRetentionDays: 0,
    lastSpokenLanguage: null,
    presence: { state: "present" },
    effectivePresence: "away",
    paused: false,
    lastHeartbeatAt: null,
    briefing: null,
    usage: { total: 0, mode: "paused" },
    jobHolds: {},
    notifications: [],
    trash: [],
    keepAwake: { supported: true, requested: false, active: false },
  });

  // Configured background snapshot with keepAwake active.
  await f.configure({ keepAwakeWhileAway: true, keepAwakeWhileWorking: false });
  prepareSpy.mockClear();
  const configured = (
    await f.assistant.request({ op: "snapshot", limit: 100, omitActionHistory: true }, "owner")
  ).snapshot!;
  const configuredSql = prepareSpy.mock.calls.map(([sql]) => normalizeSql(sql));
  expect(configuredSql.filter((sql) => sql === SINGLE_RUNTIME_SQL)).toHaveLength(0);
  expect(configuredSql.length).toBeLessThanOrEqual(11);
  expect(configured.effectivePresence).toBe("away");
  expect(configured.keepAwake).toMatchObject({ requested: true, active: true });

  // No stale cache: setting fresh automatic present presence immediately updates snapshot and keepAwake.
  await f.repository.put("runtime", {
    id: "automaticPresence",
    version: 0,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: {
      state: "present",
      since: f.clock.now,
      updatedAt: f.clock.now,
      supported: true,
    },
  });
  const presentSnapshot = (
    await f.assistant.request({ op: "snapshot", limit: 100, omitActionHistory: true }, "owner")
  ).snapshot!;
  expect(presentSnapshot.effectivePresence).toBe("present");
  expect(presentSnapshot.keepAwake).toMatchObject({ requested: false, active: false });

  await f.assistant.request({ op: "presence.set", state: "away" }, "owner");
  const awaySnapshot = (
    await f.assistant.request({ op: "snapshot", limit: 100, omitActionHistory: true }, "owner")
  ).snapshot!;
  expect(awaySnapshot.presence.state).toBe("away");
  expect(awaySnapshot.effectivePresence).toBe("away");
  expect(awaySnapshot.keepAwake).toMatchObject({ requested: true, active: true });
});

it("reuses snapshot presence and memory rules for notifications while preserving live task authorization proofs and full-rule redaction", async () => {
  let revokeDuringCheck = false;
  let serviceRef!: HostAssistant;
  const dir = mkdtempSync(join(tmpdir(), "assistant-snapshot-notif-"));
  const store = new HostStore(join(dir, "host.db"));
  await store.ready;
  const clock = { now: new Date(2026, 4, 1, 12, 0, 0).getTime() };
  const manual = new HostAssistantManualSessions(store, {
    enabled: async () => true,
    name: async () => "Fixture",
    visibleProject: async () => true,
    now: () => clock.now,
  });
  await manual.ready;
  const project = await store.addProject(dir, "Fixture");
  const assistant = new HostAssistant(store, {
    now: () => clock.now,
    listProjects: async () => [{ id: project.id, path: dir, name: "Fixture" }],
    manual,
    manualProjectVisible: async () => true,
    taskNotificationAllowed: async () => {
      if (revokeDuringCheck) {
        revokeDuringCheck = false;
        const policy = await serviceRef.manualPolicy();
        await serviceRef.request(
          {
            op: "manual.policy",
            expectedVersion: policy.version,
            enabled: false,
            projectIds: [],
          },
          "owner",
        );
      }
      return true;
    },
  });
  await assistant.ready;
  closes.push(async () => {
    await assistant.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const f = {
    dir,
    store,
    project,
    clock,
    assistant,
    repository: new AssistantRepository(store),
    configure: async (patch: Record<string, unknown> = {}) => {
      const profile = (await assistant.request({ op: "profile.get" }, "owner")).profile!;
      await assistant.request(
        {
          op: "profile.update",
          expectedVersion: profile.version,
          patch: {
            name: "Fixture",
            setupComplete: true,
            enabled: true,
            dailyTokenBudget: 100_000,
            autonomy: "jobs",
            activeStart: 0,
            activeEnd: 23,
            execution,
            ...patch,
          },
        },
        "owner",
      );
    },
  };
  serviceRef = f.assistant;
  await f.configure({
    notificationPresent: "urgent",
    notificationAway: "all",
    observationTaskDone: true,
  });
  await f.assistant.request(
    {
      op: "manual.policy",
      expectedVersion: 0,
      enabled: true,
      projectIds: [f.project.id],
    },
    "owner",
  );
  // Seed 3 pending notifications and verify presence/memory reads are not duplicated per notification.
  for (let i = 0; i < 3; i++) {
    await f.repository.put("runtime", {
      id: `notification:notice-${i}`,
      version: 0,
      createdAt: f.clock.now + i,
      updatedAt: f.clock.now + i,
      value: {
        id: `notice-${i}`,
        kind: "job.done",
        title: `Done ${i}`,
        body: `Body ${i}`,
        createdAt: f.clock.now + i,
        projectId: f.project.id,
      },
    });
  }
  const prepareSpy = vi.spyOn(f.store.db, "prepare");
  prepareSpy.mockClear();
  const awayNotices = (
    await f.assistant.request({ op: "snapshot", limit: 20, omitActionHistory: true }, "owner")
  ).snapshot!;
  const noticeSql = prepareSpy.mock.calls.map(([sql]) => normalizeSql(sql));
  expect(awayNotices.notifications).toHaveLength(3);
  expect(awayNotices.notifications!.every((item) => item.eligible)).toBe(true);
  // Zero duplicate single-key presence/automaticPresence reads and zero extra live assistant_memory reads.
  expect(noticeSql.filter((sql) => sql === SINGLE_RUNTIME_SQL)).toHaveLength(0);
  expect(
    noticeSql.filter((sql) => sql.includes("FROM assistant_memory WHERE deleted_at IS NULL")),
  ).toHaveLength(1);

  // When memory rows reach or exceed snapshot `limit`, rules outside the snapshot page still redact notifications.
  await f.repository.put("memory", {
    id: "rule-old",
    version: 0,
    createdAt: f.clock.now - 10_000,
    updatedAt: f.clock.now - 10_000,
    kind: "rule",
    scope: "all",
    text: "Never leak secret-token",
    quote: "",
    source: "typed",
    active: true,
    forbiddenTerms: ["secret-token"],
  } as never);
  for (let i = 0; i < 3; i++) {
    await f.repository.put("memory", {
      id: `fact-new-${i}`,
      version: 0,
      createdAt: f.clock.now + i,
      updatedAt: f.clock.now + i,
      kind: "fact",
      scope: "all",
      text: `Fact ${i}`,
      quote: "",
      source: "typed",
      active: true,
      forbiddenTerms: [],
    } as never);
  }
  await f.repository.put("runtime", {
    id: "notification:secret-notice",
    version: 0,
    createdAt: f.clock.now + 100,
    updatedAt: f.clock.now + 100,
    value: {
      id: "secret-notice",
      kind: "reminder",
      title: "Reminder with secret-token",
      body: "Safe body",
      createdAt: f.clock.now + 100,
    },
  });
  prepareSpy.mockClear();
  const capped = (
    await f.assistant.request({ op: "snapshot", limit: 2, omitActionHistory: true }, "owner")
  ).snapshot!;
  const secretItem = capped.notifications!.find((item) => item.id === "secret-notice");
  expect(secretItem).toBeDefined();
  expect(secretItem!.title).not.toContain("secret-token");
  // At most one full-memory read across all 4 notifications (8 safeOutput calls), not 8 reads.
  const memoryReads = prepareSpy.mock.calls
    .map(([sql]) => normalizeSql(sql))
    .filter((sql) => sql.includes("FROM assistant_memory") && sql.includes("CASE json_extract"));
  expect(memoryReads).toHaveLength(1);

  // Live authorization proof: task.done is disclosed while authorized, and revoking manualPolicy
  // during taskNotificationAllowed suppresses it.
  const taskCreatedAt = f.clock.now - 500;
  await f.store.db.scope(async () => {
    await f.store.db.exec(
      "CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    await f.store.db.prepare("INSERT INTO tasks(id,value) VALUES(?,?)").run(
      "task-auth-1",
      JSON.stringify({
        id: "task-auth-1",
        projectId: f.project.id,
        status: "done",
        createdAt: taskCreatedAt,
      }),
    );
  });
  await f.repository.put("runtime", {
    id: "notification:task-auth-1",
    version: 0,
    createdAt: f.clock.now + 200,
    updatedAt: f.clock.now + 200,
    value: {
      id: "task-auth-1",
      kind: "task.done",
      title: "Task finished",
      body: "Done",
      createdAt: f.clock.now + 200,
      projectId: f.project.id,
      taskId: "task-auth-1",
      taskCreatedAt,
    },
  });
  const allowed = (
    await f.assistant.request({ op: "snapshot", limit: 20, omitActionHistory: true }, "owner")
  ).snapshot!;
  expect(allowed.notifications!.some((item) => item.id === "task-auth-1")).toBe(true);
  revokeDuringCheck = true;
  const revoked = (
    await f.assistant.request({ op: "snapshot", limit: 20, omitActionHistory: true }, "owner")
  ).snapshot!;
  expect(revoked.notifications!.some((item) => item.id === "task-auth-1")).toBe(false);
});

it("loads model holds and dependencies only for eligible queued project jobs and merges trash reads into one query", async () => {
  const f = await snapshotFixture();
  // Create queued jobs while in report mode so the background tick does not dispatch them yet.
  await f.configure({ autonomy: "report" });
  const jobA = (
    await f.assistant.request(
      {
        op: "jobs.create",
        title: "First job",
        request: "Do A",
        projectId: f.project.id,
        idempotencyKey: "hold-job-a",
      },
      "owner",
    )
  ).job!;
  const jobB = (
    await f.assistant.request(
      {
        op: "jobs.create",
        title: "Second job",
        request: "Do B",
        projectId: f.project.id,
        idempotencyKey: "hold-job-b",
      },
      "owner",
    )
  ).job!;
  await f.repository.put("runtime", {
    id: modelHoldKey(jobA.id),
    version: 0,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: { held: "limits", at: f.clock.now },
  });
  await f.repository.put("runtime", {
    id: jobAfterKey(jobB.id),
    version: 0,
    createdAt: f.clock.now,
    updatedAt: f.clock.now,
    value: { after: jobA.id },
  });
  await f.configure({ autonomy: "jobs" });

  // Seed soft-deleted rows across multiple tables, including equal timestamps for tie-breaking.
  await f.store.db.scope(async () => {
    await f.store.db
      .prepare(
        "INSERT INTO assistant_memory(id,value,version,updated_at,deleted_at) VALUES(?,?,1,?,?)",
      )
      .run("m-del", JSON.stringify({ id: "m-del", text: "Deleted memory" }), 100, 500);
    await f.store.db
      .prepare(
        "INSERT INTO assistant_notetrash(id,value,version,updated_at,deleted_at) VALUES(?,?,1,?,?)",
      )
      .run("n-del", JSON.stringify({ id: "n-del", title: "Deleted note" }), 100, 500);
    await f.store.db
      .prepare(
        "INSERT INTO assistant_jobs(id,value,version,updated_at,deleted_at) VALUES(?,?,1,?,?)",
      )
      .run(
        "j-del",
        JSON.stringify({ id: "j-del", title: "Deleted job", projectId: f.project.id }),
        100,
        600,
      );
  });

  const prepareSpy = vi.spyOn(f.store.db, "prepare");
  prepareSpy.mockClear();
  const openGate = (
    await f.assistant.request({ op: "snapshot", limit: 50, omitActionHistory: true }, "owner")
  ).snapshot!;
  const openSql = prepareSpy.mock.calls.map(([sql]) => normalizeSql(sql));
  expect(openGate.jobHolds).toEqual({
    [jobA.id]: "limits",
    [jobB.id]: "dependency",
  });
  // Merged trash read: 1 UNION ALL query instead of 5 separate table prepares.
  const trashQueries = openSql.filter((sql) => sql.includes("deleted_at IS NOT NULL"));
  expect(trashQueries).toHaveLength(1);
  const plan = await f.store.db.prepare(`EXPLAIN QUERY PLAN ${trashQueries[0]}`).all();
  expect(plan.map((row) => row.detail).join("\n")).not.toContain("TEMP B-TREE");
  // Targeted batched hold lookup: no full modelHold:/jobAfter: range scans.
  expect(openSql.some((sql) => sql.includes("modelHold:"))).toBe(false);
  expect(openSql.some((sql) => sql.includes("jobAfter:"))).toBe(false);
  expect(openGate.trash.map((item) => item.id)).toEqual([
    "jobs:j-del",
    "memory:m-del",
    "notetrash:n-del",
  ]);
  expect(openGate.trash[0]).toMatchObject({ projectId: f.project.id, projectIds: [f.project.id] });

  // When gate is closed (report mode), jobHolds reports "report" without querying modelHold/jobAfter keys.
  await f.configure({ autonomy: "report" });
  prepareSpy.mockClear();
  const closedGate = (
    await f.assistant.request({ op: "snapshot", limit: 50, omitActionHistory: true }, "owner")
  ).snapshot!;
  const closedSql = prepareSpy.mock.calls.map(([sql]) => normalizeSql(sql));
  expect(closedGate.jobHolds).toEqual({
    [jobA.id]: "report",
    [jobB.id]: "report",
  });
  // Only 1 runtime getMany call (the 11 snapshot keys), none for holds.
  expect(
    closedSql.filter((sql) =>
      sql.startsWith("SELECT id,value FROM assistant_runtime WHERE deleted_at IS NULL AND id IN"),
    ),
  ).toHaveLength(1);
});
