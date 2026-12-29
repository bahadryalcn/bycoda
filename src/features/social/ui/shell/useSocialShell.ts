import { useCallback, useState } from "react";
import { type SocialScreenId } from "./screens";

/** Section state of one Host: where it is, the last navigation target and every section it has opened. */
export type ShellPanelState = {
  screen: SocialScreenId;
  target?: unknown;
  /** Opened sections stay mounted (hidden when inactive) so their drafts survive navigation. */
  visited: SocialScreenId[];
};

export const START_PANEL: ShellPanelState = { screen: "overview", visited: ["overview"] };

type Panels = Record<string, ShellPanelState>;

/** Every panel without its target, except the ones a navigation made since `before`. */
function withoutOldTargets(panels: Panels, before: Panels): Panels {
  return Object.fromEntries(
    Object.entries(panels).map(([id, panel]) => [
      id,
      panel === before[id] ? { ...panel, target: undefined } : panel,
    ]),
  );
}

/**
 * Section state for every Host. Each computer keeps its own section, so switching the workspace
 * and coming back restores where that computer was. A target names an item of the computer and
 * project it was opened in, so changing either drops it, unless the same navigation changed them.
 */
export function useSocialShell(machineId: string, projectId?: string) {
  const [panels, setPanels] = useState<Panels>({});
  const [seen, setSeen] = useState({ machineId, projectId, panels });
  if (seen.machineId !== machineId || seen.projectId !== projectId) {
    const kept = withoutOldTargets(panels, seen.panels);
    setPanels(kept);
    setSeen({ machineId, projectId, panels: kept });
  } else if (seen.panels !== panels) setSeen({ ...seen, panels });
  const current = panels[machineId] ?? START_PANEL;
  const navigate = useCallback(
    (screen: SocialScreenId, target?: unknown, hostId = machineId) =>
      setPanels((previous) => {
        const before = previous[hostId] ?? START_PANEL;
        const visited = before.visited.includes(screen)
          ? before.visited
          : [...before.visited, screen];
        return { ...previous, [hostId]: { screen, target, visited } };
      }),
    [machineId],
  );
  return { screen: current.screen, target: current.target, navigate, panels };
}
