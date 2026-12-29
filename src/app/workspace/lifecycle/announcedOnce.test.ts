// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostSessionSummary } from "../../../features/connections/model/protocol";
import type { RemoteRailSession } from "../../../features/connections/model/remoteRailSessions";
import { sharedLocks } from "../../../features/notifications/model/sharedLocks.test-support";
import { newSession, type Session } from "../../../features/sessions/model/session";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (command: string, _args?: { sessionId?: string; body?: string }) =>
    command === "notification_permission" ? "granted" : true,
  ),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("./usePrimaryWorkspaceWindow", () => ({ usePrimaryWorkspaceWindow: () => true }));
/** Conversations the Host knows as deleted; no window here deleted one itself. */
const deleted = vi.hoisted(() => new Set<string>());
vi.mock("../../../features/sessions/data/sessionStore", async (original) => ({
  ...(await original<typeof import("../../../features/sessions/data/sessionStore")>()),
  isSessionDeleted: () => false,
  listDeletedSessionIds: async (ids: string[]) => ids.filter((id) => deleted.has(id)),
}));
vi.mock("../../model/useWindowLiveAgents", () => ({
  listenForWindowLiveAgent: async () => () => undefined,
}));

const NOW = 1_800_000_000_000;
const none: never[] = [];
const noIds: ReadonlySet<string> = new Set();
const focus = () => undefined;

/** What one window shows: the Host's list, and the sessions it has loaded. */
type View = { listed?: RemoteRailSession[]; remote?: RemoteRailSession[]; tabs?: Session[] };

