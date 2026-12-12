/** Public contract for running inbox work on behalf of another device. */
export {
  REMOTE_INBOX_PROVIDERS,
  REMOTE_INBOX_VERSION,
  inboxOperationWrites,
  isMessageOperation,
  type RemoteMessageOperation,
  nativeInboxCommand,
  safeInboxError,
  type DesktopInboxJob,
  type DesktopInboxPayload,
  type DesktopInboxReply,
  type RemoteInboxList,
  type RemoteInboxOperation,
  type RemoteInboxProvider,
  type RemoteInboxQuery,
} from "../model/remoteInbox";
