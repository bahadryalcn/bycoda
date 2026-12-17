import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type {
  AssistantEffectivePresence,
  AssistantProfile,
} from "../../../src/shared/model/host-contracts/assistant";
import { assistantPushAllowed } from "../../push/push-assistant";
import type { PushRecipient } from "../../push/push-store";
import { HostStore } from "../../store";
import { AssistantRepository } from "../repository";
import { HostAssistant } from "../service";
import {
  PENDING_NOTIFICATION_TTL_MS,
  readAssistantNotifications,
  retireJobNotifications,
  retireStaleNotifications,
  type PendingNotification,
} from "./assistant-notifications";

const closes: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closes.splice(0).reverse()) await close();
});

const noon = new Date(2026, 0, 5, 12).getTime();
const night = new Date(2026, 0, 5, 23).getTime();
const profile = {
  enabled: true,
  setupComplete: true,
  quietStart: 22,
  quietEnd: 7,
  notificationAway: "urgent",
  notificationPresent: "urgent",
} as unknown as AssistantProfile;
const followed = { kind: "session", id: "s1", title: "Pac-Man", requestedBy: "assistant" } as const;

async function read(
  kind: PendingNotification["kind"],
  presence: AssistantEffectivePresence,
  options: { now?: number; followed?: boolean; createdAt?: number } = {},
) {
  const row: PendingNotification = {
    id: `tracked:session:s1:${kind}`,
    kind,
    title: "Session: Pac-Man",
    body: "Body",
    createdAt: options.createdAt ?? noon,
    projectId: "project",
    projectIds: ["project"],
    ...(options.followed === false ? {} : { followed }),
  };
  const [item] = await readAssistantNotifications(profile, {
    db: {
      readScope: (read: () => Promise<unknown>) => read(),
      prepare: () => ({ all: async () => [{ value: JSON.stringify({ value: row }) }] }),
    },
    presence: async () => presence,
    now: () => options.now ?? noon,
    manualPolicy: async () => ({ enabled: false, projectIds: [] }),
    profile: async () => profile,
    jobWaitingApprovals: async () => false,
    safeOutput: async (text: string) => text,
  } as unknown as Parameters<typeof readAssistantNotifications>[1]);
  return item;
}
const phone = (urgentDuringQuiet: boolean) =>
  ({ events: { assistant: true }, assistantUrgentDuringQuiet: urgentDuringQuiet }) as PushRecipient;

async function dbFixture() {
  const dir = mkdtempSync(join(tmpdir(), "assistant-notifications-"));
  const store = new HostStore(join(dir, "host.db"));
  await store.ready;
  const repository = new AssistantRepository(store);
  await repository.initialize();
  closes.push(async () => {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const putNotification = (notification: PendingNotification, updatedAt = notification.createdAt) =>
    repository.put("runtime", {
      id: `notification:${notification.id}`,
      version: 0,
      createdAt: notification.createdAt,
      updatedAt,
      value: notification,
    });
  const readAll = (now: number, presence: AssistantEffectivePresence = "present") =>
    readAssistantNotifications(profile, {
      db: store.db,
      presence: async () => presence,
      now: () => now,
      manualPolicy: async () => ({ enabled: false, projectIds: [] }),
      profile: async () => profile,
      jobWaitingApprovals: async () => false,
      safeOutput: async (text: string) => text,
    });
  return { dir, store, repository, putNotification, readAll };
}

it("reads pending notifications without waiting for an unrelated write", async () => {
  const { store, readAll } = await dbFixture();
  const locked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const writer = store.db.scope(async () => {
    locked.resolve();
    await release.promise;
  });
  await locked.promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("waiting for writer")), 1500);
    });
    expect(await Promise.race([readAll(noon), timeout])).toEqual([]);
  } finally {
    clearTimeout(timer);
    release.resolve();
    await writer;
  }
});

it("pushes followed job.waiting while the owner is away, and keeps the internal marker private", async () => {
  const item = await read("job.waiting", "away");
  expect(item).toMatchObject({ eligible: true, urgent: true });
  expect(item).not.toHaveProperty("followed");
  expect(assistantPushAllowed(item, phone(false))).toBe(true);
});

