import { t } from "../../../shared/i18n";
import type { HostTask } from "./hostTasks";

/** A span of time as a card shows it: "under 1m", "12m", "3h 5m", "2d 4h". */
export function formatTaskSpan(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return t("under 1m");
  if (minutes < 60) return t("{p0}m", { p0: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24)
    return minutes % 60
      ? t("{p0}h {p1}m", { p0: hours, p1: minutes % 60 })
      : t("{p0}h", { p0: hours });
  const days = Math.floor(hours / 24);
  return hours % 24 ? t("{p0}d {p1}h", { p0: days, p1: hours % 24 }) : t("{p0}d", { p0: days });
}

/** When a card's task got to where it is: how long it has waited or run, or
 * how long ago it finished. */
export function taskTimeLabel(
  task: Pick<HostTask, "status" | "createdAt" | "updatedAt" | "startedAt" | "completedAt">,
  now: number,
): string {
  // A missing, zero or invalid timestamp would read as decades since 1970: say nothing.
  const valid = (at: number | undefined): at is number =>
    typeof at === "number" && Number.isFinite(at) && at > 0;
  if (task.status === "todo")
    return valid(task.createdAt)
      ? t("Added {p0} ago", { p0: formatTaskSpan(now - task.createdAt) })
      : "";
  if (task.status === "queued")
    return valid(task.updatedAt)
      ? t("Waiting {p0}", { p0: formatTaskSpan(now - task.updatedAt) })
      : "";
  if (task.status === "running") {
    const since = valid(task.startedAt) ? task.startedAt : task.updatedAt;
    return valid(since) ? t("Running for {p0}", { p0: formatTaskSpan(now - since) }) : "";
  }
  if (task.status === "verifying")
    return valid(task.updatedAt)
      ? t("Verifying {p0}", { p0: formatTaskSpan(now - task.updatedAt) })
      : "";
  const finished = valid(task.completedAt) ? task.completedAt : task.updatedAt;
  if (!valid(finished)) return "";
  const span = formatTaskSpan(now - finished);
  return task.status === "blocked"
    ? t("Stopped {p0} ago", { p0: span })
    : t("Finished {p0} ago", { p0: span });
}
