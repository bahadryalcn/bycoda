/** Public rules for the running subagents of a session, shared with surfaces outside the session pane. */
export { sessionSubagents } from "../model/sessionSubagents";
export {
  delegatedChildren,
  delegatedDockAgents,
  delegationParentOf,
  isDelegatedChildOf,
} from "../model/delegatedAgents";
export { sessionWait, waitStillWorking } from "../model/sessionWait";
export type { DockAgent } from "../model/activityDock";
