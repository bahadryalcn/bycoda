/** Public files contract; exports stay explicit to preserve load isolation. */
export {
  buildMentionIndex,
  fileMentionParts,
  mentionCandidates,
  mentionTokenAt,
  mentionLabel,
  pickedMentionLabel,
  rankMentionFiles,
  replaceMentionToken,
} from "../model/fileMentions";
export type { MentionIndex, MentionToken } from "../model/fileMentions";
