import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  DEFAULT_STUDIO_SETTINGS,
  STUDIO_JOB_STATUSES,
  STUDIO_SURFACE_IDS,
  studioSettingsPatchSchema,
  studioSettingsSchema,
  type StudioCreditUsage,
  type StudioJob,
  type StudioJobStatus,
  type StudioSettings,
  type StudioSettingsPatch,
  type StudioSurfaceId,
} from "../../../src/shared/model/host-contracts/studio";
import { isoTimestamp, utcDay } from "../../../src/shared/lib/time/timestamps";
import { readStateFile, writeFileAtomic } from "../../storage/atomic-write";

export const STALE_JOB_RESTART_ERROR = "Host restarted before job completed.";

const TERMINAL_STATUSES = new Set<StudioJobStatus>(["completed", "failed", "cancelled"]);
const VALID_STATUS_SET = new Set<string>(STUDIO_JOB_STATUSES);
const VALID_SURFACE_SET = new Set<string>(STUDIO_SURFACE_IDS);

export type StudioSqliteStatement = {
  run(...params: any[]): unknown;
  get(...params: any[]): Record<string, unknown> | undefined;
  all(...params: any[]): Record<string, unknown>[];
};

export type StudioSqliteDb = {
  exec(sql: string): unknown;
  prepare(sql: string): StudioSqliteStatement;
};

export type CreateStudioJobInput = {
  sessionId?: string | null;
  projectId?: string | null;
  surface: StudioSurfaceId;
  action: string;
  estimatedCredits: number;
  metadata?: Record<string, unknown>;
};

export type UpdateStudioJobPatch = Partial<
  Pick<
    StudioJob,
    | "status"
    | "actualCredits"
    | "outputPaths"
    | "metadata"
    | "needsHumanReason"
    | "needsHumanScreenshot"
    | "error"
    | "finishedAt"
  >
>;

export type ListStudioJobsFilter = {
  sessionId?: string;
  status?: StudioJobStatus;
  limit?: number;
};

export type StudioBudgetCheckResult = {
  allowed: boolean;
  reason?: string;
  usage: StudioCreditUsage;
};

const STUDIO_JOBS_DDL = `
  CREATE TABLE IF NOT EXISTS studio_jobs (
    id TEXT PRIMARY KEY,
    session_id TEXT,
    project_id TEXT,
    surface TEXT NOT NULL,
    action TEXT NOT NULL,
    status TEXT NOT NULL,
    estimated_credits INTEGER NOT NULL,
    actual_credits INTEGER,
    output_paths TEXT NOT NULL,
    metadata TEXT NOT NULL,
    needs_human_reason TEXT,
    needs_human_screenshot TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT,
    day TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS studio_jobs_day_status ON studio_jobs(day, status);
  CREATE INDEX IF NOT EXISTS studio_jobs_session ON studio_jobs(session_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS studio_jobs_status ON studio_jobs(status, created_at DESC);
`;

function currentIso(now?: Date): string {
  return isoTimestamp(now ?? new Date()) ?? new Date().toISOString();
}

function cloneDefaultSettings(): StudioSettings {
  return studioSettingsSchema.parse(DEFAULT_STUDIO_SETTINGS);
}

