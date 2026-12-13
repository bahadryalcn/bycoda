/** Public sessions contract; exports stay explicit to preserve load isolation. */
export {
  attachmentsFromFiles,
  attachmentsFromPaths,
  filesFromClipboard,
  isAttachmentFolder,
  MAX_ATTACHMENTS,
  MAX_EMBED_BYTES,
  mergeAttachments,
  persistableAttachment,
  pickAttachments,
  retainAttachmentPickerSelection,
  revokeAttachment,
} from "../model/attachments";
export {
  attachmentDraftTokens,
  findTokens,
  insertAtSelection,
  isStandaloneDraftReference,
  rewriteTokenMatches,
  splitNamedAttachmentReferences,
  stripAttachmentTokens,
} from "../model/attachmentTokens";
export { editDraftText } from "../model/attachmentDraftEdit";
export { localPathReferences } from "../model/attachmentPrompt";
export type { Attachment } from "../model/session";
export { beginAttachmentRead, type AttachmentReadCapacity } from "../model/attachmentReadCapacity";
export {
  attachPastedImages,
  pastedImageText,
  pasteNeedsRead,
  releasePastedImages,
  settlePastedImages,
  type AttachedPastedImages,
  type PastedImageText,
} from "../model/pastedImages";
export { capturePastedTextAttachment, placePastedText } from "../model/pastedTextAttachment";
export { pastedTextFiles, pasteLimitNotice } from "../model/pasteLimit";
