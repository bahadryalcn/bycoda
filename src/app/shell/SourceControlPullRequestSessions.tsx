import type { ReactNode } from "react";
import type { InboxItem } from "../../features/inbox/model/githubTasks";
import type { CiRepairRequest } from "../../features/inbox/public/checkRepair";
import { useRemoteSessionBindings } from "../../features/connections/public/useRemoteSessionBinding";
import {
  isSamePullRequest,
  useProjectPullRequestSummaries,
} from "../../features/pull-requests/public/sessionBadge";
import { sessionDisplayTitle } from "../../features/sessions/model/session";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import {
  PullRequestSessionsContext,
  type PullRequestSession,
} from "../../features/source-control/ui/PullRequestSessionsContext";

export type RepairChecks = (
  item: InboxItem,
  request: CiRepairRequest,
  sessionId?: string,
) => Promise<void>;

const STATUS_ORDER: readonly PullRequestSession["status"][] = [
  "approval",
  "working",
  "waiting",
  "done",
];

/** Tells Source Control which of the project's sessions belong to a pull request. */
export function SourceControlPullRequestSessions({
  cwd,
  sessions,
  busyIds,
  approvalIds,
  waitingIds,
  onOpenSession,
  onRepairChecks,
  children,
}: {
  cwd: string;
  sessions: readonly SessionSummary[];
  busyIds: ReadonlySet<string>;
  approvalIds: ReadonlySet<string>;
  waitingIds?: ReadonlyMap<string, unknown>;
  onOpenSession: (sessionId: string) => void;
  /** Absent for a project on another computer. */
  onRepairChecks?: RepairChecks;
  children: ReactNode;
}) {
  const bindings = useRemoteSessionBindings();
  const summaries = useProjectPullRequestSummaries(cwd, !!cwd && cwd !== "~");
  const active = sessions.filter((session) => !session.archived);
  const statusOf = ({ id }: SessionSummary): PullRequestSession["status"] =>
    approvalIds.has(id)
      ? "approval"
      : busyIds.has(id)
        ? "working"
        : waitingIds?.has(id)
          ? "waiting"
          : "done";
  return (
    <PullRequestSessionsContext.Provider
      value={{
        linked: (pullRequest) =>
          active
            .filter(
              (session) =>
                (session.linkedWorkItem?.kind === "pr" &&
                  isSamePullRequest(session.linkedWorkItem, pullRequest)) ||
                // Links name Host sessions; a remote tab reads the session it is bound to.
                summaries
                  .get(bindings.sessionFor(session.id) ?? session.id)
                  ?.some((summary) => isSamePullRequest(summary, pullRequest)),
            )
            .map((session) => ({
              id: session.id,
              title: sessionDisplayTitle(session.title, session.harness),
              status: statusOf(session),
            }))
            .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)),
        onOpen: onOpenSession,
        repair: onRepairChecks
          ? {
              sessions: active.filter((session) => !session.orchestrationLeadId),
              onStart: (pullRequest, request, sessionId) =>
                onRepairChecks(
                  {
                    ...pullRequest,
                    kind: "pr",
                    provider: "github",
                    projectPath: cwd,
                    state: "open",
                    updatedAt: "",
                    labels: [],
                    assignees: [],
                    draft: false,
                  },
                  request,
                  sessionId,
                ),
            }
          : undefined,
      }}
    >
      {children}
    </PullRequestSessionsContext.Provider>
  );
}
