import { useContext } from "react";
import { useT } from "../../../shared/i18n";
import { AgentMessage } from "../../../shared/ui/icons";
import { SessionLinkChip } from "./SessionLinkChip";
import { TranscriptSessionId } from "./TranscriptSessionId";

/** Label of a message another coding session wrote; selecting it opens that session. */
export function ConversationMessageAuthor({
  author,
  sessionId,
}: {
  /** The sending session: its id, its title when it sent, and why it wrote. */
  author: { id: string; name: string; reason: string };
  /** The session that received the message; a transcript supplies it by context. */
  sessionId?: string;
}) {
  const t = useT();
  const transcriptSessionId = useContext(TranscriptSessionId);
  return (
    <SessionLinkChip
      targetId={author.id}
      sessionId={sessionId ?? transcriptSessionId}
      label={
        author.reason === "kickoff"
          ? t("Started by {p0}", { p0: author.name })
          : t("{p0} wrote", { p0: author.name })
      }
      icon={<AgentMessage className="icon-xs shrink-0" aria-hidden />}
      className="mbe-1"
    />
  );
}
