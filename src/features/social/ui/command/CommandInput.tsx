import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { WandSparkles } from "../../../../shared/ui/icons";
import { PromptField } from "../../../../shared/ui/PromptField";

export type CommandInputProps = {
  text: string;
  busy: boolean;
  disabled?: boolean;
  onChange: (text: string) => void;
  onSubmit: () => void;
};

/** The natural-language command composer. One primary action: Plan, inside the frame's footer. */
export function CommandInput({ text, busy, disabled, onChange, onSubmit }: CommandInputProps) {
  const empty = text.trim().length === 0;
  return (
    <form
      className="command-input"
      onSubmit={(event) => {
        event.preventDefault();
        if (!empty && !busy && !disabled) onSubmit();
      }}
    >
      <PromptField
        label={t("Ask AI")}
        value={text}
        maxLength={2000}
        minRows={1}
        maxRows={6}
        placeholder={t("For example: reply to this week's pricing questions")}
        surface="raised"
        onChange={(event) => onChange(event.target.value)}
        toolbarTrailing={
          <Button
            type="submit"
            variant="primary"
            size="sm"
            startIcon={<WandSparkles className="icon-sm" strokeWidth={1.5} aria-hidden />}
            loading={busy}
            disabled={empty || disabled}
            disabledReason={disabled ? t("Wait for the current action to finish.") : undefined}
          >
            {t("Plan")}
          </Button>
        }
      />
    </form>
  );
}
