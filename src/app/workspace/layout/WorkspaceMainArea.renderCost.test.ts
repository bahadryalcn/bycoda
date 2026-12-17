// @vitest-environment happy-dom
import { act, createElement, memo, useContext, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newTab, type WorkspaceTab } from "../../../features/workspace/model/layout";
import { SubagentOpenContext } from "../../../features/sessions/ui/SubagentOpenContext";
import { resetSessionsStore } from "../../../features/sessions/model/sessionsStore";
import { newSession } from "../../../features/sessions/model/session";
import { useSessionPaneProps } from "./useSessionPaneProps";

const paneRenders = vi.hoisted(() => new Map<string, number>());
const contextRenders = vi.hoisted(() => new Map<string, number>());

vi.mock("../../../features/workspace/ui/PaneTree", () => {
  const ContextProbe = memo(function ContextProbe({ tabId }: { tabId: string }) {
    useContext(SubagentOpenContext);
    contextRenders.set(tabId, (contextRenders.get(tabId) ?? 0) + 1);
    return null;
  });
  const PaneTree = memo(function MockPaneTree(props: { layout: { type: string; id?: string } }) {
    const tabId = props.layout.id ?? "unknown";
    paneRenders.set(tabId, (paneRenders.get(tabId) ?? 0) + 1);
    return createElement(ContextProbe, { tabId });
  });
  return { PaneTree };
});

vi.mock("../../../features/terminal/ui/ProjectTerminalDock", () => ({
  ProjectTerminalDock: () => null,
}));
vi.mock("../../../features/host-tools/ToolsWorkspace", () => ({
  ToolsWorkspace: ({ children }: { children: unknown }) => children,
}));
vi.mock("../surfaces/lazySurfaces", () => ({
  LinkedWorkItemPanel: () => null,
}));
vi.mock("../../../features/crews/model/crewsPage", () => ({
  useCrewsPageOpen: () => false,
}));

