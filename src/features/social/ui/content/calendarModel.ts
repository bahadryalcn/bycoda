import type {
  SocialAccount,
  SocialCampaign,
  SocialJob,
  SocialMedia,
  SocialPlatform,
} from "../../model/social";

export type CalendarView = "week" | "month" | "list" | "published";

export type CalendarEntry = {
  id: string;
  campaignId: string;
  at: number;
  status: SocialJob["status"] | "draft";
  accountId: string;
  platform: SocialPlatform | undefined;
  platforms?: SocialPlatform[];
  thumbnailUrl?: string;
  targetCount?: number;
  text: string;
};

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

/**
 * Publish jobs that belong to a campaign, grouped by campaign + local day + minute into one card
 * carrying all target platforms, worst status and first image thumbnail.
 */
export function calendarEntries(
  jobs: SocialJob[],
  accounts: SocialAccount[],
  campaigns?: SocialCampaign[],
): CalendarEntry[] {
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const campaignsById = new Map((campaigns ?? []).map((campaign) => [campaign.id, campaign]));
  const sorted = jobs
    .filter((job) => job.kind === "publish" && job.campaignId)
    .sort((a, b) => a.scheduledAt - b.scheduledAt);
  const groups = new Map<string, SocialJob[]>();
  for (const job of sorted) {
    const key = `${job.campaignId}::${dayKey(job.scheduledAt)}::${Math.floor(job.scheduledAt / 60_000)}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(job);
    else groups.set(key, [job]);
  }
  const entries: CalendarEntry[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    const campaignId = first.campaignId!;
    const platforms = [
      ...new Set(
        group
          .map((job) => accountsById.get(job.accountId)?.platform)
          .filter((platform): platform is SocialPlatform => platform !== undefined),
      ),
    ];
    let status = first.status;
    for (const job of group) {
      if ((STATUS_PRIORITY[job.status] ?? 0) > (STATUS_PRIORITY[status] ?? 0)) status = job.status;
    }
    const textJob = group.find((job) => job.payload.text.trim().length > 0) ?? first;
    const campaign = campaignsById.get(campaignId);
    const thumbnailUrl =
      campaign?.variants
        .map((variant) => firstImageUrl(variant.media))
        .find((url): url is string => url !== undefined) ??
      group
        .map((job) => firstImageUrl(job.payload.media))
        .find((url): url is string => url !== undefined);
    entries.push({
      id: first.id,
      campaignId,
      at: first.scheduledAt,
      status,
      accountId: first.accountId,
      platform: platforms[0],
      platforms,
      ...(thumbnailUrl ? { thumbnailUrl } : {}),
      targetCount: group.length,
      text: textJob.payload.text,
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

const QUEUE_SLOT_HOURS = [9, 13, 18] as const;
const QUEUE_LEAD_MS = 15 * 60_000;
const QUEUE_CONFLICT_MS = 30 * 60_000;
const QUEUE_SEARCH_DAYS = 365;

/**
 * Next open local posting slot (09:00, 13:00, or 18:00) at least 15 minutes after `now`,
 * skipping any slot that already has a queued job within 30 minutes.
 */
export function nextQueueSlot(
  scheduledJobs: readonly SocialJob[],
  now: number = Date.now(),
): number {
  const earliest = now + QUEUE_LEAD_MS;
  const queuedTimes = scheduledJobs
    .filter(
      (job) =>
        job.status === "queued" &&
        (job.kind === undefined || job.kind === "publish") &&
        Number.isFinite(job.scheduledAt),
    )
    .map((job) => job.scheduledAt);
  const base = new Date(earliest);
  const year = base.getFullYear();
  const month = base.getMonth();
  const day = base.getDate();
  for (let offset = 0; offset < QUEUE_SEARCH_DAYS; offset += 1) {
    for (const hour of QUEUE_SLOT_HOURS) {
      const slot = new Date(year, month, day + offset, hour, 0, 0, 0).getTime();
      if (slot < earliest) continue;
      if (queuedTimes.some((at) => Math.abs(at - slot) <= QUEUE_CONFLICT_MS)) continue;
      return slot;
    }
  }
  return new Date(year, month, day + QUEUE_SEARCH_DAYS, QUEUE_SLOT_HOURS[0], 0, 0, 0).getTime();
}
