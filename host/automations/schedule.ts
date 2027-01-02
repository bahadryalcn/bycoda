import type { HostAutomationSchedule } from "../../src/features/automations/model/automationSchedule";

type Schedule = HostAutomationSchedule & { enabled: boolean };

/** An edit unrelated to timing must not consume an overdue occurrence. */
export function keepsSchedule(previous: Schedule, next: Schedule): boolean {
  if (!previous.enabled || !next.enabled || previous.scheduleKind !== next.scheduleKind)
    return false;
  if (next.scheduleKind === "once") return false;
  if (next.scheduleKind === "hourly") return previous.minute === next.minute;
  return (
    previous.time === next.time &&
    (next.scheduleKind !== "weekly" || previous.dayOfWeek === next.dayOfWeek)
  );
}
