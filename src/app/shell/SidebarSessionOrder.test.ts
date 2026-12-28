// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberRemoteSession } from "../../features/connections/model/connections";
import { projectlessMachineProject } from "../../features/connections/model/sessionMachineTarget";
import { clearComposerDraft, setComposerDraft } from "../../features/sessions/model/draftCache";
import { globalSessionListPrefs } from "../../features/sessions/model/globalSessionSections";
import { formatSessionTitle, HARNESS_TITLE } from "../../features/sessions/model/session";
import * as reactiveReads from "../../features/sessions/model/reactiveReads";
import { loadSessionFolders } from "../../features/sessions/model/sessionFolders";
import { Sidebar } from "./Sidebar";
import {
  computeSessionWaits,
  useSessionRowStatus,
} from "../workspace/derived/useSessionStatusSets";

vi.mock("../../features/source-control/hooks/useProjectDiffStats", () => ({
  useProjectDiffStats: vi.fn(() => null),
  useProjectsDiffStats: vi.fn(() => []),
}));
vi.mock("../../features/source-control/hooks/useProjectWorktrees", () => ({
  useProjectWorktrees: () => ({ data: undefined, refresh: async () => false }),
}));
vi.mock("../../features/source-control/hooks/useGitFileStatuses", () => ({
  useGitFileStatuses: () => ({ files: new Map(), dirs: new Map() }),
}));
vi.mock("./SidebarUpdate", () => ({ SidebarUpdateFooter: () => null }));
vi.mock("../../features/files/ui/FileTree", () => ({ FileTree: () => null }));
vi.mock("../../platform/tauri/clipboard", () => ({
  copyText: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../features/projects/model/projectData", () => ({
  projectSessionCount: vi.fn(async () => 0),
}));

const CWD = "/workspace/project";

let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof Sidebar>;

function session(id: string, updatedAt: number) {
  return {
    id,
    cwd: CWD,
    harness: "codex" as const,
    model: "",
    runtimeMode: "supervised" as const,
    title: formatSessionTitle("codex", `Conversation ${id}`),
    createdAt: updatedAt,
    updatedAt,
  };
}

const render = () => act(() => root.render(createElement(Sidebar, props)));
const order = () =>
  [...container.querySelectorAll<HTMLElement>("[data-session-card]")].map(
    (card) => card.dataset.sessionCard,
  );

function activeProviderDetail() {
  const select = container.querySelector<HTMLButtonElement>('[data-session-select="alpha"]')!;
  act(() => select.focus());
  const detail = document.getElementById(select.getAttribute("aria-describedby") ?? "");
  expect(detail?.getAttribute("role")).toBe("tooltip");
  const icon = detail?.querySelector('[data-provider-active="true"]');
  // The provider name the icon gives screen readers when a model replaces it, and the visible text.
  return [icon?.getAttribute("aria-label") ?? null, icon?.closest("li")?.textContent];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
  props = {
    cwd: CWD,
    open: true,
    sessions: [],
    busySessionIds: new Set(),
    approvalSessionIds: new Set(),
    activeSessionId: "other",
    status: "idle",
    pending: false,
    tab: "sessions",
    filesSearchOpen: false,
    onSelectSession: vi.fn(),
    onRenameSession: vi.fn(),
    onOpenFile: vi.fn(),
    onTabChange: vi.fn(),
    onFilesSearchOpenChange: vi.fn(),
  };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("updates matching title text without resolving the retained row's model again", async () => {
  const resolve = vi.spyOn(reactiveReads, "useResolvedModelName");
  props.sessions = [session("alpha", 100)];
  render();
  const select = container.querySelector<HTMLButtonElement>('[data-session-select="alpha"]')!;
  const title = select.querySelector<HTMLElement>("[data-clamped]")!;
  const nativeTooltip = title.getAttribute("title");
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Search sessions"]')!.click(),
  );
  const field = container.querySelector<HTMLInputElement>('input[placeholder="Search…"]')!;
  async function type(query: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, query);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await type("alp");
  expect(title.querySelector("[data-match]")?.textContent).toBe("alp");
  resolve.mockClear();
  await type("alpha");
  expect(title.querySelector("[data-match]")?.textContent).toBe("alpha");
  expect(title.textContent).toBe("Conversation alpha");
  expect(title.getAttribute("title")).toBe(nativeTooltip);
  expect(resolve).not.toHaveBeenCalled();
});

