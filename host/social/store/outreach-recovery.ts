import { chooseVariant, fillTemplate } from "../outreach/outreach-steps";
import { splitEmailTemplate } from "../outreach/outreach-input";
import { buildOutreachEmail, emailAddressFor } from "../email/email-message";
import { randomUUID } from "node:crypto";
import type { Sequence, SequenceEnrollment } from "../../../src/features/social/model/outreach";
import type { SocialContact, SocialJob } from "../../../src/features/social/model/social";
import type { HostStore } from "../../store";
import type { SocialAudienceStore } from "./social-audience-store";

/** Only rewind a reservation when we know no provider call could have happened. */
export function holdStep(
  row: SequenceEnrollment,
  now: number,
  reviewReason: string,
  deliveryUncertain = true,
): SequenceEnrollment {
  return {
    ...row,
    joinedAt: row.joinedAt ?? row.updatedAt,
    status: "failed",
    reviewId: randomUUID(),
    reviewMessage: deliveryUncertain ? row.dispatchMessage : undefined,
    reviewState: deliveryUncertain ? "uncertain" : "pending",
    dispatchMessage: undefined,
    reviewReason,
    deliveryUncertain,
    stepIndex: deliveryUncertain ? row.stepIndex : Math.max(0, row.stepIndex - 1),
    nextAt: undefined,
    updatedAt: now,
  };
}

/** Bind the decision to one message. Reordering preserves its identity and changes its position. */
export async function bindHold(
  store: SocialAudienceStore,
  row: SequenceEnrollment,
  series: Sequence,
  refreshing = false,
): Promise<SequenceEnrollment> {
  const offset = row.deliveryUncertain ? 1 : 0;
  const index = row.reviewStepId
    ? series.steps.findIndex((step) => step.id === row.reviewStepId)
    : row.stepIndex - offset;
  const step = row.reviewState === "missing" ? undefined : series.steps[index];
  // Older holds stored the editable base template. Only the actual job can recover that quote.
  let message = row.deliveryUncertain && row.reviewState ? row.reviewMessage : undefined;
  if (row.deliveryUncertain && !message && row.lastJobId) message = await store.heldJobText(row);
  if (step && !row.deliveryUncertain) {
    const person = await store.getPerson(row.personId);
    const { template } = chooseVariant(row.id, step);
    const handle = person?.handles.find((item) => item.accountId === step.accountId);
    message = person
      ? fillTemplate(template, person, step.channel === "email" ? undefined : handle)
      : template;
    if (person && step.channel === "email" && step.accountId) {
      const mail = await store.getRecord("email-account", step.accountId);
      const to = emailAddressFor(person);
      if (mail && to) {
        try {
          const parts = splitEmailTemplate(template);
          const email = buildOutreachEmail(
            mail,
            to,
            fillTemplate(parts.subject, person),
            fillTemplate(parts.body, person),
          );
          message = `Subject: ${email.subject}\n\n${email.text}`;
        } catch {
          // A broken account or older template must not prevent removal on startup.
        }
      }
    }
  }
  return {
    ...row,
    stepIndex: step ? index + offset : row.stepIndex,
    reviewId: refreshing ? randomUUID() : row.reviewId,
    reviewVersion: series.version ?? 0,
    reviewStepId: step?.id ?? row.reviewStepId,
    reviewState: !step ? "missing" : row.deliveryUncertain ? "uncertain" : "pending",
    reviewMessage: message,
    reviewPersonalize: step && !row.deliveryUncertain ? step.personalize : undefined,
  };
}

