import { createHash } from "node:crypto";
import type { HostStore } from "../../store";
import type { AssistantActivity } from "../../../src/shared/model/host-contracts/assistant";
import type {
  RoomManagementAdmission,
  RoomManagementCall,
  RoomManagementResult,
} from "./assistant-management-turn";
import type { AssistantPorts } from "../service";
import type { NativeLibraryProof } from "../native/assistant-native-library-proof";
import { truncateGraphemes } from "../../../src/shared/lib/text/truncate";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { createLogger } from "../../diagnostics/logger";
import { isPreEffectError, roomOperationReadOnly } from "./assistant-permissions";

type Action = {
  identity: string;
  digest: string;
  phase: "started" | "result";
  createdAt: number;
  threadId?: string;
  jobId?: string;
  supervisionId?: string;
  projectId?: string;
  accountId?: string;
  family: string;
  action: string;
  target: string;
  outcome: string;
  projects: { projectId: string; cwd: string }[];
  accounts: { accountId: string; version: string }[];
  nativeRequired?: boolean;
  nativeProofs?: NativeLibraryProof[];
};

function outcome(value: unknown, depth = 0): string {
  if (depth >= 4) return "unknown";
  if (!value || typeof value !== "object") return "completed";
  const result = value as Record<string, unknown>;
  if (result.state === "completed" && result.result && typeof result.result === "object")
    return outcome(result.result, depth + 1);
  if (result.approved === false) return "refused";
  // The change may have happened, so the history must not say that it failed.
  if (result.ok === false)
    return ["unknown", "partial", "delivery_uncertain", "delivered_unverified"].includes(
      String(result.delivery),
    )
      ? "unknown"
      : "failed";
  const status = result.state ?? result.status;
  if (status === "uncertain") return "unknown";
  if (status === "planning" || status === "queued" || status === "todo") return "pending";
  if (status === "verifying") return "running";
  if (status === "done" || status === "succeeded") return "completed";
  if (result.requested === true) return "submitted";
  return typeof status === "string" &&
    [
      "completed",
      "submitted",
      "unknown",
      "failed",
      "cancelled",
      "pending",
      "running",
      "waiting",
      "accepted",
      "refused",
    ].includes(status)
    ? status
    : "completed";
}

/**
 * Longest the snapshot's action history waits on native source disclosure. Each distinct Room
 * source is one sequential desktop round trip (measured 1.3-1.8 s); the owner request's own
 * 120 s deadline must still have room to answer once the history gives way.
 */
export const ACTION_HISTORY_BUDGET_MS = 45_000;
const log = createLogger("host.assistant-journal");

