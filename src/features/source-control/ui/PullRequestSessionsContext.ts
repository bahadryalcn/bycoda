import { createContext } from "react";
import type { CheckRepair, CiRepairRequest } from "../../inbox/public/checkRepair";

export type PullRequestSession = {
  id: string;
  title: string;
  status: "approval" | "working" | "waiting" | "done";
};

type PullRequestRef = { repo: string; number: number };

export type PullRequestSessions = {
  /** Sessions linked to the pull request, the ones that need attention first. */
  linked: (pullRequest: PullRequestRef) => readonly PullRequestSession[];
  onOpen: (sessionId: string) => void;
  /** Starts an agent on failed checks; absent where this app cannot start one. */
  repair?: {
    sessions: CheckRepair["sessions"];
    onStart: (
      pullRequest: PullRequestRef & { title: string; url: string },
      request: CiRepairRequest,
      sessionId?: string,
    ) => Promise<void>;
  };
};

/** The project's sessions as the pull request section needs them; the shell provides it. */
export const PullRequestSessionsContext = createContext<PullRequestSessions | null>(null);
