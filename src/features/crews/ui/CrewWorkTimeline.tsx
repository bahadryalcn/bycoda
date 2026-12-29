import { t as translateModule, useT } from "../../../shared/i18n";
import { truncateGraphemes } from "../../../shared/lib/text/truncate";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Text } from "../../../shared/ui/Text";
import { Timestamp } from "../../../shared/ui/Timestamp";
import type { CrewRunView } from "../model/crewClient";
import { crewRunTimeline, type CrewTimelineEvent } from "../model/crewTimeline";
import { teamTraits } from "../model/memberAvatars";
import { CrewMessagePreviewNotice, type CrewFullMessages } from "./CrewMessagePreview";
import { MemberAvatar } from "./MemberAvatar";

const TEXT_LIMIT = 140;

/** One line of history; the subject is the task title or message text. */
export function crewTimelineText(event: CrewTimelineEvent, t = translateModule): string {
  const p0 = truncateGraphemes((event.text ?? "").replace(/\s+/g, " ").trim(), TEXT_LIMIT);
  switch (event.kind) {
    case "created":
      return t("Work started");
    case "assigned":
      return t("Assigned: {p0}", { p0 });
    case "started":
      return t("Started: {p0}", { p0 });
    case "review":
      return t("Awaiting acceptance: {p0}", { p0 });
    case "review-failed":
      return t("Changes requested: {p0}", { p0 });
    case "review-passed":
      return t("Review passed: {p0}", { p0 });
    case "accepted":
      return t("Accepted: {p0}", { p0 });
    case "blocked":
      return t("Blocked: {p0}", { p0 });
    case "model-wait":
      return p0 || t("Waiting for an eligible model.");
    case "request":
      return t("Request: {p0}", { p0 });
    case "resolved":
      return t("Resolved: {p0}", { p0 });
    case "paused":
      return t("Work paused");
    case "finished":
      return t("Work finished");
  }
}

/** What happened in this work, oldest first, one disclosure away from the current state. */
export function CrewWorkTimeline({
  run,
  fullMessages,
}: {
  run: CrewRunView;
  fullMessages?: CrewFullMessages;
}) {
  const t = useT();
  const events = crewRunTimeline(run);
  const looks = teamTraits(run.definition.agents);
  const names = new Map(run.definition.agents.map((agent) => [agent.id, agent.name]));
  const messagesById = new Map(run.messages.map((message) => [message.id, message]));
  if (!events.length) return null;
  return (
    <div className="mt-4">
      <Disclosure summary={t("History")} count={events.length}>
        <ol aria-label={t("History")} className="flex flex-col gap-1.5">
          {events.map((event) => {
            const traits = event.memberId ? looks.get(event.memberId) : undefined;
            const who = event.memberId ? names.get(event.memberId) : undefined;
            const baseMessage = event.messageId ? messagesById.get(event.messageId) : undefined;
            const resolved = baseMessage
              ? (fullMessages?.resolve(baseMessage) ?? { message: baseMessage, loaded: false })
              : undefined;
            const displayedMessage = resolved?.message;
            const showFullText = Boolean(resolved?.loaded && displayedMessage);
            const label =
              showFullText && displayedMessage
                ? event.kind === "resolved"
                  ? t("Resolved: {p0}", { p0: displayedMessage.text })
                  : t("Request: {p0}", { p0: displayedMessage.text })
                : crewTimelineText(event, t);
            return (
              <li key={event.id} className="flex min-w-0 items-start gap-2">
                {traits ? (
                  <MemberAvatar traits={traits} size={20} label={who} className="shrink-0" />
                ) : (
                  <span aria-hidden="true" className="size-5 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <Text
                    size="secondary"
                    tone="inherit"
                    className={
                      showFullText
                        ? "whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                        : "break-words [overflow-wrap:anywhere]"
                    }
                  >
                    {label}
                  </Text>
                  {displayedMessage ? (
                    <CrewMessagePreviewNotice
                      message={displayedMessage}
                      fullMessages={fullMessages}
                    />
                  ) : null}
                </div>
                <Text tone="muted" className="shrink-0">
                  {event.approximate ? "~" : null}
                  <Timestamp value={event.at} />
                </Text>
              </li>
            );
          })}
        </ol>
      </Disclosure>
    </div>
  );
}
