import { advanceIfCurrent, completeStep } from "./outreach-authority";
import { holdStep } from "../store/outreach-recovery";
import { SocialPlatformError } from "../../../src/integrations/social/adapter";
import type {
  Sequence,
  SequenceEnrollment,
  SequenceStep,
} from "../../../src/features/social/model/outreach";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import type { SecretValueStore } from "../../secrets/secret-store";
import { newAiAction } from "../autonomy/ai-actions-log";
import { createSmtpPool, type SmtpTransportFactory } from "../email/smtp-sender";
import { sanitizeSocialError } from "../core/social-helpers";
import type { SocialServiceApi } from "../core/social-service-api";
import type { SocialPrincipal } from "../social";
import type { SocialAudienceStore } from "../store/social-audience-store";
import { HOUR_MS } from "./outreach-input";
import { countStat } from "./outreach-pacing";
import {
  dispatchStep,
  prepareStep,
  StepStop,
  type Personalize,
  type StepContext,
  type StepPlan,
} from "./outreach-steps";

export type OutreachTickContext = {
  service: SocialServiceApi;
  store: SocialAudienceStore;
  now: number;
  clock?: () => number;
  /** Optional model access for personalized steps; absent means template-only sends. */
  personalize?: Personalize;
  /** Vault for email credentials; absent means email steps wait (they are never sent without it). */
  emailSecrets?: SecretValueStore;
  /** SMTP connections shared by this tick; runOutreachTick creates and closes them. */
  smtp?: SmtpTransportFactory;
};

/** What the Host passes in. Each enrollment runs with its own fixed-`now` OutreachTickContext. */
export type OutreachTickInput = Omit<OutreachTickContext, "now" | "smtp"> & {
  /** A function is read again for every enrollment, so a long tick never schedules from a stale instant. */
  now: number | (() => number);
  /** Opens the SMTP connections the tick pools. Tests replace it; production uses nodemailer. */
  smtpFactory?: SmtpTransportFactory;
  /** Time after which no further enrollment is started; the rest stay due for the next tick. */
  budgetMs?: number;
  /** Monotonic clock the budget is measured on. */
  monotonic?: () => number;
  /** True once the Host is stopping or restarted; checked before every enrollment. */
  shouldStop?: () => boolean;
};

const TICK_BATCH = 50;
const TICK_BUDGET_MS = 30_000;
const UNEXPECTED_RETRY_BASE_MS = 60_000;
const MAX_UNEXPECTED_FAILURES = 5;

/** The principal a sequence acts as. It is an external AI principal, so every send is autonomy-gated. */
export function sequencePrincipal(
  sequence: Pick<Sequence, "id">,
  projectId: string,
): SocialPrincipal {
  return { kind: "external", actorId: `sequence:${sequence.id}`, provider: "sequence", projectId };
}

/** Global stops: nothing is sent while AI is stopped, sending is stopped, or external sending is off. */
async function sendingOpen(service: SocialServiceApi): Promise<boolean> {
  const [aiStopped, stopped, sending] = await Promise.all([
    service.setting("ai.stopped"),
    service.setting("stopped"),
    service.setting("sending"),
  ]);
  return aiStopped !== "true" && stopped !== "true" && sending === "true";
}

/**
 * Runs due outreach steps, one step per enrollment per tick. The enrollment advances before the
 * send (so a crash cannot repeat a step), and returns to its previous state when the send is
 * refused before anything left the Host, or rate limited.
 *
 * Enrollments run strictly one after another: pacing and autonomy quotas are checked, then charged,
 * so overlapping runs could overshoot them, and one account's steps keep their due order. The
 * caller must not start a second tick while one runs. A tick stops starting enrollments once its
 * time budget is spent or the stop switches close; unstarted ones stay due and resume next tick.
 */
