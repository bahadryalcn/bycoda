import type { ComponentProps } from "react";
import { InlineError } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";
import { Text } from "../../../shared/ui/Text";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { SUBAGENT_MESSAGE_LIMIT } from "../../../shared/model/host-contracts/subagent-message";
import { sessionWorkCwd, type Session } from "../model/session";
import { setComposerDraft } from "../model/draftCache";
import { Composer } from "./Composer";
import { useSessionComposerDraft } from "./useSessionComposerDraft";
import styles from "./SubagentSheet.module.css";

type SubagentChatComposerProps = {
  name: string;
  session: Session;
  visible: boolean;
} & Pick<
  ComponentProps<typeof Composer>,
  | "parentSessionId"
  | "remoteSession"
  | "remoteFeatures"
  | "sendBlockedReason"
  | "sendHeldReason"
  | "onSubmit"
  | "onStop"
  | "onOpenFile"
  | "onDeleteQueuedMessage"
  | "onEditQueuedMessage"
  | "onQueuedMessageEditingChange"
  | "onReorderQueuedMessages"
  | "onSteerQueuedMessage"
  | "onResumeQueue"
>;

const ignore = () => {};

/** The ordinary conversation composer with the child's immutable execution identity. */
export function SubagentChatComposer({
  name,
  session,
  visible,
  ...controls
}: SubagentChatComposerProps) {
  const t = useT();
  const draft = useSessionComposerDraft(session.id);
  return (
    <div className="shrink-0 px-2 pb-2">
      <Composer
        {...controls}
        key={session.id}
        enabled={visible}
        focused={false}
        harness={session.harness}
        model={session.model}
        modelSettings={session.modelSettings}
        providerAccountId={session.providerAccountId}
        runtimeMode={session.runtimeMode}
        cwd={session.cwd}
        executionCwd={sessionWorkCwd(session)}
        sessionId={session.id}
        initialDraft={draft.initialDraft}
        onDraftChange={(text) => {
          draft.change(text);
          setComposerDraft(session.id, text);
        }}
        busy={!!session.busy || !!session.continuingElsewhere}
        runningModelTarget={session.runningModelTarget}
        queuedMessages={session.queuedMessages}
        queueStatus={session.queueStatus}
        hideProjectPicker
        hideBranchPicker
        hideTopBar
        hideIdentityControls
        placeholder={t("Message")}
        inputAriaLabel={t("Message for {p0}", { p0: name })}
        onFocus={ignore}
        onCwdChange={ignore}
        onModelChange={ignore}
        onRuntimeModeChange={ignore}
      />
    </div>
  );
}

export type SubagentRelay = {
  draft: string;
  /** Never a claim that the subagent got the message. `unknown`: the Host may have added it. */
  status?: "sending" | "queued" | "held" | "refused" | "unknown" | "settledElsewhere";
  /** Why the request was refused or could not be checked. */
  reason?: string;
  /** Set while an unknown request was not sent, but may be saved. A check only frees its text. */
  unsent?: string;
  blockedReason?: string;
  setDraft: (draft: string) => void;
  send: () => void;
  /** Repeats an unknown request under its own id, which never adds a second message. */
  check: () => void;
  /** Drops an unknown request's text, so a new message can be written. */
  discard: () => void;
};

/** The message box under a provider subagent's trail. The main agent passes the message on. */
export function SubagentMessageForm({ name, relay }: { name: string; relay: SubagentRelay }) {
  const t = useT();
  // The text of a request that is on its way, or may have arrived, stays as it was sent.
  const locked = relay.status === "sending" || relay.status === "unknown";
  const canSend = !relay.blockedReason && !locked && !!relay.draft.trim();
  return (
    <div className={styles.composer}>
      <ScrollArea
        as="form"
        gutter="stable"
        data-chat-column
        {...surfaceAttributes(
          { frame: "pane", edge: "top" },
          "mx-auto flex min-h-0 w-full flex-1 flex-col gap-2 px-4 py-3",
        )}
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) relay.send();
        }}
      >
        <TextareaField
          label={t("Message for {p0}", { p0: name })}
          minRows={2}
          maxRows={5}
          maxLength={SUBAGENT_MESSAGE_LIMIT}
          readOnly={locked}
          value={relay.draft}
          aria-keyshortcuts="Control+Enter Meta+Enter"
          onChange={(event) => relay.setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              if (canSend) relay.send();
            }
          }}
        />
        {relay.blockedReason ? (
          <Text as="p" size="caption" tone="secondary">
            {relay.blockedReason}
          </Text>
        ) : null}
        {relay.status === "refused" ? (
          <InlineError details={relay.reason}>
            {t("The message was not added. Your text is kept here.")}
          </InlineError>
        ) : relay.status === "unknown" ? (
          <InlineError
            details={relay.reason}
            retry={{ onRetry: relay.check, label: t("Check again") }}
            secondaryAction={{ label: t("Discard text"), onClick: relay.discard }}
          >
            {relay.unsent !== undefined
              ? t("The message was not added. Your text is kept here.")
              : t(
                  "The message may have been added. Checking again adds it if it did not arrive, and never adds it twice.",
                )}
          </InlineError>
        ) : null}
        <LiveText
          size="caption"
          tone="secondary"
          className="empty:hidden"
          text={
            relay.status === "sending"
              ? t("Sending…")
              : relay.status === "queued"
                ? t("Request added to the main conversation. Delivery is not yet confirmed.")
                : relay.status === "held"
                  ? t(
                      "Request added to the main conversation's paused queue. Delivery is not yet confirmed.",
                    )
                  : relay.status === "settledElsewhere"
                    ? t(
                        "Another window already settled this message, so nothing was sent. Check the conversation.",
                      )
                    : ""
          }
        />
        {relay.blockedReason ? null : (
          <Text as="p" size="caption" tone="secondary">
            {t("The main agent passes this message on. Delivery cannot be guaranteed.")}
          </Text>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <InfoTooltip className="me-auto" label={t("How messaging works")}>
            {t(
              "The provider can refuse a message, for example for a Claude subagent you stopped. Replies appear in the main conversation.",
            )}
          </InfoTooltip>
          <Button
            type="submit"
            variant="primary"
            disabled={!canSend}
            disabledReason={
              relay.blockedReason ??
              (relay.status === "sending"
                ? t("Sending…")
                : locked
                  ? t("Check the last message first")
                  : t("Write a message first"))
            }
            shortcut="Mod+Enter"
          >
            {t("Relay via main agent")}
          </Button>
        </div>
      </ScrollArea>
    </div>
  );
}
