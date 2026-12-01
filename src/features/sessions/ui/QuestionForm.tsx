import { Tooltip } from "../../../shared/ui/Tooltip";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { QuestionFields, updateCustomAnswer, nextSelection } from "./QuestionFields";
import { useQuestionFormDraft } from "./useQuestionFormDraft";
import { useQuestionAttachmentRecovery } from "./useQuestionAttachmentRecovery";
import { useQuestionAttachmentReader } from "./useQuestionAttachmentReader";
import { pasteQuestionImages } from "./questionImagePaste";
import { pastedImageText } from "../model/pastedImages";
import { dropLimitNotice, pasteLimitNotice } from "../model/pasteLimit";
import { captureDraft } from "../../../shared/lib/draftRestore";
import { questionFormPresentation } from "./questionFormPresentation";
import { QuestionAttachmentError } from "./QuestionAttachmentError";
import { InlineError } from "../../../shared/ui/InlineError";
import { Button } from "../../../shared/ui/Button";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import styles from "./QuestionForm.module.css";
import { LiveText } from "../../../shared/ui/LiveText";
import { QuestionAttachmentList } from "./QuestionAttachmentList";
import { useComposerFileDrop } from "./useComposerFileDrop";
import { useAttachmentSink } from "./useComposerAttachments";
import {
  attachmentsFromFiles,
  filesFromClipboard,
  pickAttachments,
  MAX_ATTACHMENTS,
} from "../model/attachments";
import { questionTransportHeld, runQuestionAttachmentEffect } from "../model/questionAttachments";
import { useFormat, useT } from "../../../shared/i18n";
import { MAX_QUESTION_REPLY_CHARS, questionReplyChars } from "../../../shared/model/userQuestion";
import { usePresentationNow } from "./AgentClock";
import { useLayoutEffect, useId, useRef, useState } from "react";
import { ChevronLeft, FilePlus } from "../../../shared/ui/icons";
import { questionDraftKey, type QuestionDraft } from "../model/questionDrafts";
import {
  buildQuestionReply,
  questionIsComplete,
  type UserQuestionPrompt,
  type UserQuestionReply,
} from "../model/userQuestion";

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

// One shared empty list keeps `files` stable while a question has no attachments.
const NO_FILES: NonNullable<QuestionDraft["attachments"]>[string] = [];

export function QuestionForm(props: Props) {
  return <QuestionFormContent key={questionDraftKey(props.draftScope, props.prompt)} {...props} />;
}

