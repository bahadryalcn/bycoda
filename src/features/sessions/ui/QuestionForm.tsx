import { useRef } from "react";
import { ChevronLeft, FilePlus } from "../../../shared/ui/icons";
import { Button } from "../../../shared/ui/Button";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useT } from "../../../shared/i18n";
import { MAX_ATTACHMENTS } from "../model/attachments";
import { questionDraftKey } from "../model/questionDrafts";
import type { UserQuestionPrompt, UserQuestionReply } from "../model/userQuestion";
import { QuestionAttachmentError } from "./QuestionAttachmentError";
import { QuestionAttachmentList } from "./QuestionAttachmentList";
import { QuestionFields } from "./QuestionFields";
import styles from "./QuestionForm.module.css";
import { useQuestionFormController } from "./useQuestionFormController";

type Props = {
  prompt: UserQuestionPrompt;
  /** Session identity; unfinished answers stay separate across sessions. */
  draftScope?: string;
  /** Actual logical root; draftScope may instead be a remote cache namespace. */
  parentSessionId?: string;
  sessionId?: string;
  /** Alternate wording for a non-destructive skip, such as a retained owner question. */
  dismissLabel?: string;
  /** A retained owner card can postpone the whole prompt without answering earlier fields. */
  dismissEntirePrompt?: boolean;
  /** The composer's notice stack already announces the checkpoint; do not repeat it here. */
  checkpointNoticeOwned?: boolean;
  attachmentsSupported?: boolean;
  remote?: boolean;
  onReply: (requestId: number, reply: UserQuestionReply) => void;
  onInteraction?: (requestId: number) => void;
};

export function QuestionForm(props: Props) {
  return <QuestionFormContent key={questionDraftKey(props.draftScope, props.prompt)} {...props} />;
}

