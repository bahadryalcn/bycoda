import { expect, it } from "vitest";
import { TIMEOUTS_BEFORE_UNREACHABLE } from "./remoteHealth";
import { buildRecentSessions } from "../../sessions/model/recentSessions";
import { pathKey } from "../../../shared/lib/paths";
import { workingProjectPaths } from "../../sessions/model/liveAgents";
import type { HostSessionSummary } from "./protocol";
import {
  createRailSessionsProjector,
  hostReadMarks,
  listedTabState,
  localListedAgents,
  nextRemoteUnseenFinished,
  railEntryAfterFailure,
  type RailListEntry,
  railSessions,
  remoteLiveAgents,
  remoteLiveSessionInfos,
  remoteSessionWait,
  unopenedLocalSessions,
  unopenedRemoteSessions,
  withListedInput,
  type RemoteRailSession,
} from "./remoteRailSessions";

const project = "remote://env/home/me/repo";
const listed = (session: Partial<HostSessionSummary> & { id: string }): RemoteRailSession => ({
  project,
  session: {
    projectId: "project",
    revision: 1,
    status: "idle",
    updatedAt: 10,
    title: session.id,
    harness: "claude",
    ...session,
  },
});

it("takes an open tab's state from a fresh list only when it is newer than the snapshot", () => {
  const row = (session: Partial<HostSessionSummary>) => ({
    ...listed({ id: "s", status: "idle", updatedAt: 20, ...session }),
    fresh: true,
  });
  const working = { busy: true, needsInput: false };
  const idle = { busy: false, needsInput: false };
  // A hidden tab kept the running snapshot of the turn that has since ended.
  expect(listedTabState(row({}), { updatedAt: 10 }, working)).toEqual({
    busy: false,
    read: true,
    input: "none",
  });
  // A tab that never loaded its transcript follows the list too.
  expect(listedTabState(row({ status: "running" }), undefined, idle)).toEqual({
    busy: true,
    read: true,
    input: "none",
  });
  // Asking, failing and retrying are read from the transcript; the run state alone cannot show them.
  expect(
    listedTabState(
      row({ status: "running", needsInput: true, inputKind: "question" }),
      { updatedAt: 10 },
      working,
    ),
  ).toEqual({ busy: true, read: true, input: "question" });
  expect(listedTabState(row({ issue: "failed" }), { updatedAt: 10 }, idle)?.read).toBe(true);
  expect(
    listedTabState(row({ status: "running", issue: "retrying" }), { updatedAt: 10 }, working)?.read,
  ).toBe(true);
  // Nothing the tab shows changed: no read.
  expect(listedTabState(row({ status: "running" }), { updatedAt: 10 }, working)).toEqual({
    busy: true,
    read: false,
    input: "none",
  });
  // The snapshot is as new as the list, or the list is only cached: the tab keeps its own state.
  expect(listedTabState(row({}), { updatedAt: 20 }, working)).toBeUndefined();
  expect(listedTabState({ ...row({}), fresh: false }, { updatedAt: 10 }, working)).toBeUndefined();
  expect(listedTabState(undefined, { updatedAt: 10 }, working)).toBeUndefined();
});

const tabAgent = {
  id: "tab",
  cwd: project,
  title: "Shop",
  harness: "claude" as const,
  activity: "Working",
  needsApproval: false,
  done: false,
};
const tab = { id: "tab", cwd: project, title: "Shop", harness: "claude" as const, busy: true };

it("shows the listed question of an open tab before its transcript is read", () => {
  const asking = { id: "tab", needsApproval: true, inputKind: "question", done: false };
  const inputs = new Map([["tab", "question" as const]]);
  expect(withListedInput([tabAgent], inputs, [tab])).toMatchObject([asking]);
  // A tab that has no Activity row yet gets one.
  expect(withListedInput([], inputs, [tab])).toMatchObject([asking]);
  expect(withListedInput([], inputs, [])).toEqual([]);
  expect(withListedInput([tabAgent], new Map(), [tab])).toEqual([tabAgent]);
});

