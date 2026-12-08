import { memo, type ComponentProps } from "react";
import { useCrewsPageOpen } from "../../../features/crews/model/crewsPage";
import type { WorkspaceTab } from "../../../features/workspace/model/layout";
import { pickTextHarness } from "../../../integrations/harness";
import type { useWorkspaceNavigation } from "../../hooks/useWorkspaceNavigation";
import type { AuxiliaryToolId } from "../../model/toolWindows";
import { Sidebar } from "../../shell/Sidebar";
import {
  selectedChangeKind,
  selectedChangePath,
  selectedCommitSha,
} from "../helpers/sessionHelpers";

type SidebarProps = ComponentProps<typeof Sidebar>;

/** Sidebar props that this wrapper derives from workspace state. */
type DerivedSidebarProp =
  | "workspaceSwitchPending"
  | "workspaceSwitchError"
  | "status"
  | "canGoBack"
  | "canGoForward"
  | "selectedDiffPath"
  | "selectedDiffKind"
  | "selectedCommitSha"
  | "textHarness"
  | "onOpenNotes"
  | "tasksActive"
  | "socialActive"
  | "assistantActive";

/**
 * Sidebar props passed through unchanged, plus the raw workspace inputs the
 * derived props are computed from. `settingsOpen` and `notesEnabled` are
 * Sidebar props too and are passed through (read via `props`).
 */
export interface WorkspaceSidebarProps extends Omit<SidebarProps, DerivedSidebarProp> {
  workspaceNavigation: ReturnType<typeof useWorkspaceNavigation>;
  historyFailed: boolean;
  searchViewOpen: boolean;
  inboxViewOpen: boolean;
  notesViewOpen: boolean;
  serversViewOpen?: boolean;
  automationsViewOpen: boolean;
  taskBoardShown: boolean;
  socialBoardShown: boolean;
  /** Assistant, terminal and conversation tools share the automations surface. */
  auxiliaryTool?: AuxiliaryToolId | null;
  activeTab: WorkspaceTab | undefined;
  activeHarness: Parameters<typeof pickTextHarness>[0];
  onOpenNotes: NonNullable<SidebarProps["onOpenNotes"]>;
}

export const WorkspaceSidebar = memo(
  function WorkspaceSidebar({
    workspaceNavigation,
    historyFailed,
    searchViewOpen: _searchViewOpen,
    inboxViewOpen: _inboxViewOpen,
    notesViewOpen: _notesViewOpen,
    serversViewOpen: _serversViewOpen,
    automationsViewOpen,
    taskBoardShown: _taskBoardShown,
    socialBoardShown,
    auxiliaryTool,
    activeTab,
    activeHarness,
    onOpenNotes,
    ...props
  }: WorkspaceSidebarProps) {
    // Full-window tools hide the session sidebar without changing its open preference.
    const crewsOpen = useCrewsPageOpen();
    const assistantRoomOpen = automationsViewOpen && auxiliaryTool === "assistant";
    const fullWindowToolOpen =
      assistantRoomOpen || (automationsViewOpen && auxiliaryTool === "conversation-tools");
    return (
      <Sidebar
        {...props}
        open={props.open && !fullWindowToolOpen}
        workspaceSwitchPending={workspaceNavigation.pending?.project === props.cwd}
        workspaceSwitchError={
          workspaceNavigation.error?.project === props.cwd
            ? workspaceNavigation.error.message
            : undefined
        }
        status={historyFailed ? "error" : "idle"}
        selectedDiffPath={activeTab ? selectedChangePath(activeTab, props.gitCwd) : undefined}
        selectedDiffKind={activeTab ? selectedChangeKind(activeTab) : undefined}
        selectedCommitSha={activeTab ? selectedCommitSha(activeTab) : undefined}
        textHarness={pickTextHarness(activeHarness)}
        onOpenNotes={props.notesEnabled ? onOpenNotes : undefined}
        serversActive={props.serversActive && !crewsOpen}
        // Workflows covers its routes: work items/sprints, Repeats and Crews.
        tasksActive={(automationsViewOpen && !socialBoardShown && !auxiliaryTool) || crewsOpen}
        socialActive={automationsViewOpen && socialBoardShown && !auxiliaryTool}
        assistantActive={assistantRoomOpen}
      />
    );
  },
  (a, b) => {
    const ignored = new Set(["workspaceNavigation"]);
    if (Object.keys(a).length !== Object.keys(b).length) return false;
    for (const key of Object.keys(a) as Array<keyof WorkspaceSidebarProps>) {
      if (!ignored.has(key) && !Object.is(a[key], b[key])) return false;
    }
    return (
      a.workspaceNavigation.pending?.project === b.workspaceNavigation.pending?.project &&
      a.workspaceNavigation.error?.project === b.workspaceNavigation.error?.project &&
      a.workspaceNavigation.error?.message === b.workspaceNavigation.error?.message
    );
  },
);
