import { isHiddenDiscussion } from "../model/discussionVisibility";
import { sessionTurnStatus, shouldInheritStoredIssue } from "../model/sessionIssue";
import {
  sessionBackgroundOwner,
  sessionDelegationParent,
} from "../../../shared/model/host-contracts/delegation";
import { wasTurnInterrupted } from "../model/inFlight";
import {
  sameSessionProviderHistory,
  sessionProviderHistory,
} from "../model/sessionProviderHistory";
import { sessionStartedBy } from "../model/startedBy";
import { sessionActivityAt, sessionWorkedMs } from "../model/sessionActivity";
import type { OrchestrationRun } from "../../orchestration/model/orchestration";
import { summarizeOrchestration } from "../../orchestration/model/orchestrationSummary";
import {
  fuzzyIncludes,
  prepareFuzzyQuery,
  type PreparedFuzzyQuery,
} from "../../../shared/lib/fuzzy";
import { pathKey, projectName } from "../../../shared/lib/paths";
import { sameProjectPath } from "../../projects/public/recents";
import {
  sessionDisplayTitle,
  sessionDraftBlock,
  sessionNeedsInput,
  type Session,
} from "../model/session";
import type { SessionSummary } from "./sessionStore";
import { compareSessionSummaries } from "../model/compareSessionSummaries";
export { compareSessionSummaries } from "../model/compareSessionSummaries";

export type SessionGitHint = {
  repo?: string;
  branch?: string;
};

export function mergeHistorySummary(
  current: SessionSummary[],
  summary: SessionSummary,
): SessionSummary[] {
  const previous = current.find((entry) => entry.id === summary.id);
  const next = {
    ...summary,
    archived: summary.archived ?? previous?.archived,
    pinned: summary.pinned ?? previous?.pinned,
    orchestration: summary.orchestration ?? previous?.orchestration,
    orchestrationLeadId: summary.orchestrationLeadId ?? previous?.orchestrationLeadId,
    automationId: summary.automationId ?? previous?.automationId,
  };
  return [next, ...current.filter((entry) => entry.id !== summary.id)].sort(
    compareSessionSummaries,
  );
}

function plainEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bArr = b as unknown[];
    if (a.length !== bArr.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!plainEqual(a[i], bArr[i])) return false;
    }
    return true;
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  let aCount = 0;
  for (const key in aObj) {
    if (!Object.prototype.hasOwnProperty.call(aObj, key)) continue;
    const value = aObj[key];
    if (value === undefined) continue;
    aCount += 1;
    if (!plainEqual(value, bObj[key])) return false;
  }
  let bCount = 0;
  for (const key in bObj) {
    if (!Object.prototype.hasOwnProperty.call(bObj, key)) continue;
    if (bObj[key] !== undefined) bCount += 1;
  }
  return aCount === bCount;
}

/**
 * Swap in one project's freshly fetched rows while leaving every other
 * project's cached rows alone. `history` is keyed only by the `cwd` on each
 * row, so holding several projects at once costs nothing and lets a revisit
 * paint from cache instead of from an empty list. Returns `current` unchanged
 * when the project's slice is already identical, and reuses equal row objects
 * so downstream selectors short-circuit by reference.
 */
export function replaceProjectHistory(
  current: SessionSummary[],
  cwd: string,
  rows: SessionSummary[],
): SessionSummary[] {
  const targetKey = pathKey(cwd);
  const existing: SessionSummary[] = [];
  const others: SessionSummary[] = [];
  for (const entry of current) {
    if (pathKey(entry.cwd) === targetKey) existing.push(entry);
    else others.push(entry);
  }
  if (
    existing.length === rows.length &&
    existing.every((entry, index) => plainEqual(entry, rows[index]))
  ) {
    return current;
  }
  if (existing.length === 0) return [...others, ...rows];
  const byId = new Map<string, SessionSummary>();
  for (const entry of existing) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry);
  }
  const merged = rows.map((row) => {
    const previous = byId.get(row.id);
    return previous && plainEqual(previous, row) ? previous : row;
  });
  return [...others, ...merged];
}

/**
 * `mergeHistorySummary`, but scoped so persisting a session cannot drop the
 * other projects the cache is holding. A session that changed project is
 * removed from its old one so the id cannot appear twice.
 */
export function mergeProjectHistorySummary(
  current: SessionSummary[],
  summary: SessionSummary,
): SessionSummary[] {
  const mine: SessionSummary[] = [];
  const others: SessionSummary[] = [];
  for (const entry of current) {
    if (sameProjectPath(entry.cwd, summary.cwd)) mine.push(entry);
    else if (entry.id !== summary.id) others.push(entry);
  }
  return [...others, ...mergeHistorySummary(mine, summary)];
}

export function filterSessionsByArchive(
  rows: SessionSummary[],
  showArchived: boolean,
): SessionSummary[] {
  return rows.filter((row) => !!row.archived === showArchived);
}

