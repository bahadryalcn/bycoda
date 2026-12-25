import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { LiveText } from "../../../shared/ui/LiveText";
import { RotateCcw, Square } from "../../../shared/ui/icons";

/**
 * Stop in the header of one run's tab or sheet. It is an icon until a stop fails; then the failure
 * is spelled out on the button, which tries again, and announced.
 */
export function SubagentStopButton({
  label,
  stopping,
  failed,
  onStop,
}: {
  /** What it stops ("Stop this subagent"): the accessible name and tooltip. */
  label: string;
  stopping: boolean;
  failed: boolean;
  onStop: () => void;
}) {
  const t = useT();
  return (
    <>
      <LiveText className="sr-only" text={failed ? t("Could not stop it. Try again.") : ""} />
      {failed ? (
        <Button
          className="shrink-0"
          size="sm"
          variant="ghost"
          tone="danger"
          type="button"
          startIcon={<RotateCcw className="icon-sm" strokeWidth={1.5} aria-hidden />}
          tooltip={label}
          onClick={onStop}
          data-subagent-stop="failed"
        >
          {t("Could not stop. Retry")}
        </Button>
      ) : (
        <Button
          iconOnly
          className="shrink-0"
          size="sm"
          variant="ghost"
          type="button"
          loading={stopping}
          label={stopping ? t("Stopping…") : label}
          tooltip={stopping ? t("Stopping…") : label}
          onClick={onStop}
          data-subagent-stop="ready"
        >
          <Square className="icon-sm" strokeWidth={1.5} aria-hidden />
        </Button>
      )}
    </>
  );
}
