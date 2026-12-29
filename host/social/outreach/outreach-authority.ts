import type { Sequence, SequenceEnrollment } from "../../../src/features/social/model/outreach";
import type { SocialJob } from "../../../src/features/social/model/social";
import type { SocialAudienceStore } from "../store/social-audience-store";
import { holdStep } from "../store/outreach-recovery";
import { HOUR_MS } from "./outreach-input";

type Authority = NonNullable<SocialJob["outreach"]>;

export function stepAuthority(sequence: Sequence, enrollment: SequenceEnrollment): Authority {
  return {
    sequenceId: sequence.id,
    version: sequence.version ?? 0,
    enrollmentId: enrollment.id,
    personId: enrollment.personId,
    stepIndex: enrollment.stepIndex,
  };
}

/** Check again after every wait, including adapter preparation and credential lookup. */
export async function checkStep(store: SocialAudienceStore, authority: Authority, jobId?: string) {
  const [sequence, current, person] = await Promise.all([
    store.getRecord("sequence", authority.sequenceId),
    store.getEnrollment(authority.enrollmentId),
    store.getPerson(authority.personId),
  ]);
  if (
    !person ||
    person.stage === "opted_out" ||
    person.commercialConsent?.iys === "rejected" ||
    !sequence ||
    sequence.status !== "active" ||
    (sequence.version ?? 0) !== authority.version ||
    !current ||
    current.sequenceId !== authority.sequenceId ||
    current.personId !== authority.personId ||
    current.status !== "active" ||
    current.stepIndex !== authority.stepIndex ||
    current.nextAt !== undefined ||
    current.lastJobId !== jobId
  )
    throw new Error("Outreach stopped or changed. This step can no longer be sent.");
  return { sequence, current };
}

export async function checkOutreachJob(store: SocialAudienceStore, job: SocialJob) {
  if (job.outreach) await checkStep(store, job.outreach, job.id);
  else if (job.provider === "sequence") throw new Error("Outreach authorization is missing.");
}

export async function advanceIfCurrent(
  store: SocialAudienceStore,
  sequence: Sequence,
  expected: SequenceEnrollment,
  update: SequenceEnrollment,
) {
  return store.transaction(async () => {
    const saved = await store.getRecord("sequence", sequence.id);
    if (saved?.status !== "active" || saved.version !== sequence.version) return false;
    return store.updateEnrollmentIfCurrent(expected, update);
  });
}

export async function completeStep(
  store: SocialAudienceStore,
  sequence: Sequence,
  pending: SequenceEnrollment,
  now: number,
  jobId?: string,
) {
  const next = sequence.steps[pending.stepIndex];
  await advanceIfCurrent(store, sequence, pending, {
    ...pending,
    lastJobId: jobId,
    dispatchMessage: undefined,
    status: next ? "active" : "done",
    nextAt: next ? now + next.delayHours * HOUR_MS : undefined,
    updatedAt: now,
  });
}

export async function finishOutreachJob(store: SocialAudienceStore, job: SocialJob, now: number) {
  const uncertain = job.status === "review" && job.dispatchedAt !== undefined;
  if (!job.outreach || (!uncertain && !["succeeded", "cancelled", "failed"].includes(job.status)))
    return;
  const { sequenceId, enrollmentId, version } = job.outreach;
  const sequence = await store.getRecord("sequence", sequenceId);
  const current = await store.getEnrollment(enrollmentId);
  if (
    sequence &&
    (sequence.version ?? 0) === version &&
    current?.status === "active" &&
    current.lastJobId === job.id &&
    current.nextAt === undefined
  ) {
    if (uncertain)
      await advanceIfCurrent(
        store,
        sequence,
        current,
        holdStep(
          { ...current, dispatchMessage: job.payload.text },
          now,
          "Delivery could not be verified. Check before continuing past this step.",
        ),
      );
    else if (job.status === "succeeded") await completeStep(store, sequence, current, now, job.id);
    else
      await advanceIfCurrent(store, sequence, current, {
        ...current,
        status: job.status === "cancelled" ? "stopped" : "failed",
        updatedAt: now,
      });
  }
}
