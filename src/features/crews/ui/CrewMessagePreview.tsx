import { useState } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Text } from "../../../shared/ui/Text";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import type { CrewMessage } from "../model/crew";
import type { CrewRunView } from "../model/crewClient";
import {
  crewMessageIsPreviewClipped,
  crewMessageWasStoredTruncated,
} from "../model/crewPresentation";
import type { CrewOwnerTools } from "./CrewWorkOwnerActions";

export type CrewFullMessages = {
  canExpand: boolean;
  expandingMessageId: string | null;
  expandError: string | null;
  resolve: (message: CrewMessage) => { message: CrewMessage; loaded: boolean };
  expand: (messageId: string) => void;
};

/** Shared full-message loader (`crews.get`) for clipped previews in pending requests and history. */
export function useCrewFullMessages(runId: string, ownerTools?: CrewOwnerTools): CrewFullMessages {
  const [fullMessages, setFullMessages] = useState<{
    runId: string;
    messages: CrewMessage[];
  } | null>(null);
  const [expandingMessageId, setExpandingMessageId] = useState<string | null>(null);
  const [expandError, setExpandError] = useState<{ runId: string; detail: string } | null>(null);

  const expand = (messageId: string) => {
    if (!ownerTools || expandingMessageId) return;
    setExpandingMessageId(messageId);
    setExpandError(null);
    void ownerTools
      .call<CrewRunView>("crews.get", { runId })
      .then((full) => {
        if (Array.isArray(full?.messages)) {
          setFullMessages({ runId, messages: full.messages });
        }
      })
      .catch((reason) => {
        setExpandError({ runId, detail: presentRemoteError(reason, { explicit: true }) });
      })
      .finally(() => {
        setExpandingMessageId(null);
      });
  };

  const resolve = (message: CrewMessage) => {
    const loaded =
      fullMessages?.runId === runId
        ? fullMessages.messages.find((entry) => entry.id === message.id)
        : undefined;
    return loaded ? { message: loaded, loaded: true } : { message, loaded: false };
  };

  return {
    canExpand: Boolean(ownerTools),
    expandingMessageId,
    expandError: expandError?.runId === runId ? expandError.detail : null,
    resolve,
    expand,
  };
}

/** Preview/truncation notice and full-text expansion button shared by requests and history. */
export function CrewMessagePreviewNotice({
  message,
  fullMessages,
}: {
  message: CrewMessage;
  fullMessages?: CrewFullMessages;
}) {
  const t = useT();
  const previewClipped = crewMessageIsPreviewClipped(message);
  const storedTruncated = crewMessageWasStoredTruncated(message);
  if (!previewClipped && !storedTruncated) return null;
  const expandingMessageId = fullMessages?.expandingMessageId ?? null;
  const expandError = fullMessages?.expandError ?? null;
  return (
    <>
      {previewClipped ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2">
          <Text size="caption" tone="secondary">
            {t("Showing a preview.")}
          </Text>
          {fullMessages?.canExpand ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              disabled={!!expandingMessageId && expandingMessageId !== message.id}
              disabledReason={
                expandingMessageId && expandingMessageId !== message.id ? t("Loading…") : undefined
              }
              loading={expandingMessageId === message.id}
              onClick={() => fullMessages.expand(message.id)}
            >
              {t("Show full message")}
            </Button>
          ) : null}
        </div>
      ) : (
        <Text as="p" size="caption" tone="secondary" className="mt-1">
          {t("Long message was shortened when saved.")}
        </Text>
      )}
      {expandError && previewClipped ? (
        <div className="mt-1">
          <InlineError details={expandError} />
        </div>
      ) : null}
    </>
  );
}
