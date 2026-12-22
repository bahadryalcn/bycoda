import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { InlineMessage } from "../../../../../shared/ui/InlineError";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { Text } from "../../../../../shared/ui/Text";
import {
  cancelAppearanceJob,
  isActiveJob,
  type AppearanceJobView,
} from "../../../runtime/appearanceJobs";

export function generationRunningLabel(job: AppearanceJobView) {
  if (job.phase === "cancelling") return t("Cancelling…");
  if (job.phase === "saving") return t("Saving…");
  if (job.waiting) return t("Waiting for bycoda Host…");
  switch (job.kind) {
    case "themes":
      return job.autoRefine ? t("Polishing look…") : t("Generating themes…");
    case "image":
      return t("Drawing a background image…");
    case "scene":
      return t("Creating a live scene…");
    case "motion":
      return t("Creating a motion preset…");
  }
}

export function generationFailedLabel(job: AppearanceJobView) {
  if (job.interrupted) return t("Interrupted");
  switch (job.kind) {
    case "themes":
      return t("Theme generation failed.");
    case "image":
      return t("Background image generation failed.");
    case "scene":
      return t("Live scene generation failed.");
    case "motion":
      return t("Motion preset generation failed.");
  }
}

export function generationUnsavedLabel() {
  return t(
    "bycoda Host could not save this result. Save it before the Host restarts, or it will be lost.",
  );
}

/** A sign-in problem has one plain next step; the provider's own text moves behind Details. */
function signInHint(job: AppearanceJobView) {
  if (job.interrupted || job.damaged || !job.detail) return undefined;
  if (!/authenticat|log ?in|credential|expired|unauthori/i.test(job.detail)) return undefined;
  return job.kind === "image"
    ? t("Check the selected image provider and sign in again.")
    : t("Pick a signed-in account in the model picker, or sign in to the provider again.");
}

/** What one generation is doing or why it stopped, with its actions. A finished result has none. */
export function GenerationStatus({
  job,
  name,
  hasPlaceholder = false,
  retryBlocked,
  onRetry,
  onDismiss,
}: {
  job: AppearanceJobView;
  /** The pending cards already show and announce normal progress. */
  hasPlaceholder?: boolean;
  /** Names the look this belongs to when the message above does not. */
  name?: string;
  /** Another generation of this kind has to finish first. */
  retryBlocked: boolean;
  onRetry: (job: AppearanceJobView) => void;
  onDismiss: (job: AppearanceJobView) => void;
}) {
  const named = (label: string) => (name ? `${name}: ${label}` : label);
  if (isActiveJob(job))
    return (
      <div className="generation-status">
        <div className="generation-status-row">
          {/* The Cancel button itself says that it is cancelling. */}
          {job.phase === "cancelling" ? null : !hasPlaceholder ? (
            <StatusText tone="running" wrap>
              {named(generationRunningLabel(job))}
            </StatusText>
          ) : job.waiting || job.phase === "saving" ? (
            <Text size="caption" tone="muted" wrap="anywhere">
              {named(generationRunningLabel(job))}
            </Text>
          ) : null}
          {job.phase === "saving" ? null : (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`${t("Cancel")} ${job.name}`}
              loading={job.phase === "cancelling"}
              // Set only while it shows, so the idle button keeps no room for it.
              loadingLabel={job.phase === "cancelling" ? named(t("Cancelling…")) : undefined}
              onClick={() => void cancelAppearanceJob(job.jobId).catch(console.error)}
            >
              {t("Cancel")}
            </Button>
          )}
        </div>
        {job.phase === "running" && job.startError ? (
          <InlineMessage tone="neutral" icon={null} live="off">
            {/* oxlint-disable-next-line bycoda/no-raw-error-text -- the translated status above is the title; this is one bounded line from themeSuggestionFailureDetail */}
            {job.startError}
          </InlineMessage>
        ) : null}
        {job.phase === "running" && job.cancelFailed ? (
          <InlineMessage tone="warning">
            {[t("Cancellation could not be confirmed."), job.detail].filter(Boolean).join(" ")}
          </InlineMessage>
        ) : null}
      </div>
    );
  if (job.phase === "done")
    return job.unsaved ? (
      <InlineMessage tone="warning">{generationUnsavedLabel()}</InlineMessage>
    ) : null;

  const failed = job.phase === "failed";
  const hint = failed ? signInHint(job) : undefined;
  return (
    <div className="generation-status">
      {failed ? (
        <InlineMessage
          tone="danger"
          extra={
            hint ? (
              <ErrorDetails title={generationFailedLabel(job)} detail={job.detail!} />
            ) : undefined
          }
        >
          {named(generationFailedLabel(job))}
        </InlineMessage>
      ) : (
        <StatusText tone="idle">{named(t("Cancelled"))}</StatusText>
      )}
      {failed && job.detail ? (
        <InlineMessage tone="neutral" icon={null} live="off">
          {/* oxlint-disable-next-line bycoda/no-raw-error-text -- the translated status above is the title; this is our own sentence or one bounded line from themeSuggestionFailureDetail */}
          {hint ?? job.detail}
        </InlineMessage>
      ) : null}
      <div className="design-studio-actions">
        {/* A damaged record has no description to start from; it can only be dismissed. */}
        {(failed || job.request) && job.prompt ? (
          <Button
            size="sm"
            aria-label={`${job.unresolved ? t("Check again") : t("Retry")} ${job.name}`}
            disabled={retryBlocked}
            disabledReason={t("Wait for the current action to finish.")}
            onClick={() => onRetry(job)}
          >
            {job.unresolved ? t("Check again") : t("Retry")}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          aria-label={`${t("Dismiss")} ${job.name}`}
          onClick={() => onDismiss(job)}
        >
          {t("Dismiss")}
        </Button>
      </div>
    </div>
  );
}
