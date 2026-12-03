import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import { useFormat } from "../../../shared/i18n";

/**
 * A session's last activity in the short form a crowded row has room for: the time of day for
 * today, the day for an earlier date, and the year only when it is not the current one. It reads
 * the shared minute clock, so the label turns over at midnight without a timer of its own and
 * the row that shows it never reads the clock while rendering.
 */
export function SessionShortActivityDate({ at }: { at: number }) {
  const format = useFormat();
  const now = new Date(useMinuteNow());
  const date = new Date(at);
  const thisYear = date.getFullYear() === now.getFullYear();
  const today = thisYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  return format.formatDate(
    at,
    today
      ? { hour: "numeric", minute: "2-digit" }
      : { month: "short", day: "numeric", year: thisYear ? undefined : "numeric" },
  );
}
