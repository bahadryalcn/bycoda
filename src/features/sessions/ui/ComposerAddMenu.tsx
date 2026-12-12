import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Plus } from "../../../shared/ui/icons";

/** The plus button that opens the file picker, shared by the chat composer and the queued message editor. */
export function ComposerAddMenu({
  className,
  usageGuide,
  disabled = false,
  disabledReason,
  uploadUnavailable,
  onUpload,
}: {
  className?: string;
  usageGuide?: string;
  disabled?: boolean;
  /** Why the button is off while `disabled`. */
  disabledReason?: string;
  /** Why upload is off; the button is disabled and says so. */
  uploadUnavailable?: string;
  onUpload: () => void;
}) {
  const t = useT();
  return (
    <div className={className ?? "relative flex shrink-0"}>
      <Button
        variant="ghost"
        type="button"
        iconOnly
        label={t("Upload file")}
        data-usage-guide={usageGuide}
        disabled={disabled || !!uploadUnavailable}
        disabledReason={(disabled ? disabledReason : uploadUnavailable) ?? t("Action unavailable.")}
        onClick={onUpload}
      >
        <Plus className="icon-sm" strokeWidth={1.5} />
      </Button>
    </div>
  );
}