/** Opens a window with its own copy of the app's modules, as a webview has. */
async function openWindow(first: View) {
  vi.resetModules();
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const notifications = await import("../../../features/notifications/model/notifications");
  const { useInputNotifications } =
    await import("../../../features/notifications/hooks/useInputNotifications");
  const { useAttentionNotifications } =
    await import("../../../features/notifications/hooks/useAttentionNotifications");
  const { useLiveAgentAnnouncements } = await import("./useLiveAgentAnnouncements");
  notifications.setWindowFocused(false);
  notifications.setNotificationBatchDelay(0);
  await notifications.probeNotificationPermission();
  function Window({ listed = none, remote = none, tabs = none }: View) {
    const unopened = (rows: RemoteRailSession[]) =>
      rows.filter(({ session }) => !tabs.some((tab) => tab.id === session.id));
    useInputNotifications(tabs, undefined);
    useAttentionNotifications(tabs, undefined, listed);
    useLiveAgentAnnouncements({
      onFocusOwnedApprovalSession: focus,
      listedRemoteSessions: remote,
      unopenedRemote: unopened(remote),
      listedLocalSessions: listed,
      unopenedLocal: unopened(listed),
      otherWindowAgents: none,
      unseenFinishedIds: noIds,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (view: View) => act(async () => root.render(createElement(Window, view)));
  await show(first);
  return { show, close: () => act(async () => root.unmount()) };
}

const row = (patch: Partial<HostSessionSummary>, project = "/shop"): RemoteRailSession => ({
  project,
  fresh: true,
  session: {
    id: "s",
    projectId: "shop",
    revision: 1,
    runId: "run",
    status: "running",
    updatedAt: NOW,
    title: "Shop",
    harness: "claude",
    ...patch,
  },
});
const running = (runId = "run") => row({ runId });
const ended = (at = NOW + 5_000, runId = "run") =>
  row({ runId, status: "idle", lastActivityAt: at, widgetContext: { completedAt: at } });
/** As a Host lists an end whose time it does not know. */
const endedUntimed = (runId = "run") =>
  row({ runId, status: "idle", lastActivityAt: NOW + 5_000, updatedAt: NOW + 5_000 });
const asking = (questionPrompt = "Which colour?", project = "/shop", runId = "run") =>
  row(
    { runId, needsInput: true, inputKind: "question", widgetContext: { questionPrompt } },
    project,
  );

const tab = (patch: Partial<Session> = {}): Session => ({
  ...newSession("claude", "/shop"),
  id: "s",
  busy: true,
  blocks: [{ id: "u", role: "user", text: "go", startedAt: NOW }],
  ...patch,
});
const endedTab = () =>
  tab({
    busy: false,
    blocks: [
      { id: "u", role: "user", text: "go", startedAt: NOW, durationMs: 5_000 },
      { id: "a", role: "assistant", text: "All green" },
    ],
  });
const askingTab = (requestId = 7, title = "Which colour?") =>
  tab({ pendingQuestion: { requestId, title, questions: [] } });

/** Bodies of the banners, once every delay and batch has passed. */
async function banners() {
  await vi.advanceTimersByTimeAsync(5_000);
  return invoke.mock.calls
    .filter(([command]) => command === "show_notification")
    .map(([, args]) => args?.body);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: NOW });
  localStorage.clear();
  localStorage.setItem("bycoda.notifications", "1");
  Object.defineProperty(navigator, "locks", { configurable: true, value: sharedLocks() });
  invoke.mockClear();
  deleted.clear();
});
afterEach(() => {
  Reflect.deleteProperty(navigator, "locks");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("announces a result once, with the reply, when a window has the session loaded", async () => {
  const list = await openWindow({ listed: [running()] });
  const holder = await openWindow({ listed: [running()], tabs: [tab()] });
  await list.show({ listed: [ended()] });
  await holder.show({ listed: [ended()], tabs: [endedTab()] });
  // It lets go of the session before the other window gets to announce.
  await holder.show({ listed: [ended()] });
  expect(await banners()).toEqual(["All green"]);
  // One that starts late has nothing to add either.
  await openWindow({ listed: [ended()] });
  expect(await banners()).toHaveLength(1);
});

it("announces the result of a window that closed or crashed before it could", async () => {
  const list = await openWindow({ listed: [running()] });
  const holder = await openWindow({ listed: [running()], tabs: [tab()] });
  // The list learns of the end first; the window is gone without a word.
  await list.show({ listed: [ended()] });
  await holder.close();
  expect(await banners()).toHaveLength(1);
  await list.show({ listed: [running("run-2")] });
  await list.show({ listed: [ended(NOW + 60_000, "run-2")] });
  expect(await banners()).toHaveLength(2);
});

it("announces a result without an end time from one window, and the next one again", async () => {
  const first = await openWindow({ listed: [running()] });
  const second = await openWindow({ listed: [running()] });
  await first.show({ listed: [endedUntimed()] });
  await second.show({ listed: [endedUntimed()] });
  expect(await banners()).toHaveLength(1);
  await first.show({ listed: [endedUntimed("run-2")] });
  await second.show({ listed: [endedUntimed("run-2")] });
  expect(await banners()).toHaveLength(2);
});

it("announces a result without an end time once when a transcript shows it first", async () => {
  const list = await openWindow({ listed: [running()] });
  const holder = await openWindow({ listed: [running()], tabs: [tab()] });
  const [prompt, reply] = endedTab().blocks;
  const untimed = tab({ busy: false, blocks: [{ ...prompt, durationMs: undefined }, reply] });
  await holder.show({ listed: [running()], tabs: [untimed] });
  await list.show({ listed: [endedUntimed()] });
  // Its own row follows within the other window's delay, and says that no subagent runs.
  await holder.show({ listed: [endedUntimed()], tabs: [untimed] });
  expect(await banners()).toEqual(["All green"]);
});

it.each([
  ["its row is missing", []],
  ["its row knows no end time", [endedUntimed()]],
])("announces a result once when the tab sees the end while %s", async (_, atEnd) => {
  const list = await openWindow({ listed: [running()] });
  const holder = await openWindow({ listed: [running()], tabs: [tab()] });
  await holder.show({ listed: atEnd, tabs: [tab()] });
  await holder.show({ listed: atEnd, tabs: [endedTab()] });
  await list.show({ listed: [endedUntimed()] });
  expect(await banners()).toEqual(["All green"]);
});

it("announces the next result when its row still showed the last run as it started", async () => {
  const window = await openWindow({ listed: [running()], tabs: [tab()] });
  await window.show({ listed: [], tabs: [endedTab()] });
  expect(await banners()).toEqual(["All green"]);
  const [prompt, reply] = endedTab().blocks;
  const next = { id: "u2", role: "user" as const, text: "more", startedAt: NOW + 9_000 };
  const open = [prompt, reply, next];
  const over = [prompt, reply, { ...next, durationMs: 1_000 }];
  await window.show({ listed: [running()], tabs: [tab({ blocks: open })] });
  await window.show({ listed: [], tabs: [tab({ busy: false, blocks: over })] });
  await window.show({ listed: [ended(NOW + 10_000, "run-2")] });
  expect(await banners()).toHaveLength(2);
});

it("announces nothing of a conversation that was deleted during the delay", async () => {
  const window = await openWindow({ listed: [running()] });
  await window.show({ listed: [ended()] });
  deleted.add("s");
  await window.show({ listed: [] });
  expect(await banners()).toEqual([]);
});

it("announces nothing of a conversation that was archived during the delay", async () => {
  const window = await openWindow({ listed: [running()] });
  const archived = (from: RemoteRailSession) => [
    { ...from, session: { ...from.session, archived: true } },
  ];
  await window.show({ listed: [ended()] });
  await window.show({ listed: archived(ended()) });
  // The last thing its row said holds when it leaves the list.
  await window.show({ listed: [] });
  expect(await banners()).toEqual([]);
  await window.show({ listed: [asking("Which size?", "/shop", "run-2")] });
  await window.show({ listed: archived(asking("Which size?", "/shop", "run-2")) });
  expect(await banners()).toEqual([]);
});

it("announces no result of a crew conversation that was unpinned during the delay", async () => {
  const crew = (from: RemoteRailSession, pinned: boolean) => [
    { ...from, session: { ...from.session, crewRunId: "crew", pinned } },
  ];
  const window = await openWindow({ listed: crew(running(), true) });
  await window.show({ listed: crew(ended(), true) });
  await window.show({ listed: crew(ended(), false) });
  expect(await banners()).toEqual([]);
  // Pinned, it is announced.
  await window.show({ listed: crew(ended(NOW + 60_000, "run-2"), true) });
  expect(await banners()).toHaveLength(1);
});

it("announces a result whose row or tab goes away before the list speaks", async () => {
  const window = await openWindow({ listed: [running()] });
  await window.show({ listed: [ended()] });
  await window.show({ listed: [] });
  expect(await banners()).toHaveLength(1);
  await window.show({ listed: [ended()] });
  expect(await banners()).toHaveLength(1);
  // A tab that opened after the end has nothing to say about it.
  await window.show({ listed: [ended(NOW + 60_000, "run-2")] });
  await window.show({ listed: [ended(NOW + 60_000, "run-2")], tabs: [endedTab()] });
  expect(await banners()).toHaveLength(2);
});

it("keeps a turn the owner stopped quiet, also when its row reads as done", async () => {
  const window = await openWindow({ listed: [running()], tabs: [tab()] });
  const [prompt] = endedTab().blocks;
  const notice = {
    id: "n",
    role: "system" as const,
    text: "Stopped",
    notice: "interrupt" as const,
  };
  await window.show({ listed: [ended()], tabs: [tab({ busy: false, blocks: [prompt, notice] })] });
  expect(await banners()).toEqual([]);
});

it("announces the end of a steered turn once", async () => {
  const list = await openWindow({ listed: [running()] });
  const steer = { id: "u2", role: "user" as const, text: "also", continuationOf: "u" };
  const [prompt, reply] = endedTab().blocks;
  const holder = await openWindow({ tabs: [tab()] });
  await holder.show({ tabs: [tab({ busy: false, blocks: [prompt, steer, reply] })] });
  await list.show({ listed: [ended()] });
  expect(await banners()).toEqual(["All green"]);
});

it("announces a remote question without a tab from one window only", async () => {
  const remote = () => [asking(undefined, "remote://env/home/me/shop")];
  await openWindow({ remote: remote() });
  await openWindow({ remote: remote() });
  expect(await banners()).toEqual(["Which colour?"]);
});

it("does not repeat a listed question when its tab opens, closes and opens again", async () => {
  const first = await openWindow({ listed: [asking()] });
  expect(await banners()).toHaveLength(1);
  await first.show({ listed: [asking()], tabs: [askingTab()] });
  await first.show({ listed: [asking()] });
  await first.show({ listed: [asking()], tabs: [askingTab()] });
  expect(await banners()).toHaveLength(1);
  // The next question of the same tab is new.
  await first.show({ listed: [asking()], tabs: [askingTab(8)] });
  expect(await banners()).toHaveLength(2);
});

it("announces a question its tab showed first once, and the same one again after an answer", async () => {
  const list = await openWindow({ listed: [running()] });
  const holder = await openWindow({ tabs: [askingTab()] });
  await list.show({ listed: [asking()] });
  expect(await banners()).toHaveLength(1);
  await holder.show({ tabs: [tab()] });
  await list.show({ listed: [running()] });
  await holder.show({ tabs: [askingTab()] });
  await list.show({ listed: [asking()] });
  expect(await banners()).toHaveLength(2);
});

it("announces the same question of a later run, and one still open after a restart", async () => {
  const list = await openWindow({ listed: [asking()] });
  expect(await banners()).toHaveLength(1);
  // The list missed that it was answered in between.
  await list.show({ listed: [asking(undefined, undefined, "run-2")] });
  expect(await banners()).toHaveLength(2);
  // Closing the app lets go of every lock; what it announced then says nothing about now.
  Object.defineProperty(navigator, "locks", { configurable: true, value: sharedLocks() });
  await openWindow({ listed: [asking()] });
  expect(await banners()).toHaveLength(3);
});

it("does not take a list without the session for an answer", async () => {
  const window = await openWindow({ listed: [asking()] });
  expect(await banners()).toHaveLength(1);
  await window.show({ listed: [] });
  await window.show({ listed: [asking()] });
  expect(await banners()).toHaveLength(1);
  // Seen without the request, it was answered: the same question is a new one.
  await window.show({ listed: [running()] });
  await window.show({ listed: [asking()] });
  expect(await banners()).toHaveLength(2);
});

it("announces the question of a later run that a transcript shows first", async () => {
  const window = await openWindow({ listed: [asking()] });
  expect(await banners()).toHaveLength(1);
  // Every list missed the answer in between.
  await window.show({
    listed: [asking("Which size?", "/shop", "run-2")],
    tabs: [askingTab(12, "Which size?")],
  });
  expect(await banners()).toEqual(["Which colour?", "Which size?"]);
  // Asked in the same words, only the list can tell the runs apart.
  const again = asking("Which size?", "/shop", "run-3");
  await window.show({ listed: [asking("Which size?", "/shop", "run-2")] });
  await window.show({ listed: [again], tabs: [askingTab(12, "Which size?")] });
  expect(await banners()).toHaveLength(3);
});

it("keeps the claim of the next question when a list only now sees the last one answered", async () => {
  const list = await openWindow({ listed: [asking()] });
  expect(await banners()).toHaveLength(1);
  const holder = await openWindow({ tabs: [askingTab()] });
  await holder.show({ tabs: [askingTab(8, "Which size?")] });
  await list.show({ listed: [running()] });
  await list.show({ listed: [asking("Which size?")] });
  expect(await banners()).toEqual(["Which colour?", "Which size?"]);
});

it("prefers a doubled notification to a lost one without locks between windows", async () => {
  Reflect.deleteProperty(navigator, "locks");
  await openWindow({ listed: [asking()] });
  await openWindow({ listed: [asking()] });
  expect(await banners()).toHaveLength(2);
});
