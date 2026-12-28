import type { LiveAgent, LiveSessionInfo, Session } from "../../sessions";
import { isHiddenDiscussionRow } from "../../sessions/public/discussionVisibility";
import { sessionDisplayTitle } from "../../sessions/public/session";
import {
  listedSessionTurnStatus,
  sessionTurnStatusLabels,
  type SessionTurnStatus,
} from "../../sessions/public/sessionIssue";
import {
  waitStillWorking,
  wakeSourceWait,
  type SessionWait,
} from "../../sessions/public/sessionWait";
import { sameProjectPath } from "../../projects/public/recents";
import type { HostSessionSummary } from "./protocol";
import type { RemoteCreateIntent } from "./remoteCreateIntent";
import { classifyRemoteError } from "./remoteFailure";
import { TIMEOUTS_BEFORE_UNREACHABLE } from "./remoteHealth";
import {
  isListedConversation,
  isUserConversation,
  sessionDelegationParent,
} from "../../../shared/model/host-contracts/delegation";

/** A host session of a remote project on the rail, as its machine last listed it.
 * `fresh` is false while only the cached list is known, whose status is not trusted. */
export type RemoteRailSession = {
  project: string;
  session: HostSessionSummary;
  fresh?: boolean;
  /** A delegated child of this session runs, also while the session itself still does. */
  delegatedRunning?: true;
};

/** One project's list on the rail: `fresh` once its machine answered, `failures` in a row since. */
export type RailListEntry = {
  list: readonly HostSessionSummary[];
  fresh: boolean;
  failures: number;
};

/** A list whose status nothing vouches for: no session counts as running or waiting for input,
 * and the output of a turn that ran does not read as a finished one. */
export function untrustedRailList(list: readonly HostSessionSummary[]): HostSessionSummary[] {
  return list.map((session) => ({
    ...session,
    status: "idle" as const,
    needsInput: false,
    unread: session.unread && session.status !== "running",
  }));
}

/** What a failed read of a project's list does to its entry. The last known
 * state stops counting as live once the machine stops answering: at once for a
 * refusal or a lost link, after a run of them for a timeout or busy reply. */
export function railEntryAfterFailure(entry: RailListEntry, reason: unknown): RailListEntry {
  const failures = entry.failures + 1;
  const transient = classifyRemoteError(reason).kind === "temporary";
  if (!entry.fresh || (transient && failures < TIMEOUTS_BEFORE_UNREACHABLE))
    return { ...entry, failures };
  return { list: untrustedRailList(entry.list), fresh: false, failures };
}

/** Each project's listed sessions, cached or fresh. Delegated advisors and subagents
 * belong to their parent's activity panel and idle inbox discussions to their item, so no rail,
 * list or recovery sees them. */
export function railSessions(
  lists: ReadonlyMap<string, { list: readonly HostSessionSummary[]; fresh: boolean }>,
): RemoteRailSession[] {
  return [...lists].flatMap(([project, { list, fresh }]) => {
    const runningParents = new Set(
      list
        .filter((session) => session.status === "running")
        .map((session) => sessionDelegationParent(session)?.parentSessionId),
    );
    return list
      .filter((session) => isUserConversation(session) && !isHiddenDiscussionRow(session))
      .map((session) => ({
        project,
        session,
        fresh,
        ...(runningParents.has(session.id) ? { delegatedRunning: true as const } : {}),
      }));
  });
}

/** `railSessions` for lists that change one project at a time: a project whose list and
 * freshness are unchanged keeps its row objects, and `changed` says whether anything the rail
 * shows moved, so a failure count or an identical poll costs no rebuild and no new snapshot. */
export function createRailSessionsProjector(): (
  lists: ReadonlyMap<string, { list: readonly HostSessionSummary[]; fresh: boolean }>,
) => { sessions: RemoteRailSession[]; changed: boolean } {
  type Held = { list: readonly HostSessionSummary[]; fresh: boolean; rows: RemoteRailSession[] };
  let cache = new Map<string, Held>();
  return (lists) => {
    const next = new Map<string, Held>();
    for (const [project, { list, fresh }] of lists) {
      const held = cache.get(project);
      next.set(
        project,
        held && held.list === list && held.fresh === fresh
          ? held
          : { list, fresh, rows: railSessions(new Map([[project, { list, fresh }]])) },
      );
    }
    const before = [...cache.values()];
    const after = [...next.values()];
    const changed =
      before.length !== after.length || after.some((entry, index) => entry !== before[index]);
    cache = next;
    return { sessions: after.flatMap((entry) => entry.rows), changed };
  };
}