it("clears a question answered on another device before the tab reads its transcript", () => {
  const asked = { ...tabAgent, needsApproval: true, inputKind: "question" as const };
  const inputs = new Map([["tab", "none" as const]]);
  const [working] = withListedInput([asked], inputs, [tab]);
  expect(working).toMatchObject({ activity: "Working", needsApproval: false });
  expect(working.inputKind).toBeUndefined();
  expect(withListedInput([asked], inputs, [{ ...tab, busy: false }])).toEqual([]);
});

it("lists every live state of this computer's sessions without a tab as local rows", () => {
  const local = (session: Partial<HostSessionSummary> & { id: string }, fresh = true) => ({
    ...listed({ status: "running", needsInput: true, inputKind: "question", ...session }),
    project: "C:/shop",
    fresh,
  });
  const unopened = unopenedLocalSessions(
    [
      local({ id: "asking" }),
      local({ id: "open" }),
      local({
        id: "working",
        needsInput: false,
        inputKind: undefined,
        widgetContext: { startedAt: 5 },
      }),
      local({
        id: "waiting",
        needsInput: false,
        waiting: { kind: "delegated", count: 2, since: 1 },
      }),
      local({ id: "finished", status: "idle", needsInput: false }),
      local({ id: "idle", status: "idle", needsInput: false }),
      local({ id: "archived", archived: true }),
      local({ id: "cached" }, false),
    ],
    new Set(["open"]),
  );
  const agents = localListedAgents(unopened, new Set(["finished"]));
  expect(agents).toMatchObject([
    { id: "asking", cwd: "C:/shop", inputKind: "question" },
    { id: "working", activity: "Working", startedAt: 5 },
    { id: "waiting", cwd: "C:/shop", waiting: { kind: "delegated", count: 2 } },
    { id: "finished", activity: "Done", done: true },
  ]);
  expect(agents.some((agent) => agent.listedRemote)).toBe(false);
  expect(workingProjectPaths(agents)).toEqual(["C:/shop"]);
});

it("reads Done from the Host's unread mark, but not for history or what it no longer owes", () => {
  const ended = (id: string, session: Partial<HostSessionSummary> = {}) =>
    // The turn's own time comes from the computer that sent it and does not count.
    fresh({
      id,
      unread: true,
      revision: 4,
      lastActivityAt: 200,
      widgetContext: { completedAt: 1 },
      ...session,
    });
  const marks = hostReadMarks(
    [
      ended("finished"),
      ended("failed", { issue: "failed" }),
      ended("read-elsewhere", { unread: false }),
      ended("history", { lastActivityAt: 100 }),
      ended("viewed-here"),
      ended("moved-since-viewed", { revision: 5 }),
      ended("stopped", { widgetContext: { failureCategory: "stopped" } }),
      ended("waiting", { waiting: { kind: "delegated", count: 1, since: 1 } }),
      ended("cut-off", { status: "interrupted" }),
      ended("crew", { crewRunId: "run" }),
      ended("pinned-crew", { crewRunId: "run", pinned: true }),
      ended("archived", { archived: true }),
      ended("running", { status: "running" }),
      ended("asking", { needsInput: true }),
      ended("focused"),
      ended("old-host", { unread: undefined }),
    ],
    () => 100,
    new Map([
      ["viewed-here", 4],
      ["moved-since-viewed", 4],
    ]),
    "focused",
  );
  expect([...marks.unseen]).toEqual(["finished", "failed", "moved-since-viewed", "pinned-crew"]);
  expect([...marks.read]).toEqual([
    "read-elsewhere",
    "history",
    "viewed-here",
    "stopped",
    "waiting",
    "cut-off",
    "crew",
    "archived",
  ]);
});

it("shows an unseen finished Host session as done in Last sessions", () => {
  const rows = [listed({ id: "finished" }), listed({ id: "seen" })];
  expect(remoteLiveSessionInfos(rows, new Set(["finished"])).map((info) => info.status)).toEqual([
    "done",
    undefined,
  ]);
});

