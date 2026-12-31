/** Public connections contract; exports stay explicit to preserve load isolation. */
export type { HostSessionBinding } from "../model/sessionExecutionBinding";
export {
  hostSessionBinding,
  hostSessionBindingSnapshot,
  saveHostSessionBinding,
  sessionRunsHere,
  subscribeHostSessionBindings,
} from "../model/sessionExecutionBinding";