/** Runs `run` under an admitted parent change and always releases the admission. */
function applyAdmitted(
  admitted: { apply: (run: () => void) => unknown; finish: () => void },
  run: () => void,
) {
  try {
    admitted.apply(run);
  } finally {
    admitted.finish();
  }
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
  const { formatNumber } = useFormat();
  const {
    draft,
    draftRef,
    setDraft,
    submitted,
    submitting,
    setSubmitting,
    localUnknown,
    setLocalUnknown,
    form,
    parentClosed,
    parentChanged,
    reserved,
    reservation,
    mounted,
    capacityIssue,
    updateDraft,
  } = useQuestionFormDraft(prompt, draftScope, parentSessionId);
  const { step, answers, custom } = draft;
  const statusId = useId();
  // Countdown label only; auto-resolve and interaction checks run on the host's deadline.
  const now = usePresentationNow(prompt.autoResolveAt != null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [readingAttachments, setReadingAttachments] = useState(false);
  const attachmentFlight = useRef(false);
  const recovery = useQuestionAttachmentRecovery(
    draft,
    readingAttachments,
    updateDraft,
    setAttachmentError,
    sessionId,
    questionDraftKey(draftScope, prompt),
    prompt,
    setReadingAttachments,
  );
  const sending = submitting || prompt.delivery === "sending";
  const transportHeld = questionTransportHeld(
    parentClosed,
    sending,
    localUnknown || draft.delivery === "unknown",
    prompt.delivery,
  );
  const held = transportHeld || !reserved || readingAttachments || recovery.blocked;

  const interact = () => {
    if (!reserved || !reservation.current?.current() || !parentChanged.canMutate()) return;
    if (prompt.autoResolveAt != null) onInteraction?.(prompt.requestId);
  };

  const questions = prompt.questions;
  const total = questions.length;
  const index = Math.min(step, Math.max(total - 1, 0));
  const question = questions[index];
  const canAttach =
    attachmentsSupported && !!question?.allowCustom && !question.preserveCustomWhitespace;
  const files = draft.attachments?.[question?.id ?? ""] ?? NO_FILES;
  const filesRef = useRef(files);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- async attachment reads check the files of the last committed render.
  useLayoutEffect(() => {
    filesRef.current = files;
  }, [files]);
  const readAttachments = useQuestionAttachmentReader({
    canAttach,
    held,
    interact,
    attachmentFlight,
    setReadingAttachments,
    setAttachmentError,
    parentChanged,
    draftRef,
    mounted,
    reservation,
    updateDraft,
    sessionId,
    draftScope,
    prompt,
    question,
    t,
  });
  const sink = useAttachmentSink({
    attachmentsSupported: canAttach,
    remote,
    addAttachments: () => {},
  });
  useComposerFileDrop({
    enabled: canAttach,
    disabled: held,
    attachmentsSupported: canAttach,
    boxRef: form,
    sinkRef: sink,
    attachmentsRef: filesRef,
    persistBlobs: false,
    readDroppedAttachments: readAttachments,
    setPasteError: setAttachmentError,
  });
  const last = index >= total - 1;
  // The Host refuses a longer reply, so say so here, keep every typed character and hold Send.
  const overBy =
    questionReplyChars(
      buildQuestionReply(questions, answers, custom, draft.attachments, draft.notes),
    ) - MAX_QUESTION_REPLY_CHARS;
  const ready = question
    ? overBy <= 0 &&
      !Object.values(draft.attachments ?? {})
        .flat()
        .some((file) => file.missing) &&
      (questionIsComplete(question, answers, custom) || (canAttach && files.length > 0))
    : false;

  const sendNow = (
    reply: UserQuestionReply,
    pendingAction: QuestionDraft["pendingAction"] = "answer",
  ) => {
    if (submitted.current || held) return;
    const originalReservation = reservation.current;
    if (!originalReservation?.current()) return;
    const admitted = parentChanged.admit();
    if (!admitted) return;
    applyAdmitted(admitted, () => {
      if (
        !updateDraft((current) => ({
          ...current,
          delivery: "sending",
          pendingAction,
        }))
      )
        return;
      submitted.current = true;
      setSubmitting(true);
      setLocalUnknown(false);
      parentChanged();
      try {
        onReply(prompt.requestId, reply);
      } catch {
        if (mounted.current) setSubmitting(false);
        // A callback can throw after dispatch. Only an authoritative failed
        // transport update can establish that sending again is safe.
        if (mounted.current) setLocalUnknown(true);
        // This is the original synchronous admitted continuation, including
        // when dispatch retired the view. It records uncertainty, never retries.
        const original = originalReservation.read();
        if (original) {
          const retained = originalReservation.write({
            ...original,
            delivery: "unknown",
          });
          if (retained.ok && mounted.current && reservation.current === originalReservation) {
            draftRef.current = retained.value;
            setDraft(retained.value);
            parentChanged();
          }
        }
      }
    });
  };
  const send = (reply: UserQuestionReply, action: QuestionDraft["pendingAction"] = "answer") => {
    const all = Object.values(draftRef.current.attachments ?? {}).flat();
    if (held || (reply.kind === "answered" && all.some((file) => file.missing))) return;
    if (questionReplyChars(reply) > MAX_QUESTION_REPLY_CHARS) return;
    runQuestionAttachmentEffect(
      all,
      reply.kind === "answered" ? "retain" : "release",
      () => sendNow(reply, action),
      setReadingAttachments,
      setAttachmentError,
      attachmentFlight,
    );
  };
  const finish = (
    nextAnswers = answers,
    nextCustom = custom,
    pendingAction: QuestionDraft["pendingAction"] = "answer",
  ) =>
    send(
      buildQuestionReply(
        questions,
        nextAnswers,
        nextCustom,
        draftRef.current.attachments,
        draftRef.current.notes,
      ),
      pendingAction,
    );

  const skipNow = () => {
    if (held || submitted.current) return;
    if (
      dismissEntirePrompt ||
      prompt.dismissAction === "cancel" ||
      prompt.dismissAction === "decline"
    ) {
      send({ kind: "skipped" }, "dismiss");
      return;
    }
    if (!question) {
      finish(answers, custom, "dismiss");
      return;
    }
    const nextAnswers = { ...answers };
    const nextCustom = { ...custom };
    const nextAttachments = { ...draftRef.current.attachments };
    delete nextAttachments[question.id];
    delete nextAnswers[question.id];
    delete nextCustom[question.id];
    const nextNotes = { ...draftRef.current.notes };
    delete nextNotes[question.id];
    if (last) {
      if (
        !updateDraft((current) => ({
          ...current,
          notes: nextNotes,
          answers: nextAnswers,
          custom: nextCustom,
          attachments: nextAttachments,
        }))
      )
        return;
      finish(nextAnswers, nextCustom, "dismiss");
      return;
    }
    updateDraft(() => ({
      notes: nextNotes,
      answers: nextAnswers,
      custom: nextCustom,
      attachments: nextAttachments,
      step: index + 1,
    }));
  };

  const skipCurrent = () => {
    if (held || submitted.current) return;
    if (
      dismissEntirePrompt ||
      prompt.dismissAction === "cancel" ||
      prompt.dismissAction === "decline"
    ) {
      skipNow();
      return;
    }
    runQuestionAttachmentEffect(
      files,
      "release",
      skipNow,
      setReadingAttachments,
      setAttachmentError,
      attachmentFlight,
    );
  };
  const continueCurrent = () => {
    if (!question || !ready || held || submitted.current) return;
    if (last) {
      finish();
      return;
    }
    updateDraft((current) => ({ ...current, step: index + 1 }));
  };

  if (!question) return null;

  const heading = question.header?.trim() || prompt.title?.trim();
  // Providers may repeat the entire question as their header.
  const title = heading && heading !== question.prompt.trim() ? heading : undefined;
  const {
    uncertain,
    capacityMessage,
    failed,
    dismissing,
    pendingLabel,
    stateful,
    status,
    waitingDescription,
    StatusIcon,
    SubmitIcon,
    submitLabel,
  } = questionFormPresentation({
    t,
    prompt,
    sending,
    localUnknown,
    draftDelivery: draft.delivery,
    pendingAction: draft.pendingAction,
    capacityIssue,
    last,
  });
  // The main action's icon leads its label on the last step and while it names a delivery state.
  const leadingIcon = last || stateful;

  return (
    <div
      className="px-1.5 pb-1.5"
      data-question-form
      onPointerDownCapture={interact}
      onClickCapture={interact}
      onKeyDownCapture={interact}
      onPasteCapture={interact}
      onChangeCapture={interact}
    >
      <Text
        as="form"
        ref={form}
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
        onDrop={(event) => {
          const tooLong = held ? null : dropLimitNotice(event, event.target, canAttach);
          if (!tooLong) return;
          event.preventDefault();
          event.stopPropagation();
          setAttachmentError(tooLong);
        }}
        onPaste={(event) => {
          // Locked fields take no text.
          const target = held ? null : captureDraft(event.target);
          const tooLong =
            target &&
            pasteLimitNotice(event.clipboardData, target, canAttach ? "never" : "unsupported");
          if (tooLong) {
            event.preventDefault();
            event.stopPropagation();
            setAttachmentError(tooLong);
            return;
          }
          // Typed fields keep their exact text.
          const landing =
            question.allowCustom && !question.preserveCustomWhitespace ? target : null;
          const withImages = landing && pastedImageText(event.clipboardData, landing, false);
          if (withImages) {
            event.preventDefault();
            event.stopPropagation();
            const paste = pasteQuestionImages(
              landing,
              withImages,
              question.id,
              () => draftRef.current,
            );
            if (!paste) return;
            const attach = () => {
              if (paste.hasFiles()) readAttachments(paste.read, paste);
              else {
                setAttachmentError(paste.notice([]));
                paste.release();
              }
            };
            if (!paste.prepare) {
              attach();
              return;
            }
            paste
              .prepare()
              .then((mark) => {
                if (!mounted.current) {
                  paste.release();
                  return;
                }
                updateDraft(mark);
                attach();
              })
              .catch((error: unknown) => {
                paste.release();
                console.warn("A pasted text could not be placed in the answer", error);
                if (mounted.current) setAttachmentError(t("Something went wrong. Try again."));
              });
            return;
          }
          const pasted = filesFromClipboard(event.clipboardData);
          if (!canAttach || !pasted.length) return;
          event.preventDefault();
          event.stopPropagation();
          // Valid files attach; blobs left out are named by the reader's notice.
          readAttachments((onSkipped) =>
            attachmentsFromFiles(pasted, { persistBlobs: false, onSkipped }),
          );
        }}
        onSubmit={(event) => {
          event.preventDefault();
          continueCurrent();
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
              selected={answers[question.id] ?? []}
              custom={custom[question.id] ?? ""}
              note={draft.notes?.[question.id] ?? ""}
              onNote={(value) =>
                updateDraft((current) => ({
                  ...current,
                  notes: { ...current.notes, [question.id]: value },
                }))
              }
              locked={held}
              lockedReason={t("Wait for the current action to finish.")}
              onSelect={(optionId) =>
                updateDraft((current) => ({
                  ...current,
                  answers: {
                    ...current.answers,
                    [question.id]: nextSelection(
                      question,
                      current.answers[question.id] ?? [],
                      optionId,
                    ),
                  },
                }))
              }
              onCustom={(value) =>
                updateDraft((current) => updateCustomAnswer(current, question, value))
              }
              onRejectedInput={() => {
                if (mounted.current) parentChanged();
              }}
            />
          </div>
        </FieldGroup>
        {/* One owner per message: sending, queued, failed, unknown, capacity and attachment
            notices all land here, directly above the files and the action row. */}
        <div className={styles.feedback}>
          {parentClosed && !checkpointNoticeOwned ? (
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
            message={attachmentError}
            blocked={recovery.blocked}
            retry={recovery.retry}
          />
        </div>
        {canAttach && files.length ? (
          <div className={styles.attachments} aria-label={t("Attachments")}>
            <QuestionAttachmentList
              files={files}
              held={held}
              questionId={question.id}
              update={updateDraft}
              busy={setReadingAttachments}
              error={setAttachmentError}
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
              loading={readingAttachments}
              onClick={() => readAttachments(() => pickAttachments())}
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
              loadingLabel={pendingLabel}
              aria-describedby={held ? statusId : undefined}
              onClick={skipCurrent}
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
                onClick={() => updateDraft((current) => ({ ...current, step: index - 1 }))}
              >
                {t("Back")}
              </Button>
            ) : null}
            {/* The icon sits against the label: after "Next", before a delivery state. Only the
                last step and the delivery states reserve width for the labels they can show, so a
                plain "Next" is as wide as its text. */}
            <Button
              variant="primary"
              size="sm"
              type="submit"
              disabled={!ready || held}
              loading={leadingIcon ? sending && !dismissing : undefined}
              loadingLabel={leadingIcon ? pendingLabel : undefined}
              startIcon={leadingIcon ? <SubmitIcon /> : undefined}
              endIcon={leadingIcon ? undefined : <SubmitIcon />}
              stableWidth={leadingIcon}
              reserveLabels={last ? [t("Send again"), t("Connection issue")] : undefined}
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