it("resolves only the current provider's model and keeps a handoff without a model on its provider label", async () => {
  const resolve = vi
    .spyOn(reactiveReads, "useResolvedModelName")
    .mockImplementation((harness, model) => (harness ? `${harness}/${model}` : undefined));
  const base = { ...session("alpha", 100), model: "saved-model" };
  props.sessions = [base];
  await act(async () => root.render(createElement(Sidebar, props)));
  expect(activeProviderDetail()).toEqual(["Codex", "codex/saved-model"]);
  const history = {
    providers: ["codex", "claude"] as ("codex" | "claude")[],
    activeHarness: "claude" as const,
  };
  props.sessions = [{ ...base, providerHistory: history }];
  await act(async () => root.render(createElement(Sidebar, props)));
  expect(activeProviderDetail()).toEqual([null, HARNESS_TITLE.claude]);
  resolve.mockClear();
  props.sessions = [{ ...base, providerHistory: { ...history, activeModel: "submitted-model" } }];
  await act(async () => root.render(createElement(Sidebar, props)));
  expect(activeProviderDetail()).toEqual(["Claude Code", "submitted-model"]);
  // The session's own model belongs to the provider it was handed off from.
  expect(resolve).toHaveBeenCalled();
  expect(resolve.mock.calls.every(([harness]) => harness === undefined)).toBe(true);
});

// A submitted turn records its model's display name, which is no model id: resolving it as one
// fell back to the provider's default model, so a Haiku chat was listed as Opus.
it.each([
  ["claude", "Haiku 5.5", "Haiku 5.5"],
  ["claude", "Claude Haiku 4.5", "Claude Haiku 4.5"],
  ["codex", "GPT-6.2-Sol", "GPT-6.2-Sol"],
  ["codex", "Retired Model 1", "Retired Model 1"],
] as const)("names the model a submitted %s turn ran on: %s", async (harness, recorded, label) => {
  props.sessions = [
    {
      ...session("alpha", 100),
      harness: "codex",
      model: "codex:gpt-6.2-sol",
      providerHistory: { providers: [harness], activeHarness: harness, activeModel: recorded },
    },
  ];
  await act(async () => root.render(createElement(Sidebar, props)));
  expect(activeProviderDetail()).toEqual([HARNESS_TITLE[harness], label]);
});