import { WorkspaceMainArea } from "./WorkspaceMainArea";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  paneRenders.clear();
  contextRenders.clear();
  resetSessionsStore([
    { ...newSession("codex", "/repo"), id: "s1" },
    { ...newSession("codex", "/repo"), id: "s2" },
    { ...newSession("codex", "/repo"), id: "s3" },
    { ...newSession("codex", "/repo"), id: "s4" },
  ]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const EMPTY_STRINGS = new Set<string>();
const EMPTY_ERRORS = new Map<string, number>();
const EMPTY_PANELS = new Map();
const EMPTY_TERMINALS: ComponentProps<typeof WorkspaceMainArea>["projectTerminals"] = [];
const EMPTY_RECENTS: NonNullable<ComponentProps<typeof WorkspaceMainArea>["visibleRecents"]> = [];
const EMPTY_REPAIRS: ComponentProps<typeof WorkspaceMainArea>["repairSessions"] = [];

function Harness(props: {
  tabs: WorkspaceTab[];
  activeTabId: string;
  activeSessionId: string;
  composerFocusToken: number;
  switching: boolean;
}) {
  const noop = () => {};
  const { sessionPaneProps } = useSessionPaneProps({
    onKeepSession: noop,
    tabs: props.tabs,
    movingWindows: EMPTY_STRINGS,
    windowTransferPending: false,
    workspaceNavigation: {
      pending: props.switching ? { kind: "project", project: "/repo" } : null,
    },
    active: { id: props.activeSessionId } as Parameters<typeof useSessionPaneProps>[0]["active"],
    visibleRecents: EMPTY_RECENTS,
    onFocusPane: noop,
    onClosePane: noop,
    onCwdChange: noop,
    onBranchChange: noop,
    onComposerWorktreeChange: async () => {},
    onRemoteSnapshot: noop,
    onWorkspaceModeChange: noop,
    onWorktreeBaseChange: noop,
    onManageWorktrees: noop,
    onModelChange: noop,
    onModelSettingsChange: noop,
    onRuntimeModeChange: noop,
    onSaveDraft: noop,
    onRemoveDraft: noop,
    onSubmit: noop,
    onStop: noop,
    onRewindMessage: async () => true,
    onCompactContext: () => true,
    onNewSession: noop,
    onPlaceSessionInFolder: noop,
    onResumeProviderSession: noop,
    onDeleteQueuedMessage: noop,
    onEditQueuedMessage: noop,
    onQueuedMessageEditingChange: noop,
    onReorderQueuedMessages: noop,
    onSteerQueuedMessage: noop,
    onResumeQueue: noop,
    onUsageLimitResume: noop,
    onUsageLimitResumeAtReset: noop,
    onUsageLimitDismiss: noop,
    onSwitchSessionAccount: noop,
    onInboxCardDismiss: noop,
    onLinkedWorkItemUpdateCardDismiss: noop,
    onNoteCardDismiss: noop,
    onHandoffCardDismiss: noop,
    onOpenLinkedWorkItem: noop,
    onArchiveHistorySession: async () => true,
    onDeleteHistorySession: async () => true,
    onApproval: noop,
    onQuestionReply: noop,
    onQuestionInteraction: noop,
    onOpenFile: noop,
    onOpenDiff: noop,
    onOpenPlan: noop,
    onBuildPlan: noop,
    onSecondOpinion: noop,
    onHandoff: noop,
    onBranchFromReply: noop,
    onOpenBranchSource: noop,
    onNewTerminalInSession: noop,
    onRunSessionProjectAction: noop,
    onRunSessionCode: () => true,
    onRunRemoteSessionCode: () => true,
  });

  const mainProps: ComponentProps<typeof WorkspaceMainArea> = {
    dockGridRef: () => {},
    projectCwd: "/repo",
    projectTerminals: EMPTY_TERMINALS,
    projectTerminalFocused: false,
    focusProjectTerminal: noop,
    onHideProjectTerminal: noop,
    onProjectTerminalSide: noop,
    paintDockSize: noop,
    commitDockSize: noop,
    onNewTerminal: noop,
    onNewTerminalWithProfile: noop,
    onSplitProjectTerminal: noop,
    openSettings: noop,
    onSelectProjectTerminal: noop,
    onCloseProjectTerminal: noop,
    onCloseProjectTerminals: noop,
    onReorderProjectTerminals: noop,
    onTerminalMetaChange: noop,
    tabs: props.tabs,
    activeTabId: props.activeTabId,
    onOpenIntegration: noop,
    onOpenSubagent: noop,
    onSwitchSubagentTab: noop,
    windowTransferPending: false,
    movingWindows: EMPTY_STRINGS,
    inboxViewOpen: false,
    dirtyFiles: EMPTY_STRINGS,
    fileErrorCounts: EMPTY_ERRORS,
    busySessionIds: EMPTY_STRINGS,
    unseenFinishedIds: EMPTY_STRINGS,
    activeSessionId: props.activeSessionId,
    composerFocused: true,
    composerFocusToken: props.composerFocusToken,
    onSelectFileSurface: noop,
    onCloseFile: noop,
    onCloseOtherFiles: noop,
    onOpenFileInNewWindow: noop,
    onPinFile: noop,
    onReorderFiles: noop,
    onFileDirtyChange: noop,
    onFileErrorCountChange: noop,
    transcriptPool: undefined as unknown as ComponentProps<
      typeof WorkspaceMainArea
    >["transcriptPool"],
    onRatio: noop,
    editorNavigation: null,
    onUpdatePlan: noop,
    onMovePane: noop,
    onMoveFileBetweenPanes: noop,
    onDetachPane: noop,
    onPopOutPane: noop,
    maximizedPane: null,
    onToggleMaximizePane: noop,
    sessionPaneProps,
    linkedWorkItemPanels: EMPTY_PANELS,
    repairSessions: EMPTY_REPAIRS,
    onRepairChecks: async () => {},
    closeLinkedWorkItemPanel: noop,
    onOpenInboxSession: noop,
    visibleRecents: EMPTY_RECENTS,
    searchViewOpen: false,
    settingsOpen: false,
    notesViewOpen: false,
    automationsViewOpen: false,
    activeLinkedWorkItemPanel: null,
  };
  return createElement(WorkspaceMainArea, mainProps);
}

it("does not re-render hidden non-hibernated tabs on tab switch, focus token bump, or navigation pending", async () => {
  const tabs = [newTab("s1"), newTab("s2"), newTab("s3"), newTab("s4")];
  await act(async () =>
    root.render(
      createElement(Harness, {
        tabs,
        activeTabId: tabs[0].id,
        activeSessionId: "s1",
        composerFocusToken: 1,
        switching: false,
      }),
    ),
  );
  expect(paneRenders.get("s3")).toBe(1);
  expect(paneRenders.get("s4")).toBe(1);

  paneRenders.clear();
  contextRenders.clear();

  // Switch active tab from s1 -> s2, bump composerFocusToken, toggle workspaceNavigation.pending,
  // and pass a new tabs array identity (as happens on tab updates).
  await act(async () =>
    root.render(
      createElement(Harness, {
        tabs: [...tabs],
        activeTabId: tabs[1].id,
        activeSessionId: "s2",
        composerFocusToken: 2,
        switching: true,
      }),
    ),
  );
  await act(async () =>
    root.render(
      createElement(Harness, {
        tabs: [...tabs],
        activeTabId: tabs[1].id,
        activeSessionId: "s2",
        composerFocusToken: 2,
        switching: false,
      }),
    ),
  );

  // Hidden tabs s3 and s4 must never re-render their PaneTree or SubagentOpenContext consumers.
  expect(paneRenders.get("s3") ?? 0).toBe(0);
  expect(paneRenders.get("s4") ?? 0).toBe(0);
  expect(contextRenders.get("s3") ?? 0).toBe(0);
  expect(contextRenders.get("s4") ?? 0).toBe(0);
});
