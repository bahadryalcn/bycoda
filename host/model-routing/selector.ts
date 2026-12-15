import type {
  ModelRoutingDraft,
  ModelRoutingEntry,
  ModelRoutingEntryStatus,
  ModelRoutingPool,
  ModelRoutingResolution,
  ModelRoutingScope,
  ModelRoutingTarget,
} from "../../src/shared/model/host-contracts/model-routing";
import { EFFORT_LEVELS } from "../../src/shared/model/host-contracts/delegation";
import { subagentTier } from "../../src/shared/model/automaticSubagents";
import { isEffortSettingId } from "../../src/features/sessions/model/models";
import type { ModelRoutingCatalog } from "./validation";
import {
  modelRoutingPoolEntryIds,
  modelRoutingPoolMemberSettings,
  modelRoutingProjectKey,
} from "../../src/shared/model/modelRoutingPools";

export type ModelRoutingQuota =
  | { leftPercent: number; resetsAt?: number }
  | { unknown: true; reason?: string };
export interface ModelRoutingSignals {
  available(entry: ModelRoutingEntry): boolean;
  signedIn(entry: ModelRoutingEntry): boolean;
  quota(entry: ModelRoutingEntry): ModelRoutingQuota;
  /** The entry account's scope; undefined means a shared account. */
  accountKind(entry: ModelRoutingEntry): ModelRoutingScope | undefined;
  /** The owner turned this provider off in the desktop; absent means none is off. */
  providerOff?(harness: string): boolean;
}
import type { ModelRoutingResolveInput } from "../domains/model-routing/ports";
export type { ModelRoutingResolveInput } from "../domains/model-routing/ports";

function unknownLimitState(reason: string | undefined): "reading" | "noQuota" | "unavailable" {
  return reason === "noQuota" ? "noQuota" : reason === "noSample" ? "reading" : "unavailable";
}

/** One status computation keeps settings and run admission in agreement. */
export function modelRoutingEntryStatus(
  entry: ModelRoutingEntry,
  signals: ModelRoutingSignals,
  /** The run's project scope; settings status has no project and passes none. */
  scope?: ModelRoutingScope,
  /** The provider-level default reserve; the entry's own `minRemainingPercent` wins. */
  reservePercent?: number,
): ModelRoutingEntryStatus {
  const quota = signals.quota(entry);
  const kind = scope ? signals.accountKind(entry) : undefined;
  const skip = !signals.available(entry)
    ? "unavailable"
    : !signals.signedIn(entry)
      ? "signedOut"
      : kind && kind !== scope
        ? "otherScope"
        : "unknown" in quota
          ? entry.unknownLimit === "skip"
            ? "unknownLimit"
            : undefined
          : // An exhausted window is skipped even with no reserve set (Keep free 0).
            quota.leftPercent <= 0 ||
              quota.leftPercent < (entry.minRemainingPercent ?? reservePercent ?? 0)
            ? "belowLimit"
            : undefined;
  return {
    entryId: entry.id,
    ...(skip ? { skip } : {}),
    ...("unknown" in quota
      ? { limitState: unknownLimitState(quota.reason) }
      : {
          leftPercent: quota.leftPercent,
          ...(quota.resetsAt === undefined ? {} : { resetsAt: quota.resetsAt }),
        }),
  };
}

function targetWithDelegation(
  state: ModelRoutingDraft,
  target: ModelRoutingTarget,
  fixed: boolean,
): ModelRoutingTarget {
  const layers = {
    ...state.delegation.global,
    ...state.delegation.providers[target.harness],
    ...state.delegation.accounts[`${target.harness}\n${target.providerAccountId ?? "default"}`],
  };
  return {
    ...target,
    modelSettings: fixed
      ? { ...layers, ...target.modelSettings }
      : { ...target.modelSettings, ...layers },
  };
}

function poolModelSettings(
  entry: ModelRoutingEntry,
  effort: ModelRoutingPool["effort"],
  catalog?: ModelRoutingCatalog,
): ModelRoutingEntry["modelSettings"] {
  if (!effort) return entry.modelSettings;
  const model = catalog?.models[entry.harness]?.find((candidate) => candidate.id === entry.model);
  const setting = model?.settings?.find(
    (candidate) => candidate.kind === "select" && isEffortSettingId(candidate.id),
  );
  if (!setting) return entry.modelSettings;
  const wanted = EFFORT_LEVELS.indexOf(effort);
  const ceiling = EFFORT_LEVELS.indexOf("high");
  const best = setting.options
    .map(({ value }) => EFFORT_LEVELS.indexOf(value))
    .filter((rank) => rank > 0 && rank <= ceiling)
    .sort((a, b) => Math.abs(a - wanted) - Math.abs(b - wanted) || b - a)[0];
  return best === undefined
    ? entry.modelSettings
    : { ...entry.modelSettings, [setting.id]: EFFORT_LEVELS[best]! };
}

export function preferredVoicePool(state: ModelRoutingDraft, input: ModelRoutingResolveInput) {
  if (
    !input.voicePriority ||
    !["voice.reply", "assistant.worker"].includes(input.role) ||
    state.roles[input.role]?.kind === "fixed" ||
    (input.choice && input.choice.kind !== "default")
  )
    return;
  const binding =
    state.roles[input.voicePriority === "fast" ? "voice.reply" : "assistant.planning"];
  return binding?.kind === "pool" ? binding : undefined;
}

