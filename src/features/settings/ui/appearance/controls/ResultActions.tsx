import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { Check, Pencil, RefreshCw } from "../../../../../shared/ui/icons";
import type { Generation } from "./useGeneration";

/** What the owner can do with any result: use it at once, change it, or ask for another one. */
export function ResultActions({
  generation: { another, changeable, running, unsupported },
  used,
  useBlocked,
  using = false,
  onUse,
  onChange,
}: {
  generation: Generation;
  used: boolean;
  useBlocked?: string;
  using?: boolean;
  onUse: () => void;
  /** Moves to the message field with this result as the one to change. */
  onChange: () => void;
}) {
  const blocked = running ? t("Wait for the current action to finish.") : unsupported;
  return (
    <div className="design-studio-actions" role="group" aria-label={t("Actions")}>
      <Button
        variant="primary"
        tone="accent"
        startIcon={<Check />}
        disabled={used || !!useBlocked}
        disabledReason={useBlocked ?? t("This design is already in use.")}
        loading={using}
        onClick={onUse}
      >
        {used ? t("In use") : t("Use now")}
      </Button>
      {changeable !== undefined ? (
        <Button startIcon={<Pencil />} onClick={onChange}>
          {t("Change")}
        </Button>
      ) : null}
      {another ? (
        <Button
          startIcon={<RefreshCw />}
          disabled={!!blocked}
          disabledReason={blocked}
          onClick={another}
        >
          {t("Try something else")}
        </Button>
      ) : null}
    </div>
  );
}