export function filterSessionsByQuery(rows: SessionSummary[], query: string): SessionSummary[] {
  const needle = prepareFuzzyQuery(query);
  if (!needle.tokens.length) return rows;
  return rows.filter((row) => sessionSearchHit(row, needle));
}

function sessionSearchHit(row: SessionSummary, query: PreparedFuzzyQuery): boolean {
  const title = sessionDisplayTitle(row.title, row.harness);
  if (fuzzyIncludes(query, title) || (row.title !== title && fuzzyIncludes(query, row.title))) {
    return true;
  }
  if (fuzzyIncludes(query, row.model) || fuzzyIncludes(query, row.harness)) return true;
  const git = row.repo && row.branch ? `${row.repo}/${row.branch}` : row.repo || row.branch;
  return !!git && fuzzyIncludes(query, git);
}

export function summaryFromSession(session: Session, git?: SessionGitHint): SessionSummary {
  return {
    delegationParent: sessionDelegationParent(session) ?? null,
    backgroundOwner: sessionBackgroundOwner(session),
    startedBy: sessionStartedBy(session),
    providerHistory: sessionProviderHistory(session),
    workedMs: sessionWorkedMs(session),
    issue: sessionTurnStatus(session),
    interrupted: wasTurnInterrupted(session),
    id: session.id,
    orchestrationLeadId: session.orchestrationLeadId,
    cwd: session.cwd,
    harness: session.harness,
    model: session.model,
    runtimeMode: session.runtimeMode,
    title: session.title,
    draft: !!sessionDraftBlock(session),
    providerSessionId: session.providerSessionId,
    worktreeCwd: session.worktreeCwd,
    worktreeRemoved: session.worktreeRemoved,
    ...(session.linkedWorkItem ? { linkedWorkItem: session.linkedWorkItem } : {}),
    ...(session.automationId ? { automationId: session.automationId } : {}),
    ...(!session.worktreeRemoved && (session.branch || git?.branch)
      ? { branch: session.branch || git?.branch }
      : {}),
    ...(git?.repo ? { repo: git.repo } : {}),
    createdAt: 0,
    updatedAt: sessionActivityAt(session) || Date.now(),
  };
}

/** Prefer the project's persisted origin name, then the overlay / folder name. */
export function projectGitHint(rows: SessionSummary[], overlay?: SessionGitHint): SessionGitHint {
  const repo = rows.find((row) => row.repo)?.repo ?? overlay?.repo;
  const branch = overlay?.branch ?? rows.find((row) => row.branch)?.branch;
  return {
    ...(repo ? { repo } : {}),
    ...(branch ? { branch } : {}),
  };
}

function gitOverlayForCwd(cwd: string, git?: SessionGitHint): SessionGitHint {
  if (git?.repo) return git;
  if (!cwd || cwd === "~") return git ?? {};
  const name = projectName(cwd);
  if (!name || name === "~") return git ?? {};
  return { ...git, repo: name };
}

/** First row index per id, so a live session finds its stored row without a scan. */
function indexRowsById(rows: readonly SessionSummary[]): Map<string, number> {
  const index = new Map<string, number>();
  rows.forEach((row, position) => {
    if (!index.has(row.id)) index.set(row.id, position);
  });
  return index;
}

type ProjectHistoryBase = {
  rows: SessionSummary[];
  rowIndex: Map<string, number>;
};

type HistoryCache = {
  storedWorkerIds: ReadonlySet<string>;
  byProject: Map<string, ProjectHistoryBase>;
};

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const historyCaches = new WeakMap<SessionSummary[], HistoryCache>();

function historyCacheFor(history: SessionSummary[]): HistoryCache {
  let cached = historyCaches.get(history);
  if (!cached) {
    const storedWorkerIds = new Set<string>();
    for (const row of history) {
      const tasks = row.orchestration?.tasks;
      if (!tasks) continue;
      for (const task of tasks) storedWorkerIds.add(task.sessionId);
    }
    cached = { storedWorkerIds, byProject: new Map() };
    historyCaches.set(history, cached);
  }
  return cached;
}

function projectBaseFor(
  history: SessionSummary[],
  cwdKey: string,
): {
  storedWorkerIds: ReadonlySet<string>;
  base: ProjectHistoryBase;
} {
  const cached = historyCacheFor(history);
  let base = cached.byProject.get(cwdKey);
  if (!base) {
    const rows: SessionSummary[] = [];
    for (const entry of history) {
      if (
        !entry.orchestrationLeadId &&
        !cached.storedWorkerIds.has(entry.id) &&
        pathKey(entry.cwd) === cwdKey
      ) {
        rows.push(entry);
      }
    }
    rows.sort(compareSessionSummaries);
    base = { rows, rowIndex: indexRowsById(rows) };
    cached.byProject.set(cwdKey, base);
  }
  return { storedWorkerIds: cached.storedWorkerIds, base };
}

