// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  clearComposerDraft,
  getComposerAttachments,
  getComposerDraft,
  markUnsentRow,
  setComposerAttachments,
  setComposerDraft,
  setComposerMcpTags,
} from "../../../features/sessions/model/draftCache";
import {
  newDefaultSession,
  type Attachment,
  type Session,
} from "../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../features/sessions/model/sessionsStore";
import {
  leafIds,
  newTab,
  placePane,
  type WorkspaceTab,
} from "../../../features/workspace/model/layout";
import { normalizeSessionPreview } from "../../../features/workspace/model/sessionPreview";
import { useOpenSessionActions, type OpenSessionActionsDeps } from "./useOpenSessionActions";
import { useOpenSessionTargets, type OpenSessionTargetsDeps } from "./useOpenSessionTargets";

const mocks = vi.hoisted(() => ({
  forget: vi.fn().mockResolvedValue(undefined),
  reserve: vi.fn(async () => async () => {}),
}));

vi.mock("../../../integrations/harness", () => ({
  forgetHarnessSession: mocks.forget,
}));
vi.mock("../../model/sessionWindowOwnership", () => ({
  reserveSessionWindow: mocks.reserve,
}));
vi.mock("../../../shared/ui/ToastRegion", () => ({
  toast: { show: vi.fn() },
}));

const SAMPLE_ATTACHMENT: Attachment = {
  id: "att-1",
  name: "notes.txt",
  mimeType: "text/plain",
  kind: "file",
  size: 12,
  path: "/project/notes.txt",
};

let root: Root;
let node: HTMLDivElement;
let targets: ReturnType<typeof useOpenSessionTargets>;
let actions: ReturnType<typeof useOpenSessionActions>;
let sessionsRef: { current: Session[] };
let tabsRef: { current: WorkspaceTab[] };
let activeTabIdRef: { current: string };
let lastPersisted: { current: Map<string, string> };
let loadedSessionCache: { current: Map<string, Session> };
let trackedIds: string[];
let trackedUnsentRows: string[];

function session(id: string, cwd = "/project", withUserTurn = false): Session {
  trackedIds.push(id);
  return {
    ...newDefaultSession(cwd),
    id,
    title: id,
    blocks: withUserTurn ? [{ id: `${id}-u1`, role: "user", text: "existing prompt" }] : [],
  };
}

function Harness({
  targetDeps,
  actionDeps,
}: {
  targetDeps: OpenSessionTargetsDeps;
  actionDeps: OpenSessionActionsDeps;
}) {
  targets = useOpenSessionTargets(targetDeps);
  actions = useOpenSessionActions({
    ...actionDeps,
    focusOpenSession: targets.focusOpenSession,
    replaceBlankPaneWithSession: targets.replaceBlankPaneWithSession,
  });
  return null;
}