it("keeps background work out of Last sessions but in Activity, and workers out of both", () => {
  const owner = { kind: "task" as const, id: "t", role: "worker" as const };
  const unopened = unopenedRemoteSessions(
    [
      listed({ id: "chat", status: "running" }),
      listed({ id: "task", status: "running", backgroundOwner: owner }),
      listed({ id: "crew", status: "running", crewRunId: "run" }),
      listed({ id: "pinned", status: "running", backgroundOwner: owner, pinned: true }),
      listed({ id: "worker", status: "running", orchestrationLeadId: "chat" }),
    ],
    new Set(),
  );
  expect(remoteLiveSessionInfos(unopened).map(({ id }) => id)).toEqual(["chat", "pinned"]);
  expect(remoteLiveAgents(unopened).map(({ id }) => id)).toEqual([
    "chat",
    "task",
    "crew",
    "pinned",
  ]);
});

it("labels an unopened session's question and approval apart", () => {
  const kinds = (["question", "approval"] as const).map(
    (inputKind) =>
      remoteLiveAgents([listed({ id: inputKind, needsInput: true, inputKind })])[0].inputKind,
  );
  expect(kinds).toEqual(["question", "approval"]);
});

it("leaves out open, archived and inactive draft sessions but keeps live drafts", () => {
  const sessions = [
    listed({ id: "open" }),
    listed({ id: "archived", archived: true }),
    listed({ id: "draft", draft: true }),
    listed({ id: "working-draft", draft: true, status: "running" }),
    listed({ id: "input-draft", draft: true, needsInput: true }),
    listed({ id: "unopened" }),
  ];
  expect(
    unopenedRemoteSessions(sessions, new Set(["open"])).map(({ session }) => session.id),
  ).toEqual(["working-draft", "input-draft", "unopened"]);
});

it("shows only running host sessions and ones waiting for input as working", () => {
  const agents = remoteLiveAgents([
    listed({ id: "idle" }),
    listed({ id: "running", status: "running", title: "Roadmap" }),
    listed({ id: "asking", status: "running", needsInput: true }),
  ]);
  expect(agents).toMatchObject([
    {
      id: "running",
      cwd: project,
      title: "Roadmap",
      activity: "Working",
      needsApproval: false,
    },
    { id: "asking", activity: "Needs input", needsApproval: true },
  ]);
});

it("marks unopened remote projects working until the host finishes or needs input", () => {
  const paths = (session: Partial<HostSessionSummary> & { id: string }) =>
    workingProjectPaths(remoteLiveAgents(unopenedRemoteSessions([listed(session)], new Set())));
  expect(paths({ id: "background", status: "running" })).toEqual([project]);
  expect(paths({ id: "background", status: "running", needsInput: true })).toEqual([]);
  expect(paths({ id: "background", status: "idle" })).toEqual([]);
});

it("lists a host session that was never opened here in Last sessions", () => {
  const live = remoteLiveSessionInfos([
    listed({ id: "idle", updatedAt: 50 }),
    listed({ id: "running", status: "running" }),
  ]);
  const rows = buildRecentSessions({
    stored: [],
    live,
    projectKeys: new Set([pathKey(project)]),
    limit: 10,
    now: 1_000,
  });
  expect(rows).toMatchObject([
    { id: "running", status: "working", remote: true, updatedAt: 1_000 },
    { id: "idle", status: undefined, remote: true, updatedAt: 50 },
  ]);
});