// A saved draft can coexist with a live turn or a pending question.
function inactiveDraft(session: HostSessionSummary) {
  return session.draft && session.status !== "running" && !session.needsInput;
}

/**
 * Whether session lists show a listed row: not a worker, nor what a crew or other background work
 * runs for itself, unless the owner pinned it. Activity and requests still reach background work.
 */
export function isListedRailSession(session: HostSessionSummary): boolean {
  return (
    !session.orchestrationLeadId &&
    (!session.crewRunId || !!session.pinned) &&
    isListedConversation(session)
  );
}

/** Host sessions no open tab has loaded; a loaded one is already in the app's session state.
 * An orchestration worker belongs to its lead's panel, as in a tab.
 * While a tab creates its host session (`creating`), the host lists that session
 * before the tab is bound to it: any session of that project the create did not
 * know about is the tab's own and is not offered as unopened. */
export function unopenedRemoteSessions(
  listed: readonly RemoteRailSession[],
  loadedHostIds: ReadonlySet<string>,
  creating: readonly Pick<RemoteCreateIntent, "project" | "knownSessionIds">[] = [],
): RemoteRailSession[] {
  return listed.filter(
    ({ project, session }) =>
      !session.archived &&
      !session.orchestrationLeadId &&
      !inactiveDraft(session) &&
      !loadedHostIds.has(session.id) &&
      !creating.some(
        (intent) =>
          sameProjectPath(intent.project, project) && !intent.knownSessionIds.has(session.id),
      ),
  );
}

/** What "Last sessions" shows for host sessions that are not open here. */
export function remoteLiveSessionInfos(
  listed: readonly RemoteRailSession[],
  unseenFinishedIds: ReadonlySet<string> = new Set(),
): LiveSessionInfo[] {
  const shown = listed.filter(({ session }) => isListedRailSession(session));
  return shown.map(({ project, session }) => ({
    id: session.id,
    cwd: project,
    title: session.title,
    harness: session.harness,
    model: session.model ?? "",
    status:
      listedSessionTurnStatus(session) ??
      (session.needsInput
        ? "input"
        : session.status === "running"
          ? "working"
          : session.status === "interrupted"
            ? "interrupted"
            : unseenFinishedIds.has(session.id)
              ? "done"
              : undefined),
    activityAt: session.lastActivityAt ?? session.updatedAt,
  }));
}

/**
 * "Waiting" for a listed host session: its Host-run turn is held open by background
 * work, delegated children still run, or an idle session has a pending wake source.
 * Issues, interruptions and needs-input outrank it; a plain running turn is working.
 */
export function remoteSessionWait(
  session: Pick<
    HostSessionSummary,
    "status" | "issue" | "issueMessage" | "widgetContext" | "needsInput" | "waiting" | "wakeSources"
  >,
  now = Date.now(),
): SessionWait | null {
  if (listedSessionTurnStatus(session) || session.needsInput || session.status === "interrupted")
    return null;
  if (session.status === "running") return session.waiting ?? null;
  return session.waiting ?? wakeSourceWait(session.wakeSources, now);
}

/** The state an open tab shows for its host session. */
export type ShownTabState = {
  busy: boolean;
  needsInput: boolean;
  issue?: SessionTurnStatus;
};

/**
 * What an open tab takes from its machine's fresh list when that list is newer than the
 * tab's last snapshot; undefined when the snapshot is current. A hidden tab reads no
 * transcript, so the run state is taken at once and `read` asks for one transcript read
 * when the listed state (running, asking, failed, retrying) differs from the shown one.
 */
export function listedTabState(
  row: RemoteRailSession | undefined,
  snapshot: Pick<HostSessionSummary, "updatedAt"> | undefined,
  shown: ShownTabState,
): { busy: boolean; read: boolean; input: ListedInput } | undefined {
  if (!row?.fresh) return undefined;
  if (snapshot && row.session.updatedAt <= snapshot.updatedAt) return undefined;
  const { session } = row;
  const busy = session.status === "running";
  const read =
    busy !== shown.busy ||
    !!session.needsInput !== shown.needsInput ||
    listedSessionTurnStatus(session) !== shown.issue;
  return { busy, read, input: session.needsInput ? (session.inputKind ?? "approval") : "none" };
}

