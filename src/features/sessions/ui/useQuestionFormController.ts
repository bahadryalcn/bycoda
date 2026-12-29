import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type MutableRefObject,
  type RefObject,
} from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { captureDraft } from "../../../shared/lib/draftRestore";
import { MAX_QUESTION_REPLY_CHARS, questionReplyChars } from "../../../shared/model/userQuestion";
import { attachmentsFromFiles, filesFromClipboard, pickAttachments } from "../model/attachments";
import { pastedImageText } from "../model/pastedImages";
import { dropLimitNotice, pasteLimitNotice } from "../model/pasteLimit";
import {
  questionTransportHeld,
  runQuestionAttachmentEffect,
  type QuestionDraftAttachment,
} from "../model/questionAttachments";
import { discardQuestionDraft, type QuestionDraft } from "../model/questionDrafts";
import {
  buildQuestionReply,
  questionIsComplete,
  type UserQuestionPrompt,
  type UserQuestionReply,
} from "../model/userQuestion";
import { usePresentationNow } from "./AgentClock";
import { isCustomId, nextSelection, updateCustomAnswer } from "./QuestionFields";
import { questionFormPresentation } from "./questionFormPresentation";
import { pasteQuestionImages } from "./questionImagePaste";
import { useAttachmentSink } from "./useComposerAttachments";
import { useComposerFileDrop } from "./useComposerFileDrop";
import { useQuestionAttachmentReader } from "./useQuestionAttachmentReader";
import {
  reconcileQuestionDraftAttachments,
  useQuestionAttachmentRecovery,
} from "./useQuestionAttachmentRecovery";
import { useQuestionFormDraft } from "./useQuestionFormDraft";

// One shared empty list keeps `files` stable while a question has no attachments.
const NO_FILES: NonNullable<QuestionDraft["attachments"]>[string] = [];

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

export type QuestionControllerOptions = {
  prompt: UserQuestionPrompt | undefined;
  draftScope?: string;
  parentSessionId?: string;
  sessionId?: string;
  dismissEntirePrompt?: boolean;
  attachmentsSupported?: boolean;
  remote?: boolean;
  /** External container hosting the form/composer (used for parent-input snapshots and file drop). */
  containerRef?: RefObject<HTMLElement | null>;
  /** Optional caller-owned ref synced with the current step's attachments (for external drop hosts). */
  filesRef?: MutableRefObject<QuestionDraftAttachment[]>;
  /** Optional caller-owned flight lock ref shared with `QuestionAttachmentList`. */
  attachmentFlight?: MutableRefObject<boolean>;
  /** When true, the host composer owns drag-and-drop wiring onto `containerRef`. */
  externalDropHost?: boolean;
  onReply?: (requestId: number, reply: UserQuestionReply) => void;
  /** Printed questions send as a regular chat message (or dismiss locally), never a Host question reply. */
  onDraftReply?: (reply: UserQuestionReply) => boolean | void;
  onInteraction?: (requestId: number) => void;
};

