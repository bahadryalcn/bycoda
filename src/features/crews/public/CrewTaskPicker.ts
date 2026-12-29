/** Crew selection for task and Epic forms; selecting never starts work. */
export { CrewTaskPicker } from "../ui/CrewTaskPicker";
export { useProjectCrews } from "../model/crewClient";
export {
  resolveCrewSelection,
  type CrewSelectionStatus,
  type ProjectCrewsQuery,
  type ResolvedCrewSelection,
} from "../model/crewResolution";