it("shows interrupted Host sessions and uses their last activity rather than metadata writes", () => {
  const live = remoteLiveSessionInfos([
    listed({ id: "cut", status: "interrupted", updatedAt: 900, lastActivityAt: 50 }),
    listed({ id: "running", status: "running", updatedAt: 100, lastActivityAt: 80 }),
  ]);
  expect(live).toMatchObject([
    { id: "cut", status: "interrupted", activityAt: 50 },
    { id: "running", status: "working", activityAt: 80 },
  ]);
  const rows = buildRecentSessions({
    stored: [],
    live,
    projectKeys: new Set([pathKey(project)]),
    limit: 10,
    now: 1000,
  });
  expect(rows.find((row) => row.id === "cut")).toMatchObject({
    status: "interrupted",
    updatedAt: 50,
  });
});

const fresh = (session: Partial<HostSessionSummary> & { id: string }) => ({
  ...listed(session),
  fresh: true,
});

it("marks a host session done once it stops running, until it is opened", () => {
  const first = nextRemoteUnseenFinished({
    listed: [fresh({ id: "a", status: "running" })],
    previousRunningIds: new Set(),
    previousUnseenIds: new Set(),
    loadedHostIds: new Set(),
  });
  expect([...first.unseenIds]).toEqual([]);
  const finished = nextRemoteUnseenFinished({
    listed: [fresh({ id: "a" })],
    previousRunningIds: first.runningIds,
    previousUnseenIds: first.unseenIds,
    loadedHostIds: new Set(),
  });
  expect([...finished.unseenIds]).toEqual(["a"]);
  const kept = nextRemoteUnseenFinished({
    listed: [fresh({ id: "a" })],
    previousRunningIds: finished.runningIds,
    previousUnseenIds: finished.unseenIds,
    loadedHostIds: new Set(),
  });
  expect([...kept.unseenIds]).toEqual(["a"]);
  const opened = nextRemoteUnseenFinished({
    listed: [fresh({ id: "a" })],
    previousRunningIds: kept.runningIds,
    previousUnseenIds: kept.unseenIds,
    loadedHostIds: new Set(["a"]),
  });
  expect([...opened.unseenIds]).toEqual([]);
});

it("does not read a cached list as a finished turn", () => {
  const next = nextRemoteUnseenFinished({
    listed: [listed({ id: "a" })],
    previousRunningIds: new Set(["a"]),
    previousUnseenIds: new Set(),
    loadedHostIds: new Set(),
  });
  expect([...next.unseenIds]).toEqual([]);
  expect([...next.runningIds]).toEqual(["a"]);
});

it("does not mark the focused session or one that left the list", () => {
  const next = nextRemoteUnseenFinished({
    listed: [fresh({ id: "a" })],
    previousRunningIds: new Set(["a", "gone"]),
    previousUnseenIds: new Set(["old"]),
    loadedHostIds: new Set(),
    focusedHostId: "a",
  });
  expect([...next.unseenIds]).toEqual([]);
});

it("does not mark an owner-stopped remote session as unseen finished", () => {
  const next = nextRemoteUnseenFinished({
    listed: [
      fresh({ id: "stopped", status: "idle", widgetContext: { failureCategory: "stopped" } }),
    ],
    previousRunningIds: new Set(["stopped"]),
    previousUnseenIds: new Set(),
    loadedHostIds: new Set(),
  });
  expect([...next.unseenIds]).toEqual([]);
});

it("shows a finished host session as done on the working card", () => {
  const agents = remoteLiveAgents([listed({ id: "a" }), listed({ id: "b" })], new Set(["a"]));
  expect(agents).toMatchObject([{ id: "a", done: true, activity: "Done" }]);
});

it("keeps unopened host retry and failure states distinct from working and done", () => {
  const rows = [
    listed({ id: "retry", status: "running", issue: "retrying" }),
    listed({ id: "failed", issue: "failed" }),
  ];
  expect(remoteLiveSessionInfos(rows).map((row) => row.status)).toEqual(["retrying", "failed"]);
  expect(
    remoteLiveAgents(rows, new Set(["failed"])).map((agent) => [
      agent.issue,
      agent.activity,
      agent.done,
    ]),
  ).toEqual([
    ["retrying", "Retrying", false],
    ["failed", "Failed", true],
  ]);
  // Once seen (no longer in unseenFinishedIds), a failed host session leaves Activity.
  expect(remoteLiveAgents(rows).map((agent) => agent.id)).toEqual(["retry"]);
});

