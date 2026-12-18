import { formatDate, t } from "../../../shared/i18n/core";
import type { BoundFormat } from "../../../shared/i18n/boundFormat";
import { formatResetDuration } from "../../providers/model/rateLimits";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "../../providers/public/providerAccounts";
import { HARNESS_ORDER, type AgentModel, type LastModelChoice } from "./models";
import type { HarnessId, Session } from "./session";

type LimitTarget = Pick<Session, "harness" | "model" | "providerAccountId" | "providerSessionId">;

/** Keep the stopped turn recoverable only after the selected target really changes. */
export function usageLimitAfterTargetChange(
  previous: LimitTarget & Pick<Session, "usageLimit">,
  next: LimitTarget,
  accountId: (target: LimitTarget) => string | undefined = (target) => target.providerAccountId,
): Session["usageLimit"] {
  const limit = previous.usageLimit;
  if (!limit) return undefined;
  const origin = limit.recoveryFrom ?? {
    harness: previous.harness,
    model: previous.model,
    providerAccountId: accountId(previous) ?? DEFAULT_PROVIDER_ACCOUNT_ID,
  };
  if (
    origin.harness === next.harness &&
    origin.model === next.model &&
    origin.providerAccountId === (accountId(next) ?? DEFAULT_PROVIDER_ACCOUNT_ID)
  ) {
    if (!limit.recoveryFrom) return limit;
    const { recoveryFrom: _origin, ...rest } = limit;
    return rest;
  }
  return limit.recoveryFrom ? limit : { ...limit, recoveryFrom: origin };
}

/** Providers can still refuse right at the reset; give them a moment. */
export const USAGE_LIMIT_RESUME_GRACE_MS = 30_000;

/** setTimeout's ceiling; a reset further away than this is left to the minute clock. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * Delay until the limit reset is due (0 once it has passed), or undefined when it
 * is beyond one timer. The reset flips the notice on its own deadline, not the minute tick.
 */
export function usageLimitResetDelay(resetsAt: number, now: number): number | undefined {
  const delay = Math.max(0, resetsAt - now);
  return delay <= MAX_TIMER_MS ? delay : undefined;
}

/** "3:16 AM · in 4h 42m" today, "Sep 26, 3:16 AM · in 1d 4h" later. */
export function formatUsageLimitReset(resetsAt: number, now: number): string {
  return formatUsageLimitResetWith(resetsAt, now, t, { formatDate, formatResetDuration });
}

export function formatUsageLimitResetWith(
  resetsAt: number,
  now: number,
  t: (message: string, values?: Record<string, unknown>) => string,
  { formatDate, formatResetDuration }: Pick<BoundFormat, "formatDate" | "formatResetDuration">,
): string {
  const reset = new Date(resetsAt);
  const sameDay = reset.toDateString() === new Date(now).toDateString();
  const when = formatDate(reset, {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
  return t("{p0} · in {p1}", { p0: when, p1: formatResetDuration(resetsAt - now) });
}

/** Idle, armed, and past its reset: time to send the continue turn. */
export function usageLimitResumeDue(session: Session, now: number): boolean {
  const limit = session.usageLimit;
  if (!limit?.resumeAtReset || limit.recoveryFrom || limit.resetsAt == null || session.busy) {
    return false;
  }
  return now >= limit.resetsAt + USAGE_LIMIT_RESUME_GRACE_MS;
}

export type UsageLimitModelCatalog = {
  available(harness: HarnessId): boolean;
  modelsFor(harness: HarnessId): AgentModel[];
  resolve(harness: HarnessId, id?: string): AgentModel;
};

/**
 * Picks up to `limit` alternative models the user can continue with after hitting a usage limit:
 * recently used models first, then favorites, then available provider defaults. A regular usage
 * limit skips the current provider (its account is rate-limited), while a model-credit refusal
 * keeps other models on the same provider eligible.
 */
export function suggestUsageLimitModels({
  currentHarness,
  currentModelId,
  modelCredits,
  recent,
  favorites = [],
  source,
  harnesses = HARNESS_ORDER,
  limit = 3,
}: {
  currentHarness?: HarnessId;
  currentModelId?: string;
  modelCredits?: boolean;
  recent: readonly LastModelChoice[];
  favorites?: readonly string[];
  source: UsageLimitModelCatalog;
  harnesses?: readonly HarnessId[];
  limit?: number;
}): AgentModel[] {
  if (limit <= 0) return [];
  const suggestions: AgentModel[] = [];
  const seen = new Set<string>();
  const modelsByHarness = new Map<HarnessId, AgentModel[]>();
  const modelsOf = (harness: HarnessId): AgentModel[] => {
    let list = modelsByHarness.get(harness);
    if (!list) {
      list = source.available(harness) ? source.modelsFor(harness) : [];
      modelsByHarness.set(harness, list);
    }
    return list;
  };
  const tryAdd = (model: AgentModel | undefined): boolean => {
    if (!model || suggestions.length >= limit) return false;
    if (!source.available(model.harness)) return false;
    if (currentHarness && model.harness === currentHarness) {
      if (!modelCredits || model.id === currentModelId) return false;
    }
    const key = `${model.harness}\0${model.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    suggestions.push(model);
    return true;
  };

  for (const choice of recent) {
    if (suggestions.length >= limit) break;
    const match = modelsOf(choice.harness).find((model) => model.id === choice.model);
    tryAdd(match);
  }

  for (const favoriteId of favorites) {
    if (suggestions.length >= limit) break;
    for (const harness of harnesses) {
      const match = modelsOf(harness).find((model) => model.id === favoriteId);
      if (match) {
        tryAdd(match);
        break;
      }
    }
  }

  if (suggestions.length < limit && modelCredits && currentHarness === "claude") {
    const claudeModels = modelsOf("claude");
    const current = currentModelId ? source.resolve("claude", currentModelId) : undefined;
    const currentFamily = current?.name
      .match(/\b(?:opus|sonnet|haiku|fable)\b/i)?.[0]
      .toLowerCase();
    for (const family of ["opus", "sonnet", "haiku"]) {
      if (suggestions.length >= limit) break;
      if (family === currentFamily) continue;
      const match = claudeModels.find((model) =>
        model.name.toLowerCase().split(/\W+/).includes(family),
      );
      tryAdd(match);
    }
  }

  for (const harness of harnesses) {
    if (suggestions.length >= limit) break;
    if (!modelCredits && suggestions.some((model) => model.harness === harness)) continue;
    const list = modelsOf(harness);
    if (list.length === 0) continue;
    const preferred = source.resolve(harness);
    const candidate = list.find((model) => model.id === preferred.id) ?? list[0];
    tryAdd(candidate);
  }

  return suggestions;
}
