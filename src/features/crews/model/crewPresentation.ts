import { formatDate, t } from "../../../shared/i18n";
import { foldSearchText } from "../../../shared/lib/searchFold";
import type { HostTask } from "../../tasks/model/hostTasks";
import {
  CREW_LIST_MESSAGE_LIMIT,
  type CrewAgent,
  type CrewMessage,
  type CrewRole,
  type CrewRun,
} from "./crew";
import type { CrewRunView } from "./crewClient";
import { crewRunTitle } from "./crewRoster";

/**
 * Combined legacy status used by the rail ordering: a paused run reports "paused"
 * even while a decision, review or blocker waits for the owner. The work view uses
 * `crewExecutionState` plus `crewRunAttention` instead (CR-W04).
 */
export type CrewWorkStatus = "input" | "blocked" | "working" | "waiting" | "paused" | "active";

export function crewOpenOwnerRequests(run: Pick<CrewRunView, "messages">): CrewMessage[] {
  return run.messages.filter((message) => !message.resolvedAt && !message.routingWait);
}

export function crewOpenRoutingWaits(run: Pick<CrewRunView, "messages">): CrewMessage[] {
  return run.messages.filter((message) => !message.resolvedAt && Boolean(message.routingWait));
}

export function crewCoordinatorRoutingWait(
  run: Pick<CrewRunView, "status" | "routingWait" | "coordinatorSessionId">,
): CrewRun["routingWait"] | undefined {
  return run.status === "active" && !run.coordinatorSessionId ? run.routingWait : undefined;
}

export function crewIsWaitingForModel(
  run: Pick<CrewRunView, "status" | "routingWait" | "coordinatorSessionId" | "messages">,
): boolean {
  if (run.status !== "active") return false;
  return Boolean(crewCoordinatorRoutingWait(run) || crewOpenRoutingWaits(run).length);
}

function formatRoutingResetTime(nextResetAt: number | undefined, now: number): string | undefined {
  if (nextResetAt === undefined || !Number.isFinite(nextResetAt) || nextResetAt <= now)
    return undefined;
  const sameDay = new Date(nextResetAt).toDateString() === new Date(now).toDateString();
  return formatDate(
    nextResetAt,
    sameDay
      ? { hour: "numeric", minute: "2-digit" }
      : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  );
}

export function crewRoutingWaitLabel(nextResetAt?: number, now = Date.now()): string {
  const when = formatRoutingResetTime(nextResetAt, now);
  return when
    ? t("Waiting for an eligible model. Next check around {p0}.", { p0: when })
    : t("Waiting for an eligible model.");
}

export function crewAssignmentWaitText(
  run: Pick<CrewRunView, "definition">,
  message: Pick<CrewMessage, "routingWait">,
  now = Date.now(),
): string {
  const memberName = crewRunMember(run, message.routingWait?.memberId)?.name.trim();
  const when = formatRoutingResetTime(message.routingWait?.nextResetAt, now);
  if (memberName) {
    return when
      ? t("{p0}: waiting for an eligible model. Next check around {p1}.", {
          p0: memberName,
          p1: when,
        })
      : t("{p0}: waiting for an eligible model.", { p0: memberName });
  }
  return crewRoutingWaitLabel(message.routingWait?.nextResetAt, now);
}

function crewEarliestRoutingResetAt(
  run: Pick<CrewRunView, "status" | "routingWait" | "coordinatorSessionId" | "messages">,
  now = Date.now(),
): number | undefined {
  const candidates: number[] = [];
  const coordinatorReset = crewCoordinatorRoutingWait(run)?.nextResetAt;
  if (coordinatorReset !== undefined && coordinatorReset > now) candidates.push(coordinatorReset);
  for (const wait of crewOpenRoutingWaits(run)) {
    const reset = wait.routingWait?.nextResetAt;
    if (reset !== undefined && reset > now) candidates.push(reset);
  }
  return candidates.length ? Math.min(...candidates) : undefined;
}

export function crewHasRunningWork(run: CrewRunView): boolean {
  return (
    run.coordinatorStatus === "running" ||
    run.tasks.some((task) => task.status === "running" || task.status === "verifying")
  );
}

/** Older hosts may omit activity; absence is not evidence that the lead stopped. */
export function crewActivityKnown(run: CrewRunView): boolean {
  return !run.coordinatorSessionId || run.coordinatorStatus !== undefined;
}