it("hides the host session a tab is creating until it is bound", () => {
  const sessions = [
    listed({ id: "known" }),
    listed({ id: "creating", status: "running" }),
    {
      ...listed({ id: "elsewhere", status: "running" }),
      project: "remote://env/home/me/other",
    },
  ];
  const intent = { project, knownSessionIds: new Set(["known"]) };
  const ids = (creating: (typeof intent)[]) =>
    unopenedRemoteSessions(sessions, new Set(), creating).map(({ session }) => session.id);
  expect(ids([])).toEqual(["known", "creating", "elsewhere"]);
  expect(ids([intent])).toEqual(["known", "elsewhere"]);
  // The same list feeds the Working cards, so the own chat is not announced there.
  expect(
    remoteLiveAgents(unopenedRemoteSessions(sessions, new Set(), [intent])).map(({ id }) => id),
  ).toEqual(["elsewhere"]);
});

it("keeps an inbox discussion out of rail lists unless it runs or waits", () => {
  const list = [
    listed({ id: "chat", status: "running" }),
    listed({ id: "idle", status: "idle", inboxAsk: "jira:SHOP-1" }),
    listed({ id: "running", status: "running", inboxAsk: "jira:SHOP-2" }),
    listed({ id: "asking", status: "idle", needsInput: true, inboxAsk: "jira:SHOP-3" }),
  ].map(({ session }) => session);
  const sessions = railSessions(new Map([[project, { list, fresh: true }]]));
  expect(sessions.map(({ session }) => session.id)).toEqual(["chat", "running", "asking"]);
});

it("keeps delegated advisors and subagents on their parent's panel, out of rail lists", () => {
  const delegationParent = {
    parentSessionId: "parent",
    runId: "run",
    kind: "advisor" as const,
    model: "codex:gpt-6-astra",
    startedAt: 1,
  };
  const cached = [
    listed({ id: "parent", status: "running" }),
    listed({ id: "advisor", delegationParent }),
  ];
  const sessions = railSessions(
    new Map([[project, { list: cached.map(({ session }) => session), fresh: true }]]),
  );
  const unopened = unopenedRemoteSessions(sessions, new Set());
  expect(unopened.map(({ session }) => session.id)).toEqual(["parent"]);
  expect(remoteLiveAgents(unopened).map((agent) => agent.id)).toEqual(["parent"]);
  expect(remoteLiveSessionInfos(unopened).map((info) => info.id)).toEqual(["parent"]);
});

it("marks a rail row whose delegated child runs, also while the row itself runs", () => {
  const child = (parentSessionId: string, status: "running" | "idle") =>
    listed({
      id: `child-of-${parentSessionId}`,
      status,
      delegationParent: {
        parentSessionId,
        runId: "run",
        kind: "subagent",
        model: "codex:gpt-6-astra",
        startedAt: 1,
      },
    });
  const list = [
    listed({ id: "a", status: "running" }),
    child("a", "running"),
    listed({ id: "b", status: "idle" }),
    child("b", "idle"),
  ].map(({ session }) => session);
  const rows = railSessions(new Map([[project, { list, fresh: true }]]));
  expect(rows.map((row) => [row.session.id, row.delegatedRunning])).toEqual([
    ["a", true],
    ["b", undefined],
  ]);
});

it("waits a listed host session on Host background work, delegated children or a pull request watch", () => {
  const watch = { kind: "pull-request" as const, label: "acme/app#3", since: 40 };
  const agents = remoteLiveAgents(
    [
      listed({ id: "idle" }),
      listed({ id: "watching", wakeSources: [watch] }),
      listed({
        id: "background",
        status: "running",
        waiting: { kind: "commands", count: 1, since: 30 },
      }),
      listed({ id: "busy", status: "running", wakeSources: [watch] }),
    ],
    new Set(),
    100,
  );
  expect(agents.map((agent) => [agent.id, agent.waiting?.kind])).toEqual([
    ["watching", "pull-request"],
    ["background", undefined],
    ["busy", undefined],
  ]);
  expect(agents[0]).toMatchObject({ done: false, waiting: { label: "acme/app#3", since: 40 } });
  expect(workingProjectPaths(agents)).toEqual([project]);
});

