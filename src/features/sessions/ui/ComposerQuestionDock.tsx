import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft } from "../../../shared/ui/icons";
import { Button } from "../../../shared/ui/Button";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";
import { ScrollArea } from "../../../shared/ui/ScrollArea";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useT } from "../../../shared/i18n";
import { observeResize } from "../../../shared/lib/observeResize";
import type { InlineChoiceOption, InlineQuestionSet } from "../model/inlineChoiceOptions";
import { CUSTOM_OPTION_ID, type UserQuestion } from "../model/userQuestion";
import { QuestionAttachmentError } from "./QuestionAttachmentError";
import { QuestionFields } from "./QuestionFields";
import styles from "./QuestionForm.module.css";
import type { QuestionFormController } from "./useQuestionFormController";

export const COMPOSER_CHOICE_OTHER = "__other__";

export type ComposerInlineChoices = {
  blockId: string;
  options: readonly InlineChoiceOption[];
  questions?: InlineQuestionSet;
};

const NOOP_TEXT = () => true;
const NOOP = () => {};

/** Keeps the options list bounded inside the dock and paints a resting scrollbar when it overflows. */
function QuestionOptionsScrollArea({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState<"fits" | "more" | "end">("fits");
  const overflows = edge !== "fits";

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- observes DOM resize of the options scroll area and its content to keep resting scrollbar visibility synced with vertical overflow.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const limit = el.scrollHeight - el.clientHeight;
      setEdge(limit <= 1 ? "fits" : el.scrollTop >= limit - 1 ? "end" : "more");
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const stopContainer = observeResize(el, measure);
    const content = el.firstElementChild;
    const stopContent = content ? observeResize(content, measure) : undefined;
    return () => {
      el.removeEventListener("scroll", measure);
      stopContainer();
      stopContent?.();
    };
  }, []);

  return (
    <ScrollArea
      ref={ref}
      axis="y"
      scrollbar={overflows ? "always" : "auto"}
      gutter={overflows ? "stable" : "auto"}
      data-question-options-scroll=""
      data-overflows={overflows ? "true" : undefined}
      data-more-below={edge === "more" || undefined}
      className={["min-h-0 flex-1 max-h-[min(40vh,18rem)] pb-1", className]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </ScrollArea>
  );
}

type LiveDockProps = {
  mode: "live";
  controller: QuestionFormController;
  inlineQuestions?: InlineQuestionSet;
  onFocusComposer: () => void;
};

type InlineDockProps = {
  mode: "inline";
  choices: ComposerInlineChoices;
  /** Selected option index ("1", "2", ...), `COMPOSER_CHOICE_OTHER`, or `""` when nothing is picked. */
  selectedValue: string;
  disabled?: boolean;
  onSelect: (value: string) => void;
  onDismiss?: () => void;
  onFocusComposer: () => void;
  onSubmitSelected?: () => void;
};

/**
 * Single unified question dock attached directly to the top of the composer for both live
 * provider questions (`pendingQuestion`) and trailing inline reply choices. Free-text answers,
 * optional notes, dictation, mentions and attachments all flow through the composer below.
 */
