/** Public sessions contract; exports stay explicit to preserve load isolation. */
export {
  hasMissingAttachment,
  persistableQueue,
  restoreQueuedMessages,
} from "../model/queuePersistence";