/** Runs inside the startup transaction. Older writers advanced even the final step before sending. */
export async function reconcileLegacyJobs(
  host: HostStore,
  store: SocialAudienceStore,
  now: number,
) {
  const jobs = await host.db
    .prepare(`UPDATE social_jobs SET status='cancelled',
    value=json_set(value,'$.status','cancelled','$.outreachReconciled',1,'$.error','Legacy outreach needs owner review.')
    WHERE status IN ('queued','review','running','cancelled') AND json_extract(value,'$.provider')='sequence'
    AND json_extract(value,'$.outreach') IS NULL AND json_extract(value,'$.outreachReconciled') IS NULL
    RETURNING value`)
    .all();
  const affected = new Map<string, { row: SequenceEnrollment; uncertain: boolean }>();
  for (const item of jobs) {
    const job = JSON.parse(String(item.value)) as SocialJob;
    const sequenceId = job.actorId?.startsWith("sequence:") ? job.actorId.slice(9) : undefined;
    const linked = await host.db
      .prepare("SELECT value FROM social_enrollments WHERE json_extract(value,'$.lastJobId')=?")
      .all(job.id);
    // A missing job link needs positive evidence even when there is only one candidate.
    let candidates = linked;
    if (!linked.length) {
      if (!sequenceId || !job.contactId || !Number.isFinite(job.createdAt) || job.createdAt > now)
        continue;
      const contactRow = await host.db
        .prepare("SELECT value FROM social_records WHERE kind='contact' AND id=?")
        .get(job.contactId);
      const contact: SocialContact | undefined = contactRow && JSON.parse(String(contactRow.value));
      if (contact?.accountId !== job.accountId) continue;
      const person = await store.findPersonByHandle(job.accountId, contact.platformId);
      if (!person) continue;
      const series = await store.getRecord("sequence", sequenceId);
      if (
        !series ||
        series.createdAt > job.createdAt ||
        !series.steps.some((step) => step.accountId === job.accountId)
      )
        continue;
      candidates = await host.db
        .prepare(
          "SELECT value FROM social_enrollments WHERE sequence_id=? AND person_id=? AND status IN ('active','done') AND json_extract(value,'$.lastJobId') IS NULL AND COALESCE(json_extract(value,'$.joinedAt'),json_extract(value,'$.updatedAt'))<=? AND json_extract(value,'$.updatedAt')>=?",
        )
        .all(sequenceId, person.id, job.createdAt, job.createdAt);
    }
    for (const candidate of candidates) {
      const row = JSON.parse(String(candidate.value)) as SequenceEnrollment;
      if (row.status !== "active" && row.status !== "done") continue;
      const uncertain =
        affected.has(row.id) ||
        linked.length !== 1 ||
        job.dispatchedAt !== undefined ||
        row.sequenceId !== sequenceId;
      affected.set(row.id, { row, uncertain });
    }
  }
  for (const { row, uncertain } of affected.values()) {
    await store.putEnrollment(
      holdStep(
        row,
        now,
        uncertain
          ? "An older outreach job could not be verified. Check delivery before continuing past this step."
          : "An older queued message was cancelled before sending. Continue to send this step.",
        uncertain,
      ),
    );
  }
}

/** Pause cancels bound waiting jobs too. Startup leaves valid queues to the worker. */
export async function recoverReservations(
  host: HostStore,
  store: SocialAudienceStore,
  now: number,
  sequenceId?: string,
) {
  const rows = await host.db
    .prepare(`SELECT e.value,j.value AS job FROM social_enrollments e
    LEFT JOIN social_jobs j ON j.id=json_extract(e.value,'$.lastJobId')
    WHERE e.status='active' AND e.next_at IS NULL AND ${
      sequenceId !== undefined
        ? "e.sequence_id=?"
        : "(j.id IS NULL OR j.status IN ('failed','cancelled','succeeded') OR (j.status IN ('running','review') AND json_extract(j.value,'$.dispatchedAt') IS NOT NULL))"
    }`)
    .all(...(sequenceId !== undefined ? [sequenceId] : []));
  for (const item of rows) {
    const row = JSON.parse(String(item.value)) as SequenceEnrollment;
    const job = item.job ? (JSON.parse(String(item.job)) as SocialJob) : undefined;
    const sequence = await store.getRecord("sequence", row.sequenceId);
    const step = sequence?.steps[row.stepIndex - 1];
    const bound = job?.outreach;
    // A social job and its lastJobId are written together. An email can already be on the wire.
    const unstarted =
      step &&
      (step.channel === "email"
        ? row.emailPreparing === true && !row.lastJobId
        : !row.lastJobId ||
          (job &&
            bound?.enrollmentId === row.id &&
            bound.version === sequence?.version &&
            bound.stepIndex === row.stepIndex &&
            job.dispatchedAt === undefined &&
            ["queued", "review", "running"].includes(job.status)));
    if (!unstarted) {
      await store.putEnrollment(
        holdStep(
          row,
          now,
          "Delivery could not be verified. Check before continuing past this step.",
        ),
      );
      continue;
    }
    if (job)
      await host.db
        .prepare(
          "UPDATE social_jobs SET status='cancelled',value=json_set(value,'$.status','cancelled') WHERE id=?",
        )
        .run(job.id);
    await store.putEnrollment({
      ...row,
      joinedAt: row.joinedAt ?? row.updatedAt,
      stepIndex: row.stepIndex - 1,
      lastJobId: undefined,
      emailPreparing: undefined,
      nextAt: now,
      updatedAt: now,
    });
  }
}
