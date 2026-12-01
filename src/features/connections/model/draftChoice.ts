import { useLayoutEffect } from "react";
import type { Configuration } from "./remoteSessionTypes";

/**
 * The model, settings, permissions and account an unsent conversation shows now. Its pane owns
 * them, and the pane starts again when the conversation moves to another project, so the move
 * reads them here.
 */
const choices = new Map<string, Configuration>();

export function draftChoice(shellId: string): Configuration | undefined {
  return choices.get(shellId);
}

/** Publishes the pane's choice while nothing has been sent; pass undefined once it has. */
export function useDraftChoice(shellId: string, choice: Configuration | undefined): void {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- publishes the pane's committed choice to the move action outside React
  useLayoutEffect(() => {
    if (!choice) return;
    choices.set(shellId, choice);
    return () => {
      // Another pane of the same conversation may have published since.
      if (choices.get(shellId) === choice) choices.delete(shellId);
    };
  }, [shellId, choice]);
}
