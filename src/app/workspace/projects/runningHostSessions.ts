import { localHostSessionRows } from "../../../features/connections/public/localHost";

/** Includes work started on another computer, even when this window has no tab for it. */
export function hasRunningHostSession(matches: (cwd: string) => boolean): boolean {
  for (const { summary, cwd } of localHostSessionRows().values()) {
    if (summary.status === "running" && matches(cwd)) return true;
  }
  return false;
}
