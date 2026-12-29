import { t } from "../../../../shared/i18n";
import type { CampaignRescheduleResult } from "../../model/publishingKit";
import type { SocialCampaign, SocialJob } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type { ProgramDetail } from "../../model/socialProgram";
import { saveCampaign } from "./contentPublish";
import { isCurrentJob, type CalendarEntry, type FixedTime } from "./calendarModel";

export const occurrenceConflict = (cause: unknown) =>
  cause instanceof Error &&
  (cause.message.includes("Occurrence changed.") ||
    cause.message.includes("Occurrence belongs to another repeating post revision.") ||
    cause.message.includes("Occurrence belongs to another campaign revision.") ||
    cause.message.includes("Content was changed by another session."));

type MoveClient = Pick<SocialClient, "request">;

/** What gets another time, and the time of each part before the move. */
export type MoveSubject =
  | {
      /** `queued` moves approved jobs; `draft` saves the time as a new revision. */
      kind: "queued" | "draft";
      campaign: SocialCampaign;
      targets: { accountId: string; at: number }[];
    }
  | {
      kind: "occurrence";
      programId: string;
      occurrenceId: string;
      revision: number;
      accountIds: string[];
      at: number;
    };

export type MoveResult = {
  /** The time the Host accepted. A program may snap it to the next allowed slot. */
  at: number;
  /** The program asks the owner to approve the new time. */
  needsApproval: boolean;
  /** Earliest time the post had before the move. */
  previousAt: number;
  revert: () => Promise<number>;
};

export function moveKey(subject: MoveSubject): string {
  return subject.kind === "occurrence" ? subject.occurrenceId : subject.campaign.id;
}

/** Why a waiting post keeps its time. */
export function fixedTimeReason(fixed: FixedTime): string {
  switch (fixed) {
    case "program":
      return t("A repeating post is already queued, so its time can't be changed.");
    case "plan":
      return t("A publishing plan sets the time of this post, so it can't be changed here.");
    case "sent":
      return t("This post was already scheduled or sent, so it can't be edited here.");
  }
}

const queuedTargets = (jobs: SocialJob[], campaignId: string) =>
  jobs
    .filter(
      (job) =>
        job.campaignId === campaignId &&
        job.kind === "publish" &&
        !job.followUp &&
        job.status === "queued",
    )
    .map((job) => ({ accountId: job.accountId, at: job.scheduledAt }));

/** The whole post, for an action outside the calendar. Undefined when nothing can still move. */
export function campaignMove(
  campaign: SocialCampaign,
  jobs: SocialJob[],
  locked: boolean,
  accountId?: string,
): MoveSubject | undefined {
  const queued = queuedTargets(jobs, campaign.id).filter(
    (target) => !accountId || target.accountId === accountId,
  );
  if (queued.length) return { kind: "queued", campaign, targets: queued };
  if (
    (accountId && !campaign.variants.some((v) => v.accountId === accountId)) ||
    locked ||
    jobs.some((job) => isCurrentJob(campaign, job))
  )
    return undefined;
  return {
    kind: "draft",
    campaign,
    targets: campaign.variants
      .filter((v) => !accountId || v.accountId === accountId)
      .map(({ accountId, scheduledAt }) => ({
        accountId,
        at: scheduledAt,
      })),
  };
}

/** What one calendar chip stands for: only the targets at its own time move with it. */
export function entryMove(
  entry: CalendarEntry,
  campaign: SocialCampaign | undefined,
  jobs: SocialJob[],
): MoveSubject | undefined {
  if (entry.kind === "occurrence")
    return entry.occurrenceId && entry.revision !== undefined
      ? {
          kind: "occurrence",
          programId: entry.programId,
          occurrenceId: entry.occurrenceId,
          revision: entry.revision,
          accountIds: entry.accountIds,
          at: entry.at,
        }
      : undefined;
  if (!campaign) return undefined;
  const sameTime = (target: { at: number }) =>
    Math.floor(target.at / 60_000) === Math.floor(entry.at / 60_000);
  const targets = (
    entry.kind === "post"
      ? queuedTargets(jobs, campaign.id)
      : campaign.variants
          .map((variant) => ({ accountId: variant.accountId, at: variant.scheduledAt }))
          .filter(
            ({ accountId }) =>
              !jobs.some((job) => job.accountId === accountId && isCurrentJob(campaign, job)),
          )
  ).filter((target) => sameTime(target) && entry.accountIds.includes(target.accountId));
  return targets.length
    ? { kind: entry.kind === "post" ? "queued" : "draft", campaign, targets }
    : undefined;
}

