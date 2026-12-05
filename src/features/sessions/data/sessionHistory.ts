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
import { projectName } from "../../../shared/lib/paths";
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

/**
 * Swap in one project's freshly fetched rows while leaving every other
 * project's cached rows alone. `history` is keyed only by the `cwd` on each
 * row, so holding several projects at once costs nothing and lets a revisit
 * paint from cache instead of from an empty list.
 */
export function replaceProjectHistory(
  current: SessionSummary[],
  cwd: string,
  rows: SessionSummary[],
): SessionSummary[] {
  const others = current.filter((entry) => !sameProjectPath(entry.cwd, cwd));
  return [...others, ...rows];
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

export function historyWithLiveSessions(
  history: SessionSummary[],
  sessions: Session[],
  cwd: string,
  git?: SessionGitHint,
  runs: readonly OrchestrationRun[] = [],
  composerDraftIds: ReadonlySet<string> = new Set(),
): SessionSummary[] {
  const workerIds = new Set([
    ...sessions.filter((session) => session.orchestrationLeadId).map((session) => session.id),
    ...history.flatMap((row) => row.orchestration?.tasks.map((task) => task.sessionId) ?? []),
    ...runs.flatMap((run) => run.tasks.map((task) => task.sessionId)),
  ]);
  // The Host's list already left out idle inbox discussions.
  let rows = history.filter(
    (entry) =>
      !entry.orchestrationLeadId && !workerIds.has(entry.id) && sameProjectPath(entry.cwd, cwd),
  );
  let rowIndex = indexRowsById(rows);
  const hint = projectGitHint(rows, gitOverlayForCwd(cwd, git));
  for (const session of sessions) {
    if (isHiddenDiscussion(session) || workerIds.has(session.id)) continue;
    if (!sameProjectPath(session.cwd, cwd)) continue;
    // A blank conversation with unsent composer text is listed as a draft.
    const live = session.busy || sessionNeedsInput(session) || composerDraftIds.has(session.id);
    if (!live) continue;
    const storedIndex = rowIndex.get(session.id);
    if (storedIndex !== undefined) {
      const stored = rows[storedIndex];
      const draft = !!sessionDraftBlock(session);
      const automationId = session.automationId || stored.automationId;
      const linkedWorkItem = session.linkedWorkItem ?? stored.linkedWorkItem;
      const lastActivityAt = Math.max(
        stored.lastActivityAt ?? stored.updatedAt,
        sessionActivityAt(session),
      );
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
        (stored.lastActivityAt ?? stored.updatedAt) !== lastActivityAt ||
        stored.issue !== issue ||
        !!stored.interrupted !== !!interrupted ||
        !!stored.draft !== draft ||
        stored.automationId !== automationId ||
        stored.title !== session.title ||
        stored.linkedWorkItem !== linkedWorkItem ||
        providerHistoryChanged
      ) {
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
    const sessionHint: SessionGitHint = {
      ...hint,
      ...(session.branch ? { branch: session.branch } : {}),
    };
    rows = mergeHistorySummary(rows, summaryFromSession(session, sessionHint));
    rowIndex = indexRowsById(rows);
  }
  const byLead = new Map(runs.map((run) => [run.leadId, run]));
  return rows
    .map((row) => {
      const run = byLead.get(row.id);
      return run ? { ...row, orchestration: summarizeOrchestration(run, sessions) } : row;
    })
    .sort(compareSessionSummaries);
}
