/** Public host-machine contract; exports stay explicit to preserve load isolation. */
export {
  backgroundMachineFor,
  backgroundMachines,
  hostProjectCwd,
  hostProjectFor,
  invalidateHostAutomationReads,
  probeMachines,
  type MachineReach,
} from "../model/hostAutomationClient";
export { HOST_AUTOMATIONS_QUERY_KEY } from "../hooks/useHostAutomations";
export {
  invalidateMachineSnapshot,
  machineCapabilities,
  machineProjects,
} from "../model/machineSnapshot";
export { machineDisplayName } from "../model/machineResults";
