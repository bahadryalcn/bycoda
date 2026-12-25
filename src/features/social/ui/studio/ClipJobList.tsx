import { useState } from "react";
import { useFormat, useT } from "../../../../shared/i18n";
import { type BadgeStatus, StatusBadge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Progress } from "../../../../shared/ui/Progress";
import { Text } from "../../../../shared/ui/Text";
import { Group, Row, SettingsFeedback } from "../../../../shared/ui/settings";
import { DICTATION_PROVIDER_NAMES } from "../../../voice/public/dictation";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { ClipJob } from "../../model/publishingKit";
import type { SocialClient } from "../../model/socialClient";
import { kitErrorText } from "../content/useContentKit";
import { clipJobActive } from "./clipsModel";
import type { useClipJobs } from "./useClipJobs";

const SHOWN_JOBS = 5;

const BADGES: Record<ClipJob["status"], BadgeStatus> = {
  queued: "queued",
  transcribing: "running",
  selecting: "running",
  rendering: "running",
  done: "done",
  failed: "failed",
  cancelled: "queued",
};

/** Running and recent clip jobs with what each one made. */
export function ClipJobList({
  client,
  clips,
  onOpenLibrary,
}: {
  client: SocialClient;
  clips: ReturnType<typeof useClipJobs>;
  onOpenLibrary: () => void;
}) {
  const t = useT();
  const pending = useSocialPending();
  const [all, setAll] = useState(false);
  const [cancelProblem, setCancelProblem] = useState<string>();
  const { data: jobs = [], error, refetch } = clips.jobs;
  if (!jobs.length && !error) return null;

  const cancel = (id: string) =>
    void pending
      .run(id, async () => {
        setCancelProblem(undefined);
        clips.show(await client.request<ClipJob>("clips.cancel", { id }));
      })
      .catch((caught: unknown) => setCancelProblem(kitErrorText(caught)));
  // A running job is never hidden behind "Show all".
  const shown = all ? jobs : jobs.filter((job, index) => index < SHOWN_JOBS || clipJobActive(job));

  return (
    <Group
      title={t("Clip jobs")}
      layout="full"
      action={
        jobs.some((job) => job.clips.length) ? (
          <Button size="sm" variant="ghost" onClick={onOpenLibrary}>
            {t("Open library")}
          </Button>
        ) : undefined
      }
      feedback={
        cancelProblem ? (
          <SettingsFeedback state="error" details={cancelProblem}>
            {t("The job could not be cancelled.")}
          </SettingsFeedback>
        ) : error ? (
          <SettingsFeedback
            state="error"
            details={kitErrorText(error)}
            retry={{ onRetry: () => void refetch().catch(() => undefined) }}
          >
            {t("Could not load the clip jobs.")}
          </SettingsFeedback>
        ) : undefined
      }
    >
      {shown.map((job) => (
        <ClipJobRow
          key={job.id}
          job={job}
          cancelling={pending.is(job.id)}
          onCancel={() => cancel(job.id)}
        />
      ))}
      {shown.length < jobs.length ? (
        <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
          {t("Show all")}
        </Button>
      ) : null}
    </Group>
  );
}

function ClipJobRow({
  job,
  cancelling,
  onCancel,
}: {
  job: ClipJob;
  cancelling: boolean;
  onCancel: () => void;
}) {
  const t = useT();
  const { formatDate, formatMediaDuration } = useFormat();
  const statusLabels: Record<ClipJob["status"], string> = {
    queued: t("Queued"),
    transcribing: t("Recognizing speech"),
    selecting: t("Choosing parts"),
    rendering: t("Creating clips"),
    done: t("Done"),
    failed: t("Failed"),
    cancelled: t("Cancelled"),
  };
  const fallbackLabels: Record<NonNullable<ClipJob["selectionReason"]>, string> = {
    ai_stopped: t("Social AI was stopped, so the parts with the most speech were cut."),
    no_model: t("No AI model was available, so the parts with the most speech were cut."),
    model_failed: t(
      "The AI model gave no usable answer, so the parts with the most speech were cut.",
    ),
  };
  const active = clipJobActive(job);
  const time = (seconds: number) => formatMediaDuration(seconds) ?? "0:00";
  const details = [
    formatDate(job.createdAt, { dateStyle: "medium", timeStyle: "short" }),
    job.options.aspectRatio,
    ...(job.engine === "local"
      ? []
      : [t("Speech recognized by {p0}", { p0: DICTATION_PROVIDER_NAMES[job.engine] })]),
  ];
  const fallback = job.selection === "speech" && job.selectionReason;

  return (
    <Row
      label={job.name}
      descriptionVisible
      description={details.join(" · ")}
      feedback={
        active || job.error || fallback || job.clips.length ? (
          <div className="flex min-w-0 flex-col gap-(--space-2)">
            {active ? (
              <Progress
                compact
                aria-label={statusLabels[job.status]}
                value={job.status === "queued" ? undefined : job.progress}
              />
            ) : null}
            {job.error ? <InlineError>{kitErrorText(job.error)}</InlineError> : null}
            {fallback ? (
              <InlineMessage tone="warning" live="off">
                {fallbackLabels[fallback]}
              </InlineMessage>
            ) : null}
            {job.clips.length ? (
              <ul className="flex min-w-0 flex-col gap-(--space-1)">
                {job.clips.map((clip) => (
                  <li
                    key={clip.libraryItemId}
                    className="flex min-w-0 items-baseline justify-between gap-(--space-2)"
                  >
                    <Text size="secondary" truncate>
                      {clip.title}
                    </Text>
                    <Text size="caption" tone="muted" className="shrink-0 tabular-nums">
                      {`${time(clip.startSeconds)}–${time(clip.endSeconds)}`}
                    </Text>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : undefined
      }
    >
      <StatusBadge status={BADGES[job.status]} size="xs">
        {statusLabels[job.status]}
      </StatusBadge>
      {active ? (
        <Button size="sm" variant="ghost" tone="danger" loading={cancelling} onClick={onCancel}>
          {t("Cancel")}
        </Button>
      ) : null}
    </Row>
  );
}