function parseJsonArrayOfStrings(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string");
  if (typeof raw !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function parseJsonRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  if (typeof raw !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
}

function rowToJob(row: Record<string, unknown>): StudioJob {
  const surface =
    typeof row.surface === "string" && VALID_SURFACE_SET.has(row.surface)
      ? (row.surface as StudioSurfaceId)
      : "local.ffmpeg";
  const status =
    typeof row.status === "string" && VALID_STATUS_SET.has(row.status)
      ? (row.status as StudioJobStatus)
      : "failed";
  return {
    id: String(row.id ?? ""),
    sessionId: typeof row.session_id === "string" ? row.session_id : null,
    projectId: typeof row.project_id === "string" ? row.project_id : null,
    surface,
    action: String(row.action ?? ""),
    status,
    estimatedCredits: typeof row.estimated_credits === "number" ? row.estimated_credits : 0,
    actualCredits: typeof row.actual_credits === "number" ? row.actual_credits : null,
    outputPaths: parseJsonArrayOfStrings(row.output_paths),
    metadata: parseJsonRecord(row.metadata),
    needsHumanReason: typeof row.needs_human_reason === "string" ? row.needs_human_reason : null,
    needsHumanScreenshot:
      typeof row.needs_human_screenshot === "string" ? row.needs_human_screenshot : null,
    error: typeof row.error === "string" ? row.error : null,
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
    finishedAt: typeof row.finished_at === "string" ? row.finished_at : null,
  };
}

function normalizeJobFromJson(raw: unknown): StudioJob | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.id !== "string" || !record.id) return null;
  if (typeof record.surface !== "string" || !VALID_SURFACE_SET.has(record.surface)) return null;
  if (typeof record.status !== "string" || !VALID_STATUS_SET.has(record.status)) return null;
  return {
    id: record.id,
    sessionId: typeof record.sessionId === "string" ? record.sessionId : null,
    projectId: typeof record.projectId === "string" ? record.projectId : null,
    surface: record.surface as StudioSurfaceId,
    action: typeof record.action === "string" ? record.action : "",
    status: record.status as StudioJobStatus,
    estimatedCredits:
      typeof record.estimatedCredits === "number" && Number.isFinite(record.estimatedCredits)
        ? Math.max(0, Math.round(record.estimatedCredits))
        : 0,
    actualCredits:
      typeof record.actualCredits === "number" && Number.isFinite(record.actualCredits)
        ? Math.max(0, Math.round(record.actualCredits))
        : null,
    outputPaths: parseJsonArrayOfStrings(record.outputPaths),
    metadata: parseJsonRecord(record.metadata),
    needsHumanReason: typeof record.needsHumanReason === "string" ? record.needsHumanReason : null,
    needsHumanScreenshot:
      typeof record.needsHumanScreenshot === "string" ? record.needsHumanScreenshot : null,
    error: typeof record.error === "string" ? record.error : null,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : "",
    updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : "",
    finishedAt: typeof record.finishedAt === "string" ? record.finishedAt : null,
  };
}

function chargedCreditsFor(
  status: StudioJobStatus,
  estimatedCredits: number,
  actualCredits: number | null,
): number {
  if (actualCredits !== null) return Math.max(0, actualCredits);
  if (status === "cancelled" || status === "failed") return 0;
  return Math.max(0, estimatedCredits);
}

/**
 * Persistent store for Bycoda Studio settings, job lifecycle records, and daily credit usage.
 * Uses `readStateFile` / `writeFileAtomic` for settings (and standalone job fallback), and
 * stores jobs in SQLite when a Host database handle is supplied.
 */
export class StudioStore {
  private readonly settingsPath: string;
  private readonly jobsFallbackPath: string;
  private readonly db?: StudioSqliteDb;
  private schemaReady = false;
  private settingsQueue: Promise<unknown> = Promise.resolve();
  private jobsQueue: Promise<unknown> = Promise.resolve();

  constructor(dataDir: string, db?: StudioSqliteDb) {
    const studioDir = join(dataDir, "studio");
    this.settingsPath = join(studioDir, "studio-settings.json");
    this.jobsFallbackPath = join(studioDir, "studio-jobs.json");
    this.db = db;
  }

  private ensureSqliteSchema(): void {
    if (!this.db || this.schemaReady) return;
    this.db.exec(STUDIO_JOBS_DDL);
    this.schemaReady = true;
  }

  private enqueueSettings<T>(work: () => Promise<T>): Promise<T> {
    const run = this.settingsQueue.then(work);
    this.settingsQueue = run.catch(() => undefined);
    return run;
  }

  private enqueueJobs<T>(work: () => Promise<T>): Promise<T> {
    const run = this.jobsQueue.then(work);
    this.jobsQueue = run.catch(() => undefined);
    return run;
  }

