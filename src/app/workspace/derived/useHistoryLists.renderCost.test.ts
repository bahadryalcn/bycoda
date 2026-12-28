// @vitest-environment happy-dom
import { act, createElement, Profiler, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../../features/sessions/data/sessionStore";
import { historyWithLiveSessions } from "../../../features/sessions/data/sessionHistory";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { newTab } from "../../../features/workspace/model/layout";
import { useHistoryRefresh } from "../sessions/useHistoryRefresh";
import { useHistoryLists } from "./useHistoryLists";
import { useRailSessionLists } from "./useRailSessionLists";
import { useSessionRankSignals } from "../../../features/sessions/hooks/useSessionRankSignals";
import { useSavedDraftProjection } from "../../../features/sessions/ui/useSavedDraftProjection";

const PROJECT = "/workspace/main-repo";
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

const hostMock = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  return {
    indexed: true,
    rows: [] as SessionSummary[],
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit() {
      for (const listener of Array.from(listeners)) listener();
    },
    reset() {
      this.indexed = true;
      this.rows = [];
      listeners.clear();
    },
  };
});

const draftMock = vi.hoisted(() => {
  const ids = new Set<string>();
  const texts = new Map<string, string>();
  const presenceListeners = new Set<() => void>();
  const draftListeners = new Set<(sessionId: string) => void>();
  let hasDraftChecks = 0;
  let draftOfCalls = 0;
  return {
    ids,
    texts,
    get hasDraftChecks() {
      return hasDraftChecks;
    },
    get draftOfCalls() {
      return draftOfCalls;
    },
    resetCounts() {
      hasDraftChecks = 0;
      draftOfCalls = 0;
    },
    reset() {
      ids.clear();
      texts.clear();
      presenceListeners.clear();
      draftListeners.clear();
      hasDraftChecks = 0;
      draftOfCalls = 0;
    },
    hasUnsentComposerDraft(id: string) {
      hasDraftChecks += 1;
      return ids.has(id);
    },
    subscribeComposerDraftPresence(listener: () => void) {
      presenceListeners.add(listener);
      return () => presenceListeners.delete(listener);
    },
    emitPresence() {
      for (const listener of Array.from(presenceListeners)) listener();
    },
    subscribeComposerDrafts(listener: (sessionId: string) => void) {
      draftListeners.add(listener);
      return () => draftListeners.delete(listener);
    },
    emitDraftChange(sessionId: string, text: string) {
      texts.set(sessionId, text);
      for (const listener of Array.from(draftListeners)) listener(sessionId);
    },
    composerDraftOf(sessionId: string) {
      draftOfCalls += 1;
      return {
        text: texts.get(sessionId) ?? "",
        mcpTags: [],
        attachments: [],
      };
    },
  };
});

vi.mock("../../../features/sessions/data/sessionStore", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../features/sessions/data/sessionStore")>();
  return {
    ...actual,
    listSessionsByProject: vi.fn(async () => hostMock.rows.map((row) => ({ ...row }))),
  };
});

vi.mock("../../../features/sessions/data/sessionListFeed", () => ({
  watchSessionListFeed: () => () => {},
}));

vi.mock("../../../features/connections/public/localHost", () => ({
  localHostIndexed: () => hostMock.indexed,
  subscribeLocalHost: (listener: () => void) => hostMock.subscribe(listener),
}));

vi.mock("../../../features/sessions/model/draftCache", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../features/sessions/model/draftCache")>();
  return {
    ...actual,
    hasUnsentComposerDraft: (id: string) => draftMock.hasUnsentComposerDraft(id),
    subscribeComposerDraftPresence: (listener: () => void) =>
      draftMock.subscribeComposerDraftPresence(listener),
    subscribeComposerDrafts: (listener: (sessionId: string) => void) =>
      draftMock.subscribeComposerDrafts(listener),
    composerDraftOf: (id: string) => draftMock.composerDraftOf(id),
  };
});

vi.mock("../../../features/sessions/data/composerDraftStore", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../../features/sessions/data/composerDraftStore")>();
  return {
    ...actual,
    composerDraftsLoaded: () => true,
    subscribeComposerDraftLoadState: () => () => {},
  };
});

function makeSummary(index: number, cwd: string): SessionSummary {
  const ts = NOW - index * 60_000;
  return {
    id: `hist-${cwd}-${index}`,
    cwd,
    harness: index % 2 === 0 ? "codex" : "claude",
    model: "gpt-5.4",
    runtimeMode: "supervised",
    title: `Conversation ${index}`,
    createdAt: ts,
    updatedAt: ts,
    lastActivityAt: ts,
    pinned: index < 5,
    branch: "main",
    repo: "main-repo",
  };
}

