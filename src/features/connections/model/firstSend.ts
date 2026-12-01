import { t } from "../../../shared/i18n/core";
import { errorText } from "../../../shared/lib/errors";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import type { Session } from "../../sessions/public/session";
import { blockingUsageBudgets } from "../../usage/public/sendBudgetGate";
import type { ResolvedDraft } from "./draftTargetState";
import type { Configuration } from "./remoteSessionTypes";
import { gateSendBudget, sendBudgetIdentity } from "./sendBudgetGate";

/**
 * How long a send waits for its account and helpers while the machine can be reached. This also
 * ends the wait when the defaults arrived and only the model catalog is missing.
 */
const SETTLE_WAIT_MS = 15_000;

/** How a send reads the pane's unsent target. Each call sees the newest state. */
export type DraftGate = {
  /** Keeps the model shown at the send: defaults that arrive later can only give an account. */
  hold: () => void;
  read: () => ResolvedDraft;
  online: () => boolean;
  /** Reads the machine's defaults again after a failure. */
  retry: () => void;
  giveUp: () => void;
  /** Resolves when anything above may have changed, the pane closes, or `ms` have passed. */
  changed: (ms?: number) => Promise<void>;
};

export type FirstSendCheck =
  /** Start the chat with exactly this configuration; it is what the budgets were checked for. */
  | { kind: "send"; configuration: Configuration; warning?: string }
  /** Nothing was sent. */
  | { kind: "refused"; reason: string }
  /** A newer submission, a Stop or a closed pane owns the state now. */
  | { kind: "stale" };

export type FirstSendInput = {
  draft: DraftGate;
  /** The chat as it would start with this configuration, which is what budgets match on. */
  session: (configuration: Configuration) => Session;
  /** False for a saved draft or a shell command, which run no model. */
  budgets: boolean;
  isCurrent: () => boolean;
};

/**
 * Settles what a new chat starts with: first its account and any helpers nobody chose, then the
 * budgets for that exact target.
 * The owner can still change it while this waits, and the newest choice is checked again. Answers
 * at once when nothing has to be read.
 */
export function checkFirstSend(input: FirstSendInput): FirstSendCheck | Promise<FirstSendCheck> {
  input.draft.hold();
  const now = input.draft.read();
  if (now.kind === "refused") return { kind: "refused", reason: now.reason };
  try {
    if (now.kind === "ready" && !matchingBudgets(input, now.configuration).length)
      return { kind: "send", configuration: now.configuration };
  } catch (error) {
    return { kind: "refused", reason: errorText(error) };
  }
  return waitForFirstSend(input).catch((error: unknown) => ({
    kind: "refused",
    reason: errorText(error),
  }));
}

async function waitForFirstSend(input: FirstSendInput): Promise<FirstSendCheck> {
  // One limit for the whole send: a new choice during it must not start the time again.
  const wait: SettleWait = { left: SETTLE_WAIT_MS, retried: false };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const settled = await settledDraft(input, wait);
    if ("kind" in settled) return settled;
    const { configuration } = settled;
    const matching = matchingBudgets(input, configuration);
    if (!matching.length) return { kind: "send", configuration };
    const target = input.session(configuration);
    const verdict = await gateSendBudget({
      target,
      matching,
      current: () => target,
      isCurrent: input.isCurrent,
    });
    if (verdict.kind === "stale") return verdict;
    const now = input.draft.read();
    if (
      now.kind !== "ready" ||
      sendBudgetIdentity(input.session(now.configuration)) !== sendBudgetIdentity(target)
    )
      continue;
    if (verdict.kind === "blocked") return { kind: "refused", reason: verdict.reason };
    return { ...verdict, configuration };
  }
  return {
    kind: "refused",
    reason: t("Session changed while checking its usage budget. Try again."),
  };
}

type SettleWait = { left: number; retried: boolean };

async function settledDraft(
  { draft, isCurrent }: FirstSendInput,
  wait: SettleWait,
): Promise<{ configuration: Configuration } | FirstSendCheck> {
  for (;;) {
    if (!isCurrent()) return { kind: "stale" };
    const now = draft.read();
    if (now.kind === "ready") return { configuration: now.configuration };
    if (now.kind === "refused") return { kind: "refused", reason: now.reason };
    // Only a machine that can be reached can answer, so being offline does not use up the time.
    if (!draft.online()) {
      await draft.changed();
      continue;
    }
    if (now.kind === "failed" && !wait.retried) {
      wait.retried = true;
      draft.retry();
      continue;
    }
    if (now.kind === "failed" || wait.left <= 0) {
      draft.giveUp();
      return {
        kind: "refused",
        reason: t(
          "The account or default settings for this conversation could not be read, so the message was not sent. Try again.",
        ),
      };
    }
    const startedAt = monotonicNow();
    await draft.changed(wait.left);
    wait.left -= elapsedSince(startedAt);
  }
}

function matchingBudgets(input: FirstSendInput, configuration: Configuration) {
  return input.budgets ? blockingUsageBudgets(input.session(configuration)) : [];
}
