import { useEffect, useState, type MouseEvent } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Square } from "../../../shared/ui/icons";
import { LiveText } from "../../../shared/ui/LiveText";
import type { StopAllControl } from "../model/backgroundStop";

/** How long the armed button waits for its second press. */
export const STOP_ALL_CONFIRM_MS = 4_000;

/**
 * The dock header's stop-everything action. It ends work that cannot be resumed
 * and sits beside the list toggle, so the first press only asks for confirmation.
 */
export function DockStopAll({
  control,
  stopping,
  failed,
  onStop,
}: {
  control: StopAllControl;
  stopping: boolean;
  failed: boolean;
  onStop: () => void;
}) {
  const t = useT();
  const [armed, setArmed] = useState(false);

  // Returns an unanswered confirmation to rest, so a later stray press cannot stop the work.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- holds the browser timer while the confirmation is armed.
  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), STOP_ALL_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [armed]);

  const press = (event: MouseEvent<HTMLButtonElement>) => {
    // A retry repeats a stop the user already confirmed.
    if (failed) {
      onStop();
      return;
    }
    if (!armed) {
      setArmed(true);
      return;
    }
    // The tail of a double click is not a confirmation.
    if (event.detail > 1) return;
    setArmed(false);
    onStop();
  };

  // At rest it is the square alone, like each row's Stop; words appear once it asks or reports.
  const resting = !stopping && !failed && !armed;
  const text = stopping ? t("Stopping…") : failed ? t("Retry stop") : control.confirmLabel;
  const name: { iconOnly: true; label: string } | { iconOnly?: false } = resting
    ? { iconOnly: true, label: control.label }
    : {};

  return (
    <>
      {/* The name of a focused button can change without being read out. */}
      <LiveText className="sr-only" text={armed ? control.confirmLabel : ""} />
      <Button
        // A phone-width header gives the worded button the room of the outcome figures.
        data-dock-stop-all={resting ? "" : "worded"}
        className="shrink-0"
        // At rest it is quiet dock chrome; only the armed confirmation and a failed stop take a tone.
        variant={armed || failed ? "secondary" : "ghost"}
        tone={armed || failed ? "danger" : "neutral"}
        type="button"
        {...name}
        // The hint names the resting square, then says what it will stop.
        tooltip={
          failed ? t("Could not stop it. Try again.") : resting ? control.label : control.title
        }
        tooltipDetails={resting ? [control.title] : undefined}
        // The same square as each row's Stop, so every stop control reads alike.
        startIcon={<Square className="icon-xs" strokeWidth={1.75} />}
        // The label changes by state; the button sizes to the current text, right-aligned in the header.
        stableWidth={false}
        loading={stopping}
        onBlur={() => setArmed(false)}
        onClick={press}
      >
        {resting ? null : text}
      </Button>
    </>
  );
}
