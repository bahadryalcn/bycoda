/** Public connections contract; exports stay explicit to preserve load isolation. */
export {
  captureRemoteSessionActions,
  remoteSessionActions,
  remoteSessionActionsObservation,
  subscribeRemoteSessionActions,
  waitForRemoteSessionActions,
} from "../model/remoteSessionActions";
export type { CapturedRemoteSessionActions } from "../model/remoteSessionActions";
