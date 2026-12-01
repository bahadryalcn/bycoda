import { useEffect, type Dispatch, type SetStateAction } from "react";
import { loadNoteSummaries } from "../../../features/notes";
import { stopHarnessTextPrompts } from "../../../integrations/harness";
import { preloadNavigationWhenIdle } from "../../model/preloadNavigation";
import {
  AutomationsView,
  InboxView,
  LinkedWorkItemPanel,
  NotesView,
  TasksView,
} from "../surfaces/lazySurfaces";

export interface SessionHousekeepingDeps {
  notesEnabled: boolean;
  notesViewOpen: boolean;
  setNotesViewOpen: Dispatch<SetStateAction<boolean>>;
}

/**
 * Notes-panel gating (render-time), text prompt cleanup on unmount and idle surface preloads.
 */
export function useSessionHousekeeping({
  notesEnabled,
  notesViewOpen,
  setNotesViewOpen,
}: SessionHousekeepingDeps): void {
  // The notes view cannot stay open once notes are disabled. Adjusted while
  // rendering so no frame shows a disabled panel; nothing is persisted for it.
  if (!notesEnabled && notesViewOpen) setNotesViewOpen(false);

  useEffect(
    () => () => {
      void stopHarnessTextPrompts().catch((error) =>
        console.warn("Stopping text prompts failed", error),
      );
    },
    [],
  );

  useEffect(
    () =>
      preloadNavigationWhenIdle([
        InboxView.preload,
        LinkedWorkItemPanel.preload,
        AutomationsView.preload,
        TasksView.preload,
        ...(notesEnabled ? [NotesView.preload, loadNoteSummaries] : []),
      ]),
    [notesEnabled],
  );
}
