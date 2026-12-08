import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { InlineMessage } from "../../../../../shared/ui/InlineError";
import { Maximize2, X } from "../../../../../shared/ui/icons";
import { Spinner } from "../../../../../shared/ui/Spinner";
import { Text } from "../../../../../shared/ui/Text";
import { OverflowTooltip } from "../../../../../shared/ui/Tooltip";
import {
  cancelAppearanceJob,
  dismissAppearanceJob,
  isActiveJob,
  retryAppearanceJob,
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

function status(job: AppearanceJobView) {
  switch (job.phase) {
    case "cancelled":
      return t("Cancelled");
    case "done":
      return t("Ready");
    case "failed":
      return generationFailedLabel(job);
    default:
      return generationRunningLabel(job);
  }
}

function kindLabel(job: AppearanceJobView) {
  switch (job.kind) {
    case "themes":
      return t("Theme");
    case "image":
      return job.imageProvider === "gemini" ? "Gemini" : "Codex";
    case "scene":
      return t("Live scene");
    case "motion":
      return t("Motion preset");
  }
}

/** The studio's one status area: every generation with its state, reason and actions. */
export function ThemeGenerationActivity({
  jobs,
  onOpen,
  onReuse,
}: {
  jobs: readonly AppearanceJobView[];
  /** Shows a finished job's result. */
  onOpen: (job: AppearanceJobView) => void;
  /** Fills the description again when a failed job's other settings were lost. */
  onReuse: (job: AppearanceJobView) => void;
}) {
  const [showRecent, setShowRecent] = useState(false);
  if (!jobs.length) return null;
  const active = jobs.filter(isActiveJob);
  const recent = jobs.filter((job) => !isActiveJob(job));
  const visible = [...active, ...(showRecent ? recent : recent.slice(0, 1))];
  return (
    <div className="theme-generation-activity" role="group" aria-label={t("Generation")}>
      {visible.map((job) => {
        const detail =
          job.phase === "failed"
            ? job.detail
            : job.phase === "running"
              ? job.startError
              : undefined;
        const signedOut =
          !job.interrupted &&
          !job.damaged &&
          detail &&
          /authenticat|log ?in|credential|expired|unauthori/i.test(detail);
        // A second job of this kind has to wait, but reading a finished result again never does.
        const retryBlocked =
          !job.hostDone &&
          !job.unresolved &&
          !job.look &&
          active.some((entry) => entry.kind === job.kind && !entry.look);
        return (
          <div className="theme-generation-entry" key={job.jobId}>
            <div className="theme-generation-row">
              <div className="theme-generation-name">
                <OverflowTooltip label={job.name}>
                  <Text truncate>{job.name}</Text>
                </OverflowTooltip>
                <Text size="caption" tone="secondary">
                  {kindLabel(job)}
                </Text>
              </div>
              {/* While cancelling, the Cancel action itself says so beside its spinner. */}
              {job.phase === "cancelling" ? null : (
                <InlineMessage
                  tone={
                    job.phase === "failed" ? "danger" : job.phase === "done" ? "success" : "neutral"
                  }
                  icon={
                    isActiveJob(job) ? (
                      <Spinner size="xs" />
                    ) : job.phase === "cancelled" ? null : undefined
                  }
                >
                  {status(job)}
                </InlineMessage>
              )}
              <div className="theme-generation-actions">
                {job.phase === "running" || job.phase === "cancelling" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${t("Cancel")} ${job.name}`}
                    loading={job.phase === "cancelling"}
                    loadingLabel={t("Cancelling…")}
                    onClick={() => void cancelAppearanceJob(job.jobId).catch(console.error)}
                  >
                    {t("Cancel")}
                  </Button>
                ) : null}
                {/* A damaged record has no description to start from; it can only be dismissed. */}
                {job.phase === "failed" && job.prompt ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={retryBlocked}
                    disabledReason={t("Wait for the current action to finish.")}
                    onClick={() => {
                      if (!retryAppearanceJob(job)) onReuse(job);
                    }}
                  >
                    {job.unresolved ? t("Check again") : t("Retry")}
                  </Button>
                ) : null}
                {job.phase === "done" && job.image ? (
                  <Button
                    iconOnly
                    size="sm"
                    variant="ghost"
                    label={t("Preview {p0}", { p0: job.name })}
                    onClick={() => onOpen(job)}
                  >
                    <Maximize2 />
                  </Button>
                ) : job.phase === "done" ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${t("Open")} ${job.name}`}
                    onClick={() => onOpen(job)}
                  >
                    {t("Open")}
                  </Button>
                ) : null}
                {!isActiveJob(job) ? (
                  <Button
                    iconOnly
                    size="sm"
                    variant="ghost"
                    label={`${t("Dismiss")} ${job.name}`}
                    onClick={() => void dismissAppearanceJob(job.jobId).catch(console.error)}
                  >
                    <X />
                  </Button>
                ) : null}
              </div>
            </div>
            {detail ? (
              <InlineMessage tone="neutral" icon={null} live="off">
                {/* oxlint-disable-next-line bycoda/no-raw-error-text -- the translated status above is the title; this is our own sentence or one bounded line from themeSuggestionFailureDetail */}
                {detail}
                {signedOut
                  ? ` ${
                      job.kind === "image"
                        ? t("Check the selected image provider and sign in again.")
                        : t(
                            "Pick a signed-in account in the model picker, or sign in to the provider again.",
                          )
                    }`
                  : null}
              </InlineMessage>
            ) : null}
            {job.phase === "done" && job.unsaved ? (
              <InlineMessage tone="warning">{generationUnsavedLabel()}</InlineMessage>
            ) : null}
            {job.phase === "running" && job.cancelFailed ? (
              <InlineMessage tone="warning">
                {[t("Cancellation could not be confirmed."), job.detail].filter(Boolean).join(" ")}
              </InlineMessage>
            ) : null}
          </div>
        );
      })}
      {recent.length > 1 ? (
        <div>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={showRecent}
            onClick={() => setShowRecent(!showRecent)}
          >
            {t("Recent activity")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