/** What a newer list says an open tab waits for; "none" when its shown request was answered. */
export type ListedInput = "approval" | "question" | "none";

/**
 * Activity rows of open tabs, corrected by a list newer than their transcript. A hidden tab's
 * transcript read can be late, fail, or wait until the tab is opened, so the question itself
 * must not depend on it. Display only: `sessionNeedsInput` and the session stay untouched.
 */
export function withListedInput(
  agents: readonly LiveAgent[],
  inputs: ReadonlyMap<string, ListedInput>,
  sessions: readonly Pick<Session, "id" | "cwd" | "title" | "harness" | "busy">[],
): LiveAgent[] {
  if (!inputs.size) return [...agents];
  const open = new Map(sessions.map((session) => [session.id, session]));
  const shown = new Set(agents.map((agent) => agent.id));
  const corrected = agents.flatMap((agent): LiveAgent[] => {
    const input = inputs.get(agent.id);
    if (!input) return [agent];
    if (input !== "none") return [askingAgent(agent, input)];
    if (!agent.needsApproval) return [agent];
    // Answered on another device: keep the row only while its turn goes on.
    if (!open.get(agent.id)?.busy && !agent.issue) return [];
    const { inputKind: _answered, ...rest } = agent;
    return [{ ...rest, needsApproval: false, activity: agent.issue ? agent.activity : "Working" }];
  });
  for (const [id, input] of inputs) {
    const session = open.get(id);
    if (input === "none" || !session || shown.has(id)) continue;
    const { cwd, harness } = session;
    const title = sessionDisplayTitle(session.title, harness);
    corrected.push(
      askingAgent(
        { id, cwd, title, harness, activity: "", needsApproval: true, done: false },
        input,
      ),
    );
  }
  return corrected;
}

function askingAgent(agent: LiveAgent, inputKind: "approval" | "question"): LiveAgent {
  if (agent.needsApproval && agent.inputKind === inputKind) return agent;
  return {
    ...agent,
    activity: "Needs input",
    needsApproval: true,
    inputKind,
    done: false,
    waiting: undefined,
  };
}

/** Sessions of this computer's Host without a tab here. A tab has its session's Host id from the
 * start, so a chat the owner just began is never among them. */
export function unopenedLocalSessions(
  listed: readonly RemoteRailSession[],
  openIds: ReadonlySet<string>,
): RemoteRailSession[] {
  return unopenedRemoteSessions(listed, openIds).filter(({ fresh }) => fresh);
}

/** Activity rows of this computer's unopened sessions: working, asking, waiting or finished. */
export function localListedAgents(
  unopened: readonly RemoteRailSession[],
  unseenFinishedIds: ReadonlySet<string> = new Set(),
): LiveAgent[] {
  const startedAt = new Map(
    unopened.map(({ session }) => [session.id, session.widgetContext?.startedAt]),
  );
  // A local row opens through the ordinary session opener, not a remote project.
  return remoteLiveAgents(unopened, unseenFinishedIds).map(
    ({ listedRemote: _remote, ...agent }) => {
      const started = startedAt.get(agent.id);
      return started === undefined ? agent : { ...agent, startedAt: started };
    },
  );
}

/** The rail's working card for host sessions that run without an open tab
 * here, and those that finished since, until they are looked at. */
export function remoteLiveAgents(
  listed: readonly RemoteRailSession[],
  unseenFinishedIds: ReadonlySet<string> = new Set(),
  now = Date.now(),
): LiveAgent[] {
  return listed
    .map((row) => ({
      ...row,
      wait: remoteSessionWait(row.session, now),
      issue: listedSessionTurnStatus(row.session),
    }))
    .filter(
      ({ session, wait }) =>
        session.needsInput ||
        session.status === "running" ||
        wait !== null ||
        unseenFinishedIds.has(session.id),
    )
    .map(({ project, session, wait, issue }) => {
      const done =
        !session.needsInput &&
        session.status !== "running" &&
        !wait &&
        (!!issue || unseenFinishedIds.has(session.id));
      return {
        id: session.id,
        cwd: project,
        listedRemote: true,
        title: sessionDisplayTitle(session.title, session.harness),
        harness: session.harness,
        issue,
        activity: issue
          ? sessionTurnStatusLabels[issue]
          : session.needsInput
            ? "Needs input"
            : done
              ? "Done"
              : "Working",
        needsApproval: !!session.needsInput,
        ...(session.needsInput && session.inputKind ? { inputKind: session.inputKind } : {}),
        done,
        // Commands and subagents of the turn itself count as working, as in an open tab.
        ...(wait && !waitStillWorking(wait) ? { waiting: wait } : {}),
      };
    });
}