export function useQuestionFormController({
  prompt,
  draftScope,
  parentSessionId,
  sessionId,
  dismissEntirePrompt,
  attachmentsSupported = true,
  remote = false,
  containerRef,
  filesRef: externalFilesRef,
  attachmentFlight: externalAttachmentFlight,
  externalDropHost = false,
  onReply,
  onDraftReply,
  onInteraction,
}: QuestionControllerOptions) {
  const t = useT();
  const { formatNumber } = useFormat();
  const {
    draftKey,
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
  } = useQuestionFormDraft(prompt, draftScope, parentSessionId, containerRef);

  const { step, answers, custom } = draft;
  const statusId = useId();
  // Countdown label only; auto-resolve and interaction checks run on the host's deadline.
  const now = usePresentationNow(prompt?.autoResolveAt != null);
  const [attachmentNoticeState, setAttachmentNoticeState] = useState<{
    key: string | null;
    value: string | null;
  }>({ key: draftKey, value: null });
  const attachmentNotice =
    attachmentNoticeState.key === draftKey ? attachmentNoticeState.value : null;
  const setAttachmentNotice = (next: string | null | ((current: string | null) => string | null)) =>
    setAttachmentNoticeState((current) => {
      const base = current.key === draftKey ? current.value : null;
      const value = typeof next === "function" ? next(base) : next;
      return current.key === draftKey && current.value === value
        ? current
        : { key: draftKey, value };
    });

  const [readingState, setReadingState] = useState<{ key: string | null; value: boolean }>({
    key: draftKey,
    value: false,
  });
  const readingAttachments = readingState.key === draftKey ? readingState.value : false;
  const setReadingAttachments = (next: boolean | ((current: boolean) => boolean)) =>
    setReadingState((current) => {
      const base = current.key === draftKey ? current.value : false;
      return { key: draftKey, value: typeof next === "function" ? next(base) : next };
    });

  const internalAttachmentFlight = useRef(false);
  const attachmentFlight = externalAttachmentFlight ?? internalAttachmentFlight;
  const recovery = useQuestionAttachmentRecovery(
    draft,
    readingAttachments,
    updateDraft,
    setAttachmentNotice,
    sessionId,
    draftKey,
    prompt,
    setReadingAttachments,
  );

  const sending = submitting || prompt?.delivery === "sending";
  const transportHeld = questionTransportHeld(
    parentClosed,
    sending,
    localUnknown || draft.delivery === "unknown",
    prompt?.delivery,
  );
  const held = transportHeld || !reserved || readingAttachments || recovery.blocked;

  const interact = () => {
    if (!prompt || !reserved || !reservation.current?.current() || !parentChanged.canMutate())
      return;
    if (prompt.autoResolveAt != null) onInteraction?.(prompt.requestId);
  };

  const questions = prompt?.questions ?? [];
  const total = questions.length;
  const index = Math.min(step, Math.max(total - 1, 0));
  const question = questions[index];
  const active = Boolean(prompt && question && (onReply || onDraftReply));
  const canAttach =
    attachmentsSupported && !!question?.allowCustom && !question.preserveCustomWhitespace;
  const attachUnavailableReason =
    !question || !attachmentsSupported
      ? undefined
      : !question.allowCustom
        ? t("This question accepts only the listed choices, not file attachments.")
        : question.preserveCustomWhitespace
          ? t("This question expects typed text only and does not accept file attachments.")
          : undefined;
  const files = draft.attachments?.[question?.id ?? ""] ?? NO_FILES;
  const internalFilesRef = useRef(files);
  const filesRef = externalFilesRef ?? internalFilesRef;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- async attachment reads check the files of the last committed render.
  useLayoutEffect(() => {
    filesRef.current = files;
  }, [files, filesRef]);

  const readAttachments = useQuestionAttachmentReader({
    canAttach,
    held,
    interact,
    attachmentFlight,
    setReadingAttachments,
    setAttachmentError: setAttachmentNotice,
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
    enabled: !externalDropHost && active && canAttach,
    disabled: held,
    attachmentsSupported: canAttach,
    boxRef: containerRef ?? form,
    sinkRef: sink,
    attachmentsRef: filesRef,
    persistBlobs: false,
    readDroppedAttachments: readAttachments,
    setPasteError: setAttachmentNotice,
  });

  const last = index >= total - 1;
  // The Host refuses a longer reply, so say so here, keep every typed character and hold Send.
  const overBy = active
    ? questionReplyChars(
        buildQuestionReply(questions, answers, custom, draft.attachments, draft.notes),
      ) - MAX_QUESTION_REPLY_CHARS
    : 0;
  const missingAttachmentStepIndex = questions.findIndex((item) =>
    (draft.attachments?.[item.id] ?? NO_FILES).some((file) => file.missing),
  );
  const hasMissingAttachment =
    missingAttachmentStepIndex >= 0 ||
    Object.values(draft.attachments ?? {})
      .flat()
      .some((file) => file.missing);
  const currentHasMissingAttachment = files.some((file) => file.missing);
  // Final submission requires every step's attachments to be present; earlier steps stay blocked
  // only by their own missing attachments so Back -> Next still lets the user reach and repair a
  // later step.
  const missingBlocksContinue = last ? hasMissingAttachment : currentHasMissingAttachment;
  // Unreconciled custody attachments block only final submission; Back, Next, Remove and Skip stay
  // available so the user can release a permanently pending file and still send their answer.
  const reconcileBlocksContinue = last && recovery.reconcileFailed;
  const missingAttachmentNotice = hasMissingAttachment
    ? missingAttachmentStepIndex >= 0 && missingAttachmentStepIndex !== index
      ? t("An attachment on step {p0} is missing. Remove or re-attach it before sending.", {
          p0: missingAttachmentStepIndex + 1,
        })
      : t("An attachment is missing. Remove or re-attach it before sending.")
    : undefined;
  const ready = question
    ? overBy <= 0 &&
      !missingBlocksContinue &&
      !reconcileBlocksContinue &&
      (questionIsComplete(question, answers, custom) || (canAttach && files.length > 0))
    : false;

  const selected = question ? (answers[question.id] ?? []) : [];
  const customSelected = question ? selected.some((id) => isCustomId(question, id)) : false;
  const incompleteReason =
    question && !ready && !held && overBy <= 0 && !missingBlocksContinue && !reconcileBlocksContinue
      ? question.options.length === 0 || customSelected
        ? t("Type an answer to continue")
        : question.multiSelect
          ? t("Choose at least one option to continue")
          : t("Choose an option to continue")
      : undefined;
  const fixedSelected = question ? selected.some((id) => !isCustomId(question, id)) : false;
  const customText = question ? (custom[question.id] ?? "") : "";
  const noteText = question ? (draft.notes?.[question.id] ?? "") : "";
  const acceptsExternalText = Boolean(
    question &&
    question.allowCustom &&
    (question.options.length === 0 || customSelected || !question.preserveCustomWhitespace),
  );
  const externalTextKind: "custom" | "note" | "none" =
    !acceptsExternalText || !question
      ? "none"
      : question.options.length === 0 || customSelected || !fixedSelected
        ? "custom"
        : "note";
  const externalTextValue =
    externalTextKind === "custom" ? customText : externalTextKind === "note" ? noteText : "";
  const selectedChips = question
    ? selected
        .filter((id) => !isCustomId(question, id))
        .map((id) => ({
          id,
          label: question.options.find((option) => option.id === id)?.label ?? id,
        }))
    : [];

  const sendNow = (
    reply: UserQuestionReply,
    pendingAction: QuestionDraft["pendingAction"] = "answer",
  ) => {
    if (!prompt || (!onReply && !onDraftReply) || submitted.current || held) return;
    const originalReservation = reservation.current;
    if (!originalReservation?.current()) return;
    const admitted = parentChanged.admit();
    if (!admitted) return;
    applyAdmitted(admitted, () => {
      if (onDraftReply) {
        if (onDraftReply(reply) === false) return;
        submitted.current = true;
        if (draftScope) discardQuestionDraft(draftScope, prompt);
        return;
      }
      if (!onReply) return;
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
  const send = (
    reply: UserQuestionReply,
    action: QuestionDraft["pendingAction"] = "answer",
    options?: { reconcileVerified?: boolean },
  ) => {
    const all = Object.values(draftRef.current.attachments ?? {}).flat();
    if (
      held ||
      (reply.kind === "answered" &&
        ((!options?.reconcileVerified &&
          recovery.reconcileFailed &&
          all.some((file) => file.questionCustody)) ||
          all.some((file) => file.missing)))
    )
      return;
    if (questionReplyChars(reply) > MAX_QUESTION_REPLY_CHARS) return;
    runQuestionAttachmentEffect(
      all,
      reply.kind === "answered" ? "retain" : "release",
      () => sendNow(reply, action),
      setReadingAttachments,
      setAttachmentNotice,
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
    if (!prompt || held || submitted.current) return;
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
      const remaining = Object.values(nextAttachments).flat();
      if (
        draftKey &&
        remaining.some((file) => file.questionCustody) &&
        (recovery.reconcileFailed || remaining.some((file) => file.questionCustody && file.missing))
      ) {
        if (attachmentFlight.current) return;
        attachmentFlight.current = true;
        setReadingAttachments(true);
        void reconcileQuestionDraftAttachments(prompt, sessionId, draftKey, nextAttachments)
          .then((resolved) => {
            attachmentFlight.current = false;
            setReadingAttachments(false);
            if (!mounted.current || submitted.current) return;
            const updated = updateDraft((current) => ({
              ...current,
              attachments: resolved,
            }));
            if (!updated) return;
            recovery.clearReconcileFailure();
            send(
              buildQuestionReply(questions, nextAnswers, nextCustom, resolved, nextNotes),
              "dismiss",
              { reconcileVerified: true },
            );
          })
          .catch(() => {
            attachmentFlight.current = false;
            setReadingAttachments(false);
            if (!mounted.current) return;
            setAttachmentNotice(
              t(
                "Could not verify saved attachments for this question. Your draft is kept. Try again.",
              ),
            );
          });
        return;
      }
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
    if (!prompt || held || submitted.current) return;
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
      setAttachmentNotice,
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

  const goBack = () => {
    if (held || index <= 0) return;
    updateDraft((current) => ({ ...current, step: index - 1 }));
  };

  const selectOption = (optionId: string) => {
    if (!question) return;
    interact();
    updateDraft((current) => ({
      ...current,
      answers: {
        ...current.answers,
        [question.id]: nextSelection(question, current.answers[question.id] ?? [], optionId),
      },
    }));
  };

  const removeSelectedOption = (optionId: string) => {
    if (!question || held) return;
    interact();
    updateDraft((current) => {
      const existing = current.answers[question.id] ?? [];
      const next = existing.filter((id) => id !== optionId);
      return {
        ...current,
        answers: { ...current.answers, [question.id]: next },
      };
    });
  };

  const setCustomText = (value: string) => {
    if (!question) return false;
    interact();
    return updateDraft((current) => updateCustomAnswer(current, question, value));
  };

  const setNoteText = (value: string) => {
    if (!question) return false;
    interact();
    return updateDraft((current) => ({
      ...current,
      notes: { ...current.notes, [question.id]: value },
    }));
  };

  const applyExternalText = (value: string) => {
    if (!question || !question.allowCustom) return false;
    interact();
    const currentSelected = draftRef.current.answers[question.id] ?? [];
    const currentCustomSelected = currentSelected.some((id) => isCustomId(question, id));
    const currentFixedSelected = currentSelected.some((id) => !isCustomId(question, id));
    if (question.options.length === 0 || currentCustomSelected) {
      return updateDraft((current) => updateCustomAnswer(current, question, value));
    }
    if (currentFixedSelected && !question.preserveCustomWhitespace) {
      return updateDraft((current) => ({
        ...current,
        notes: { ...current.notes, [question.id]: value },
      }));
    }
    if (value.length > 0) {
      return updateDraft((current) => updateCustomAnswer(current, question, value));
    }
    return updateDraft((current) => ({
      ...current,
      custom: { ...current.custom, [question.id]: "" },
    }));
  };

  const onRejectedInput = () => {
    if (mounted.current) parentChanged();
  };

  const handlePickFiles = () => {
    if (!canAttach || held) return;
    readAttachments(() => pickAttachments());
  };

  const handleDropLimit = (event: DragEvent) => {
    const tooLong = held ? null : dropLimitNotice(event, event.target, canAttach);
    if (!tooLong) return;
    event.preventDefault();
    event.stopPropagation();
    setAttachmentNotice(tooLong);
  };

  const handlePaste = (event: ClipboardEvent) => {
    if (!question) return;
    // Locked fields take no text.
    const target = held ? null : captureDraft(event.target);
    const tooLong =
      target && pasteLimitNotice(event.clipboardData, target, canAttach ? "never" : "unsupported");
    if (tooLong) {
      event.preventDefault();
      event.stopPropagation();
      setAttachmentNotice(tooLong);
      return;
    }
    // Typed fields keep their exact text.
    const landing = question.allowCustom && !question.preserveCustomWhitespace ? target : null;
    const withImages = landing && pastedImageText(event.clipboardData, landing, false);
    if (withImages) {
      event.preventDefault();
      event.stopPropagation();
      const paste = pasteQuestionImages(landing, withImages, question.id, () => draftRef.current);
      if (!paste) return;
      const attach = () => {
        if (paste.hasFiles()) readAttachments(paste.read, paste);
        else {
          setAttachmentNotice(paste.notice([]));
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
          if (mounted.current) setAttachmentNotice(t("Something went wrong. Try again."));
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
  };

  const heading = question ? question.header?.trim() || prompt?.title?.trim() : undefined;
  // Providers may repeat the entire question as their header.
  const title = question && heading && heading !== question.prompt.trim() ? heading : undefined;
  const presentation = prompt
    ? questionFormPresentation({
        t,
        prompt,
        sending,
        localUnknown,
        draftDelivery: draft.delivery,
        pendingAction: draft.pendingAction,
        capacityIssue,
        last,
      })
    : undefined;
  const leadingIcon = last || Boolean(presentation?.stateful);
  const submitDisabledReason = sending
    ? undefined
    : held
      ? readingAttachments
        ? t("Wait for the current attachments to finish loading")
        : recovery.blocked
          ? (attachmentNotice ?? t("Wait for the current attachments to finish loading"))
          : parentClosed
            ? t("Preparing session checkpoint. Your draft is kept.")
            : transportHeld
              ? (presentation?.status ?? t("Wait for the current action to finish."))
              : (presentation?.capacityMessage ?? t("Wait for the current action to finish."))
      : !ready
        ? overBy > 0
          ? t("Your answer is too long. Remove {p0} characters to send it. Your text is kept.", {
              p0: formatNumber(overBy),
            })
          : reconcileBlocksContinue
            ? (attachmentNotice ??
              t(
                "Could not verify saved attachments for this question. Your draft is kept. Try again.",
              ))
            : missingBlocksContinue && missingAttachmentNotice
              ? missingAttachmentNotice
              : incompleteReason
        : undefined;

  return {
    active,
    draftOnly: !!onDraftReply,
    prompt,
    question,
    questions,
    index,
    total,
    last,
    title,
    draftKey,
    draft,
    updateDraft,
    parentClosed,
    selected,
    customSelected,
    fixedSelected,
    customText,
    noteText,
    selectedChips,
    acceptsExternalText,
    externalTextKind,
    externalTextValue,
    canAttach,
    attachUnavailableReason,
    files,
    attachmentNotice,
    missingAttachmentNotice,
    setAttachmentNotice,
    readingAttachments,
    setReadingAttachments,
    recovery,
    sending,
    transportHeld,
    held,
    overBy,
    ready,
    incompleteReason,
    submitDisabledReason,
    now,
    statusId,
    presentation,
    leadingIcon,
    formatNumber,
    interact,
    selectOption,
    removeSelectedOption,
    setCustomText,
    setNoteText,
    applyExternalText,
    onRejectedInput,
    goBack,
    skipCurrent,
    continueCurrent,
    handlePickFiles,
    readAttachments,
    handleDropLimit,
    handlePaste,
  };
}

export type QuestionFormController = ReturnType<typeof useQuestionFormController>;
