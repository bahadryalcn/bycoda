import type { DateRange } from "../../../../shared/ui/date-time/values";
import { dateKey } from "../../../../shared/ui/date-time/values";
import { utcDay } from "../../../../shared/lib/time/timestamps";

const DAY_MS = 86_400_000;

/**
 * Snapchat's inclusive local-day range as the adapter's exclusive end date. The Host refuses an
 * end after the current UTC day, so a range ending on the local today (every preset) is clamped to
 * it, and the start follows when that leaves nothing to read.
 */
export function snapchatInsightBounds(
  range: DateRange | null,
  now: Date = new Date(),
): { startDate?: string; endDate?: string } {
  if (!range) return {};
  const end = new Date(range.end);
  end.setDate(end.getDate() + 1);
  const utcToday = utcDay(now);
  let endDate = dateKey(end);
  if (endDate > utcToday) endDate = utcToday;
  let startDate = dateKey(range.start);
  if (startDate >= endDate) {
    startDate = utcDay(Date.parse(`${endDate}T00:00:00Z`) - DAY_MS);
  }
  return { startDate, endDate };
}
