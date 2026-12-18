import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeFileAtomic } from "../../storage/atomic-write";
import { STALE_JOB_RESTART_ERROR, StudioStore } from "./studio-store";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "bycoda-studio-store-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
      () => undefined,
    );
  }
});

function runSharedStoreSuite(mode: "sqlite" | "json-fallback") {
  describe(`StudioStore (${mode})`, () => {
    async function createStore() {
      const dataDir = await makeTempDir();
      const db = mode === "sqlite" ? new DatabaseSync(":memory:") : undefined;
      const store = new StudioStore(dataDir, db);
      await store.initialize();
      return { dataDir, db, store };
    }

    it("loads defaults and deep-merges validated settings patches", async () => {
      const { store, db } = await createStore();
      try {
        const initial = await store.getSettings();
        expect(initial.enabled).toBe(true);
        expect(initial.tier).toBe("google_ai_ultra");
        expect(initial.allowDesktop).toBe(false);
        expect(initial.budget.maxCreditsPerJob).toBe(150);
        expect(initial.budget.maxCreditsPerDay).toBe(2000);
        expect(initial.surfaces["google.flow.video"]).toBe(true);

        const profileUuid = "11111111-2222-4333-8444-555555555555";
        const updated = await store.updateSettings({
          tier: "google_ai_pro",
          profileId: profileUuid,
          surfaces: { "google.musicfx.dj": false },
          budget: { maxCreditsPerJob: 50, draftFirst360p: true },
          api: { preferApiForMedia: true },
        });

        expect(updated.tier).toBe("google_ai_pro");
        expect(updated.profileId).toBe(profileUuid);
        expect(updated.surfaces["google.musicfx.dj"]).toBe(false);
        expect(updated.surfaces["google.flow.video"]).toBe(true);
        expect(updated.budget.maxCreditsPerJob).toBe(50);
        expect(updated.budget.maxCreditsPerDay).toBe(2000);
        expect(updated.budget.draftFirst360p).toBe(true);
        expect(updated.api.preferApiForTts).toBe(true);
        expect(updated.api.preferApiForMedia).toBe(true);

        // Clearing nullable profileId works and persists across reads.
        const cleared = await store.updateSettings({ profileId: null });
        expect(cleared.profileId).toBeNull();
        expect((await store.getSettings()).profileId).toBeNull();

        // Unknown fields are rejected by strict patch schema.
        await expect(
          store.updateSettings({ unknownKey: true } as unknown as Record<string, never>),
        ).rejects.toThrow();
      } finally {
        db?.close();
      }
    });

    it("quarantines corrupt settings files and returns safe defaults", async () => {
      const { dataDir, store, db } = await createStore();
      try {
        const settingsFile = join(dataDir, "studio", "studio-settings.json");
        await writeFileAtomic(settingsFile, "{corrupt json");
        const loaded = await store.getSettings();
        expect(loaded.allowDesktop).toBe(false);
        expect(loaded.budget.maxCreditsPerDay).toBe(2000);

        const entries = await readdir(join(dataDir, "studio"));
        expect(entries.some((name) => name.includes(".corrupt-"))).toBe(true);
      } finally {
        db?.close();
      }
    });

    it("creates, updates, lists, filters, and cancels jobs", async () => {
      const { store, db } = await createStore();
      try {
        const first = await store.createJob({
          sessionId: "sess-a",
          projectId: "proj-1",
          surface: "google.flow.video",
          action: "text_to_video",
          estimatedCredits: 30,
          metadata: { engine: "omni_flash_1_2" },
        });
        expect(first.status).toBe("queued");
        expect(first.finishedAt).toBeNull();

        const second = await store.createJob({
          sessionId: "sess-b",
          surface: "google.api.tts",
          action: "tts_single",
          estimatedCredits: 0,
        });

        const running = await store.updateJob(first.id, {
          status: "running",
          metadata: { stage: "rendering" },
        });
        expect(running.status).toBe("running");
        expect(running.metadata).toEqual({ engine: "omni_flash_1_2", stage: "rendering" });
        expect(running.finishedAt).toBeNull();

        const completed = await store.updateJob(first.id, {
          status: "completed",
          actualCredits: 24,
          outputPaths: ["media/scene1.mp4"],
        });
        expect(completed.status).toBe("completed");
        expect(completed.actualCredits).toBe(24);
        expect(completed.outputPaths).toEqual(["media/scene1.mp4"]);
        expect(completed.finishedAt).toBeTruthy();

        expect(await store.getJob(first.id)).toEqual(completed);
        expect(await store.listJobs({ sessionId: "sess-a" })).toHaveLength(1);
        expect(await store.listJobs({ status: "queued" })).toHaveLength(1);
        expect(await store.listJobs({ limit: 1 })).toHaveLength(1);

        // Cancelling an active job transitions it to cancelled.
        const cancelled = await store.cancelJob(second.id);
        expect(cancelled?.status).toBe("cancelled");
        expect(cancelled?.finishedAt).toBeTruthy();

        // Cancelling an already-completed job is idempotent and preserves completed state.
        const unchanged = await store.cancelJob(first.id);
        expect(unchanged?.status).toBe("completed");

        // Cancelling a missing job returns undefined.
        expect(await store.cancelJob("missing-job-id")).toBeUndefined();
      } finally {
        db?.close();
      }
    });

    it("marks stale running jobs as failed on initialize while leaving other statuses intact", async () => {
      const { dataDir, db, store } = await createStore();
      try {
        const runningJob = await store.createJob({
          surface: "google.flow.video",
          action: "text_to_video",
          estimatedCredits: 15,
        });
        await store.updateJob(runningJob.id, { status: "running" });

        const queuedJob = await store.createJob({
          surface: "google.flow.music",
          action: "plan_and_generate",
          estimatedCredits: 10,
        });

        const needsHumanJob = await store.createJob({
          surface: "google.gemini.web",
          action: "deep_think",
          estimatedCredits: 0,
        });
        await store.updateJob(needsHumanJob.id, {
          status: "needs_human",
          needsHumanReason: "Google login required",
        });

        // Simulate Host restart with a new StudioStore pointing at the same dataDir / DB.
        const restarted = new StudioStore(dataDir, db);
        await restarted.initialize();

        const recovered = await restarted.getJob(runningJob.id);
        expect(recovered?.status).toBe("failed");
        expect(recovered?.error).toBe(STALE_JOB_RESTART_ERROR);
        expect(recovered?.finishedAt).toBeTruthy();

        expect((await restarted.getJob(queuedJob.id))?.status).toBe("queued");
        expect((await restarted.getJob(needsHumanJob.id))?.status).toBe("needs_human");
      } finally {
        db?.close();
      }
    });

    it("tracks UTC daily credit usage and enforces per-job and daily budgets", async () => {
      const { store, db } = await createStore();
      try {
        await store.updateSettings({
          budget: { maxCreditsPerJob: 40, maxCreditsPerDay: 60 },
        });

        const perJobBlocked = await store.checkBudget(45);
        expect(perJobBlocked.allowed).toBe(false);
        expect(perJobBlocked.reason).toContain("per-job limit");

        const jobA = await store.createJob({
          surface: "google.flow.video",
          action: "text_to_video",
          estimatedCredits: 35,
        });
        const jobB = await store.createJob({
          surface: "google.flow.music",
          action: "plan_and_generate",
          estimatedCredits: 15,
        });

        const usageInFlight = await store.getCreditUsage();
        expect(usageInFlight.usedToday).toBe(50);
        expect(usageInFlight.remainingToday).toBe(10);

        const dailyBlocked = await store.checkBudget(15);
        expect(dailyBlocked.allowed).toBe(false);
        expect(dailyBlocked.reason).toContain("daily limit");

        // Cancelling jobB frees its reserved credits.
        await store.cancelJob(jobB.id);
        expect((await store.getCreditUsage()).usedToday).toBe(35);

        // Completing jobA with actualCredits replaces the estimate.
        await store.updateJob(jobA.id, { status: "completed", actualCredits: 20 });
        expect((await store.getCreditUsage()).usedToday).toBe(20);
        expect((await store.checkBudget(40)).allowed).toBe(true);

        // Setting limits to 0 makes them unlimited (remainingToday: null).
        await store.updateSettings({
          budget: { maxCreditsPerJob: 0, maxCreditsPerDay: 0 },
        });
        const unlimited = await store.checkBudget(500);
        expect(unlimited.allowed).toBe(true);
        expect(unlimited.usage.remainingToday).toBeNull();

        // A different UTC day bucket starts at 0.
        const tomorrow = new Date(Date.now() + 2 * 86_400_000);
        const tomorrowUsage = await store.getCreditUsage(tomorrow);
        expect(tomorrowUsage.usedToday).toBe(0);
      } finally {
        db?.close();
      }
    });
  });
}

runSharedStoreSuite("sqlite");
runSharedStoreSuite("json-fallback");