export function crewCanStop(run: CrewRunView): boolean {
  return (
    run.status !== "finished" &&
    (run.status === "active" ||
      !crewActivityKnown(run) ||
      crewHasRunningWork(run) ||
      run.tasks.some((task) => task.status === "queued"))
  );
}

export function crewWorkStatusLabel(status: CrewWorkStatus) {
  return status === "input"
    ? t("Needs decision")
    : status === "blocked"
      ? t("Blocked")
      : status === "working"
        ? t("Working")
        : status === "waiting"
          ? t("Waiting for model")
          : status === "paused"
            ? t("Paused")
            : t("Active");
}

export function crewWorkStatus(run: CrewRunView): CrewWorkStatus {
  if (run.status === "paused") return "paused";
  if (crewOpenOwnerRequests(run).length > 0 || run.tasks.some((task) => task.status === "review"))
    return "input";
  if (run.tasks.some((task) => task.status === "blocked")) return "blocked";
  if (crewHasRunningWork(run)) return "working";
  if (crewIsWaitingForModel(run)) return "waiting";
  return "active";
}

/**
 * What needs the owner, independent of execution state: a paused run can still
 * carry an open decision, a delivery awaiting review or a blocker (CR-W04).
 */
export type CrewAttention = "decision" | "review" | "blocked";

export function crewRunAttention(run: CrewRunView): CrewAttention | null {
  if (crewOpenOwnerRequests(run).length > 0) return "decision";
  if (run.tasks.some((task) => task.status === "review")) return "review";
  if (run.tasks.some((task) => task.status === "blocked")) return "blocked";
  return null;
}

export function crewAttentionLabel(attention: CrewAttention) {
  return attention === "decision"
    ? t("Needs decision")
    : attention === "review"
      ? t("Needs review")
      : t("Blocked");
}

/** Finished work is closed; only unfinished work asks for the owner. */
export function crewOpenAttention(run: CrewRunView): CrewAttention | null {
  return run.status === "finished" ? null : crewRunAttention(run);
}

/**
 * Execution state of the run itself (CR-W04). `paused` stops new assignments; it
 * does not say that no conversation is running, so pair it with
 * `crewHasRunningWork`. `active` means scheduling is on and nothing is running.
 */
export type CrewExecutionState = "finished" | "paused" | "working" | "waiting" | "active";

export function crewExecutionState(run: CrewRunView): CrewExecutionState {
  if (run.status === "finished") return "finished";
  if (run.status === "paused") return "paused";
  if (crewHasRunningWork(run)) return "working";
  if (crewIsWaitingForModel(run)) return "waiting";
  return "active";
}

export function crewExecutionLabel(state: CrewExecutionState) {
  return state === "finished"
    ? t("Done")
    : state === "paused"
      ? t("Paused")
      : state === "working"
        ? t("Working")
        : state === "waiting"
          ? t("Waiting for model")
          : t("Active");
}

export function crewProgressLabel(run: CrewRunView) {
  return run.tasks.length
    ? t("{p0}/{p1} tasks", {
        p0: run.tasks.filter((task) => task.status === "done").length,
        p1: run.tasks.length,
      })
    : run.status === "active" && run.coordinatorStatus === "running"
      ? t("Planning")
      : crewIsWaitingForModel(run)
        ? crewRoutingWaitLabel(crewEarliestRoutingResetAt(run))
        : t("No assignments yet");
}

export function crewTaskStatusLabel(status: string) {
  return status === "verifying"
    ? t("Reviewing")
    : status === "review"
      ? t("Awaiting acceptance")
      : status === "blocked"
        ? t("Blocked")
        : status === "done"
          ? t("Done")
          : status === "queued"
            ? t("Queued")
            : status === "todo"
              ? t("To do")
              : t("Working");
}

/**
 * What the run view carries of the owner's request (CR-W01). The Host list strips
 * `launch`, so real data normally has only the title, which is the request's first
 * line shortened to 72 characters. A full prompt is shown only when the response
 * actually includes it; nothing is reconstructed.
 */
export type CrewRequestInfo =
  | { kind: "full"; text: string }
  | { kind: "first-line"; text: string }
  | { kind: "unavailable" };

export function crewRequestInfo(run: Pick<CrewRunView, "launch" | "title">): CrewRequestInfo {
  const full = run.launch?.prompt?.trim();
  if (full) return { kind: "full", text: full };
  const title = run.title?.trim();
  return title ? { kind: "first-line", text: title } : { kind: "unavailable" };
}

