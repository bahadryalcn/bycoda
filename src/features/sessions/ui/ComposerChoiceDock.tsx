import { useT } from "../../../shared/i18n";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import type { InlineChoiceOption } from "../model/inlineChoiceOptions";

export const COMPOSER_CHOICE_OTHER = "__other__";

export type ComposerInlineChoices = {
  blockId: string;
  options: readonly InlineChoiceOption[];
};

/**
 * Docks the latest completed reply's trailing choices directly onto the top of the composer so
 * notes, custom answers, dictation, and attachments all reuse the real composer input.
 */
export function ComposerChoiceDock({
  choices,
  selectedValue,
  disabled = false,
  onSelect,
  onDismiss,
  onSubmitSelected,
}: {
  choices: ComposerInlineChoices;
  /** Selected option index ("1", "2", ...), `COMPOSER_CHOICE_OTHER`, or `""` when nothing is picked. */
  selectedValue: string;
  disabled?: boolean;
  onSelect: (value: string) => void;
  onDismiss?: () => void;
  onSubmitSelected?: () => void;
}) {
  const t = useT();
  const radioOptions = [
    ...choices.options.map((option) => ({
      value: option.index,
      label: option.recommended ? (
        <span className="inline-flex flex-wrap items-center gap-2">
          <span>{option.title}</span>
          <Badge tone="accent" size="xs">
            {t("Recommended")}
          </Badge>
        </span>
      ) : (
        option.title
      ),
      description: option.description,
    })),
    {
      value: COMPOSER_CHOICE_OTHER,
      label: t("Other"),
    },
  ];

  return (
    <div
      data-composer-choices
      {...surfaceAttributes({ edge: "bottom", variant: "inset" }, "px-3 pt-2.5 pb-2.5")}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <Text as="span" size="caption" tone="secondary" weight="medium">
          {t("Choose an option")}
        </Text>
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
      <RadioGroup
        compact
        label={t("Choose an option")}
        name={`composer-choice-${choices.blockId}`}
        value={selectedValue}
        disabled={disabled}
        options={radioOptions}
        onValueChange={onSelect}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.shiftKey &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            selectedValue &&
            selectedValue !== COMPOSER_CHOICE_OTHER &&
            onSubmitSelected
          ) {
            event.preventDefault();
            onSubmitSelected();
          }
        }}
        className="[&>legend]:sr-only"
      />
    </div>
  );
}
