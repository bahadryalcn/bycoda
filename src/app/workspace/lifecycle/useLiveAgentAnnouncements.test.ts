// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import type { HostSessionSummary } from "../../../features/connections/model/protocol";
import type { RemoteRailSession } from "../../../features/connections/model/remoteRailSessions";
import { unopenedAttention } from "../../../features/notifications/model/unopenedSessions";
import type { LiveAgent } from "../../../features/sessions/model/liveAgents";
import {
  newListedRequests,
  newListedResults,
  useLiveAgentAnnouncements,
} from "./useLiveAgentAnnouncements";

const announced = vi.hoisted(() => ({
  announceSessionFinished: vi.fn(async (_session: { id: string }) => undefined),
  announceSessionIssue: vi.fn(async (_session: { id: string }) => undefined),
  announceSessionRequest: vi.fn(async (_session: { id: string }) => undefined),
  isWindowFocused: () => false,
}));
vi.mock("../../../features/notifications/model/notifications", () => announced);
const windows = vi.hoisted(() => ({
  label: "window-2",
  primary: "main",
  changed: undefined as ((event: { payload: string }) => void) | undefined,
}));
vi.mock("../../../features/sessions/data/primaryWorkspaceWindow", () => ({
  isPrimaryWorkspaceWindow: () => windows.label === windows.primary,
  trackPrimaryWorkspaceWindow: async () => undefined,
}));
vi.mock("../../../platform/tauri/listenWindow", async (original) => ({
  ...(await original<typeof import("../../../platform/tauri/listenWindow")>()),
  currentWindowLabel: () => windows.label,
  listenWindow: (name: string, handler: (event: { payload: string }) => void) => {
    if (name === "workspace-primary-changed") windows.changed = handler;
    return () => undefined;
  },
}));
vi.mock("../../model/useWindowLiveAgents", () => ({
  listenForWindowLiveAgent: async () => () => undefined,
}));

const row = (session: Partial<HostSessionSummary> = {}, fresh = true): RemoteRailSession => ({
  project: "remote://env/home/me/shop",
  fresh,
  session: {
    id: "asking",
    projectId: "shop",
    revision: 1,
    runId: "run",
    status: "running",
    updatedAt: 10,
    title: "Shop",
    harness: "claude",
    needsInput: true,
    inputKind: "question",
    widgetContext: { questionPrompt: "Which colour?" },
    ...session,
  },
});
const ids = (rows: RemoteRailSession[]) => rows.map(({ session }) => session.id);
type Waiting = Parameters<typeof newListedRequests>[1];
const askingIn = (rows: RemoteRailSession[], waiting: Waiting = new Map()) =>
  ids(newListedRequests(rows, waiting).asking.map((entry) => entry.row));
/** A session of this computer whose turn ended at `completedAt`. */
const ended = (id: string, completedAt: number, patch: Partial<HostSessionSummary> = {}) => ({
  ...row({
    id,
    status: "idle",
    needsInput: false,
    inputKind: undefined,
    lastActivityAt: completedAt,
    ...patch,
    widgetContext: { completedAt, ...patch.widgetContext },
  }),
  project: "/shop",
});

beforeEach(() => vi.clearAllMocks());

it("announces a request once, the next one again, and nothing after a reconnect", () => {
  const waiting: Waiting = new Map();
  expect(askingIn([row()], waiting)).toEqual(["asking"]);
  expect(askingIn([row({ updatedAt: 20 })], waiting)).toEqual([]);
  // The link drops: the cached list says nothing, and the same question comes back.
  expect(askingIn([row({ needsInput: false }, false)], waiting)).toEqual([]);
  expect(askingIn([row()], waiting)).toEqual([]);
  // Neither does a list that is being rebuilt.
  expect(newListedRequests([], waiting)).toEqual({ asking: [], answered: [] });
  expect(askingIn([row()], waiting)).toEqual([]);
  const next = row({ widgetContext: { questionPrompt: "Which size?" } });
  expect(askingIn([next], waiting)).toEqual(["asking"]);
});

it("forgets an answered request and skips archived sessions and drafts", () => {
  const waiting: Waiting = new Map();
  const [{ request }] = newListedRequests([row()], waiting).asking;
  const over = newListedRequests([row({ needsInput: false, inputKind: undefined })], waiting);
  expect(over.answered).toEqual([request]);
  expect(waiting.size).toBe(0);
  expect(askingIn([row()], waiting)).toEqual(["asking"]);
  expect(askingIn([row({ archived: true })])).toEqual([]);
  expect(askingIn([row({ draft: true })])).toEqual([]);
  expect(askingIn([row({ orchestrationLeadId: "lead" })])).toEqual([]);
});

