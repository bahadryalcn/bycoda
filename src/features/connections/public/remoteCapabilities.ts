/** Public connections contract; exports stay explicit to preserve load isolation. */
export {
  GIT_ACTIONS,
  GIT_CONFLICTS,
  GIT_STASH_CLEAR_SNAPSHOT,
  HOST_UPDATE_NOTICE,
  requireRemoteSupport,
  useAdoptedSteerSupport,
  useRemoteSupports,
} from "../model/remoteCapabilities";