it("only watches scrolling during a pending or open row detail", () => {
  vi.useFakeTimers();
  props.sessions = [session("first", 100)];
  render();
  const watch = vi.spyOn(document, "addEventListener");
  props.sessions = [...props.sessions, session("second", 110)];
  render();
  const scrollWatches = () =>
    watch.mock.calls.filter(([name, , capture]) => name === "scroll" && capture === true);
  expect(scrollWatches()).toHaveLength(0);
  const row = container.querySelector<HTMLElement>('[data-session-card="second"]')!;
  const select = row.querySelector<HTMLButtonElement>("[data-session-select]")!;
  const scroller = container.querySelector<HTMLElement>(".sidebar-session-scroll")!;
  act(() => row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
  expect(scrollWatches()).toHaveLength(1);
  act(() => scroller.dispatchEvent(new Event("scroll")));
  act(() => vi.advanceTimersByTime(700));
  expect(select.hasAttribute("aria-describedby")).toBe(false);
  act(() => select.focus());
  expect(select.hasAttribute("aria-describedby")).toBe(true);
  act(() => scroller.dispatchEvent(new Event("scroll")));
  expect(select.hasAttribute("aria-describedby")).toBe(true);
  act(() => select.blur());
  expect(select.hasAttribute("aria-describedby")).toBe(false);
});

it("moves rows as their status changes and reports the same keyboard order", () => {
  const now = Date.now();
  props.sessions = [
    session("history", now - 40_000),
    session("done", now - 30_000),
    session("working", now - 50_000),
    { ...session("failed", now - 60_000), issue: "failed" },
    session("input", now - 70_000),
  ];
  props.busySessionIds = new Set(["working"]);
  props.approvalSessionIds = new Set(["input"]);
  props.unseenFinishedIds = new Set(["done"]);
  props.onSessionNavigationOrder = vi.fn();
  render();
  expect(order()).toEqual(["input", "failed", "done", "working", "history"]);
  expect(props.onSessionNavigationOrder).toHaveBeenLastCalledWith(
    order().map((id) => ({ id, cwd: props.cwd })),
  );
  props.approvalSessionIds = new Set(["history"]);
  props.unseenFinishedIds = new Set(["done", "input"]);
  render();
  expect(order()).toEqual(["history", "failed", "done", "input", "working"]);
  expect(props.onSessionNavigationOrder).toHaveBeenLastCalledWith(
    order().map((id) => ({ id, cwd: props.cwd })),
  );
});

it("keeps a completed row in place while it is open, then returns it to recency", () => {
  props.sessions = [session("history", 100), session("done", 200), session("older-done", 50)];
  props.unseenFinishedIds = new Set(["done", "older-done"]);
  props.onSessionNavigationOrder = vi.fn();
  render();
  expect(order()).toEqual(["done", "older-done", "history"]);
  props = { ...props, activeSessionId: "done", unseenFinishedIds: new Set(["older-done"]) };
  render();
  expect(order()).toEqual(["done", "older-done", "history"]);
  expect(props.onSessionNavigationOrder).toHaveBeenLastCalledWith(
    order().map((id) => ({ id, cwd: props.cwd })),
  );
  props = { ...props, activeSessionId: "history" };
  render();
  expect(order()).toEqual(["older-done", "done", "history"]);
});

it("keeps an unsent draft lifted when opened", async () => {
  const now = Date.now();
  props.sessions = [
    session("newest", now - 10_000),
    session("middle", now - 20_000),
    session("typed", now - 30_000),
  ];
  render();
  await act(async () => setComposerDraft("typed", "half a thought"));
  expect(order()).toEqual(["typed", "newest", "middle"]);
  props = { ...props, activeSessionId: "typed" };
  render();
  expect(order()).toEqual(["typed", "newest", "middle"]);
  await act(async () => clearComposerDraft("typed"));
});

it("does not mark or lift a local row from another device's unsentDraft", () => {
  props.sessions = [session("newest", 300), { ...session("mobile-draft", 100), unsentDraft: true }];
  props = { ...props, activeSessionId: "mobile-draft" };
  render();
  expect(order()).toEqual(["newest", "mobile-draft"]);
  // Switching away must not turn the empty local row into a Draft.
  props = { ...props, activeSessionId: "newest" };
  render();
  expect(order()).toEqual(["newest", "mobile-draft"]);
  expect(container.textContent).not.toContain("Draft");
});

it("keeps unpinned rows in recency order when one is dropped between them", () => {
  vi.useFakeTimers();
  // An order saved by an earlier drag no longer freezes the list.
  localStorage.setItem("bycoda.sessionOrder", JSON.stringify({ [CWD]: { loose: ["c", "a"] } }));
  props.sessions = [session("a", 3000), session("b", 2000), session("c", 1000)];
  render();
  expect(order()).toEqual(["a", "b", "c"]);
  const card = (id: string) => container.querySelector<HTMLElement>(`[data-session-card="${id}"]`)!;
  const from = card("c");
  from.setPointerCapture = vi.fn();
  from.releasePointerCapture = vi.fn();
  card("a").getBoundingClientRect = () => new DOMRect(0, 100, 200, 40);
  const scroller = container.querySelector<HTMLElement>(".sidebar-session-scroll")!;
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 300, 600);
  const emit = (target: EventTarget, type: string, y: number) =>
    act(() => {
      target.dispatchEvent(
        new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX: 50, clientY: y }),
      );
    });
  emit(from, "pointerdown", 300);
  emit(window, "pointermove", 104);
  emit(window, "pointerup", 104);
  expect(order()).toEqual(["a", "b", "c"]);
  expect(loadSessionFolders(CWD)).toEqual([]);
});

it("moves a bound Host row into Working and back when its desktop tab runs", () => {
  const cwd = "remote://mac/repo";
  const now = Date.now();
  const rows = [session("idle", now), { ...session("host", now - 1000), cwd }];
  function AllSessions({ running }: { running: boolean }) {
    const status = useSessionRowStatus(
      new Set(running ? ["shell"] : []),
      new Set(),
      new Map(),
      [],
      [],
      new Set(),
      new Set(),
    );
    return createElement(Sidebar, {
      ...props,
      cwd,
      activeSessionId: "shell",
      liveAgents: running
        ? [
            {
              id: "shell",
              cwd,
              harness: "codex",
              title: "Turn",
              activity: "Working",
              done: false,
              needsApproval: false,
              startedAt: now - 330_000,
            },
          ]
        : [],
      lastSessionsOpen: true,
      lastSessionsData: { rows, loading: false, error: null, refresh: vi.fn() },
      busySessionIds: status.busy,
      approvalSessionIds: status.approval,
    });
  }
  rememberRemoteSession("shell", "host");
  try {
    act(() => root.render(createElement(AllSessions, { running: true })));
    expect(order()).toEqual(["host", "idle"]);
    const badge = () =>
      container.querySelector('[data-session-card="host"] [data-session-working-badge]');
    expect(badge()).not.toBeNull();
    expect(badge()?.textContent).toContain("5m");
    act(() => root.render(createElement(AllSessions, { running: false })));
    // The finished turn is unseen, so the row leads as Done.
    expect(order()).toEqual(["host", "idle"]);
    expect(badge()).toBeNull();
  } finally {
    act(() => rememberRemoteSession("shell", undefined));
  }
});

