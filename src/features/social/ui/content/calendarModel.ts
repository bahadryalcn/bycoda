import type { CalendarOccurrence } from "../../model/publishingKit";
import type {
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialMedia,
  SocialPlatform,
} from "../../model/social";
import { isLate } from "./postDelivery";

export type CalendarView = "week" | "month" | "list";
/** Who else decides a waiting post's time. `sent`: another account of the post is queued or done. */
export type FixedTime = "program" | "plan" | "sent";

type EntryBase = {
  id: string;
  at: number;
  /** Every account the chip stands for. */
  accountIds: string[];
  platforms: SocialPlatform[];
  thumbnailUrl?: string;
  text: string;
  title?: string;
  /** A move of this chip is being saved. */
  pending?: boolean;
  /** Why the time cannot be changed here, although the post is still waiting. */
  fixed?: FixedTime;
};
/** One chip: a post with jobs, a saved post without jobs, or a planned post of a program. */
export type CalendarEntry =
  | (EntryBase & {
      kind: "post";
      campaignId: string;
      status: SocialJob["status"];
      /** Still queued although its time has passed. */
      late?: boolean;
      sent?: number;
    })
  | (EntryBase & { kind: "draft"; campaignId: string; status: "draft" | "paused" })
  | (EntryBase & {
      kind: "occurrence";
      programId: string;
      occurrenceId?: string;
      revision?: number;
      status: CalendarOccurrence["status"];
    });

const STATUS_PRIORITY: Record<SocialJob["status"], number> = {
  failed: 5,
  review: 4,
  running: 3,
  queued: 2,
  succeeded: 1,
  cancelled: 0,
};

function firstImageUrl(media: SocialMedia[] | undefined): string | undefined {
  return media?.find((item) => item.kind === "image" && item.url)?.url;
}

