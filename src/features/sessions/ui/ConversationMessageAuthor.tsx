import { useContext } from "react";
import { useT } from "../../../shared/i18n";
import { AgentMessage } from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { useSessionHarness, useSessionTitle } from "../hooks/useSessionTitle";
import { sessionDisplayTitle } from "../model/session";
import { selectSessionById, useSessionsSelector } from "../model/sessionsStore";
import { HarnessIcon } from "./HarnessIcon";
import { SessionLinkChip } from "./SessionLinkChip";
import { TranscriptSessionId } from "./TranscriptSessionId";

/** Stands for the name while a sentence is translated, so its words can be set apart from it. */
const NAME = "\u0000";

/** Who wrote a message of another coding session: its logo and name. Selecting it opens that session. */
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
  const receiverId = sessionId ?? transcriptSessionId;
  const cwd = useSessionsSelector((sessions) => selectSessionById(sessions, receiverId)?.cwd);
  const harness = useSessionHarness(author.id, cwd);
  const title = useSessionTitle(author.id, cwd);
  const name = title ?? sessionDisplayTitle(author.name, harness);
  const sentence = (p0: string) =>
    author.reason === "kickoff" ? t("Started by {p0}", { p0 }) : t("{p0} wrote", { p0 });
  const [before, after] = sentence(NAME).split(NAME);
  return (
    <SessionLinkChip
      targetId={author.id}
      sessionId={receiverId}
      label={sentence(name)}
      className="mbe-1"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {before ? (
          <Text size="inherit" tone="secondary" className="shrink-0">
            {before}
          </Text>
        ) : null}
        {harness ? (
          <HarnessIcon harness={harness} />
        ) : (
          <AgentMessage className="icon-xs shrink-0" aria-hidden />
        )}
        <Text size="inherit" tone="primary" weight="medium" truncate className="min-w-0">
          {name}
        </Text>
        {after ? (
          <Text size="inherit" tone="secondary" className="shrink-0">
            {after}
          </Text>
        ) : null}
      </span>
    </SessionLinkChip>
  );
}
