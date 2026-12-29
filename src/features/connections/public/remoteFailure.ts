/** Public connections contract; exports stay explicit to preserve load isolation. */
export {
  classifyRemoteError,
  describeLocalError,
  describeRemoteError,
  type RemoteErrorView,
  isConnectionFailure,
  isHostAuthorizationRefusal,
  isLocalRefusal,
  isPresentedConnectionOutage,
  isTimeoutFailure,
  isTransientTransportError,
  isUnsupportedRemoteRoute,
  isWorkspaceNotRegisteredRefusal,
  presentRemoteError,
} from "../model/remoteFailure";
export { sanitizeConnectionError } from "../model/remoteConnection";
