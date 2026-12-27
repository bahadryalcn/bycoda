import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { sameProjectPath } from "../../projects/public/recents";
import { agentStarting } from "../../sessions/public/agentStarting";
import type { SessionSummary } from "../../sessions/public/sessionStore";
import type { InboxBackgroundRead } from "./githubTasks";
import { hasPendingInboxSelfActivity } from "./inboxSelfActivity";

const START_CHECK_MS = 1_000;
/** One refresh waits this long in total, so steady work cannot stop it. */
const START_WAIT_MS = 90_000;

/**
 * The refresh behind the Inbox badge: the open project, repositories linked to a session and the
 * ones this app just changed are read every time. Each read starts a `gh` process, so it waits
 * while an agent the user is waiting for starts.
 */
export function inboxBackgroundRead(
  cwd: string,
  sessions: readonly SessionSummary[],
): InboxBackgroundRead {
  const linked = new Set(
    sessions.flatMap(({ linkedWorkItem }) =>
      linkedWorkItem ? [linkedWorkItem.repo.trim().toLowerCase()] : [],
    ),
  );
  const startedAt = monotonicNow();
  return {
    isActive: (project) =>
      sameProjectPath(project.path, cwd) ||
      linked.has(project.repo.trim().toLowerCase()) ||
      hasPendingInboxSelfActivity(project),
    ready: async () => {
      while (agentStarting() && elapsedSince(startedAt) < START_WAIT_MS)
        await new Promise((resolve) => setTimeout(resolve, START_CHECK_MS));
    },
  };
}
