import { pathKey } from "../../../shared/lib/paths";
import { t } from "../../../shared/i18n";
import {
  loadProjectGroups,
  loadProjectGroupAssignments,
  projectGroupIdForPath,
  projectGroupWorkspaceRoot,
} from "../../projects/model/projectGroups";
import { providerAccounts, sessionProviderAccountId } from "../../providers/model/providerAccounts";
import { fetchProviderUsage } from "../../providers/model/providerUsage";
import { piUsageProvider } from "../../providers/model/piUsage";
import { readLocalUsageLedger } from "../data/usageSources";
import { loadFreshRateLimits } from "../../providers/model/rateLimitsCache";
import { getSession } from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import { loadUsageBudgets } from "./usageBudgetStore";
import { isProjectLocked } from "../../group-lock/model/groupLock";
import { getSessions } from "../../sessions/public/sessionsStore";
import {
  accountBudgetReading,
  budgetMatches,
  budgetReading,
  budgetSince,
  rowTokens,
  sessionBudgetTokens,
  type BudgetReading,
  type UsageBudget,
} from "./usageBudgets";

async function withReadTimeout<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Usage read timed out")), 20_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function budgetGroupLookup(): (cwd: string) => string | undefined {
  const groups = loadProjectGroups();
  const assignments = loadProjectGroupAssignments(groups);
  return (cwd) =>
    groups.find((group) => {
      const root = projectGroupWorkspaceRoot(group);
      return root != null && pathKey(root) === pathKey(cwd);
    })?.id ?? projectGroupIdForPath(cwd, assignments);
}

/** Each refresh shares transcript/report reads across all rules. Nothing is fetched without a rule. */
export function createBudgetReader(sessions: readonly Session[], now = Date.now()) {
  const groupFor = budgetGroupLookup();
  const reports = new Map<string, ReturnType<typeof fetchProviderUsage>>();
  const ledgers = new Map<number, ReturnType<typeof readLocalUsageLedger>>();
  const histories = new Map<string, ReturnType<typeof getSession>>();
  const read = async (budget: UsageBudget): Promise<BudgetReading> => {
    try {
      if (budget.metric === "accountPercent") {
        const exists =
          budget.provider === "opencode" ||
          budget.provider === "pi-anthropic" ||
          budget.provider === "pi-openai-codex"
            ? budget.accountId === "default"
            : providerAccounts(budget.provider).some((a) => a.id === budget.accountId);
        if (!exists) return budgetReading(budget, null);
        return accountBudgetReading(
          budget,
          await loadFreshRateLimits(budget.provider, budget.accountId, 60_000),
          Date.now(),
        );
      }
      if (budget.scope === "session") {
        let session = sessions.find((s) => s.id === budget.target);
        if (!session || session.historyPartial || session.historyLoading) {
          let history = histories.get(budget.target);
          if (!history) {
            history = getSession(budget.target);
            histories.set(budget.target, history);
          }
          const stored = await history;
          if (!stored) return budgetReading(budget, null);
          // Live metrics win over persisted versions of the same user turn.
          const liveBlocks = new Map(session?.blocks.map((b) => [b.id, b]) ?? []);
          const storedIds = new Set(stored.blocks.map((b) => b.id));
          session = {
            ...stored,
            blocks: [
              ...stored.blocks.map((b) => liveBlocks.get(b.id) ?? b),
              ...(session?.blocks.filter((b) => !storedIds.has(b.id)) ?? []),
            ],
          };
        }
        return budgetReading(budget, sessionBudgetTokens(session, budget.period, now));
      }
      if (budget.scope === "workspace" && !loadProjectGroups().some((g) => g.id === budget.target))
        return budgetReading(budget, null);
      if (budget.scope === "project" && budget.target.startsWith("remote://"))
        return budgetReading(budget, null);
      const since = Math.floor(budgetSince(budget.period, now) / 900_000) * 900_000;
      if (since > 0) {
        let pending = ledgers.get(since);
        if (!pending) {
          pending = Promise.resolve(readLocalUsageLedger(since, now, false)).then((snapshot) =>
            snapshot?.coverage.refreshing ? readLocalUsageLedger(since, now, false) : snapshot,
          );
          ledgers.set(since, pending);
        }
        const ledger = await pending;
        if (ledger) {
          if (
            ledger.coverage.refreshing ||
            ledger.coverage.truncatedRollups ||
            !ledger.coverage.lastIndexedAt ||
            ledger.sinceMs > since
          )
            return budgetReading(budget, null);
          let used = 0;
          for (const row of ledger.rollups) {
            if (
              row.project.startsWith("remote://") ||
              !budgetMatches(budget, { id: "", cwd: row.project }, groupFor)
            )
              continue;
            if (isProjectLocked(row.project) || row.meteredTurns < row.turns)
              return budgetReading(budget, null);
            used += rowTokens(row);
          }
          return budgetReading(budget, used);
        }
      }
      // Legacy and all-time scans can only verify the two native log formats.
      if (
        sessions.some(
          (s) =>
            !s.cwd.startsWith("remote://") &&
            budgetMatches(budget, s, groupFor) &&
            !["codex", "claude"].includes(s.harness),
        )
      )
        return budgetReading(budget, null);
      const accounts = (["codex", "claude"] as const).flatMap(providerAccounts);
      if (!accounts.length) return budgetReading(budget, null);
      // IDs are unique, but linked/default profiles may resolve to one log home.
      // The public report has no canonical source receipt. Never add potentially
      // overlapping profiles or deduplicate equal row values (distinct real use).
      if (
        budget.scope === "machine" &&
        accounts.some(
          (account, index) =>
            accounts.findIndex((candidate) => candidate.provider === account.provider) !== index,
        )
      )
        return budgetReading(budget, null);
      const results = await Promise.all(
        accounts.map((account) => {
          const key = `${account.provider}:${account.id}:${since}`;
          let report = reports.get(key);
          if (!report) {
            report = fetchProviderUsage(account.provider, account.id, since);
            reports.set(key, report);
          }
          return report;
        }),
      );
      if (budget.scope === "machine" && results.some((report) => !report.found))
        return budgetReading(budget, null);
      // Native usage records are 15-minute buckets. Include the boundary bucket conservatively.
      const firstSlot = Math.floor(since / 900_000) * 900;
      let total = 0;
      for (const report of results)
        for (const row of report.rows) {
          if (row.slot < firstSlot || row.slot * 1000 > now) continue;
          if (budget.scope === "machine" && row.project.startsWith("remote://")) continue;
          if (budget.scope === "machine" && isProjectLocked(row.project))
            return budgetReading(budget, null);
          if (budgetMatches(budget, { id: "", cwd: row.project }, groupFor))
            total += rowTokens(row);
        }
      return budgetReading(budget, total);
    } catch {
      return budgetReading(budget, null);
    }
  };
  return (budget: UsageBudget): Promise<BudgetReading> =>
    withReadTimeout(read(budget)).catch(() => budgetReading(budget, null));
}