export function ComposerQuestionDock(props: LiveDockProps | InlineDockProps) {
  const t = useT();

  if (props.mode === "inline") {
    const {
      choices,
      selectedValue,
      disabled = false,
      onSelect,
      onDismiss,
      onFocusComposer,
      onSubmitSelected,
    } = props;
    const inlineQuestion: UserQuestion = {
      id: `composer-choice-${choices.blockId}`,
      prompt: t("Choose an option"),
      multiSelect: false,
      allowCustom: true,
      options: choices.options.map((option) => ({
        id: option.index,
        label: option.title,
        description: option.description,
      })),
    };
    const recommendedOptionIds = new Set(
      choices.options.filter((option) => option.recommended).map((option) => option.index),
    );
    const selected = selectedValue
      ? [selectedValue === COMPOSER_CHOICE_OTHER ? CUSTOM_OPTION_ID : selectedValue]
      : [];

    return (
      <div
        data-composer-question-dock=""
        data-composer-choices=""
        {...surfaceAttributes(
          { edge: "bottom", variant: "inset" },
          `bycoda-arc flex min-h-0 flex-col px-3 pb-2 ${onDismiss ? "pt-1.5" : "pt-2"}`,
        )}
      >
        {onDismiss ? (
          <div className="mb-0.5 flex shrink-0 justify-end">
            <Button
              variant="ghost"
              size="xs"
              type="button"
              disabled={disabled}
              disabledReason={t("Wait for the current action to finish.")}
              onClick={onDismiss}
            >
              {t("Dismiss")}
            </Button>
          </div>
        ) : null}
        <QuestionOptionsScrollArea key={inlineQuestion.id}>
          <QuestionFields
            question={inlineQuestion}
            selected={selected}
            custom=""
            note=""
            onNote={NOOP_TEXT}
            onCustom={NOOP_TEXT}
            onRejectedInput={NOOP}
            locked={disabled}
            lockedReason={t("Wait for the current action to finish.")}
            externalTextInput
            compact
            recommendedOptionIds={recommendedOptionIds}
            onPickOther={onFocusComposer}
            onSubmitSelected={onSubmitSelected}
            onSelect={(optionId) =>
              onSelect(optionId === CUSTOM_OPTION_ID ? COMPOSER_CHOICE_OTHER : optionId)
            }
          />
        </QuestionOptionsScrollArea>
      </div>
    );
  }

  const { controller: ctrl, onFocusComposer } = props;
  if (!ctrl.active || !ctrl.prompt || !ctrl.question || !ctrl.presentation) return null;

  const {
    prompt,
    question,
    title,
    total,
    index,
    selected,
    customText,
    noteText,
    held,
    sending,
    transportHeld,
    overBy,
    now,
    statusId,
    formatNumber,
    presentation: {
      uncertain,
      capacityMessage,
      failed,
      dismissing,
      pendingLabel,
      status,
      StatusIcon,
    },
  } = ctrl;

  const dismissText = dismissing
    ? pendingLabel
    : prompt.dismissAction === "cancel"
      ? t("Cancel question")
      : prompt.dismissAction === "decline"
        ? t("Decline")
        : t("Skip");

  const headerless = !title && question.options.length > 0;
  const headerButtonSize = headerless ? "xs" : "sm";

  return (
    <section
      data-question-form=""
      data-composer-question-dock=""
      data-headerless={headerless ? "" : undefined}
      aria-label={t("Question")}
      aria-busy={sending}
      {...surfaceAttributes(
        { edge: "bottom", variant: "inset" },
        `bycoda-arc flex min-h-0 flex-col px-3 pb-2 ${headerless ? "pt-1.5" : "pt-2.5"}`,
      )}
      onPointerDownCapture={ctrl.interact}
      onClickCapture={ctrl.interact}
      onKeyDownCapture={ctrl.interact}
      onPasteCapture={ctrl.interact}
      onChangeCapture={ctrl.interact}
    >
      <div
        className={
          headerless
            ? "mb-0.5 flex shrink-0 items-center justify-end gap-1"
            : "mb-1.5 flex shrink-0 items-start justify-between gap-2"
        }
      >
        {headerless ? null : (
          <div className="min-w-0 flex-1">
            {title ? (
              <Text
                as="span"
                size="caption"
                tone="secondary"
                weight="medium"
                leading="normal"
                className="block [overflow-wrap:anywhere]"
              >
                {title}
              </Text>
            ) : (
              <Text
                size="body"
                tone="neutral"
                weight="medium"
                leading="normal"
                className="[overflow-wrap:anywhere]"
              >
                {question.prompt}
              </Text>
            )}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-1">
          {total > 1 ? (
            <LiveText
              className="pe-1 tabular-nums"
              size="caption"
              tone="secondary"
              leading="normal"
              text={`${index + 1} / ${total}`}
            />
          ) : null}
          {index > 0 ? (
            <Button
              variant="ghost"
              size={headerButtonSize}
              type="button"
              disabled={held}
              disabledReason={t("Wait for the current action to finish.")}
              startIcon={<ChevronLeft />}
              onClick={ctrl.goBack}
            >
              {t("Back")}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size={headerButtonSize}
            type="button"
            disabled={held}
            loading={dismissing}
            loadingLabel={dismissing ? pendingLabel : undefined}
            stableWidth={false}
            aria-describedby={held ? statusId : undefined}
            onClick={ctrl.skipCurrent}
          >
            {ctrl.draftOnly ? t("Dismiss") : dismissText}
          </Button>
        </div>
      </div>

      {title && question.options.length === 0 ? (
        <Text
          size="body"
          tone="neutral"
          weight="medium"
          leading="normal"
          className="shrink-0 [overflow-wrap:anywhere]"
        >
          {question.prompt}
        </Text>
      ) : null}

      {question.options.length > 0 ? (
        <FieldGroup variant="bare" disabled={sending}>
          <QuestionOptionsScrollArea key={question.id} className="pt-0.5">
            <QuestionFields
              recommendedOptionIds={
                props.inlineQuestions &&
                new Set(
                  props.inlineQuestions.groups[index]?.options
                    .filter((item) => item.recommended)
                    .map((item) => item.index),
                )
              }
              question={question}
              selected={selected}
              custom={customText}
              note={noteText}
              onNote={ctrl.setNoteText}
              locked={held}
              lockedReason={t("Wait for the current action to finish.")}
              externalTextInput
              compact
              onPickOther={onFocusComposer}
              onSubmitSelected={ctrl.continueCurrent}
              onSelect={ctrl.selectOption}
              onCustom={ctrl.setCustomText}
              onRejectedInput={ctrl.onRejectedInput}
            />
          </QuestionOptionsScrollArea>
        </FieldGroup>
      ) : null}

      {capacityMessage ||
      overBy > 0 ||
      ctrl.missingAttachmentNotice ||
      status ||
      (prompt.autoResolveAt != null && !transportHeld) ||
      ctrl.attachmentNotice ||
      ctrl.recovery.blocked ||
      ctrl.recovery.reconcileFailed ? (
        <div className="mt-2 grid min-w-0 shrink-0 gap-1">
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
      ) : null}
    </section>
  );
}
