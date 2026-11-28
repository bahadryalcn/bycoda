/** Schedule arithmetic shared by the desktop and the host; no platform imports. */

export type AutomationScheduleKind = "hourly" | "daily" | "weekdays" | "weekly";

export type AutomationSchedule = {
  scheduleKind: AutomationScheduleKind;
  minute: number;
  time: string;
  dayOfWeek: number;
};

/** A Host automation also runs once, at `runAt` (epoch ms), which the parser requires exactly
 * for `once`; local automations and stewards recur. Shaped like the Host contract. */
export type HostAutomationSchedule = Omit<AutomationSchedule, "scheduleKind"> & {
  scheduleKind: AutomationScheduleKind | "once";
  runAt?: number;
};

/** Only the newest missed occurrence is eligible; bound recovery after a long offline interval. */
export function latestOverdueOccurrence(
  nextRunAfter: (after: number) => number,
  firstRunAt: number,
  now: number,
): { scheduledFor: number; nextRunAt: number } | undefined {
  if (firstRunAt > now) return undefined;
  // Supported schedules recur at least weekly, including across DST changes.
  const anchor = Math.max(firstRunAt, now - 9 * 24 * 60 * 60 * 1000);
  let scheduledFor = anchor === firstRunAt ? firstRunAt : nextRunAfter(anchor);
  let latest: { scheduledFor: number; nextRunAt: number } | undefined;
  while (scheduledFor <= now) {
    const nextRunAt = nextRunAfter(scheduledFor);
    if (!Number.isFinite(nextRunAt) || nextRunAt <= scheduledFor) break;
    latest = { scheduledFor, nextRunAt };
    scheduledFor = nextRunAt;
  }
  return latest;
}

export function isScheduleKind(value: string): value is AutomationScheduleKind {
  return value === "hourly" || value === "daily" || value === "weekdays" || value === "weekly";
}

export function nextAutomationRunAt(
  schedule: AutomationSchedule | HostAutomationSchedule,
  after = Date.now(),
): number {
  // Its only occurrence, even once passed: the scheduler turns it off when it runs.
  if (schedule.scheduleKind === "once") return schedule.runAt ?? NaN;
  const start = new Date(after);
  if (!Number.isFinite(start.getTime())) return NaN;
  const [hour, minute] = parseTime(schedule.time);
  if (schedule.scheduleKind === "hourly") {
    // Walk actual minutes so both occurrences of a folded hour remain eligible.
    const minute = clamp(schedule.minute, 0, 59);
    let candidate = Math.floor(after / 60_000) * 60_000 + 60_000;
    while (new Date(candidate).getMinutes() !== minute) {
      if (!Number.isFinite(new Date(candidate).getTime())) return NaN;
      candidate += 60_000;
    }
    return candidate;
  }

  // Reconstruct each calendar date with the configured time. A missing time may
  // normalize forward on its own date, but must not shift later dates as well.
  for (let days = 0; ; days++) {
    const candidate = new Date(
      start.getFullYear(),
      start.getMonth(),
      start.getDate() + days,
      hour,
      minute,
    );
    if (!Number.isFinite(candidate.getTime())) return NaN;
    const day = candidate.getDay();
    if (schedule.scheduleKind === "weekdays" && (day === 0 || day === 6)) continue;
    if (schedule.scheduleKind === "weekly" && day !== clamp(schedule.dayOfWeek, 0, 6)) continue;
    if (candidate.getTime() > after) return candidate.getTime();
  }
}

export function parseTime(value: string): [number, number] {
  const [hour, minute] = value.split(":").map(Number);
  return [clamp(hour, 0, 23), clamp(minute, 0, 59)];
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}
