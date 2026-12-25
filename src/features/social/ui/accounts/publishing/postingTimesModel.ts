import { formatDate, formatNumber, t } from "../../../../../shared/i18n";
import type { BestTime, PostingSlots, SlotsSaveInput } from "../../../model/publishingKit";
import { weekdayLabels } from "../accountsModel";

/** The Host accepts at most this many times per account. */
export const MAX_POSTING_TIMES = 24;
export const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

/** `id` keeps a row in place while its time is edited; the Host never sees it. */
export type SlotRow = { id: string; days: number[]; time: string };
export type PostingDraft = { timeZone: string; rows: SlotRow[] };

export function draftFrom(slots: PostingSlots): PostingDraft {
  return {
    timeZone: slots.timeZone,
    rows: slots.slots.map((slot, index) => ({ id: `${index}:${slot.time}`, ...slot })),
  };
}

const sorted = (days: readonly number[]) => [...days].sort((a, b) => a - b);

/** The `slots.save` input, sorted by time, or what is still missing. */
export function postingTimesInput(
  accountId: string,
  draft: PostingDraft,
): { ok: true; input: SlotsSaveInput } | { ok: false; message: string } {
  if (!draft.rows.length) return { ok: false, message: t("Add at least one posting time.") };
  if (draft.rows.some((row) => !row.time))
    return { ok: false, message: t("Choose an hour for every posting time.") };
  if (draft.rows.some((row) => !row.days.length))
    return { ok: false, message: t("Choose at least one day for every posting time.") };
  return {
    ok: true,
    input: {
      accountId,
      timeZone: draft.timeZone,
      slots: draft.rows
        .map(({ days, time }) => ({ days: sorted(days), time }))
        .sort((a, b) => a.time.localeCompare(b.time)),
    },
  };
}

const timeOf = (best: BestTime) => `${String(best.hour).padStart(2, "0")}:00`;

export function hasBestTime(draft: PostingDraft, best: BestTime): boolean {
  return draft.rows.some((row) => row.time === timeOf(best) && row.days.includes(best.day));
}

/** Adds the day to the row that already has this hour, otherwise a new row. */
export function withBestTime(draft: PostingDraft, best: BestTime): PostingDraft {
  if (hasBestTime(draft, best)) return draft;
  const time = timeOf(best);
  const existing = draft.rows.find((row) => row.time === time);
  return {
    ...draft,
    rows: existing
      ? draft.rows.map((row) =>
          row === existing ? { ...row, days: sorted([...row.days, best.day]) } : row,
        )
      : [...draft.rows, { id: crypto.randomUUID(), days: [best.day], time }],
  };
}

/** A weekday and an hour in words. 2026-11-01 is a Sunday, so day 1 is Monday the 2nd. */
export function bestTimeLabel({ day, hour }: BestTime): string {
  return formatDate(new Date(Date.UTC(2026, 10, 1 + day, hour)), {
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

export function missingPostsText(missing: number): string {
  return missing === 1
    ? t("{p0} more measured post is needed.", { p0: formatNumber(missing) })
    : t("{p0} more measured posts are needed.", { p0: formatNumber(missing) });
}

/** Day names as the Host stores them: Monday is 1 and Sunday is 7. */
export function isoWeekdays(locale: string): { day: number; label: string }[] {
  const [sunday, ...rest] = weekdayLabels(locale);
  return [...rest, { day: 7, label: sunday.label }];
}

/** Every time zone this app knows, plus the saved one when the Host knows more. */
export function timeZoneChoices(current: string): string[] {
  const { supportedValuesOf } = Intl as unknown as {
    supportedValuesOf?: (key: "timeZone") => string[];
  };
  return [...new Set([current, "UTC", ...(supportedValuesOf?.("timeZone") ?? [])])].sort();
}