it("shows standalone remote work, questions and unseen completions until read", () => {
  const project = projectlessMachineProject("mac").key;
  const now = Date.now();
  const waiting = (id: string) =>
    id === "commands" || id === "delegated"
      ? { kind: id as "commands" | "delegated", count: 1 }
      : undefined;
  const listed = ["work", "commands", "delegated", "ask", "done", "bound"].map((id) => ({
    project,
    fresh: true,
    session: {
      ...session(id, now),
      projectId: "p",
      revision: 1,
      status: ["work", "commands", "delegated"].includes(id)
        ? ("running" as const)
        : ("idle" as const),
      waiting: waiting(id),
      needsInput: id === "ask",
      inputKind: id === "ask" ? ("question" as const) : undefined,
      widgetContext: id === "work" ? { startedAt: now - 150_000 } : undefined,
    },
  }));
  function Standalone({ read }: { read: boolean }) {
    const status = useSessionRowStatus(
      new Set(),
      new Set(),
      computeSessionWaits([], listed),
      [],
      listed,
      new Set(read ? [] : ["shell"]),
      new Set(read ? [] : ["done"]),
    );
    return createElement(Sidebar, {
      ...props,
      cwd: "~",
      lastSessionsRemoteRows: listed,
      busySessionIds: status.busy,
      approvalSessionIds: status.approval,
      unseenFinishedIds: status.done,
      sessionWaits: status.waits,
    });
  }
  const card = (id: string) => container.querySelector(`[data-session-card="${id}"]`);
  rememberRemoteSession("shell", "bound");
  try {
    act(() => root.render(createElement(Standalone, { read: false })));
    // The turn that runs commands works, as its row says; the one with only subagents waits.
    expect(container.querySelector("[data-workspace-working-count]")?.textContent).toBe("2");
    expect(card("work")?.querySelector("[data-session-working-badge]")?.textContent).toContain(
      "2m",
    );
    expect(card("ask")?.textContent).toContain("Question");
    for (const id of ["bound", "done"]) expect(card(id)?.textContent).toContain("Done");
    act(() => root.render(createElement(Standalone, { read: true })));
    for (const id of ["bound", "done"]) expect(card(id)?.textContent).not.toContain("Done");
  } finally {
    act(() => rememberRemoteSession("shell", undefined));
  }
});

it("keeps remote rows with only another device's unsentDraft idle until this computer holds a draft", async () => {
  const now = Date.now();
  const MAC = "remote://mac/repo";
  const remoteOnly = {
    ...session("mac-draft", now - 20_000),
    cwd: MAC,
    unsentDraft: true,
  };
  const recentLocal = session("recent-local", now - 1_000);
  props = {
    ...props,
    lastSessionsOpen: true,
    activeSessionId: "recent-local",
    lastSessionsData: {
      rows: [recentLocal, remoteOnly],
      loading: false,
      error: null,
      refresh: vi.fn(),
    },
  };
  render();
  expect(order()).toEqual(["recent-local", "mac-draft"]);
  const statusText = (id: string) =>
    container.querySelector<HTMLElement>(`[data-session-card="${id}"] .session-row-status-label`)
      ?.textContent;
  expect(statusText("mac-draft")).toBeUndefined();

  // Selecting the remote row without a local draft keeps it idle and does not reorder rows.
  rememberRemoteSession("shell-mac", "mac-draft");
  props = { ...props, cwd: MAC, activeSessionId: "shell-mac" };
  render();
  expect(order()).toEqual(["recent-local", "mac-draft"]);
  expect(statusText("mac-draft")).toBeUndefined();

  // Once this computer holds a local draft in that bound tab, it lifts and uses the Draft label.
  await act(async () => setComposerDraft("shell-mac", "Local reply in progress"));
  expect(order()).toEqual(["mac-draft", "recent-local"]);
  expect(statusText("mac-draft")).toBeUndefined();
  props = { ...props, cwd: CWD, activeSessionId: "recent-local" };
  render();
  expect(order()).toEqual(["mac-draft", "recent-local"]);
  expect(statusText("mac-draft")).toBe("Draft");

  await act(async () => clearComposerDraft("shell-mac"));
  rememberRemoteSession("shell-mac", undefined);
});

