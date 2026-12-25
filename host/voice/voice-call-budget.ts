import { AsyncLocalStorage } from "node:async_hooks";
import { VOICE_TOOL_HOST_BUDGET_MS } from "../../src/features/voice/model/voiceRuntimeDeadline";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { VoiceToolError } from "./voice-tool-error";

/** A capture proof stays reusable by the stages of one call for this long. */
export const VOICE_CALL_PROOF_MAX_AGE_MS = 5_000;

type CallContext = {
  startedAt: number;
  totalMs: number;
  done: boolean;
  proofs: Map<string, { at: number; proof: unknown }>;
};
const budgets = new AsyncLocalStorage<CallContext>();

/** Runs one voice tool call with a Host budget that every desktop capture inside it shares. */
export function runWithVoiceCallBudget<T>(
  run: () => Promise<T>,
  totalMs = VOICE_TOOL_HOST_BUDGET_MS,
): Promise<T> {
  const budget: CallContext = {
    startedAt: monotonicNow(),
    totalMs,
    done: false,
    proofs: new Map(),
  };
  // Work detached from the call keeps this context; `done` stops it from inheriting the budget.
  return budgets.run(budget, run).finally(() => {
    budget.done = true;
  });
}

/** Time spent in `run` does not count against the call's budget, such as waiting for the owner. */
export async function withoutVoiceCallBudget<T>(run: () => Promise<T>): Promise<T> {
  const budget = budgets.getStore();
  const started = monotonicNow();
  try {
    return await run();
  } finally {
    if (budget) budget.totalMs += elapsedSince(started);
  }
}

/** Keeps a verified capture proof for the rest of the enclosing running voice call. */
export function rememberVoiceCallProof(key: string, proof: unknown): void {
  const budget = budgets.getStore();
  if (budget && !budget.done) budget.proofs.set(key, { at: monotonicNow(), proof });
}

const disclosureStages = new AsyncLocalStorage<true>();

/**
 * The disclosure stage keeps at least this long for its capture, however much of the budget the
 * room operation used (an owner approval wait counts against it).
 */
export const VOICE_DISCLOSURE_FLOOR_MS = 5_000;

/**
 * Marks the project-result-disclosure stage: the only stage that may take a remembered proof.
 * The room operation already ran, so no failure in here may claim that nothing happened.
 */
export async function withVoiceDisclosureStage<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await disclosureStages.run(true, run);
  } catch (error) {
    if (error instanceof VoiceToolError && error.preEffect)
      throw new VoiceToolError(error.code, error.message, false);
    throw error;
  }
}

/**
 * Takes (once) the proof remembered under `key` by this still running call, only inside the
 * disclosure stage and when it is at most 5 s old; otherwise undefined.
 */
export function takeVoiceCallProof<T>(key: string): T | undefined {
  const budget = budgets.getStore();
  if (!budget || budget.done || !disclosureStages.getStore()) return undefined;
  const entry = budget.proofs.get(key);
  budget.proofs.delete(key);
  // shortcut: age counts from when the Host verified the capture, not from the native challenge
  // issue time (a few hundred ms earlier); the policy and fence checks still gate reuse.
  return entry && elapsedSince(entry.at) <= VOICE_CALL_PROOF_MAX_AGE_MS
    ? (entry.proof as T)
    : undefined;
}

/** Milliseconds left of the enclosing, still running voice call's budget; otherwise undefined. */
export function remainingVoiceCallBudgetMs(): number | undefined {
  const budget = budgets.getStore();
  return budget && !budget.done
    ? Math.max(
        disclosureStages.getStore() ? VOICE_DISCLOSURE_FLOOR_MS : 0,
        budget.totalMs - elapsedSince(budget.startedAt),
      )
    : undefined;
}