export async function runOutreachTick(input: OutreachTickInput): Promise<void> {
  const {
    now,
    budgetMs = TICK_BUDGET_MS,
    monotonic = monotonicNow,
    shouldStop,
    smtpFactory,
    ...base
  } = input;
  const clock = typeof now === "function" ? now : () => now;
  const startedAt = monotonic();
  // Connections open on first use and are closed when the tick ends, on every exit path.
  const smtp = createSmtpPool(smtpFactory);
  try {
    if (!(await sendingOpen(base.service))) return;
    const due = await base.store.dueEnrollments(clock(), TICK_BATCH);
    for (const [index, enrollment] of due.entries()) {
      if (shouldStop?.() || elapsedSince(startedAt, monotonic()) >= budgetMs) return;
      // An earlier model call may have run long: the owner's stop switches apply to the rest.
      if (index > 0 && !(await sendingOpen(base.service))) return;
      // The due list is a snapshot; runEnrollment re-reads the enrollment against this fresh instant.
      const ctx = { ...base, smtp, now: clock(), clock };
      try {
        await runEnrollment(ctx, enrollment.id);
      } catch (error) {
        const reason = sanitizeSocialError(error);
        console.error("Social outreach step failed:", reason);
        // A failing enrollment backs off instead of taking a batch slot on every tick.
        await settleUnexpectedFailure({ ...ctx, now: clock() }, enrollment, reason).catch(
          (settlementError) =>
            console.error(
              "Social outreach failure settlement failed:",
              sanitizeSocialError(settlementError),
            ),
        );
      }
    }
  } finally {
    smtp.close();
  }
}

async function settleUnexpectedFailure(
  ctx: OutreachTickContext,
  enrollment: SequenceEnrollment,
  reason: string,
): Promise<void> {
  const unexpectedFailures = (enrollment.unexpectedFailures ?? 0) + 1;
  const failed = unexpectedFailures >= MAX_UNEXPECTED_FAILURES;
  // A reply, deletion or pre-dispatch advance may have superseded this due snapshot.
  const updated = await ctx.store.updateEnrollmentIfCurrent(enrollment, {
    status: failed ? "failed" : "active",
    nextAt: failed ? undefined : ctx.now + UNEXPECTED_RETRY_BASE_MS * 2 ** (unexpectedFailures - 1),
    unexpectedFailures,
    updatedAt: ctx.now,
  });
  if (updated && failed) await recordFailure(ctx, enrollment.sequenceId, reason);
}