/** Whether a list preview clipped this message; `crews.get` can load the full stored text. */
export function crewMessageIsPreviewClipped(
  message: Pick<CrewMessage, "previewTruncated">,
): boolean {
  return message.previewTruncated === true;
}

/** Whether the stored message itself was shortened at its storage cap and cannot be expanded further. */
export function crewMessageWasStoredTruncated(message: Pick<CrewMessage, "truncated">): boolean {
  return message.truncated === true;
}

/** Whether a message is incomplete; prefer explicit truncation flags on `CrewMessage` over a length heuristic. */
export function crewMessageMayBeClipped(
  message: string | Pick<CrewMessage, "text" | "previewTruncated" | "truncated">,
): boolean {
  if (typeof message === "string") return message.length >= CREW_LIST_MESSAGE_LIMIT;
  return Boolean(message.previewTruncated || message.truncated);
}

/** Member of this run's immutable team snapshot (`run.definition`), not the saved crew. */
export function crewRunMember(
  run: Pick<CrewRunView, "definition">,
  memberId: string | undefined,
): CrewAgent | undefined {
  return memberId ? run.definition.agents.find((agent) => agent.id === memberId) : undefined;
}

export function crewRunRoleMember(
  run: Pick<CrewRunView, "definition">,
  role: CrewRole,
): CrewAgent | undefined {
  return run.definition.agents.find((agent) => agent.role === role);
}

/**
 * The saved crew changed after this work started. The run keeps its own snapshot;
 * this only explains why the saved team can differ from the team doing the work.
 */
export function crewSavedTeamChanged(
  run: Pick<CrewRunView, "definition">,
  saved: { updatedAt: number } | undefined,
): boolean {
  return !!saved && saved.updatedAt > run.definition.updatedAt;
}

export type CrewReviewState = "reviewing" | "passed" | "changes" | "previous";

/**
 * Whether the reviewer conversation is the review running now. A running review
 * wins over the previous verdict (`taskSessionIds`); a session that is not running
 * is an earlier review of this task.
 */
export function crewTaskReview(
  task: HostTask,
  /** `taskSessionIds(task).review`, resolved by the caller that owns session routing. */
  sessionId: string | undefined,
): {
  current: boolean;
  state: CrewReviewState;
} {
  // Without a published reviewer session the routed session is the previous review.
  const current =
    task.status === "verifying" && !!sessionId && task.reviewer?.sessionId === sessionId;
  const verdict = task.verification?.review?.verdict;
  return {
    current,
    state:
      task.status === "verifying"
        ? "reviewing"
        : verdict === "pass"
          ? "passed"
          : verdict === "fail"
            ? "changes"
            : "previous",
  };
}

export function crewReviewLabel(state: CrewReviewState) {
  return state === "reviewing"
    ? t("Reviewing")
    : state === "passed"
      ? t("Passed")
      : state === "changes"
        ? t("Changes needed")
        : t("Earlier review");
}

/** Loaded-list search: title, request text, crew, status, tasks, members and open decisions. */
export function crewRunMatchesQuery(run: CrewRunView, query: string): boolean {
  const q = foldSearchText(query.trim());
  if (!q) return true;
  const attention = crewOpenAttention(run);
  return foldSearchText(
    [
      crewRunTitle(run),
      run.launch?.prompt ?? "",
      run.definition.name,
      crewExecutionLabel(crewExecutionState(run)),
      attention ? crewAttentionLabel(attention) : "",
      ...run.tasks.map((task) => task.title),
      ...run.assignments.map((assignment) => assignment.title),
      ...run.definition.agents.map((agent) => agent.name),
      ...crewOpenOwnerRequests(run).map((message) => message.text),
    ].join("\n"),
  ).includes(q);
}

export type CrewManagedSessions = { cwd: string; ids: Set<string> };

/**
 * Next state for the sessions a project's crews manage. Returns `previous` when nothing changed so
 * a state setter bails out: compare unique ids, because a session can appear twice (a coordinator
 * that is also a task session) and a length check against the raw list never settles.
 */
export function nextCrewManagedSessions(
  previous: CrewManagedSessions,
  cwd: string,
  ids: readonly string[],
): CrewManagedSessions {
  const next = new Set(ids);
  return previous.cwd === cwd &&
    previous.ids.size === next.size &&
    [...next].every((id) => previous.ids.has(id))
    ? previous
    : { cwd, ids: next };
}
