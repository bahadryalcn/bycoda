import { createContext, useContext, type ReactNode } from "react";

const EMPTY_STEWARDS: ReadonlySet<string> = new Set();

const WorkflowsStewardsContext = createContext<ReadonlySet<string>>(EMPTY_STEWARDS);

/**
 * Provided by `TasksView` around the Automations tab so `AutomationsView` hides `project-scan`
 * automations whose owning steward is already rendered in `StewardsSection` right above it.
 * Entries are keyed as `${machineId}:${stewardId}`.
 */
export function WorkflowsStewardsProvider({
  shownStewardIds,
  children,
}: {
  shownStewardIds: ReadonlySet<string>;
  children: ReactNode;
}) {
  return (
    <WorkflowsStewardsContext.Provider value={shownStewardIds}>
      {children}
    </WorkflowsStewardsContext.Provider>
  );
}

/** Set of `${machineId}:${stewardId}` keys already shown by `StewardsSection` above Automations. */
export function useWorkflowsShownStewards(): ReadonlySet<string> {
  return useContext(WorkflowsStewardsContext);
}
