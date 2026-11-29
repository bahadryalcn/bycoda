import type { Session } from "../../sessions";
import { isSessionGoal } from "../../../shared/model/providerGoal";
import { transcriptDigests } from "../../sync/public/conversationDigest";
import { headOfDigests, sameHead, type ConversationHead } from "../../sync/public/conversationHead";
import type { HostSession } from "./protocol";

/** Host Session extensions are open JSON; accept only a goal for the displayed native thread. */
function providerGoalOf(
  session: Pick<Session, "harness" | "providerSessionId">,
  value: unknown,
): Session["providerGoal"] {
  if (
    !isSessionGoal(value) ||
    value.provider !== session.harness ||
    value.providerSessionId !== session.providerSessionId
  )
    return undefined;
  return {
    provider: value.provider,
    providerSessionId: value.providerSessionId,
    objective: value.objective,
    status: value.status,
  };
}

function appliedAuthorityGeneration(host: HostSession): number | undefined {
  const generation = host.authorityGeneration;
  if (generation !== undefined && (!Number.isSafeInteger(generation) || generation < 1))
    throw new Error("Host authority generation is invalid.");
  return generation;
}

/** Where the Host's transcript stands, when its own head vouches for the digests. */
function hostHead(host: HostSession): ConversationHead | undefined {
  const digests = transcriptDigests(host.session.blocks);
  if (!digests) return undefined;
  const head = headOfDigests(digests);
  return host.head && !sameHead(host.head, head) ? undefined : head;
}

/** The host turn's background wait, kept only while that turn runs. */
function backgroundWaitOf(
  host: HostSession,
): Pick<Session, "backgroundTasks" | "backgroundAgents" | "backgroundSince"> {
  const running = host.status === "running";
  return {
    backgroundTasks: running ? host.session.backgroundTasks : undefined,
    backgroundAgents: running ? host.session.backgroundAgents : undefined,
    backgroundSince: running ? host.session.backgroundSince : undefined,
  };
}

/** The display session of a Host conversation: the project folder as its place, and the Host's
 * working copy as its worktree when different. */
export function hostSessionCopy(
  host: HostSession,
  projectCwd: string,
  same: (a: string, b: string) => boolean,
): Session {
  const remote = host.session;
  const workCwd = remote.worktreeCwd || remote.cwd;
  const {
    busy: _busy,
    pendingQuestion: _question,
    submittedQuestions: _submitted,
    ...rest
  } = remote;
  return {
    ...rest,
    providerGoal: providerGoalOf(remote, remote.providerGoal),
    cwd: projectCwd,
    worktreeCwd: workCwd && !same(workCwd, projectCwd) ? workCwd : undefined,
    title: remote.title || "Session",
    historyPartial: undefined,
    historyLoading: undefined,
    historyLoadError: undefined,
    continuingElsewhere: host.status === "running" || undefined,
    adoptedRunId: host.status === "running" ? host.runId : undefined,
    ...backgroundWaitOf(host),
    adoptedAuthorityGeneration: appliedAuthorityGeneration(host),
    adoptedBase: hostHead(host),
  };
}