it("keeps stopped rows in recency order and avoids selection-induced reorder or regrouping in All sessions", async () => {
  const now = Date.now();
  const pinned = { ...session("pinned", now - 90_000), pinned: true };
  const newlyWritten = session("new-idle", now - 1_000);
  const stopped = { ...session("stopped", now - 10_000), issue: "stopped" as const };
  const done = session("done", now - 20_000);
  const working = session("working", now - 30_000);
  const localDraft = session("local-draft", now - 40_000);
  const remoteDraft = {
    ...session("remote-draft", now - 50_000),
    cwd: "remote://mac/repo",
    unsentDraft: true,
  };
  await act(async () => setComposerDraft("local-draft", "Draft text"));
  props = {
    ...props,
    lastSessionsOpen: true,
    activeSessionId: "new-idle",
    busySessionIds: new Set(["working"]),
    // Even if a stopped row was transiently present in unseenFinishedIds, it must not outrank newer idle.
    unseenFinishedIds: new Set(["done", "stopped"]),
    lastSessionsData: {
      rows: [pinned, newlyWritten, stopped, done, working, localDraft, remoteDraft],
      loading: false,
      error: null,
      refresh: vi.fn(),
    },
  };
  render();
  // Inbox mode: Pinned, Done, the Working shelf, then local Draft and recency for the rest.
  expect(order()).toEqual([
    "pinned",
    "done",
    "working",
    "local-draft",
    "new-idle",
    "stopped",
    "remote-draft",
  ]);

  // Clicking Stopped keeps exact order; clicking Done keeps it in place while selected.
  props = { ...props, activeSessionId: "stopped", unseenFinishedIds: new Set(["done"]) };
  render();
  expect(order()).toEqual([
    "pinned",
    "done",
    "working",
    "local-draft",
    "new-idle",
    "stopped",
    "remote-draft",
  ]);
  props = { ...props, activeSessionId: "done", unseenFinishedIds: new Set() };
  render();
  expect(order()).toEqual([
    "pinned",
    "done",
    "working",
    "local-draft",
    "new-idle",
    "stopped",
    "remote-draft",
  ]);
  // Leaving Done lets it settle back to recency order.
  props = { ...props, activeSessionId: "new-idle", unseenFinishedIds: new Set() };
  render();
  expect(order()).toEqual([
    "pinned",
    "working",
    "local-draft",
    "new-idle",
    "stopped",
    "done",
    "remote-draft",
  ]);

  // Status grouping: selecting Stopped, Draft or Done never regroups the row.
  globalSessionListPrefs.save({
    view: { groupBy: ["state"], sort: "newest" },
    collapsed: [],
    scopedProjects: [],
  });
  act(() => root.unmount());
  root = createRoot(container);
  props = {
    ...props,
    activeSessionId: "new-idle",
    unseenFinishedIds: new Set(["done"]),
  };
  render();
  const initialStateOrder = order();
  props = { ...props, activeSessionId: "stopped", unseenFinishedIds: new Set(["done"]) };
  render();
  expect(order()).toEqual(initialStateOrder);
  props = { ...props, activeSessionId: "local-draft", unseenFinishedIds: new Set(["done"]) };
  render();
  expect(order()).toEqual(initialStateOrder);
  props = { ...props, activeSessionId: "done", unseenFinishedIds: new Set() };
  render();
  expect(order()).toEqual(initialStateOrder);

  await act(async () => clearComposerDraft("local-draft"));
});

it("does not lift stale failed sessions above recent idle sessions in All sessions when no time filter is active", () => {
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const recentIdle = session("recent-idle", now - 60_000);
  const recentFailed = {
    ...session("recent-failed", now - 2 * 60_000),
    issue: "failed" as const,
  };
  const staleFailed = {
    ...session("stale-failed", now - 10 * DAY),
    issue: "failed" as const,
  };
  props = {
    ...props,
    lastSessionsOpen: true,
    activeSessionId: undefined,
    lastSessionsData: {
      rows: [recentIdle, recentFailed, staleFailed],
      loading: false,
      error: null,
      refresh: vi.fn(),
    },
  };
  render();
  expect(order()).toEqual(["recent-failed", "recent-idle", "stale-failed"]);
});
