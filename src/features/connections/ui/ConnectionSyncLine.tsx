import { t, useLocale } from "../../../shared/i18n";
import { wallClockNow } from "../../../shared/lib/time/wallClock";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { useSyncStatus } from "../../sync/model/useSyncStatus";
import { summarizeSync } from "../model/syncSummary";
import { useGracedFailure } from "../model/transientFailure";

/** Says that a computer's data does not sync. While it does, there is nothing to read. */
export function ConnectionSyncLine({
  machineId,
  onSyncNow,
}: {
  machineId: string;
  onSyncNow?: () => void;
}) {
  useLocale();
  const sync = useSyncStatus(machineId);
  // Sync owns journal/retry authority. This line only controls when its error is visible.
  const failure = useGracedFailure({
    error: sync.state === "error" ? sync.lastError : undefined,
    loading: sync.state === "syncing",
    scope: machineId,
  });
  const { tone, text } = summarizeSync(sync, wallClockNow(), failure.pending);
  if (tone === "muted") return null;
  return (
    <InlineMessage
      tone={tone}
      live="off"
      data-sync-tone={tone}
      retry={
        onSyncNow && sync.state === "error"
          ? { onRetry: onSyncNow, label: t("Sync now") }
          : undefined
      }
    >
      {text}
    </InlineMessage>
  );
}