function voiceRank(entry: ModelRoutingEntry, priority: "fast" | "deep") {
  if (
    priority === "fast" &&
    entry.harness === "opencode" &&
    entry.model.startsWith("opencode:ollama/")
  )
    return -1;
  const tiers = priority === "fast" ? ["light", "medium"] : ["best", "strong"];
  const index = tiers.indexOf(subagentTier(`${entry.harness}:${entry.model}`));
  return index < 0 ? tiers.length : index;
}

/** A stable order stays stable when unavailable accounts are skipped. A different pool
 * can also override model settings, even when its members have the same tiers. */
export function voicePriorityCanChangeOrder(state: ModelRoutingDraft): boolean {
  const role = "assistant.worker";
  const binding = state.roles[role];
  if (binding?.kind === "fixed") return false;
  const poolId = binding?.kind === "pool" ? binding.poolId : undefined;
  const byId = new Map(state.entries.map((entry) => [entry.id, entry]));
  const entries = poolId
    ? modelRoutingPoolEntryIds(state.pools, poolId).flatMap((id) => byId.get(id) ?? [])
    : state.entries;
  for (const voicePriority of ["fast", "deep"] as const) {
    const preferred = preferredVoicePool(state, { role, voicePriority });
    if (
      preferred &&
      preferred.poolId !== poolId &&
      modelRoutingPoolEntryIds(state.pools, preferred.poolId).some((id) => byId.has(id))
    )
      return true;
    let previous = -Infinity;
    for (const entry of entries) {
      const rank = voiceRank(entry, voicePriority);
      if (rank < previous) return true;
      previous = rank;
    }
  }
  return false;
}

/** Pure run-start selection. An omitted choice follows the role; explicit-model callers pass fixed explicitly. */
export function selectModelRouting(
  state: ModelRoutingDraft,
  input: ModelRoutingResolveInput,
  signals: ModelRoutingSignals,
  catalog?: ModelRoutingCatalog,
): ModelRoutingResolution {
  const bound = state.roles[input.role];
  const choice =
    !input.choice || input.choice.kind === "default"
      ? // A job fixed to a provider turned off follows the model order instead.
        bound?.kind === "fixed" && signals.providerOff?.(bound.target.harness)
        ? { kind: "order" as const }
        : (bound ?? { kind: "order" as const })
      : input.choice;
  if (choice.kind === "fixed") {
    const roleChoice = state.roles[input.role];
    const target =
      input.choice?.kind === "fixed"
        ? input.fixed
        : roleChoice?.kind === "fixed"
          ? roleChoice.target
          : undefined;
    if (!target) throw new Error("A fixed model choice requires a target.");
    return {
      ok: true,
      target: targetWithDelegation(state, target, true),
      source: { kind: "fixed" },
      skipped: [],
    };
  }
  const priority =
    input.role === "assistant.worker" || input.role === "voice.reply"
      ? input.voicePriority
      : undefined;
  const preferred = preferredVoicePool(state, input);
  // Only use pools explicitly assigned to voice/assistant work. An item override stays pinned.
  const routes =
    preferred?.kind === "pool" && (choice.kind !== "pool" || choice.poolId !== preferred.poolId)
      ? [preferred, choice]
      : [choice];
  const byId = new Map(state.entries.map((entry) => [entry.id, entry]));
  const scope = input.cwd ? state.projectKinds?.[modelRoutingProjectKey(input.cwd)] : undefined;
  const otherScopes = input.additionalCwds?.map(
    (cwd) => state.projectKinds?.[modelRoutingProjectKey(cwd)],
  );
  const skipped: ModelRoutingResolution["skipped"] = [];
  let nextResetAt: number | undefined;
  const seen = new Set<string>();
  for (const route of routes) {
    const poolId = route.kind === "pool" ? route.poolId : undefined;
    const effort = poolId ? state.pools.find((pool) => pool.id === poolId)?.effort : undefined;
    let entries = poolId
      ? modelRoutingPoolEntryIds(state.pools, poolId).flatMap((id) => byId.get(id) ?? [])
      : state.entries;
    if (priority)
      entries = [...entries].sort((a, b) => voiceRank(a, priority) - voiceRank(b, priority));
    for (const entry of entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      const status = modelRoutingEntryStatus(
        entry,
        signals,
        scope,
        state.workCaps?.reservePercent?.[entry.harness],
      );
      if (!status.skip && otherScopes?.length) {
        const kind = signals.accountKind(entry);
        if (kind && otherScopes.some((other) => other && other !== kind))
          status.skip = "otherScope";
      }
      if (!status.skip) {
        const { harness, model, providerAccountId } = entry;
        // A pool's own per-model settings replace its older group-wide effort.
        const own = poolId
          ? modelRoutingPoolMemberSettings(state.pools, poolId, entry.id)
          : undefined;
        const modelSettings = own
          ? { ...entry.modelSettings, ...own }
          : poolModelSettings(entry, effort, catalog);
        const target = targetWithDelegation(
          state,
          { harness, model, providerAccountId, modelSettings },
          false,
        );
        if (!input.eligible || input.eligible(target))
          return {
            ok: true,
            target,
            source: !poolId
              ? { kind: "order", entryId: entry.id }
              : { kind: "pool", poolId, entryId: entry.id },
            skipped,
          };
        status.skip = "missingCapability";
      }
      skipped.push({ entryId: entry.id, reason: status.skip });
      if (status.resetsAt !== undefined)
        nextResetAt = Math.min(nextResetAt ?? Infinity, status.resetsAt);
    }
  }
  if (!seen.size) return { ok: false, reason: "notConfigured", skipped: [] };
  return {
    ok: false,
    reason: "noEligibleEntry",
    skipped,
    ...(nextResetAt === undefined ? {} : { nextResetAt }),
  };
}