it("pushes followed job.waiting during quiet hours to every phone, but not to dnd or present owners", async () => {
  const item = await read("job.waiting", "away", { now: night });
  expect(item).toMatchObject({ eligible: true, deferredReason: null, urgent: true });
  expect(assistantPushAllowed(item, phone(true))).toBe(true);
  expect(assistantPushAllowed(item, phone(false))).toBe(true);
  expect(await read("job.waiting", "dnd", { now: night })).toMatchObject({
    deferredReason: "dnd",
  });
  expect(await read("job.waiting", "present", { now: night })).toMatchObject({
    deferredReason: "quiet",
  });
});

it("pushes followed job.done when away, but not in quiet hours or while present", async () => {
  expect(await read("job.done", "away")).toMatchObject({ eligible: true });
  const quiet = await read("job.done", "away", { now: night });
  expect(quiet).toMatchObject({ eligible: false, deferredReason: "quiet" });
  expect(assistantPushAllowed(quiet, phone(true))).toBe(false);
  expect(await read("job.done", "present")).toMatchObject({ eligible: false });
});

it("keeps an unfollowed job.done deferred under the urgent-only away policy", async () => {
  expect(await read("job.done", "away", { followed: false })).toMatchObject({
    eligible: false,
    deferredReason: "away",
  });
});

it("reads newest-first so more than 100 unacknowledged rows cannot hide a new notification from desktop, phone push or Telegram", async () => {
  const f = await dbFixture();
  const base = noon - 200_000;
  for (let i = 0; i < 105; i++) {
    await f.putNotification({
      id: `old-${String(i).padStart(3, "0")}`,
      kind: "job.done",
      title: `Old ${i}`,
      body: "Unacknowledged",
      createdAt: base + i * 1000,
      projectId: "project",
    });
  }
  await f.putNotification({
    id: "newest-failure",
    kind: "job.failed",
    title: "Latest failure",
    body: "Urgent failure",
    createdAt: noon,
    projectId: "project",
  });
  const items = await f.readAll(noon, "away");
  expect(items).toHaveLength(100);
  expect(items[0]).toMatchObject({ id: "newest-failure", eligible: true, urgent: true });
  expect(assistantPushAllowed(items[0], phone(false))).toBe(true);
  expect(items.some((item) => item.id === "old-000")).toBe(false);
});

it("excludes expired notifications at read time and retires expired or orphaned-job rows during sweep", async () => {
  const f = await dbFixture();
  await f.repository.put("jobs", {
    id: "live-job",
    version: 0,
    createdAt: noon - 10_000,
    updatedAt: noon - 10_000,
  });
  await f.putNotification({
    id: "expired-boundary",
    kind: "job.failed",
    title: "Expired",
    body: "Too old",
    createdAt: noon - PENDING_NOTIFICATION_TTL_MS,
    projectId: "project",
  });
  await f.putNotification({
    id: "still-fresh",
    kind: "job.failed",
    title: "Fresh",
    body: "Still within window",
    createdAt: noon - PENDING_NOTIFICATION_TTL_MS + 1,
    projectId: "project",
  });
  await f.putNotification({
    id: "live-job-notice",
    kind: "job.failed",
    title: "Live job",
    body: "Job exists",
    createdAt: noon - 1000,
    jobId: "live-job",
    projectId: "project",
  });
  await f.putNotification({
    id: "deleted-job-notice",
    kind: "job.failed",
    title: "Deleted job",
    body: "Job is gone",
    createdAt: noon - 1000,
    jobId: "purged-job",
    projectId: "project",
  });

  // Read-time exclusion filters expired and missing-job notifications even before a sweep runs.
  const beforeSweep = await f.readAll(noon);
  expect(beforeSweep.map((item) => item.id)).toEqual(["live-job-notice", "still-fresh"]);

  // Sweep retires both expired and orphaned-job rows with supersededBy so keys stay deduplicated.
  expect(await retireStaleNotifications(f.store.db, noon)).toBe(2);
  const expiredRow = await f.store.db
    .prepare("SELECT value FROM assistant_runtime WHERE id=?")
    .get("notification:expired-boundary");
  expect(JSON.parse(String(expiredRow!.value)).value).toMatchObject({ supersededBy: "expired" });
  const deletedJobRow = await f.store.db
    .prepare("SELECT value FROM assistant_runtime WHERE id=?")
    .get("notification:deleted-job-notice");
  expect(JSON.parse(String(deletedJobRow!.value)).value).toMatchObject({
    supersededBy: "job:deleted",
  });
  const liveJobRow = await f.store.db
    .prepare("SELECT value FROM assistant_runtime WHERE id=?")
    .get("notification:live-job-notice");
  expect(JSON.parse(String(liveJobRow!.value)).value.supersededBy).toBeUndefined();
});

