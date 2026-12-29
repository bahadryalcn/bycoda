import type { CampaignVariant, SocialAccount } from "../../model/social";
import {
  defaultProgram,
  type ProgramDetail,
  type ProgramSchedule,
} from "../../model/socialProgram";
import { wallClockNow } from "../../../../shared/lib/time/wallClock";
import { localDateTimeInput } from "../../model/socialProgramForm";
import {
  DEFAULT_REPEAT,
  draftFromCampaign,
  type ContentDraft,
  type RepeatDraft,
} from "./contentDraft";
import { nextRepeatDates, repeatSchedule } from "./contentRepeat";

/** What the Host is done with; it never replaces such a post. */
const SETTLED = new Set(["succeeded", "failed", "cancelled"]);

const sameFields = (one: object, other: object) => {
  const fields = (value: object) => JSON.stringify(Object.entries(value).sort());
  return fields(one) === fields(other);
};

/** The repeat choice behind a schedule, or undefined when this form cannot express it. */
function repeatOf(schedule: ProgramSchedule, startsAt: number): RepeatDraft | undefined {
  const { minIntervalMinutes: minMinutes, maxIntervalMinutes: maxMinutes } = schedule;
  const choices: RepeatDraft[] = [
    { ...DEFAULT_REPEAT, every: "custom", minMinutes, maxMinutes },
    ...(["day", "week", "month"] as const).map((every) => ({ ...DEFAULT_REPEAT, every })),
  ];
  const base = defaultProgram("", startsAt).schedule;
  const wanted = { ...schedule, startsAt: 0 };
  return choices.find((choice) =>
    sameFields({ ...repeatSchedule(base, choice, startsAt), startsAt: 0 }, wanted),
  );
}

/**
 * How many posts can no longer change. Saving an edit fills the posts without a dispatched job
 * anew, whatever became of them, so the first of those is where the repeating post goes on.
 */
function sentPosts({ program, occurrences }: ProgramDetail): number {
  const open = occurrences
    .filter(({ targets }) => targets.every(({ jobId, status }) => !jobId || status === "queued"))
    .map(({ sequence }) => sequence);
  return Math.min(program.nextSequence, ...open);
}

/**
 * A saved repeating post as a draft that revises it. Undefined for one this editor would change
 * on saving, such as a post that AI writes anew each time or that follows another schedule.
 */
export function draftFromProgram(
  { program, occurrences, firstSample }: ProgramDetail,
  accounts: SocialAccount[],
  now = wallClockNow(),
): ContentDraft | undefined {
  const base = defaultProgram(program.projectId);
  // The Host plans posts ahead and `nextAt` follows the last of them, so a post it has not sent
  // yet comes first. One moved to another day does not fit the schedule and is passed over.
  const planned = occurrences
    .filter(
      (item) =>
        item.programRevision === program.revision &&
        item.scheduledAt > now &&
        item.targets.every((target) => !SETTLED.has(target.status)),
    )
    .map((item) => item.scheduledAt)
    .sort((one, other) => one - other);
  const fits = (at: number) => !!repeatOf(program.schedule, at);
  const known = [
    ...planned,
    ...(program.nextAt === undefined ? [] : [program.nextAt]),
    program.schedule.startsAt,
  ].find(fits);
  const repeat = known === undefined ? undefined : repeatOf(program.schedule, known);
  if (
    program.cancelled ||
    known === undefined ||
    !repeat ||
    program.totalPosts === null ||
    program.strategy !== "repeat" ||
    program.image.mode === "generate" ||
    program.approval.mode !== base.approval.mode ||
    !sameFields(program.limits, base.limits) ||
    Object.keys(program.mediaOverrides ?? {}).length
  )
    return undefined;
  // A post that was off for a while goes on at its next date, or at once with random gaps.
  const next =
    known > now
      ? known
      : nextRepeatDates({ ...repeat, totalPosts: 12 }, known, now + 60_000, 12).find(fits);
  const sample =
    firstSample ?? occurrences.find((item) => item.programRevision === program.revision);
  const variants = program.accountIds.map(
    (accountId): CampaignVariant =>
      sample?.targets.find((target) => target.accountId === accountId)?.variant ?? {
        accountId,
        text: program.brief.description,
        ...(program.brief.link ? { link: program.brief.link } : {}),
        media: program.image.media,
        scheduledAt: known,
        factIds: program.brief.factIds,
        ...(program.youtube &&
        accounts.find((account) => account.id === accountId)?.platform === "youtube"
          ? { youtube: program.youtube }
          : {}),
      },
  );
  const {
    campaignId: _campaign,
    revision: _revision,
    saved: _saved,
    ...draft
  } = draftFromCampaign(
    {
      id: program.id,
      revision: program.revision,
      name: program.name,
      projectIds: [program.projectId],
      variants,
      paused: false,
      createdAt: program.createdAt,
    },
    accounts,
  );
  return {
    ...draft,
    program: {
      id: program.id,
      revision: program.revision,
      sent: sentPosts({ program, occurrences }),
    },
    factIds: [...program.brief.factIds],
    when: next === undefined ? "now" : "later",
    scheduledAt: next === undefined ? "" : localDateTimeInput(next),
    repeat: { ...repeat, totalPosts: program.totalPosts },
  };
}