async function runEnrollment(ctx: OutreachTickContext, id: string): Promise<void> {
  const { store, now } = ctx;
  const enrollment = await store.getEnrollment(id);
  if (
    !enrollment ||
    enrollment.status !== "active" ||
    enrollment.nextAt === undefined ||
    enrollment.nextAt > now
  )
    return;
  const current = { ...enrollment, unexpectedFailures: undefined };
  const sequence = await store.getRecord("sequence", current.sequenceId);
  if (!sequence) {
    await store.updateEnrollmentIfCurrent(enrollment, {
      ...current,
      status: "stopped",
      nextAt: undefined,
      updatedAt: now,
    });
    return;
  }
  if (sequence.status !== "active") return;
  const list = await store.getList(sequence.listId);
  const projectId = list?.projectIds[0];
  if (!projectId) {
    await store.updateEnrollmentIfCurrent(enrollment, {
      ...current,
      nextAt: now + HOUR_MS,
      updatedAt: now,
    });
    return;
  }
  const step = sequence.steps[current.stepIndex];
  if (!step) {
    await store.updateEnrollmentIfCurrent(enrollment, {
      ...current,
      status: "done",
      nextAt: undefined,
      updatedAt: now,
    });
    return;
  }
  const stepContext: StepContext = {
    service: ctx.service,
    store,
    now,
    clock: ctx.clock,
    ...(ctx.personalize ? { personalize: ctx.personalize } : {}),
    ...(ctx.emailSecrets ? { emailSecrets: ctx.emailSecrets } : {}),
    ...(ctx.smtp ? { smtp: ctx.smtp } : {}),
  };
  const principal = sequencePrincipal(sequence, projectId);
  let plan: StepPlan;
  try {
    plan = await prepareStep(stepContext, {
      sequence,
      step,
      enrollment: current,
      projectId,
      principal,
    });
  } catch (error) {
    if (!(error instanceof StepStop)) throw error;
    await settleStop(ctx, sequence, step, enrollment, error);
    return;
  }
  // Reserve once before external work. The next step is due only after delivery.
  const advanced: SequenceEnrollment = {
    ...current,
    stepIndex: current.stepIndex + 1,
    nextAt: undefined,
    lastJobId: undefined,
    emailPreparing: step.channel === "email" ? true : undefined,
    variantId: plan.variantId,
    updatedAt: now,
  };
  if (!(await advanceIfCurrent(store, sequence, enrollment, advanced))) return;
  try {
    const jobId = await dispatchStep(stepContext, sequence, step, advanced, plan);
    // Queueing binds lastJobId transactionally, so only immediate delivery can settle this snapshot.
    await completeStep(store, sequence, advanced, now, jobId);
  } catch (error) {
    if (error instanceof StepStop && error.outcome === "defer") {
      await advanceIfCurrent(store, sequence, advanced, {
        ...current,
        emailPreparing: undefined,
        nextAt: error.retryAt ?? now + HOUR_MS,
        updatedAt: now,
      });
      return;
    }
    if (error instanceof SocialPlatformError && error.code === "rate_limit") {
      // The provider refused before accepting anything: the same step waits for the limit to reset.
      await advanceIfCurrent(store, sequence, advanced, {
        ...current,
        nextAt: error.retryAt ?? now + HOUR_MS,
        updatedAt: now,
      });
      return;
    }
    if (
      step.channel === "email" &&
      !advanced.emailPreparing &&
      (!(error instanceof SocialPlatformError) || error.code === "unknown")
    ) {
      const held = holdStep(
        advanced,
        now,
        "Email delivery could not be verified. Check before continuing past this step.",
      );
      if (await advanceIfCurrent(store, sequence, advanced, held))
        await recordFailure(ctx, sequence.id, sanitizeSocialError(error), step);
      return;
    }
    await markFailed(ctx, sequence, step, advanced, sanitizeSocialError(error));
  }
}

async function settleStop(
  ctx: OutreachTickContext,
  sequence: Sequence,
  step: SequenceStep,
  current: SequenceEnrollment,
  stop: StepStop,
): Promise<void> {
  const { store, now } = ctx;
  if (stop.outcome === "defer") {
    await advanceIfCurrent(store, sequence, current, {
      ...current,
      nextAt: stop.retryAt ?? now + HOUR_MS,
      updatedAt: now,
    });
    return;
  }
  if (stop.outcome === "suppressed") {
    await advanceIfCurrent(store, sequence, current, {
      ...current,
      status: "suppressed",
      nextAt: undefined,
      updatedAt: now,
    });
    return;
  }
  await markFailed(ctx, sequence, step, current, stop.message);
}

async function markFailed(
  ctx: OutreachTickContext,
  sequence: Sequence,
  step: SequenceStep,
  enrollment: SequenceEnrollment,
  reason: string,
): Promise<void> {
  const { store, now } = ctx;
  if (
    !(await advanceIfCurrent(store, sequence, enrollment, {
      ...enrollment,
      status: "failed",
      dispatchMessage: undefined,
      emailPreparing: undefined,
      nextAt: undefined,
      updatedAt: now,
    }))
  )
    return;
  await recordFailure(ctx, sequence.id, reason, step);
}

async function recordFailure(
  { store, service, now }: OutreachTickContext,
  sequenceId: string,
  reason: string,
  step?: SequenceStep,
): Promise<void> {
  await countStat(store, sequenceId, "failed");
  await service.recordAiAction(
    newAiAction({
      actor: `sequence:${sequenceId}`,
      action: step ? `outreach.${step.channel}` : "outreach.tick",
      ...(step?.accountId ? { accountId: step.accountId } : {}),
      status: "failed",
      reason: sanitizeSocialError(reason),
      at: now,
    }),
  );
}