async function moveQueued(
  client: MoveClient,
  campaign: Pick<SocialCampaign, "id" | "revision">,
  accountIds: string[],
  at: number,
): Promise<Pick<SocialCampaign, "id" | "revision">> {
  const result = await client.request<CampaignRescheduleResult>("campaigns.reschedule", {
    campaignId: campaign.id,
    expectedRevision: campaign.revision,
    scheduledAt: at,
    accountIds,
  });
  return result.campaign;
}

async function moveOccurrence(
  client: MoveClient,
  subject: Extract<MoveSubject, { kind: "occurrence" }>,
  at: number,
) {
  const detail = await client.request<
    ProgramDetail & { movedOccurrence?: { id: string; revision: number; scheduledAt: number } }
  >("programs.reschedule", {
    id: subject.programId,
    occurrenceId: subject.occurrenceId,
    expectedRevision: subject.revision,
    scheduledAt: at,
  });
  const moved =
    detail.movedOccurrence ?? detail.occurrences.find((item) => item.id === subject.occurrenceId);
  if (
    !moved ||
    moved.id !== subject.occurrenceId ||
    !Number.isSafeInteger(moved.revision) ||
    !Number.isFinite(moved.scheduledAt)
  )
    throw new Error("Occurrence changed. Review the current post.");
  const { mode, steps } = detail.program.approval;
  return {
    at: moved.scheduledAt,
    revision: moved.revision,
    needsApproval: mode === "semi" && (steps.includes("schedule") || steps.includes("publish")),
  };
}

/** Moves one post, saved post or program post to `at` with the Host operation that owns it. */
export async function movePost(
  client: MoveClient,
  subject: MoveSubject,
  at: number,
): Promise<MoveResult> {
  if (subject.kind === "occurrence") {
    const moved = await moveOccurrence(client, subject, at);
    return {
      ...moved,
      previousAt: subject.at,
      revert: async () => {
        return (await moveOccurrence(client, { ...subject, revision: moved.revision }, subject.at))
          .at;
      },
    };
  }
  const { campaign, targets } = subject;
  const accountIds = targets.map((target) => target.accountId);
  const previousAt = Math.min(...targets.map((target) => target.at));
  if (subject.kind === "queued") {
    const moved = await moveQueued(client, campaign, accountIds, at);
    return {
      at,
      needsApproval: false,
      previousAt,
      revert: async () => {
        // Targets that had their own times go back to them, one Host call per time.
        let current = moved;
        for (const time of new Set(targets.map((target) => target.at)))
          current = await moveQueued(
            client,
            current,
            targets.filter((target) => target.at === time).map((target) => target.accountId),
            time,
          );
        return previousAt;
      },
    };
  }
  const save = (from: SocialCampaign, variants: SocialCampaign["variants"]) =>
    saveCampaign(client, {
      campaignId: from.id,
      revision: from.revision,
      name: campaign.name,
      projectIds: campaign.projectIds,
      variants,
    });
  const saved = await save(
    campaign,
    campaign.variants.map((variant) =>
      accountIds.includes(variant.accountId) ? { ...variant, scheduledAt: at } : variant,
    ),
  );
  return {
    at,
    needsApproval: false,
    previousAt,
    revert: async () => {
      await save(saved, campaign.variants);
      return previousAt;
    },
  };
}
