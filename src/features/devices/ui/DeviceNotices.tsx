import { useEffect } from "react";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Button } from "../../../shared/ui/Button";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { InlineMessage } from "../../../shared/ui/InlineError";

/** How long a confirmation stays over the screen before it leaves on its own. */
const NOTICE_MS = 5000;

/**
 * The notices that float over the device screen. A device error always shows, and stacks above at
 * most one lower-severity line: a completed action with a stale screen, then the control-tools
 * setup, then the last informational device message, which leaves on its own. The error stays until
 * its own dismiss action clears it, so a setup or stale-frame line never hides it.
 */
export function DeviceNotices({
  actionCompleted,
  actionError,
  refreshFrame,
  setupControl,
  notice,
}: {
  actionCompleted: boolean;
  /** Why the screen could not be read after a completed action; behind Details. */
  actionError?: string;
  refreshFrame: { pending: boolean; disabled: boolean; onClick: () => void };
  /** Set when control is on but its tools are missing. */
  setupControl?: { pending: boolean; disabled: boolean; onClick: () => void };
  notice?: { error: boolean; display: string; onDismiss: () => void };
}) {
  useLocale();
  const error = notice?.error ? notice : undefined;
  const confirmation = notice && !notice.error ? notice.display : undefined;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- a confirmation leaves the screen by timer; an error or a pending action stays
  useEffect(() => {
    if (!confirmation) return;
    const timer = setTimeout(() => notice?.onDismiss(), NOTICE_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one timer per message; the callback changes on every panel render
  }, [confirmation]);

  let secondary = null;
  if (actionCompleted)
    secondary = (
      <InlineMessage
        tone="warning"
        live="assertive"
        extra={
          actionError ? (
            <ErrorDetails title={t("Device screen unavailable")} detail={actionError} />
          ) : undefined
        }
        action={{
          label: t("Refresh frame"),
          pending: refreshFrame.pending,
          disabled: refreshFrame.disabled,
          onClick: refreshFrame.onClick,
        }}
      >
        <strong>{t("Action completed")} </strong>
        {t("The screen could not be refreshed. Refresh the frame; do not repeat the action.")}
      </InlineMessage>
    );
  else if (setupControl)
    secondary = (
      <Button
        variant="primary"
        loading={setupControl.pending}
        disabled={setupControl.disabled}
        disabledReason={t(
          "Wait for the current device action to finish, or set up the device first.",
        )}
        onClick={setupControl.onClick}
      >
        {t("Set up device control")}
      </Button>
    );
  else if (notice && !notice.error)
    secondary = (
      <InlineMessage
        tone="info"
        className="shrink-0"
        action={{ label: t("Dismiss"), onClick: notice.onDismiss }}
      >
        {notice.display}
      </InlineMessage>
    );

  if (!error) return secondary;
  return (
    <>
      <InlineMessage
        tone="danger"
        className="shrink-0"
        action={{ label: t("Dismiss"), onClick: error.onDismiss }}
      >
        {error.display}
      </InlineMessage>
      {secondary}
    </>
  );
}