function mount(initialSessions: Session[], initialTabs: WorkspaceTab[], activeTabId: string) {
  sessionsRef = { current: initialSessions };
  tabsRef = { current: initialTabs };
  activeTabIdRef = { current: activeTabId };
  lastPersisted = { current: new Map(initialSessions.map((entry) => [entry.id, "saved"])) };
  loadedSessionCache = { current: new Map() };
  resetSessionsStore(initialSessions);

  const setSessions = ((update: Session[] | ((prev: Session[]) => Session[])) => {
    sessionsRef.current = typeof update === "function" ? update(sessionsRef.current) : update;
    resetSessionsStore(sessionsRef.current);
  }) as unknown as OpenSessionTargetsDeps["setSessions"];

  const setTabs = (update: WorkspaceTab[] | ((prev: WorkspaceTab[]) => WorkspaceTab[])) => {
    const next = typeof update === "function" ? update(tabsRef.current) : update;
    tabsRef.current = next.map(normalizeSessionPreview);
  };

  const setActiveTabId = (id: string) => {
    activeTabIdRef.current = id;
  };

  const targetDeps: OpenSessionTargetsDeps = {
    tabsRef,
    sessionsRef,
    activeTabIdRef,
    lastPersisted,
    loadedSessionCache,
    setSessions,
    setTabs,
    setActiveTabId,
    setComposerFocused: vi.fn(),
    followProject: vi.fn(),
  };

  const actionDeps: OpenSessionActionsDeps = {
    sessions: sessionsRef.current,
    tabsRef,
    setTabs,
    setActiveTabId,
    setProjectTerminalFocused: vi.fn(),
    setComposerFocused: vi.fn(),
    setInspectedWorkerId: vi.fn(),
    followProject: vi.fn(),
    appendTab: (tab) => {
      tabsRef.current = [...tabsRef.current, tab];
    },
    insertBesideActive: (tabs, tab) => [...tabs, tab],
    ensureOpenSession: vi.fn(async (id) => {
      const existing = sessionsRef.current.find((entry) => entry.id === id);
      if (existing) return existing;
      const loaded = session(id, "/project", true);
      sessionsRef.current = [...sessionsRef.current, loaded];
      resetSessionsStore(sessionsRef.current);
      return loaded;
    }),
    focusOpenSession: () => false,
    replaceBlankPaneWithSession: () => false,
    linkedSessionUpdatesRef: { current: new Map() },
    revealLinkedSessionUpdate: vi.fn(),
    orchestrator: {
      forSession: () => undefined,
    } as unknown as OpenSessionActionsDeps["orchestrator"],
    workspaceNavigation: { cancel: vi.fn(), captureRequest: () => () => true },
  };

  act(() => {
    root.render(createElement(Harness, { targetDeps, actionDeps }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mocks.forget.mockClear();
  mocks.reserve.mockClear();
  trackedIds = [];
  trackedUnsentRows = [];
  node = document.createElement("div");
  root = createRoot(node);
});

afterEach(() => {
  act(() => root.unmount());
  for (const row of trackedUnsentRows) markUnsentRow(row, false);
  for (const id of trackedIds) clearComposerDraft(id);
  resetSessionsStore([]);
  vi.unstubAllGlobals();
});

it("preserves a new chat holding typed unsent text and opens the selected conversation in a new tab", async () => {
  const draftChat = session("blank-draft");
  const draftTab = { ...newTab(draftChat.id), id: "tab-draft" };
  mount([draftChat], [draftTab], draftTab.id);

  setComposerDraft(draftChat.id, "Long unsent prompt that must survive opening another chat");

  await act(async () => {
    await actions.onSelectHistorySession("history-1");
  });

  expect(tabsRef.current).toHaveLength(2);
  expect(leafIds(tabsRef.current[0].layout)).toEqual([draftChat.id]);
  expect(leafIds(tabsRef.current[1].layout)).toEqual(["history-1"]);
  expect(activeTabIdRef.current).toBe(tabsRef.current[1].id);
  expect(sessionsRef.current.some((entry) => entry.id === draftChat.id)).toBe(true);
  expect(getComposerDraft(draftChat.id)).toBe(
    "Long unsent prompt that must survive opening another chat",
  );
  expect(lastPersisted.current.has(draftChat.id)).toBe(true);
  expect(mocks.forget).not.toHaveBeenCalled();
});

it("preserves a new chat holding typed unsent text when preview-opening from the sidebar", async () => {
  const draftChat = session("blank-sidebar-draft");
  const draftTab = { ...newTab(draftChat.id), id: "tab-sidebar-draft" };
  mount([draftChat], [draftTab], draftTab.id);

  setComposerDraft(draftChat.id, "Unsent sidebar draft");

  await act(async () => {
    await actions.onPreviewHistorySession("history-2");
  });

  expect(tabsRef.current).toHaveLength(2);
  expect(leafIds(tabsRef.current[0].layout)).toEqual([draftChat.id]);
  expect(leafIds(tabsRef.current[1].layout)).toEqual(["history-2"]);
  expect(tabsRef.current[1].previewSessionId).toBe("history-2");
  expect(sessionsRef.current.some((entry) => entry.id === draftChat.id)).toBe(true);
  expect(getComposerDraft(draftChat.id)).toBe("Unsent sidebar draft");
  expect(mocks.forget).not.toHaveBeenCalled();
});

it("does not replace a new chat holding unsent attachments, MCP tags, unsent rows, or queued turns", () => {
  const opened = session("opened-chat", "/project", true);

  const attached = session("blank-attached");
  setComposerAttachments(attached.id, [SAMPLE_ATTACHMENT]);
  mount([attached], [{ ...newTab(attached.id), id: "t-att" }], "t-att");
  expect(targets.replaceBlankPaneWithSession(opened)).toBe(false);
  expect(getComposerAttachments(attached.id)).toHaveLength(1);

  const tagged = session("blank-mcp");
  setComposerMcpTags(tagged.id, [
    {
      token: "@mcp/github",
      server: {
        name: "github",
        label: "GitHub",
        provider: "hub",
        scope: "user",
        configPath: "",
        transport: "stdio",
      },
    },
  ]);
  mount([tagged], [{ ...newTab(tagged.id), id: "t-mcp" }], "t-mcp");
  expect(targets.replaceBlankPaneWithSession(opened)).toBe(false);

  const withUnsentRow = session("blank-unsent-row");
  const unsentKey = `unsent:1:${withUnsentRow.id}`;
  trackedUnsentRows.push(unsentKey);
  markUnsentRow(unsentKey, true);
  mount([withUnsentRow], [{ ...newTab(withUnsentRow.id), id: "t-unsent" }], "t-unsent");
  expect(targets.replaceBlankPaneWithSession(opened)).toBe(false);

  const queued: Session = {
    ...session("blank-queued"),
    queuedMessages: [{ id: "q1", text: "queued first send", attachments: [] }],
  };
  mount([queued], [{ ...newTab(queued.id), id: "t-queued" }], "t-queued");
  expect(targets.replaceBlankPaneWithSession(opened)).toBe(false);
  expect(mocks.forget).not.toHaveBeenCalled();
});

it("skips a focused draft pane in a split and replaces a truly empty sibling pane instead", () => {
  const draftPane = session("draft-pane");
  const emptyPane = session("empty-pane");
  const opened = session("opened-split", "/project", true);
  setComposerDraft(draftPane.id, "Keep this split draft");

  const baseTab = { ...newTab(draftPane.id), id: "split-tab" };
  const splitTab: WorkspaceTab = {
    ...baseTab,
    layout: placePane(baseTab.layout, emptyPane.id, draftPane.id, "right"),
    focusedId: draftPane.id,
  };
  mount([draftPane, emptyPane], [splitTab], splitTab.id);

  expect(targets.replaceBlankPaneWithSession(opened)).toBe(true);
  expect(leafIds(tabsRef.current[0].layout)).toEqual([draftPane.id, opened.id]);
  expect(sessionsRef.current.map((entry) => entry.id)).toEqual([draftPane.id, opened.id]);
  expect(getComposerDraft(draftPane.id)).toBe("Keep this split draft");
  expect(mocks.forget).toHaveBeenCalledWith(emptyPane.harness, emptyPane.id);
});

it("still replaces a truly empty new chat, including one whose draft was cleared", () => {
  const emptyChat = session("blank-empty");
  const opened = session("opened-empty", "/project", true);
  setComposerDraft(emptyChat.id, "temporary");
  setComposerDraft(emptyChat.id, "");

  const tab = { ...newTab(emptyChat.id), id: "tab-empty" };
  mount([emptyChat], [tab], tab.id);

  expect(targets.replaceBlankPaneWithSession(opened)).toBe(true);
  expect(tabsRef.current).toHaveLength(1);
  expect(leafIds(tabsRef.current[0].layout)).toEqual([opened.id]);
  expect(sessionsRef.current.map((entry) => entry.id)).toEqual([opened.id]);
  expect(lastPersisted.current.has(emptyChat.id)).toBe(false);
  expect(mocks.forget).toHaveBeenCalledWith(emptyChat.harness, emptyChat.id);
});
