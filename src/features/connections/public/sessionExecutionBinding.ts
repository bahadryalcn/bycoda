/** Public connections contract; exports stay explicit to preserve load isolation. */
export type { HostSessionBinding } from "../model/sessionExecutionBinding";
export {
  hostSessionBinding,
  saveHostSessionBinding,
  sessionRunsHere,
} from "../model/sessionExecutionBinding";