/** Append-only actual-effect journal. No prompts, payload text or returned private data are stored. */
export class AssistantActionJournal {
  readonly ready: Promise<void>;
  constructor(
    private readonly store: HostStore,
    private readonly now: () => number,
    private readonly disclosureBudgetMs = ACTION_HISTORY_BUDGET_MS,
    // A healthy source takes 1.3–1.8 s. Bound silence independently of the number of sources.
    private readonly sourceIdleMs = 5_000,
  ) {
    this.ready = store.ready.then(() =>
      store.db.scope(() =>
        store.db.exec(
          "CREATE TABLE IF NOT EXISTS assistant_action_journal(identity TEXT NOT NULL, phase TEXT NOT NULL, digest TEXT NOT NULL, created_at INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(identity,phase)); CREATE TABLE IF NOT EXISTS assistant_action_journal_clears(scope TEXT NOT NULL, through_rowid INTEGER NOT NULL);",
        ),
      ),
    );
  }
  private async append(action: Action) {
    await this.ready;
    return this.store.transaction(async () => {
      const previous = await this.store.db
        .prepare("SELECT digest FROM assistant_action_journal WHERE identity=? LIMIT 1")
        .get(action.identity);
      if (previous && previous.digest !== action.digest)
        throw new Error("Assistant action identity was reused with another operation.");
      const inserted = await this.store.db
        .prepare(
          "INSERT OR IGNORE INTO assistant_action_journal(identity,phase,digest,created_at,value) VALUES(?,?,?,?,?)",
        )
        .run(
          action.identity,
          action.phase,
          action.digest,
          action.createdAt,
          JSON.stringify(action),
        );
      return Number(inserted.changes) === 1;
    }, "critical");
  }
  async run(
    call: RoomManagementCall,
    environmentId: string,
    effect: () => Promise<RoomManagementResult>,
    once = false,
  ): Promise<RoomManagementResult> {
    const project = call.projectId
      ? (await this.store.projects()).find((project) => project.id === call.projectId)
      : undefined;
    const projects = project ? [{ projectId: project.id, cwd: project.cwd }] : [];
    const identity = createHash("sha256")
      .update(JSON.stringify([environmentId, call.threadId, call.requestId]))
      .digest("hex");
    const target = truncateGraphemes(
      [
        call.projectId ?? (call.accountId ? "account" : "application"),
        call.input.taskId ??
          call.input.epicId ??
          call.input.automationId ??
          call.input.workspaceId ??
          call.input.noteId ??
          (call.projectId ? call.input.path : undefined),
      ]
        .filter((value) => typeof value === "string")
        .join(" / "),
      300,
    );
    const base = {
      identity,
      digest: createHash("sha256")
        .update(
          JSON.stringify([call.family, call.action, call.projectId, call.accountId, call.input]),
        )
        .digest("hex"),
      threadId: call.threadId,
      ...(call.projectId ? { projectId: call.projectId } : {}),
      ...(call.accountId ? { accountId: call.accountId } : {}),
      family: call.family,
      action: call.action,
      target: target.length <= 300 ? target : (call.projectId ?? "application"),
      nativeRequired: call.input.nativeLibrary === true || call.input.source === "native-session",
    };
    const started = await this.append({
      ...base,
      phase: "started",
      outcome: "started",
      createdAt: this.now(),
      projects,
      accounts: [],
    });
    if (once && !started)
      throw new Error(
        "Original device operation was already admitted. Inspect the device before issuing another operation.",
      );
    let result: RoomManagementResult;
    try {
      result = await effect();
    } catch (error) {
      // An exception after entering an effect is not proof that nothing happened, unless the
      // error says nothing ran (`preEffect`) or the action only reads, so a read that times out
      // is a failure to retry, not an unknown outcome to reconcile.
      const nothingChanged = roomOperationReadOnly(call) || isPreEffectError(error);
      await this.append({
        ...base,
        phase: "result",
        outcome: nothingChanged ? "failed" : "unknown",
        createdAt: this.now(),
        projects,
        accounts: [],
      });
      throw error;
    }
    await this.append({
      ...base,
      phase: "result",
      outcome: outcome(result.value),
      createdAt: this.now(),
      projects: result.contributorProjects ?? projects,
      accounts: result.contributorAccounts ?? [],
      nativeProofs: result.contributorNativeProofs,
    });
    return result;
  }
  async runJob<T>(
    jobId: string,
    projectIds: string[],
    target: string,
    effect: () => Promise<T>,
  ): Promise<T> {
    return this.runAutonomous(
      { operationId: `${jobId}:epics.create`, action: "epics.create", jobId, projectIds, target },
      effect,
    );
  }
  async runAutonomous<T>(
    input: {
      operationId: string;
      action: string;
      target: string;
      jobId?: string;
      supervisionId?: string;
      projectIds: string[];
      payload?: unknown;
    },
    effect: () => Promise<T>,
  ): Promise<T> {
    const { projectIds, target } = input;
    const known = await this.store.projects();
    const projects = projectIds.flatMap((id) => {
      const project = known.find((project) => project.id === id);
      return project ? [{ projectId: id, cwd: project.cwd }] : [];
    });
    if (projects.length !== projectIds.length)
      throw new Error("Assistant job journal project identity is unavailable.");
    const identity = createHash("sha256")
      .update(
        JSON.stringify([
          this.store.environmentId,
          "autonomous",
          input.jobId,
          input.supervisionId,
          input.operationId,
          input.action,
          target,
        ]),
      )
      .digest("hex");
    const base = {
      identity,
      digest: createHash("sha256")
        .update(JSON.stringify([input.jobId, input.supervisionId, projects, target, input.payload]))
        .digest("hex"),
      ...(input.jobId ? { jobId: input.jobId } : {}),
      ...(input.supervisionId ? { supervisionId: input.supervisionId } : {}),
      family: "conversation",
      action: input.action,
      target,
      projects,
      accounts: [],
    };
    await this.append({ ...base, phase: "started", outcome: "started", createdAt: this.now() });
    try {
      const value = await effect();
      await this.append({
        ...base,
        phase: "result",
        outcome: outcome(value),
        createdAt: this.now(),
      });
      return value;
    } catch (error) {
      await this.append({ ...base, phase: "result", outcome: "unknown", createdAt: this.now() });
      throw error;
    }
  }
  /** Clear the view without rewriting or deleting actual effect evidence. */
  async clear(jobId?: string): Promise<void> {
    await this.ready;
    await this.store.transaction(async () => {
      const row = await this.store.db
        .prepare("SELECT COALESCE(MAX(rowid),0) AS last_row FROM assistant_action_journal")
        .get();
      await this.store.db
        .prepare("INSERT INTO assistant_action_journal_clears(scope,through_rowid) VALUES(?,?)")
        .run(jobId ? `job:${jobId}` : "*", Number(row?.last_row ?? 0));
    }, "critical");
  }
  async activity(
    limit: number,
    ports: AssistantPorts,
    admission?: RoomManagementAdmission,
    targetThreadId?: string,
  ): Promise<AssistantActivity[]> {
    await this.ready;
    if (!admission || !ports.withRoomResponseDisclosure) return [];
    const rows = await this.store.db.readScope(() =>
      this.store.db
        .prepare(
          `SELECT j.value, EXISTS (
             SELECT 1 FROM assistant_threads t
             WHERE t.id=COALESCE(json_extract(j.value,'$.threadId'),?) AND t.deleted_at IS NULL
           ) AS live_thread
           FROM assistant_action_journal j
           WHERE j.rowid>COALESCE((SELECT MAX(through_rowid) FROM assistant_action_journal_clears WHERE scope='*'),0)
             AND j.rowid>COALESCE((SELECT MAX(through_rowid) FROM assistant_action_journal_clears WHERE scope='job:'||json_extract(j.value,'$.jobId')),0)
           ORDER BY j.created_at DESC,j.identity DESC LIMIT ?`,
        )
        .all(targetThreadId ?? null, Math.min(limit * 4, 400)),
    );
    const actions = rows.map((row) => ({
      action: JSON.parse(String(row.value)) as Action,
      liveThread: row.live_thread === 1,
    }));
    const settled = new Set(
      actions
        .filter(({ action }) => action.phase === "result")
        .map(({ action }) => action.identity),
    );
    const visible: Action[] = [];
    for (const { action, liveThread } of actions) {
      if (action.phase === "started" && settled.has(action.identity)) continue;
      if (!liveThread) continue;
      if (action.nativeRequired && !action.nativeProofs?.length) continue;
      if (
        action.accountId &&
        (!action.threadId ||
          !action.accounts.length ||
          !ports.roomAccountProofsValid ||
          !(await ports.roomAccountProofsValid(action.threadId, action.accounts)))
      )
        continue;
      if (
        (action.jobId || action.supervisionId) &&
        (
          await Promise.all(
            action.projects.map((project) => ports.manualProjectVisible?.(project.projectId)),
          )
        ).some((visible) => visible !== true)
      )
        continue;
      if (
        action.projectId &&
        (!action.projects.some((project) => project.projectId === action.projectId) ||
          !(await ports.manualProjectVisible?.(action.projectId)))
      )
        continue;
      visible.push(action);
      if (visible.length >= limit) break;
    }
    if (!visible.length) return [];
    // Every source stays disclosed: history is all-or-nothing, never a silently shorter list.
    // A slow desktop must not hold the whole snapshot to its transport deadline though, so the
    // history alone gives way after the budget. The abort also reaches the desktop relay, which
    // drops the capture it is waiting on instead of keeping it pending.
    const startedAt = monotonicNow();
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(), this.disclosureBudgetMs);
    timer.unref();
    const idle = setTimeout(() => budget.abort(), this.sourceIdleMs);
    idle.unref();
    let historyFinished = false;
    const bounded: RoomManagementAdmission = {
      ...admission,
      onSourceVerified: () => {
        if (!historyFinished && !budget.signal.aborted) idle.refresh();
      },
      authorized: async () => !budget.signal.aborted && (await admission.authorized()),
      signal: admission.signal ? AbortSignal.any([admission.signal, budget.signal]) : budget.signal,
    };
    const disclosure = ports.withRoomResponseDisclosure(
      visible.map((action) => ({
        threadId: action.threadId ?? targetThreadId!,
        projects: action.projects.map((project) => project.projectId),
        accounts: action.accounts,
        projectProofs: action.projects,
        nativeProofs: action.nativeProofs,
      })),
      bounded,
      async (valid) => {
        if (!valid()) throw new Error("Assistant action history source visibility changed.");
        return visible.map((action) => ({
          id: `action:${action.identity}:${action.phase}`,
          version: 0,
          createdAt: action.createdAt,
          updatedAt: action.createdAt,
          kind: `action.${action.outcome}`,
          summary: `${action.family}:${action.action} · ${action.target} · ${action.outcome}`,
          ...(action.jobId ? { jobId: action.jobId } : {}),
          ...(action.supervisionId ? { supervisionId: action.supervisionId } : {}),
          projectIds: action.projects.map((project) => project.projectId),
          operation: {
            identity: action.identity,
            threadId: action.threadId,
            tool: `${action.family}:${action.action}`,
            target: action.target,
            outcome: action.outcome,
          },
        }));
      },
    );
    let gaveUp: Error | undefined;
    const giveUp = () =>
      (gaveUp ??=
        (log.warn("action history gave up waiting on its sources", {
          actions: visible.length,
          waitedMs: elapsedSince(startedAt),
        }),
        new Error("Assistant action history source is not answering.")));
    // A capture the budget cancelled fails with the relay's own message; the owner sees one cause.
    const guarded = disclosure.catch((error: unknown) => {
      throw budget.signal.aborted ? giveUp() : error;
    });
    // Work the abort cannot reach (a lock, a database read) may never settle; the race still ends.
    const expired = new Promise<never>((_, reject) =>
      budget.signal.addEventListener("abort", () => reject(giveUp()), { once: true }),
    );
    guarded.catch(() => undefined);
    expired.catch(() => undefined);
    try {
      return await Promise.race([guarded, expired]);
    } finally {
      historyFinished = true;
      clearTimeout(idle);
      clearTimeout(timer);
    }
  }
}