it("retires pending job notifications immediately when a job is deleted", async () => {
  const f = await dbFixture();
  let now = noon;
  const project = await f.store.addProject(f.dir, "Test");
  const service = new HostAssistant(f.store, {
    now: () => now,
    listProjects: async () => [{ id: project.id, path: f.dir, name: "Test" }],
  });
  await service.ready;
  closes.push(() => service.close());

  const initial = (await service.request({ op: "snapshot" }, "owner")).snapshot!;
  await service.request(
    {
      op: "profile.update",
      expectedVersion: initial.profile.version,
      patch: {
        name: "Test",
        autonomy: "report",
        dailyTokenBudget: 100_000,
        setupComplete: true,
        enabled: true,
        execution: {
          harness: "codex",
          model: "test-model",
          modelSettings: {},
          runtimeMode: "supervised",
          maxRunMinutes: 60,
        },
      },
    },
    "owner",
  );
  const job = (
    await service.request(
      {
        op: "jobs.create",
        title: "Clean up",
        request: "Run once",
        projectId: project.id,
        idempotencyKey: "delete-retire-job",
      },
      "owner",
    )
  ).job!;
  await f.putNotification({
    id: `job:${job.id}:failed`,
    kind: "job.failed",
    title: "Failed",
    body: "Something failed",
    createdAt: now,
    jobId: job.id,
    projectId: project.id,
  });
  expect(
    (await service.request({ op: "snapshot" }, "owner")).snapshot!.notifications?.map((n) => n.id),
  ).toContain(`job:${job.id}:failed`);

  await service.request(
    { op: "jobs.control", id: job.id, expectedVersion: job.version, action: "delete" },
    "owner",
  );
  expect(
    (await service.request({ op: "snapshot" }, "owner")).snapshot!.notifications?.some(
      (n) => n.jobId === job.id,
    ),
  ).toBe(false);
  const row = await f.store.db
    .prepare("SELECT value FROM assistant_runtime WHERE id=?")
    .get(`notification:job:${job.id}:failed`);
  expect(JSON.parse(String(row!.value)).value).toMatchObject({ supersededBy: "job:deleted" });
  expect(JSON.parse(String(row!.value)).value.acknowledgedAt).toBeUndefined();
  expect(await retireJobNotifications(f.store.db, job.id, now)).toBe(0);
});

it("retires expired pending notifications during the hourly HostAssistant retention sweep", async () => {
  const f = await dbFixture();
  let now = noon;
  const service = new HostAssistant(f.store, { now: () => now });
  await service.ready;
  closes.push(() => service.close());

  await f.putNotification({
    id: "stale-reminder",
    kind: "reminder",
    title: "Reminder",
    body: "Old reminder",
    createdAt: now,
  });
  await service.tick();
  now += PENDING_NOTIFICATION_TTL_MS + 3_600_000;
  await service.tick();

  const row = await f.store.db
    .prepare("SELECT value FROM assistant_runtime WHERE id=?")
    .get("notification:stale-reminder");
  expect(JSON.parse(String(row!.value)).value).toMatchObject({ supersededBy: "expired" });
});

it("keeps a briefing on the computer instead of pushing it to the phone", () => {
  const briefing = {
    id: "notification:briefing",
    kind: "briefing",
    title: "Assistant",
    body: "Welcome back.",
    createdAt: 1,
    eligible: true,
    deferredReason: null,
  } as const;
  expect(assistantPushAllowed(briefing, phone(true))).toBe(false);
});