function makeLargeHistory(
  projectCount = 1000,
  otherProjects = 9,
  perOther = 120,
): SessionSummary[] {
  const rows: SessionSummary[] = [];
  for (let i = 0; i < projectCount; i += 1) rows.push(makeSummary(i, PROJECT));
  for (let p = 0; p < otherProjects; p += 1) {
    const cwd = `/workspace/other-repo-${p}`;
    for (let i = 0; i < perOther; i += 1) rows.push(makeSummary(i, cwd));
  }
  return rows;
}

function makeSessions(count: number): Session[] {
  return Array.from({ length: count }, (_, i) => ({
    ...newSession(
      i % 2 === 0 ? "codex" : "claude",
      i < 10 ? PROJECT : `/workspace/other-repo-${i % 9}`,
    ),
    id: `open-${i}`,
    title: `Open ${i}`,
  }));
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  hostMock.reset();
  draftMock.reset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("avoids root workspace re-render storm on unchanged Host history refreshes", async () => {
  const initialHistory = makeLargeHistory(1000, 9, 120);
  const projectRows = initialHistory.filter((row) => row.cwd === PROJECT);
  hostMock.rows = projectRows;
  const sessions = makeSessions(40);
  const tabs = [newTab("open-0")];
  const emptySet = new Set<string>();
  const emptyMap = new Map();
  const emptyArr: never[] = [];
  const emptyObj = {};
  const unopenedLocal = Array.from({ length: 400 }, (_, i) => ({
    project: i % 2 ? PROJECT : `/workspace/other-repo-${i % 9}`,
    fresh: true,
    session: {
      id: `host-${i}`,
      projectId: "p",
      revision: 1,
      status: i % 20 ? ("idle" as const) : ("running" as const),
      updatedAt: NOW - i,
      title: `Host ${i}`,
      harness: "codex" as const,
    },
  }));
  const projectBranches = { current: "main" } as Parameters<
    typeof useHistoryLists
  >[0]["projectBranches"];

  let commits = 0;
  let latestRecentSessions: unknown;
  let latestSidebarHistory: SessionSummary[] = [];

  function WorkspaceProbe() {
    const [history, setHistory] = useState<SessionSummary[]>(initialHistory);
    const [loadedProjects, setLoadedProjects] = useState<ReadonlySet<string>>(
      () => new Set([PROJECT]),
    );
    const loadedProjectsRef = useRef(loadedProjects);
    loadedProjectsRef.current = loadedProjects;
    const sidebarCwdRef = useRef(PROJECT);
    const [, setHistoryErrorCwd] = useState<string | null>(null);
    const tabProjectsRef = useRef(new Map<string, string>());

    useHistoryRefresh({
      sidebarCwd: PROJECT,
      sidebarCwdRef,
      loadedProjectsRef,
      setHistory,
      setLoadedProjects,
      setHistoryErrorCwd,
    });

    const lists = useHistoryLists({
      history,
      sessions,
      sidebarCwd: PROJECT,
      projectBranches,
      orchestrationRuns: emptyArr,
      unopenedRemote: emptyArr,
      otherWindowAgents: emptyArr,
      sessionWaits: emptyMap,
    });
    const rail = useRailSessionLists({
      sessions,
      unseenFinishedIds: emptySet,
      sessionWaits: emptyMap,
      unopenedRemote: emptyArr,
      unopenedLocal,
      hostUnseenFinishedIds: emptySet,
      history,
      deckProjectTabs: tabs,
      dirtyFiles: emptySet,
      pendingWindowMoves: emptyObj,
      windowTransferPending: false,
      movingWindows: emptySet,
      tabProjectsRef,
    });
    latestSidebarHistory = lists.sidebarHistory;
    latestRecentSessions = rail.recentSessions;
    return null;
  }

  await act(async () => {
    root.render(
      createElement(
        Profiler,
        {
          id: "workspace-refresh",
          onRender: () => {
            commits += 1;
          },
        },
        createElement(WorkspaceProbe),
      ),
    );
    await Promise.resolve();
    await Promise.resolve();
  });

  const beforeRecent = latestRecentSessions;
  const beforeSidebar = latestSidebarHistory;
  commits = 0;
  let recentChanges = 0;

  for (let i = 0; i < 20; i += 1) {
    await act(async () => {
      hostMock.emit();
      await Promise.resolve();
      await Promise.resolve();
    });
    if (latestRecentSessions !== beforeRecent) recentChanges += 1;
  }
  expect(commits).toBe(0);
  expect(recentChanges).toBe(0);
  expect(latestSidebarHistory).toBe(beforeSidebar);
});

it("keeps historyWithLiveSessions fast across unrelated session updates under large history", () => {
  const history = makeLargeHistory(1500, 9, 150);
  let sessions = makeSessions(50);
  const git = { branch: "main", repo: "main-repo" };
  const drafts = new Set<string>();

  const first = historyWithLiveSessions(history, sessions, PROJECT, git, [], drafts);
  const start = performance.now();
  let sameRefCount = 0;
  for (let i = 0; i < 50; i += 1) {
    // Update an idle session in another project (or hidden boot hydration).
    const next = [...sessions];
    next[20] = { ...next[20], title: `Hydrated ${i}` };
    sessions = next;
    const projected = historyWithLiveSessions(history, sessions, PROJECT, git, [], drafts);
    if (projected === first) sameRefCount += 1;
  }
  const elapsedMs = performance.now() - start;

  expect(sameRefCount).toBe(50);
  expect(elapsedMs).toBeLessThan(150);
});

it("coalesces draft-presence bursts during large hydration without O(N*M) scans", async () => {
  const sidebarRows = Array.from({ length: 1500 }, (_, i) => ({
    id: `row-${i}`,
    cwd: PROJECT,
  }));
  const emptyRows: { id: string; cwd: string }[] = [];
  const openSessions = makeSessions(50);
  const history = makeLargeHistory(300, 3, 50);
  const emptySet = new Set<string>();
  const emptyMap = new Map();
  const emptyArr: never[] = [];
  const projectBranches = { current: "main" } as Parameters<
    typeof useHistoryLists
  >[0]["projectBranches"];

  let commits = 0;
  let lastDraftCount = 0;

  function DraftBurstProbe() {
    const rank = useSessionRankSignals(sidebarRows, emptySet, "row-0");
    // Mirrors Sidebar's second useSessionRankSignals call when lastSessionsOpen is false.
    useSessionRankSignals(emptyRows, emptySet, null);
    useHistoryLists({
      history,
      sessions: openSessions,
      sidebarCwd: PROJECT,
      projectBranches,
      orchestrationRuns: emptyArr,
      unopenedRemote: emptyArr,
      otherWindowAgents: emptyArr,
      sessionWaits: emptyMap,
    });
    lastDraftCount = rank.draftIds.size;
    return null;
  }

  await act(async () => {
    root.render(
      createElement(
        Profiler,
        {
          id: "draft-burst",
          onRender: () => {
            commits += 1;
          },
        },
        createElement(DraftBurstProbe),
      ),
    );
  });

  commits = 0;
  draftMock.resetCounts();

  await act(async () => {
    for (let i = 0; i < 120; i += 1) {
      draftMock.ids.add(`row-${i * 5}`);
      if (i < 20) draftMock.ids.add(`open-${i}`);
      draftMock.emitPresence();
    }
  });
  expect(lastDraftCount).toBe(120);
  expect(commits).toBeLessThanOrEqual(2);
  expect(draftMock.hasDraftChecks).toBeLessThan(10_000);
});

it("does not wake hidden tabs' useSavedDraftProjection on keystrokes in another tab", async () => {
  const hiddenIds = Array.from({ length: 20 }, (_, i) => `hidden-${i}`);

  function HiddenPane({ sessionId, hasBlock }: { sessionId: string; hasBlock: boolean }) {
    useSavedDraftProjection(
      sessionId,
      hasBlock ? { id: "b1", role: "user", text: "saved", draft: true } : undefined,
    );
    return null;
  }

  function TabsProbe() {
    return createElement(
      "div",
      null,
      hiddenIds.map((id, index) =>
        createElement(HiddenPane, { key: id, sessionId: id, hasBlock: index === 0 }),
      ),
    );
  }

  await act(async () => {
    root.render(createElement(TabsProbe));
  });

  draftMock.resetCounts();
  await act(async () => {
    for (let i = 0; i < 100; i += 1) {
      draftMock.emitDraftChange("active-tab", `typing ${i}`);
    }
  });
  expect(draftMock.draftOfCalls).toBe(0);
});
