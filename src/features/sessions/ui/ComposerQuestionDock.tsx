import { ChevronLeft } from "../../../shared/ui/icons";
import { Button } from "../../../shared/ui/Button";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import { LiveText } from "../../../shared/ui/LiveText";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useT } from "../../../shared/i18n";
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
          "bycoda-arc px-3 pt-2.5 pb-2.5",
        )}
      >
        <div className="flex justify-end">
          {onDismiss ? (
            <Button
              variant="ghost"
              size="sm"
              type="button"
              disabled={disabled}
              disabledReason={t("Wait for the current action to finish.")}
              onClick={onDismiss}
            >
              {t("Dismiss")}
            </Button>
          ) : null}
        </div>
        <div className="max-h-[min(40vh,18rem)] overflow-y-auto">
          <QuestionFields
            key={inlineQuestion.id}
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
        </div>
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

  return (
    <section
      data-question-form=""
      data-composer-question-dock=""
      aria-label={t("Question")}
      aria-busy={sending}
      {...surfaceAttributes({ edge: "bottom", variant: "inset" }, "bycoda-arc px-3 pt-2.5 pb-2.5")}
      onPointerDownCapture={ctrl.interact}
      onClickCapture={ctrl.interact}
      onKeyDownCapture={ctrl.interact}
      onPasteCapture={ctrl.interact}
      onChangeCapture={ctrl.interact}
    >
      <div className="mb-2 flex items-start justify-between gap-2">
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
          ) : question.options.length === 0 ? (
            <Text
              size="body"
              tone="neutral"
              weight="medium"
              leading="normal"
              className="[overflow-wrap:anywhere]"
            >
              {question.prompt}
            </Text>
          ) : null}
        </div>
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
          <Button
            variant="ghost"
            size="sm"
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
          className="[overflow-wrap:anywhere]"
        >
          {question.prompt}
        </Text>
      ) : null}

      {question.options.length > 0 ? (
        <FieldGroup variant="bare" disabled={sending}>
          <div key={question.id} className="max-h-[min(40vh,18rem)] overflow-y-auto py-0.5">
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
          </div>
        </FieldGroup>
      ) : null}

      {capacityMessage ||
      overBy > 0 ||
      status ||
      (prompt.autoResolveAt != null && !transportHeld) ||
      ctrl.attachmentNotice ||
      ctrl.recovery.blocked ? (
        <div className="mt-2 grid min-w-0 gap-1">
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
            message={ctrl.attachmentNotice}
            blocked={ctrl.recovery.blocked}
            retry={ctrl.recovery.retry}
          />
        </div>
      ) : null}
    </section>
  );
}