export function historyWithLiveSessions(
  history: SessionSummary[],
  sessions: Session[],
  cwd: string,
  git?: SessionGitHint,
  runs: readonly OrchestrationRun[] = [],
  composerDraftIds: ReadonlySet<string> = EMPTY_STRING_SET,
): SessionSummary[] {
  const cwdKey = pathKey(cwd);
  const { storedWorkerIds, base } = projectBaseFor(history, cwdKey);

  let extraWorkerIds: Set<string> | undefined;
  for (const session of sessions) {
    if (session.orchestrationLeadId) (extraWorkerIds ??= new Set()).add(session.id);
  }
  for (const run of runs) {
    for (const task of run.tasks) (extraWorkerIds ??= new Set()).add(task.sessionId);
  }

  const isWorker = (id: string) =>
    storedWorkerIds.has(id) || (extraWorkerIds !== undefined && extraWorkerIds.has(id));

  let rows = base.rows;
  let rowIndex = base.rowIndex;
  let copiedRows = false;
  let copiedIndex = false;
  let needsSort = false;

  if (extraWorkerIds) {
    let excluded = false;
    for (const id of extraWorkerIds) {
      if (rowIndex.has(id)) {
        excluded = true;
        break;
      }
    }
    if (excluded) {
      rows = rows.filter((entry) => !extraWorkerIds!.has(entry.id));
      rowIndex = indexRowsById(rows);
      copiedRows = true;
      copiedIndex = true;
    }
  }

  let hint: SessionGitHint | undefined;
  for (const session of sessions) {
    if (isHiddenDiscussion(session) || isWorker(session.id)) continue;
    if (pathKey(session.cwd) !== cwdKey) continue;
    // A blank conversation with unsent composer text is listed as a draft.
    const live = session.busy || sessionNeedsInput(session) || composerDraftIds.has(session.id);
    if (!live) continue;
    const storedIndex = rowIndex.get(session.id);
    if (storedIndex !== undefined) {
      const stored = rows[storedIndex];
      const draft = !!sessionDraftBlock(session);
      const automationId = session.automationId || stored.automationId;
      const linkedWorkItem = session.linkedWorkItem ?? stored.linkedWorkItem;
      const previousActivity = stored.lastActivityAt ?? stored.updatedAt;
      const lastActivityAt = Math.max(previousActivity, sessionActivityAt(session));
      const providerHistory =
        session.historyPartial || session.historyLoading
          ? (stored.providerHistory ?? sessionProviderHistory(session))
          : sessionProviderHistory(session);
      const providerHistoryChanged = !sameSessionProviderHistory(
        stored.providerHistory,
        providerHistory,
      );
      const interrupted =
        session.historyPartial || session.historyLoading
          ? stored.interrupted
          : wasTurnInterrupted(session);
      const issue =
        sessionTurnStatus(session) ??
        (shouldInheritStoredIssue(session) ? stored.issue : undefined);
      if (
        previousActivity !== lastActivityAt ||
        stored.issue !== issue ||
        !!stored.interrupted !== !!interrupted ||
        !!stored.draft !== draft ||
        stored.automationId !== automationId ||
        stored.title !== session.title ||
        stored.linkedWorkItem !== linkedWorkItem ||
        providerHistoryChanged
      ) {
        if (!copiedRows) {
          rows = [...rows];
          copiedRows = true;
        }
        if (previousActivity !== lastActivityAt) needsSort = true;
        rows[storedIndex] = {
          ...stored,
          providerHistory,
          lastActivityAt,
          issue,
          interrupted,
          title: session.title,
          draft: draft || undefined,
          ...(automationId ? { automationId } : {}),
          ...(linkedWorkItem ? { linkedWorkItem } : {}),
        };
      }
      continue;
    }
    hint ??= projectGitHint(rows, gitOverlayForCwd(cwd, git));
    const sessionHint: SessionGitHint = {
      ...hint,
      ...(session.branch ? { branch: session.branch } : {}),
    };
    const created = summaryFromSession(session, sessionHint);
    if (!copiedRows) {
      rows = [...rows];
      copiedRows = true;
    }
    if (!copiedIndex) {
      rowIndex = new Map(rowIndex);
      copiedIndex = true;
    }
    rowIndex.set(created.id, rows.length);
    rows.push(created);
    needsSort = true;
  }

  if (runs.length > 0) {
    const byLead = new Map(runs.map((run) => [run.leadId, run]));
    for (let index = 0; index < rows.length; index += 1) {
      const run = byLead.get(rows[index].id);
      if (!run) continue;
      if (!copiedRows) {
        rows = [...rows];
        copiedRows = true;
      }
      rows[index] = { ...rows[index], orchestration: summarizeOrchestration(run, sessions) };
    }
  }

  if (needsSort) rows.sort(compareSessionSummaries);
  return rows;
}
