import { formatDate } from "../../../shared/i18n";

// Sprint dates are calendar days stored canonically as UTC midnight (ms divisible by
// 86,400,000), so a day never shifts across time zones or midnight DST transitions.
// Older builds stored local midnight; a non-UTC-midnight value falls back to local date.
const DAY_MS = 86_400_000;
const isUtcDay = (value: number) => value % DAY_MS === 0;
const isLocalMidnight = (value: number) => {
  const date = new Date(value);
  return (
    date.getHours() === 0 &&
    date.getMinutes() === 0 &&
    date.getSeconds() === 0 &&
    date.getMilliseconds() === 0
  );
};
export const dateValue = (value?: number) => {
  if (value === undefined) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  if (isUtcDay(value)) {
    const utc = new Date(value);
    return `${utc.getUTCFullYear()}-${pad(utc.getUTCMonth() + 1)}-${pad(utc.getUTCDate())}`;
  }
  const date = new Date(value);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
/** The sprint date as text, or the given empty label when the date is unset. */
export const displayDate = (value: number | undefined, empty: string) =>
  value === undefined
    ? empty
    : formatDate(value, {
        dateStyle: "medium",
        ...(isUtcDay(value) ? { timeZone: "UTC" } : {}),
      });
export const dateNumber = (value: string) => {
  if (!value) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  return Date.UTC(year!, month! - 1, day!);
};
/** The YYYY-MM-DD calendar day immediately following the given YYYY-MM-DD date. */
export const nextCalendarDay = (value: string) => {
  if (!value) return undefined;
  const [year, month, day] = value.split("-").map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, day! + 1));
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
};
/** End of a sprint's final calendar day in local time (next local midnight) for burndown math. */
export const sprintDateEndOfDay = (value: number) => {
  if (!isUtcDay(value) && !isLocalMidnight(value)) return value;
  const [year, month, day] = dateValue(value).split("-").map(Number);
  return new Date(year!, month! - 1, day! + 1).getTime();
};
