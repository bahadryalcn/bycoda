/** Public connections contract; exports stay explicit to preserve load isolation. */
export {
  acquireRemoteHostRuntime,
  subscribeRemoteMachineChannel,
} from "../model/remoteMachineChannel";
export { bindMachineEnvironment } from "../model/remoteLifecycle";