  private async readFallbackJobs(): Promise<StudioJob[]> {
    const result = await readStateFile(this.jobsFallbackPath, (text) => {
      const parsed: unknown = JSON.parse(text);
      if (!Array.isArray(parsed)) throw new Error("Studio jobs file must be a JSON array.");
      return parsed
        .map((item) => normalizeJobFromJson(item))
        .filter((item): item is StudioJob => item !== null);
    });
    return result.status === "ok" ? result.value : [];
  }

  private async writeFallbackJobs(jobs: StudioJob[]): Promise<void> {
    await writeFileAtomic(this.jobsFallbackPath, `${JSON.stringify(jobs, null, 2)}\n`);
  }

  /**
   * Initializes storage and marks any stale `running` jobs from a previous Host crash as `failed`.
   */
  async initialize(): Promise<void> {
    const nowIso = currentIso();
    if (this.db) {
      this.ensureSqliteSchema();
      this.db
        .prepare(
          `UPDATE studio_jobs
           SET status = 'failed',
               error = ?,
               updated_at = ?,
               finished_at = COALESCE(finished_at, ?)
           WHERE status = 'running'`,
        )
        .run(STALE_JOB_RESTART_ERROR, nowIso, nowIso);
      return;
    }

    await this.enqueueJobs(async () => {
      const jobs = await this.readFallbackJobs();
      let changed = false;
      const next = jobs.map((job) => {
        if (job.status !== "running") return job;
        changed = true;
        return {
          ...job,
          status: "failed" as const,
          error: STALE_JOB_RESTART_ERROR,
          updatedAt: nowIso,
          finishedAt: job.finishedAt ?? nowIso,
        };
      });
      if (changed) {
        await this.writeFallbackJobs(next);
      }
    });
  }

  async getSettings(): Promise<StudioSettings> {
    const result = await readStateFile(this.settingsPath, (text) =>
      studioSettingsSchema.parse(JSON.parse(text)),
    );
    return result.status === "ok" ? result.value : cloneDefaultSettings();
  }

  async updateSettings(patch: StudioSettingsPatch): Promise<StudioSettings> {
    const validated = studioSettingsPatchSchema.parse(patch);
    return this.enqueueSettings(async () => {
      const current = await this.getSettings();
      const next = studioSettingsSchema.parse({
        ...current,
        ...(validated.enabled !== undefined ? { enabled: validated.enabled } : {}),
        ...(validated.tier !== undefined ? { tier: validated.tier } : {}),
        ...(validated.profileId !== undefined ? { profileId: validated.profileId } : {}),
        ...(validated.browserMode !== undefined ? { browserMode: validated.browserMode } : {}),
        ...(validated.visibility !== undefined ? { visibility: validated.visibility } : {}),
        ...(validated.allowDesktop !== undefined ? { allowDesktop: validated.allowDesktop } : {}),
        surfaces: { ...current.surfaces, ...validated.surfaces },
        budget: { ...current.budget, ...validated.budget },
        api: { ...current.api, ...validated.api },
      });
      await writeFileAtomic(this.settingsPath, `${JSON.stringify(next, null, 2)}\n`);
      return next;
    });
  }

  async getCreditUsage(now?: Date): Promise<StudioCreditUsage> {
    const settings = await this.getSettings();
    const day = utcDay(now ?? new Date());
    let usedToday = 0;

    if (this.db) {
      this.ensureSqliteSchema();
      const rows = this.db
        .prepare(
          `SELECT status, estimated_credits, actual_credits
           FROM studio_jobs
           WHERE day = ?`,
        )
        .all(day);
      for (const row of rows) {
        const status =
          typeof row.status === "string" && VALID_STATUS_SET.has(row.status)
            ? (row.status as StudioJobStatus)
            : "failed";
        const estimated = typeof row.estimated_credits === "number" ? row.estimated_credits : 0;
        const actual = typeof row.actual_credits === "number" ? row.actual_credits : null;
        usedToday += chargedCreditsFor(status, estimated, actual);
      }
    } else {
      const jobs = await this.readFallbackJobs();
      for (const job of jobs) {
        if (utcDay(job.createdAt) !== day) continue;
        usedToday += chargedCreditsFor(job.status, job.estimatedCredits, job.actualCredits);
      }
    }

    const dailyLimit = settings.budget.maxCreditsPerDay;
    const maxPerJob = settings.budget.maxCreditsPerJob;
    return {
      day,
      usedToday,
      dailyLimit,
      remainingToday: dailyLimit > 0 ? Math.max(0, dailyLimit - usedToday) : null,
      maxPerJob,
    };
  }