/**
 * How long a send waits for its usage readings. A budget set to block stops a send only when its
 * usage is known to be over the limit; a reading that cannot be verified, or a scan that takes
 * longer than this, warns and lets the message go out.
 */
export const USAGE_CHECK_WAIT_MS = 3000;

/** The outcome of reading the blocking budgets for one send. */
export type SendBudgetCheck = { exceeded?: { label: string }; unverified?: { label: string } };

/**
 * The one local send gate for budgets set to "Block new turns" (not a provider-side quota or an
 * in-flight token ceiling). Callers skip it, and stay synchronous, when `blockingUsageBudgets`
 * finds no rule for the session.
 */
export async function checkSendBudgets(
  session: Session,
  matching: readonly UsageBudget[] = blockingUsageBudgets(session),
  waitMs = USAGE_CHECK_WAIT_MS,
): Promise<SendBudgetCheck> {
  if (!matching.length) return {};
  const reader = createBudgetReader(
    matching.some((budget) => budget.scope === "machine")
      ? [...getSessions().filter((current) => current.id !== session.id), session]
      : [session],
  );
  const read = Promise.all(
    matching.map(async (budget) => ({ budget, reading: await reader(budget) })),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const readings = await Promise.race([
      read,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), waitMs);
      }),
    ]);
    if (!readings) return { unverified: { label: matching[0].label } };
    const exceeded = readings.find(({ reading }) => reading.state === "exceeded");
    if (exceeded) return { exceeded: { label: exceeded.budget.label } };
    const unknown = readings.find(({ reading }) => reading.state === "unknown");
    return unknown ? { unverified: { label: unknown.budget.label } } : {};
  } catch {
    return { unverified: { label: matching[0].label } };
  } finally {
    clearTimeout(timer);
  }
}

export function exceededBudgetMessage(label: string): string {
  return `${t("Usage budget")}: ${label}. ${t(
    "Budget reached. Edit or remove the budget in Usage settings to continue.",
  )}`;
}

export function unverifiedBudgetMessage(label: string): string {
  return t(
    "Usage budget: {p0}. Usage could not be verified, so the message was sent anyway. Check Usage settings.",
    { p0: label },
  );
}

export function blockingUsageBudgets(session: Session): UsageBudget[] {
  const groupFor = budgetGroupLookup();
  return loadUsageBudgets().filter(
    (b) =>
      b.action === "block" &&
      budgetMatches(b, session, groupFor) &&
      (b.metric === "tokens" ||
        (session.harness === "pi"
          ? b.provider === `pi-${piUsageProvider(session.model)}`
          : session.harness === b.provider &&
            (b.provider === "opencode" ||
              sessionProviderAccountId(b.provider, session) === b.accountId))),
  );
}
