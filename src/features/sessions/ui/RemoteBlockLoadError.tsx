import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { InlineError } from "../../../shared/ui/InlineError";

/**
 * Inline failure for an expanded remote block. When central connection feedback owns the message,
 * the error line stays hidden while keeping an accessible Retry control.
 */
export function RemoteBlockLoadError({
  error,
  canRetry,
  onRetry,
}: {
  error?: string;
  canRetry: boolean;
  onRetry: () => void;
}) {
  const t = useT();
  const shownCentrally = useConnectionErrorShownCentrally(error);
  if (shownCentrally) {
    return canRetry ? (
      <Button type="button" variant="ghost" size="xs" onClick={onRetry}>
        {t("Retry")}
      </Button>
    ) : null;
  }
  return (
    <InlineError
      details={error}
      retry={canRetry ? { onRetry, label: t("Retry"), pending: false } : undefined}
    >
      {t("Could not load the full output.")}
    </InlineError>
  );
}