function QuestionFormContent({
  prompt,
  draftScope,
  parentSessionId,
  sessionId,
  dismissLabel,
  dismissEntirePrompt,
  attachmentsSupported = true,
  remote = false,
  checkpointNoticeOwned,
  onReply,
  onInteraction,
}: Props) {
  const t = useT();
  const formRef = useRef<HTMLFormElement>(null);
  const attachmentFlight = useRef(false);
  const ctrl = useQuestionFormController({
    prompt,
    draftScope,
    parentSessionId,
    sessionId,
    dismissEntirePrompt,
    attachmentsSupported,
    remote,
    containerRef: formRef,
    attachmentFlight,
    onReply,
    onInteraction,
  });

  if (!ctrl.question || !ctrl.presentation) return null;

  const {
    question,
    title,
    total,
    index,
    selected,
    customText,
    noteText,
    canAttach,
    files,
    held,
    sending,
    transportHeld,
    overBy,
    ready,
    now,
    statusId,
    leadingIcon,
    formatNumber,
    presentation: {
      uncertain,
      capacityMessage,
      failed,
      dismissing,
      pendingLabel,
      status,
      waitingDescription,
      StatusIcon,
      SubmitIcon,
      submitLabel,
    },
  } = ctrl;

  return (
    <div
      className="px-1.5 pb-1.5"
      data-question-form
      onPointerDownCapture={ctrl.interact}
      onClickCapture={ctrl.interact}
      onKeyDownCapture={ctrl.interact}
      onPasteCapture={ctrl.interact}
      onChangeCapture={ctrl.interact}
    >
      <Text
        as="form"
        ref={formRef}
        size="inherit"
        tone="neutral"
        {...surfaceAttributes(
          {
            frame: "card",
            edge: "all",
            radius: "card",
            variant: "page",
          },
          `bycoda-arc ${styles.form}`,
        )}
        aria-label={t("Question")}
        // A blocking question is announced as open through the form's description; the
        // legend names the choices and no status line repeats it.
        aria-description={waitingDescription}
        aria-busy={sending}
        onDrop={ctrl.handleDropLimit}
        onPaste={ctrl.handlePaste}
        onSubmit={(event) => {
          event.preventDefault();
          ctrl.continueCurrent();
        }}
      >
        {/* The quiet head row: the heading (when the provider sent one) and the progress. Without
            a heading the question itself leads this row; the field legend still names the group
            for assistive technology. With one, the visible legend below carries the question. */}
        <div className={styles.head}>
          {title ? (
            <Text
              as="span"
              size="caption"
              tone="secondary"
              weight="medium"
              leading="normal"
              className={styles.title}
            >
              {title}
            </Text>
          ) : (
            <Text
              size="body"
              tone="neutral"
              weight="medium"
              leading="normal"
              className={styles.prompt}
              aria-hidden
            >
              {question.prompt}
            </Text>
          )}
          {total > 1 ? (
            <LiveText
              className={`${styles.progress} tabular-nums`}
              size="caption"
              tone="secondary"
              leading="normal"
              text={`${index + 1} / ${total}`}
            />
          ) : null}
        </div>
        <FieldGroup variant="bare" disabled={sending}>
          <div className={styles.body} data-inline-prompt={title ? undefined : ""}>
            <QuestionFields
              key={question.id}
              question={question}
              selected={selected}
              custom={customText}
              note={noteText}
              onNote={ctrl.setNoteText}
              locked={held}
              lockedReason={t("Wait for the current action to finish.")}
              onSelect={ctrl.selectOption}
              onCustom={ctrl.setCustomText}
              onRejectedInput={ctrl.onRejectedInput}
            />
          </div>
        </FieldGroup>
        {/* One owner per message: sending, queued, failed, unknown, capacity and attachment
            notices all land here, directly above the files and the action row. */}
        <div className={styles.feedback}>
          {ctrl.parentClosed && !checkpointNoticeOwned ? (
            <LiveText text={t("Preparing session checkpoint. Your draft is kept.")} />
          ) : null}
          {capacityMessage ? <InlineError>{capacityMessage}</InlineError> : null}
          {overBy > 0 ? (
            <InlineError>
              {t("Your answer is too long. Remove {p0} characters to send it. Your text is kept.", {
                p0: formatNumber(overBy),
              })}
            </InlineError>
          ) : null}
          {ctrl.missingAttachmentNotice ? (
            <InlineError>{ctrl.missingAttachmentNotice}</InlineError>
          ) : null}
          {status ? (
            <Text
              as="div"
              size="caption"
              tone={failed ? "danger" : "secondary"}
              leading="normal"
              role={failed || uncertain ? "alert" : "status"}
              id={statusId}
              data-error={failed ? "true" : undefined}
            >
              <p className={styles.status}>
                {StatusIcon ? <StatusIcon className="icon-sm shrink-0" aria-hidden /> : null}
                <span>{status}</span>
              </p>
            </Text>
          ) : null}
          {prompt.autoResolveAt != null && !transportHeld ? (
            <Tooltip label={t("Interact to keep this question open.")} asChild>
              <Text size="caption" tone="secondary" className="tabular-nums">
                {prompt.autoResolveAt - now > 60_000
                  ? t("Optional question")
                  : t("Continues without an answer in {p0}s", {
                      p0: Math.max(0, Math.ceil((prompt.autoResolveAt - now) / 1000)),
                    })}
              </Text>
            </Tooltip>
          ) : null}
          <QuestionAttachmentError
            message={ctrl.attachmentNotice}
            blocked={ctrl.recovery.blocked || ctrl.recovery.reconcileFailed}
            retry={ctrl.recovery.retry}
          />
        </div>
        {canAttach && files.length ? (
          <div className={styles.attachments} aria-label={t("Attachments")}>
            <QuestionAttachmentList
              files={files}
              held={held}
              questionId={question.id}
              update={ctrl.updateDraft}
              busy={ctrl.setReadingAttachments}
              error={ctrl.setAttachmentNotice}
              flight={attachmentFlight}
            />
          </div>
        ) : null}
        <div className={styles.footer}>
          {canAttach ? (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              iconOnly
              label={t("Attach files")}
              tooltip={t("Attach files")}
              className={styles.attach}
              disabled={held || files.length >= MAX_ATTACHMENTS}
              disabledReason={
                held
                  ? t("Wait for the current action to finish.")
                  : t("You can attach up to {p0} files.", {
                      p0: MAX_ATTACHMENTS,
                    })
              }
              loading={ctrl.readingAttachments}
              onClick={ctrl.handlePickFiles}
            >
              <FilePlus className="icon-sm" />
            </Button>
          ) : null}
          <div className={styles.actions}>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              align="end"
              disabled={held}
              loading={dismissing}
              loadingLabel={dismissing ? pendingLabel : undefined}
              stableWidth={false}
              aria-describedby={held ? statusId : undefined}
              onClick={ctrl.skipCurrent}
            >
              {dismissing
                ? pendingLabel
                : prompt.dismissAction === "cancel"
                  ? t("Cancel question")
                  : prompt.dismissAction === "decline"
                    ? t("Decline")
                    : (dismissLabel ?? t("Skip"))}
            </Button>
            {index > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                type="button"
                disabled={held}
                disabledReason={t("Wait for the current action to finish.")}
                startIcon={<ChevronLeft />}
                onClick={ctrl.goBack}
              >
                {t("Back")}
              </Button>
            ) : null}
            {/* The icon sits against the label: after "Next", before a delivery state. Keep the
                button tight to its current label so resting "Send answer" never carries blank tail width. */}
            <Button
              variant="primary"
              tone="accent"
              size="sm"
              type="submit"
              disabled={!ready || held}
              disabledReason={ctrl.submitDisabledReason}
              loading={leadingIcon ? sending && !dismissing : undefined}
              loadingLabel={leadingIcon && sending && !dismissing ? pendingLabel : undefined}
              startIcon={
                leadingIcon ? <SubmitIcon className="icon-sm" strokeWidth={1.5} /> : undefined
              }
              endIcon={
                leadingIcon ? undefined : <SubmitIcon className="icon-sm" strokeWidth={1.5} />
              }
              stableWidth={false}
              aria-describedby={status ? statusId : undefined}
            >
              {submitLabel}
            </Button>
          </div>
        </div>
      </Text>
    </div>
  );
}