/** When the turn a list row shows ended. */
export function listedTurnEndedAt(
  session: Pick<HostSessionSummary, "widgetContext" | "lastActivityAt" | "updatedAt">,
): number {
  return session.widgetContext?.completedAt ?? session.lastActivityAt ?? session.updatedAt;
}

/** Last activity by the clock of the row's Host. Turn times can come from the computer that sent
 * the message, so times of one Host are compared by this one. */
export function hostActivityAt(
  session: Pick<HostSessionSummary, "lastActivityAt" | "updatedAt">,
): number {
  return session.lastActivityAt ?? session.updatedAt;
}

/** How the turn of a listed row ended, or undefined while it runs or when nothing came of it:
 * the owner stopped it, or it was cut off. */
export function listedTurnResult(
  session: HostSessionSummary,
): "done" | "failed" | "usage-limited" | undefined {
  if (session.status === "running") return undefined;
  const status = listedSessionTurnStatus(session);
  if (status === "failed" || status === "usage-limited") return status;
  return session.status === "idle" && !status ? "done" : undefined;
}

/** What the Hosts' `unread` marks say about listed conversations whose turn is over. A running or
 * asking one, and one of a Host without the mark, is in neither set. */
export type HostReadMarks = { unseen: ReadonlySet<string>; read: ReadonlySet<string> };

/**
 * Finished turns nobody looked at, on any computer. `finishedSince` keeps history from before this
 * computer followed the Host quiet; `viewed` holds views the Host is just being told about.
 */
export function hostReadMarks(
  listed: readonly RemoteRailSession[],
  finishedSince: (project: string) => number,
  viewed: ReadonlyMap<string, number>,
  focusedHostId?: string,
): HostReadMarks {
  const unseen = new Set<string>();
  const read = new Set<string>();
  for (const { project, session } of listed) {
    if (
      session.unread === undefined ||
      session.status === "running" ||
      session.needsInput ||
      session.id === focusedHostId
    )
      continue;
    const finished =
      session.unread &&
      (viewed.get(session.id) ?? -1) < session.revision &&
      !session.archived &&
      !session.draft &&
      !session.waiting &&
      isListedRailSession(session) &&
      listedTurnResult(session) !== undefined &&
      hostActivityAt(session) > finishedSince(project);
    (finished ? unseen : read).add(session.id);
  }
  return { unseen, read };
}

/** For Hosts without an `unread` mark: sessions that stopped running while no tab here had them
 * loaded, until they are opened. A cached (not fresh) entry keeps its last known state, so a
 * list that is only being reloaded does not read as a finished turn. */
export function nextRemoteUnseenFinished({
  listed,
  previousRunningIds,
  previousUnseenIds,
  loadedHostIds,
  focusedHostId,
}: {
  listed: readonly RemoteRailSession[];
  previousRunningIds: ReadonlySet<string>;
  previousUnseenIds: ReadonlySet<string>;
  /** Host sessions open here: their own tab shows when they finish. */
  loadedHostIds: ReadonlySet<string>;
  focusedHostId?: string;
}): { runningIds: Set<string>; unseenIds: Set<string> } {
  const listedIds = new Set<string>();
  const runningIds = new Set<string>();
  const stoppedIds = new Set<string>();
  for (const { session, fresh } of listed) {
    if (session.archived || inactiveDraft(session)) continue;
    listedIds.add(session.id);
    if (fresh ? session.status === "running" : previousRunningIds.has(session.id))
      runningIds.add(session.id);
    else if (fresh && !listedTurnResult(session)) stoppedIds.add(session.id);
  }
  const unseenIds = new Set<string>();
  for (const id of previousUnseenIds) if (listedIds.has(id)) unseenIds.add(id);
  for (const id of previousRunningIds)
    if (listedIds.has(id) && !runningIds.has(id) && !stoppedIds.has(id)) unseenIds.add(id);
  for (const id of stoppedIds) unseenIds.delete(id);
  for (const id of runningIds) unseenIds.delete(id);
  for (const id of loadedHostIds) unseenIds.delete(id);
  if (focusedHostId) unseenIds.delete(focusedHostId);
  return { runningIds, unseenIds };
}