it("ranks issues, interruptions and needs-input above Waiting and ignores expired wake sources", () => {
  const wakeSources = [{ kind: "pull-request" as const, label: "acme/app#3", until: 100 }];
  const base = { status: "idle" as const, projectId: "p", revision: 1, updatedAt: 1 };
  expect(remoteSessionWait({ ...base, wakeSources }, 99)?.kind).toBe("pull-request");
  expect(remoteSessionWait({ ...base, wakeSources }, 100)).toBeNull();
  expect(remoteSessionWait({ ...base, wakeSources, needsInput: true }, 0)).toBeNull();
  expect(remoteSessionWait({ ...base, wakeSources, issue: "failed" }, 0)).toBeNull();
  expect(remoteSessionWait({ ...base, wakeSources, status: "interrupted" }, 0)).toBeNull();
  expect(remoteLiveAgents([listed({ id: "gone", wakeSources })], new Set(), 100)).toEqual([]);
});

it("shows a machine's last running state as idle once the machine stops answering", () => {
  const running = listed({ id: "busy", status: "running", needsInput: true }).session;
  const fresh = { list: [running], fresh: true, failures: 0 };
  const refused = railEntryAfterFailure(fresh, new Error("SSH tunnel closed"));
  expect(refused).toMatchObject({ fresh: false, failures: 1 });
  expect(refused.list[0]).toMatchObject({ id: "busy", status: "idle", needsInput: false });
  // What the running turn wrote is unread, but the turn did not finish.
  const writing = { ...fresh, list: [{ ...running, unread: true }] };
  expect(railEntryAfterFailure(writing, new Error("SSH tunnel closed")).list[0]?.unread).toBe(
    false,
  );
  // A later failure keeps it stale; the entry is only trusted again by a new list.
  expect(railEntryAfterFailure(refused, new Error("down")).fresh).toBe(false);
});

it("waits for a run of timeouts before a machine's list stops counting as live", () => {
  const running = listed({ id: "busy", status: "running" }).session;
  const timeout = new Error("[RPC_TIMEOUT] request timed out");
  let entry: RailListEntry = { list: [running], fresh: true, failures: 0 };
  for (let i = 1; i < TIMEOUTS_BEFORE_UNREACHABLE; i++) {
    entry = railEntryAfterFailure(entry, timeout);
    expect(entry.fresh).toBe(true);
    expect(entry.list[0]?.status).toBe("running");
  }
  entry = railEntryAfterFailure(entry, timeout);
  expect(entry.fresh).toBe(false);
  expect(entry.list[0]?.status).toBe("idle");
});

it("rebuilds only the project that changed and reports no change for an unchanged rail", () => {
  const row = (id: string) =>
    ({ id, status: "idle", updatedAt: 1, title: id }) as HostSessionSummary;
  const a = [row("a")];
  const b = [row("b")];
  const lists = new Map([
    ["a", { list: a, fresh: true }],
    ["b", { list: b, fresh: true }],
  ]);
  const projector = createRailSessionsProjector();
  const first = projector(lists);
  expect(first.changed).toBe(true);
  // A failure count (not part of the entry the rail shows) or an identical poll changes nothing.
  const same = projector(new Map(lists));
  expect(same.changed).toBe(false);
  expect(same.sessions[0]).toBe(first.sessions[0]);
  const next = projector(new Map([...lists, ["b", { list: [row("b"), row("c")], fresh: true }]]));
  expect(next.changed).toBe(true);
  expect(next.sessions[0]).toBe(first.sessions[0]);
  expect(next.sessions).toHaveLength(3);
});
