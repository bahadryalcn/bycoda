import { rowCost, rowTokens } from "../../src/features/providers/model/usagePricing";
import {
  PlanShareParamsSchema,
  type PlanShareObservation,
  type PlanShareParams,
  type PlanShareResult,
} from "../../src/shared/model/host-contracts/usage-plan-share";
import type { QuotaHistoryStore } from "./quota-history";
import { loadPricing } from "./cost-report";
import { scanLogs, type Provider } from "./cost-scan";
import { computePlanShare, type PlanShareTurn } from "./plan-share";

export type PlanShareDeps = {
  environmentId: string;
  /** Log directories per provider account, keyed `provider:accountId`. */
  accountRoots: () => Promise<Record<string, { provider: Provider; roots: string[] }>>;
  /** This Host's recorded quota history, used when the caller sends no observations. */
  history?: Pick<QuotaHistoryStore, "read">;
  now?: () => number;
};

const KIND = { fiveHour: "session", weekly: "weekly" } as const;
/** Same bound the caller-supplied observations have. */
const MAX_OBSERVATIONS = 16_000;

async function recordedObservations(
  deps: PlanShareDeps,
  params: PlanShareParams,
): Promise<PlanShareObservation[]> {
  if (params.observations) return params.observations;
  if (!deps.history) return [];
  const { samples } = await deps.history.read({
    kinds: [KIND[params.window]],
    ...(params.accounts ? { accounts: params.accounts } : {}),
  });
  return samples.slice(-MAX_OBSERVATIONS).map((sample) => ({
    account: sample.account,
    at: sample.at,
    usedPercent: sample.used,
    windowMinutes: sample.minutes,
    resetsAt: sample.resetsAt,
  }));
}

const DAY_MS = 86_400_000;
/**
 * How far back the logs are read per window: the window plus room to calibrate. Older quota
 * history is not followed, because scanning weeks of transcripts outlasts the RPC deadline.
 */
const SCAN_SPAN_MS = { fiveHour: DAY_MS, weekly: 8 * DAY_MS } as const;
const SESSION_LABEL_MAX = 120;

const folderName = (path: string) =>
  path
    .split(/[\\/]+/)
    .filter(Boolean)
    .pop() ?? "";

/**
 * `usage.planShare.read`: reads each account's provider logs (never another account's), prices
 * every request and attributes this Host's recorded quota history (or observations an older
 * desktop still sends) to sessions.
 */
export async function readPlanShare(deps: PlanShareDeps, value: unknown): Promise<PlanShareResult> {
  const params = PlanShareParamsSchema.parse(value);
  const now = (deps.now ?? Date.now)();
  const sinceMs = now - SCAN_SPAN_MS[params.window];
  const roots = await deps.accountRoots();
  const wanted = Object.entries(roots).filter(
    ([account]) => !params.accounts || params.accounts.includes(account),
  );
  const { pricing, source } = await loadPricing(now);
  const turns: PlanShareTurn[] = [];
  let files = 0;
  let truncated = false;
  for (const [account, { provider, roots: dirs }] of wanted) {
    const scan = await scanLogs(dirs, provider, sinceMs);
    files += scan.files;
    truncated ||= scan.truncated;
    for (const request of scan.requests) {
      const row = { ...request, slot: request.ts };
      turns.push({
        account,
        at: request.ts * 1000,
        sessionId: request.session ?? "unknown",
        label: folderName(request.project).slice(0, SESSION_LABEL_MAX) || undefined,
        tokens: rowTokens(row),
        costUsd: rowCost(row, pricing),
      });
    }
  }
  return {
    environmentId: deps.environmentId,
    sampledAt: now,
    window: params.window,
    estimate: true,
    coverage: { pricing: source, filesScanned: files, truncated },
    accounts: computePlanShare({
      window: params.window,
      now,
      observations: await recordedObservations(deps, params),
      turns,
      accounts: params.accounts,
      sessionIds: params.sessionIds,
      taskIds: params.taskIds,
      limit: params.limit,
    }),
  };
}