  async checkBudget(estimatedCredits: number, now?: Date): Promise<StudioBudgetCheckResult> {
    const usage = await this.getCreditUsage(now);
    if (!Number.isFinite(estimatedCredits) || estimatedCredits < 0) {
      return {
        allowed: false,
        reason: "Estimated credits must be a non-negative finite number.",
        usage,
      };
    }
    if (usage.maxPerJob > 0 && estimatedCredits > usage.maxPerJob) {
      return {
        allowed: false,
        reason: `Estimated cost (${estimatedCredits} credits) exceeds per-job limit (${usage.maxPerJob} credits).`,
        usage,
      };
    }
    if (usage.dailyLimit > 0 && usage.usedToday + estimatedCredits > usage.dailyLimit) {
      return {
        allowed: false,
        reason: `Estimated cost (${estimatedCredits} credits) would exceed daily limit (${usage.usedToday}/${usage.dailyLimit} credits used on ${usage.day}).`,
        usage,
      };
    }
    return { allowed: true, usage };
  }

  async createJob(input: CreateStudioJobInput): Promise<StudioJob> {
    if (!VALID_SURFACE_SET.has(input.surface)) {
      throw new Error(`Unsupported Studio surface: ${String(input.surface)}`);
    }
    if (!Number.isFinite(input.estimatedCredits) || input.estimatedCredits < 0) {
      throw new Error("Estimated credits must be a non-negative finite number.");
    }
    const nowIso = currentIso();
    const day = utcDay(nowIso);
    const job: StudioJob = {
      id: randomUUID(),
      sessionId: input.sessionId ?? null,
      projectId: input.projectId ?? null,
      surface: input.surface,
      action: input.action,
      status: "queued",
      estimatedCredits: Math.round(input.estimatedCredits),
      actualCredits: null,
      outputPaths: [],
      metadata: input.metadata ? { ...input.metadata } : {},
      needsHumanReason: null,
      needsHumanScreenshot: null,
      error: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      finishedAt: null,
    };

    if (this.db) {
      this.ensureSqliteSchema();
      this.db
        .prepare(
          `INSERT INTO studio_jobs (
             id, session_id, project_id, surface, action, status,
             estimated_credits, actual_credits, output_paths, metadata,
             needs_human_reason, needs_human_screenshot, error,
             created_at, updated_at, finished_at, day
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          job.id,
          job.sessionId,
          job.projectId,
          job.surface,
          job.action,
          job.status,
          job.estimatedCredits,
          job.actualCredits,
          JSON.stringify(job.outputPaths),
          JSON.stringify(job.metadata),
          job.needsHumanReason,
          job.needsHumanScreenshot,
          job.error,
          job.createdAt,
          job.updatedAt,
          job.finishedAt,
          day,
        );
      return job;
    }

    return this.enqueueJobs(async () => {
      const jobs = await this.readFallbackJobs();
      jobs.push(job);
      await this.writeFallbackJobs(jobs);
      return job;
    });
  }

  async updateJob(id: string, patch: UpdateStudioJobPatch): Promise<StudioJob> {
    if (patch.status !== undefined && !VALID_STATUS_SET.has(patch.status)) {
      throw new Error(`Unsupported Studio job status: ${String(patch.status)}`);
    }
    const nowIso = currentIso();

    const applyPatch = (existing: StudioJob): StudioJob => {
      const nextStatus = patch.status ?? existing.status;
      const nextFinishedAt =
        patch.finishedAt !== undefined
          ? patch.finishedAt
          : TERMINAL_STATUSES.has(nextStatus)
            ? (existing.finishedAt ?? nowIso)
            : existing.finishedAt;
      return {
        ...existing,
        status: nextStatus,
        actualCredits:
          patch.actualCredits !== undefined
            ? patch.actualCredits === null
              ? null
              : Math.max(0, Math.round(patch.actualCredits))
            : existing.actualCredits,
        outputPaths:
          patch.outputPaths !== undefined ? [...patch.outputPaths] : existing.outputPaths,
        metadata:
          patch.metadata !== undefined
            ? { ...existing.metadata, ...patch.metadata }
            : existing.metadata,
        needsHumanReason:
          patch.needsHumanReason !== undefined ? patch.needsHumanReason : existing.needsHumanReason,
        needsHumanScreenshot:
          patch.needsHumanScreenshot !== undefined
            ? patch.needsHumanScreenshot
            : existing.needsHumanScreenshot,
        error: patch.error !== undefined ? patch.error : existing.error,
        updatedAt: nowIso,
        finishedAt: nextFinishedAt,
      };
    };

    if (this.db) {
      this.ensureSqliteSchema();
      const row = this.db.prepare(`SELECT * FROM studio_jobs WHERE id = ?`).get(id);
      if (!row) throw new Error(`Studio job not found: ${id}`);
      const updated = applyPatch(rowToJob(row));
      this.db
        .prepare(
          `UPDATE studio_jobs
           SET status = ?,
               actual_credits = ?,
               output_paths = ?,
               metadata = ?,
               needs_human_reason = ?,
               needs_human_screenshot = ?,
               error = ?,
               updated_at = ?,
               finished_at = ?
           WHERE id = ?`,
        )
        .run(
          updated.status,
          updated.actualCredits,
          JSON.stringify(updated.outputPaths),
          JSON.stringify(updated.metadata),
          updated.needsHumanReason,
          updated.needsHumanScreenshot,
          updated.error,
          updated.updatedAt,
          updated.finishedAt,
          id,
        );
      return updated;
    }

    return this.enqueueJobs(async () => {
      const jobs = await this.readFallbackJobs();
      const index = jobs.findIndex((job) => job.id === id);
      if (index < 0) throw new Error(`Studio job not found: ${id}`);
      const updated = applyPatch(jobs[index]);
      jobs[index] = updated;
      await this.writeFallbackJobs(jobs);
      return updated;
    });
  }

  async getJob(id: string): Promise<StudioJob | undefined> {
    if (this.db) {
      this.ensureSqliteSchema();
      const row = this.db.prepare(`SELECT * FROM studio_jobs WHERE id = ?`).get(id);
      return row ? rowToJob(row) : undefined;
    }
    const jobs = await this.readFallbackJobs();
    return jobs.find((job) => job.id === id);
  }

  async listJobs(filter: ListStudioJobsFilter = {}): Promise<StudioJob[]> {
    const limit =
      filter.limit !== undefined && Number.isFinite(filter.limit)
        ? Math.max(0, Math.min(500, Math.floor(filter.limit)))
        : 100;
    if (limit === 0) return [];

    if (this.db) {
      this.ensureSqliteSchema();
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (filter.sessionId !== undefined) {
        clauses.push("session_id = ?");
        params.push(filter.sessionId);
      }
      if (filter.status !== undefined) {
        clauses.push("status = ?");
        params.push(filter.status);
      }
      const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
      const rows = this.db
        .prepare(`SELECT * FROM studio_jobs ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
        .all(...params, limit);
      return rows.map(rowToJob);
    }

    const jobs = await this.readFallbackJobs();
    const filtered = jobs.filter((job) => {
      if (filter.sessionId !== undefined && job.sessionId !== filter.sessionId) return false;
      if (filter.status !== undefined && job.status !== filter.status) return false;
      return true;
    });
    // Reverse first so same-timestamp jobs still appear newest-first.
    return filtered
      .reverse()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async cancelJob(id: string): Promise<StudioJob | undefined> {
    const existing = await this.getJob(id);
    if (!existing) return undefined;
    if (TERMINAL_STATUSES.has(existing.status)) return existing;
    return this.updateJob(id, { status: "cancelled" });
  }
}