/** Local midnight of the day that contains `ms`. */
export function startOfDay(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Local `YYYY-MM-DD`, the key that groups entries by day. */
export function dayKey(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(ms: number, days: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/** Seven local day starts, beginning with `weekStart` (0 = Sunday, 1 = Monday) on or before `anchor`. */
export function weekDays(anchor: number, weekStart: 0 | 1 = 1): number[] {
  const day = startOfDay(anchor);
  const offset = (new Date(day).getDay() - weekStart + 7) % 7;
  const first = addDays(day, -offset);
  return Array.from({ length: 7 }, (_, index) => addDays(first, index));
}

/** Six weeks of day starts that cover the month of `anchor`. */
export function monthCells(anchor: number, weekStart: 0 | 1 = 1): number[] {
  const date = new Date(anchor);
  const firstOfMonth = new Date(date.getFullYear(), date.getMonth(), 1).getTime();
  const start = weekDays(firstOfMonth, weekStart)[0]!;
  return Array.from({ length: 42 }, (_, index) => addDays(start, index));
}

/**
 * Half-open [from, to) window of epoch ms the calendar draws: the first visible local midnight up to the
 * local midnight after the last visible day. Built from local dates, not 24 h steps, so DST days stay whole.
 */
export function visibleRange(
  view: "week" | "month",
  anchor: number,
  weekStart: 0 | 1 = 1,
): { from: number; to: number } {
  const days = view === "week" ? weekDays(anchor, weekStart) : monthCells(anchor, weekStart);
  return { from: days[0]!, to: addDays(days[days.length - 1]!, 1) };
}

export function shiftWeek(anchor: number, weeks: number): number {
  return addDays(anchor, weeks * 7);
}

export function shiftMonth(anchor: number, months: number): number {
  const date = new Date(anchor);
  const day = date.getDate();
  // Clamp to the last day so 31 January plus one month is 28/29 February, not 3 March.
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(day, last));
  return target.getTime();
}

const minuteOf = (ms: number) => Math.floor(ms / 60_000);

/** The local time of `at` on the local day that starts at `day`. */
export function sameTimeOnDay(at: number, day: number): number {
  const time = new Date(at);
  return new Date(day).setHours(time.getHours(), time.getMinutes(), 0, 0);
}

/** Whether the chip can be given another time: not sent, failed, running or being written. */
export function isMovable(entry: CalendarEntry): boolean {
  if (entry.pending || entry.fixed) return false;
  if (entry.kind === "post") return entry.status === "queued";
  if (entry.kind === "draft") return true;
  return (
    !!entry.occurrenceId &&
    entry.revision !== undefined &&
    entry.status !== "failed" &&
    entry.status !== "generating"
  );
}

/** Entries that publish to `accountId`; every entry when it is empty. */
export function entriesForAccount(entries: CalendarEntry[], accountId: string): CalendarEntry[] {
  return accountId ? entries.filter((entry) => entry.accountIds.includes(accountId)) : entries;
}

function platformsOf(
  accountIds: string[],
  accounts: ReadonlyMap<string, SocialAccount>,
): SocialPlatform[] {
  return [
    ...new Set(
      accountIds
        .map((id) => accounts.get(id)?.platform)
        .filter((platform): platform is SocialPlatform => platform !== undefined),
    ),
  ];
}

/** Whether the job sends the post as it is saved now. Editing a failed post leaves its jobs behind. */
export const isCurrentJob = (
  campaign: Pick<SocialCampaign, "id" | "revision">,
  job: Pick<SocialJob, "dedupeKey" | "accountId">,
): boolean => job.dedupeKey === `campaign:${campaign.id}:${campaign.revision}:${job.accountId}`;

export function isPastAttempt(campaign: SocialCampaign, job: SocialJob) {
  return (
    (job.status === "failed" || job.status === "cancelled") &&
    job.dedupeKey?.startsWith("campaign:") &&
    !isCurrentJob(campaign, job)
  );
}

/** A program or publishing plan that sets the time of queued jobs: the Host refuses to move those. */
export function fixedTime(jobs: SocialJob[]): FixedTime | undefined {
  const queued = jobs.filter((job) => job.status === "queued");
  if (queued.some((job) => job.programId)) return "program";
  return queued.some((job) => job.publishingPlanId) ? "plan" : undefined;
}

/**
 * Saved posts and program posts that have no job yet. The Host reads them apart from the jobs, so
 * one that was scheduled between the two reads is in both; the job wins. A job of an earlier
 * revision does not count: that post was edited after it failed or was cancelled.
 */
export function plannedEntries(
  drafts: SocialCampaign[],
  occurrences: CalendarOccurrence[],
  jobs: SocialJob[],
  accounts: SocialAccount[],
): CalendarEntry[] {
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const slot = (programId: string, at: number) => `${programId}::${minuteOf(at)}`;
  const taken = new Set(
    jobs.flatMap((job) => [
      ...(job.occurrenceId ? [job.occurrenceId] : []),
      ...(job.programId ? [slot(job.programId, job.scheduledAt)] : []),
    ]),
  );
  const entries = new Map<string, CalendarEntry>();
  for (const campaign of drafts) {
    const scheduled = new Set(
      jobs.flatMap((job) => (isCurrentJob(campaign, job) ? [job.accountId] : [])),
    );
    const times = new Map<number, SocialCampaign["variants"]>();
    for (const variant of campaign.variants) {
      if (scheduled.has(variant.accountId)) continue;
      const minute = minuteOf(variant.scheduledAt);
      times.set(minute, [...(times.get(minute) ?? []), variant]);
    }
    for (const [minute, variants] of times) {
      const first = variants[0]!;
      if (!(first.scheduledAt > 0)) continue;
      const accountIds = variants.map((variant) => variant.accountId);
      const thumbnailUrl = variants
        .map((variant) => firstImageUrl(variant.media))
        .find((url) => url !== undefined);
      const id = `draft:${campaign.id}:${minute}`;
      entries.set(id, {
        kind: "draft",
        id,
        campaignId: campaign.id,
        at: first.scheduledAt,
        status: campaign.paused ? "paused" : "draft",
        accountIds,
        platforms: platformsOf(accountIds, accountsById),
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        title: campaign.name,
        text: variants.find((variant) => variant.text.trim())?.text ?? campaign.name,
      });
    }
  }
  for (const occurrence of occurrences) {
    const { programId, occurrenceId, at } = occurrence;
    if (taken.has(slot(programId, at)) || (occurrenceId && taken.has(occurrenceId))) continue;
    const id = `occurrence:${occurrenceId ?? slot(programId, at)}`;
    entries.set(id, {
      kind: "occurrence",
      id,
      programId,
      ...(occurrenceId ? { occurrenceId, revision: occurrence.revision } : {}),
      at,
      status: occurrence.status,
      accountIds: occurrence.accountIds,
      platforms: occurrence.platforms,
      title: occurrence.programName,
      text: occurrence.text?.trim() || occurrence.programName,
    });
  }
  return [...entries.values()];
}

/**
 * Publish jobs that belong to a campaign, grouped by campaign + local day + minute into one card
 * carrying all target platforms, worst status and first image thumbnail. A comment or repost that
 * follows a sent post is part of that post, not a chip of its own.
 */
export function calendarEntries(
  jobs: SocialJob[],
  accounts: SocialAccount[],
  campaigns?: SocialCampaign[],
  now?: number,
): CalendarEntry[] {
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const campaignsById = new Map((campaigns ?? []).map((campaign) => [campaign.id, campaign]));
  const sorted = jobs
    .filter((job) => {
      if (job.kind !== "publish" || job.followUp || !job.campaignId) return false;
      const campaign = campaignsById.get(job.campaignId);
      return !campaign || !isPastAttempt(campaign, job);
    })
    .sort((a, b) => a.scheduledAt - b.scheduledAt);
  const groups = new Map<string, SocialJob[]>();
  for (const job of sorted) {
    const key = `${job.campaignId}::${dayKey(job.scheduledAt)}::${minuteOf(job.scheduledAt)}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(job);
    else groups.set(key, [job]);
  }
  const entries: CalendarEntry[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    const campaignId = first.campaignId!;
    const accountIds = group.map((job) => job.accountId);
    let status = first.status;
    for (const job of group) {
      if ((STATUS_PRIORITY[job.status] ?? 0) > (STATUS_PRIORITY[status] ?? 0)) status = job.status;
    }
    const textJob = group.find((job) => job.payload.text.trim().length > 0) ?? first;
    const campaign = campaignsById.get(campaignId);
    const thumbnailUrl =
      campaign?.variants
        .filter((v) => accountIds.includes(v.accountId))
        .map((variant) => firstImageUrl(variant.media))
        .find((url): url is string => url !== undefined) ??
      group
        .map((job) => firstImageUrl(job.payload.media))
        .find((url): url is string => url !== undefined);
    const late =
      now !== undefined && group.some((job) => isLate(campaign ?? { paused: false }, job, now));
    const fixed = fixedTime(group);
    entries.push({
      kind: "post",
      id: first.id,
      sent: group.filter((job) => job.status === "succeeded").length,
      campaignId,
      at: first.scheduledAt,
      status,
      accountIds,
      platforms: platformsOf(accountIds, accountsById),
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      title: campaign?.name,
      text: textJob.payload.text,
      ...(late ? { late } : {}),
      ...(fixed ? { fixed } : {}),
    });
  }
  return entries.sort((a, b) => a.at - b.at);
}

/** Entries grouped by local day, each day in time order. */
export function entriesByDay(entries: CalendarEntry[]): Map<string, CalendarEntry[]> {
  const days = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const key = dayKey(entry.at);
    days.set(key, [...(days.get(key) ?? []), entry]);
  }
  return days;
}

/** True when `day` falls on the same local date as `now`. */
export function isToday(day: number, now: number): boolean {
  return dayKey(day) === dayKey(now);
}

/** The first `max` entries of a month cell and how many more the cell holds. */
export function splitMonthEntries<T>(entries: T[], max: number): { shown: T[]; more: number } {
  return { shown: entries.slice(0, max), more: Math.max(0, entries.length - max) };
}