it("announces a turn that ends without a tab once, and no result from before the start", () => {
  const followed = new Map<string, string>();
  const results = (...rows: RemoteRailSession[]) => ids(newListedResults(rows, followed, 100));
  expect(results(ended("old", 50), ended("done", 60))).toEqual([]);
  const next = { runId: "run-2" };
  expect(results(ended("old", 50), ended("done", 150, next))).toEqual(["done"]);
  expect(results(ended("old", 50), ended("done", 150, { ...next, updatedAt: 900 }))).toEqual([]);
  expect(results(ended("old", 50), ended("done", 250, { runId: "run-3" }))).toEqual(["done"]);
});

it("waits with the result while the turn is not really over, and skips stopped ones", () => {
  const followed = new Map<string, string>();
  const waiting = { kind: "delegated" as const, count: 1, since: 1 };
  const results = (one: RemoteRailSession) => ids(newListedResults([one], followed, 100));
  expect(results({ ...ended("s", 150), fresh: false })).toEqual([]);
  expect(results({ ...ended("s", 150), delegatedRunning: true })).toEqual([]);
  expect(results(ended("s", 150, { status: "running" }))).toEqual([]);
  expect(results(ended("s", 150, { waiting }))).toEqual([]);
  expect(results(ended("s", 150))).toEqual(["s"]);
  const stopped = { runId: "2", widgetContext: { failureCategory: "stopped" as const } };
  expect(results(ended("s", 250, stopped))).toEqual([]);
  expect(results(ended("s", 350, { runId: "3", status: "interrupted" }))).toEqual([]);
  // A crew runs this one for itself; its own surfaces report it.
  expect(results(ended("s", 450, { runId: "4", crewRunId: "run" }))).toEqual([]);
  // An inbox discussion's answer shows on its item.
  expect(results(ended("s", 550, { runId: "5", inboxAsk: "jira:SHOP-1" }))).toEqual([]);
  // A retry is news while the turn still runs, once.
  const retry = ended("s", 650, { status: "running", issue: "retrying", issueTurnId: "u" });
  expect(results(retry)).toEqual(["s"]);
  expect(results(retry)).toEqual([]);
});

it("tries to announce every listed session, and counts the unopened in the primary window", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const later = Date.now() + 60_000;
  const local = [
    ended("done", later),
    ended("failed", later, { issue: "failed", issueMessage: "Boom" }),
    { ...row({ id: "asking" }), project: "/shop" },
    { ...row({ id: "elsewhere" }), project: "/shop" },
    ended("tab", later),
  ];
  const agent = (id: string, ownerWindowLabel?: string) => ({ id, ownerWindowLabel }) as LiveAgent;
  const agents = [agent("done"), agent("asking"), agent("elsewhere", "window-3")];
  const unseen = new Set(["done"]);
  const remote: RemoteRailSession[] = [];
  const focus = () => undefined;
  function Probe({ rows }: { rows: RemoteRailSession[] }) {
    useLiveAgentAnnouncements({
      onFocusOwnedApprovalSession: focus,
      listedRemoteSessions: remote,
      unopenedRemote: remote,
      listedLocalSessions: rows,
      unopenedLocal: rows.filter(({ session }) => session.id !== "tab"),
      otherWindowAgents: agents,
      unseenFinishedIds: unseen,
    });
    return null;
  }
  const told = (mock: { mock: { calls: { id: string }[][] } }) =>
    mock.mock.calls.map(([session]) => session?.id);
  const counted = () => unopenedAttention([]).map((session) => session.id);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe, { rows: local })));
    // The same list read again says nothing new.
    await act(async () => root.render(createElement(Probe, { rows: [...local] })));
    await act(async () => vi.advanceTimersByTime(5_000));
    // Whether the tab spoke first is for the shared record to say.
    expect(told(announced.announceSessionFinished)).toEqual(["done", "tab"]);
    expect(told(announced.announceSessionIssue)).toEqual(["failed"]);
    expect(told(announced.announceSessionRequest)).toEqual(["asking", "elsewhere"]);

    expect(counted()).toEqual([]);
    // The primary window closed and this one took over; no list changed.
    await act(async () => windows.changed!({ payload: windows.label }));
    expect(counted()).toEqual(["done", "asking"]);
    await act(async () => root.unmount());
    expect(counted()).toEqual([]);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
