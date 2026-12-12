import { lazy, Suspense, useEffect, useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { SkeletonList } from "../../../../../shared/ui/SkeletonList";
import { Text } from "../../../../../shared/ui/Text";
import { Toast } from "../../../../../shared/ui/ToastRegion";
import { closeAiStudio, openAiStudio, useAiStudio } from "../../../model/aiStudio";
import {
  markAppearanceJobsSeen,
  recoverAppearanceJobs,
  useAppearanceJobStatus,
} from "../../../runtime/appearanceJobs";
import {
  generationFailedLabel,
  generationRunningLabel,
  generationUnsavedLabel,
} from "./ThemeGenerationActivity";

const Studio = lazy(() =>
  import("./DesignStudio").then((module) => ({ default: module.DesignStudio })),
);

/**
 * Mounted once by the app shell. It shows the AI studio over any screen and, while the studio is
 * closed, one toast that follows the Host's generations and opens the studio again.
 */
export function AppearanceStudioHost() {
  useLocale();
  const target = useAiStudio();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads the Host's generations once, so the ones that outlived a reload are followed again
  useEffect(() => recoverAppearanceJobs(), []);
  if (!target) return <GenerationToast />;
  return (
    <Suspense fallback={<SkeletonList rows={4} framed heading lines={2} label={t("Loading…")} />}>
      <Studio
        target={target}
        onClose={() => {
          // Every finished job was on screen until now.
          markAppearanceJobsSeen();
          closeAiStudio();
        }}
      />
    </Suspense>
  );
}

function GenerationToast() {
  const { running, finished } = useAppearanceJobStatus();
  /** Running jobs whose toast the owner closed; their result still shows one. */
  const [hidden, setHidden] = useState<readonly string[]>([]);
  const visible = running.filter((job) => !hidden.includes(job.jobId));
  const failed = finished?.phase === "failed" ? finished : undefined;
  const job = failed ?? visible[0] ?? finished;
  if (!job) return null;
  const active = !failed && visible.length > 0;
  const title = failed
    ? generationFailedLabel(failed)
    : active
      ? visible.length > 1 && !visible.every((entry) => entry.waiting)
        ? t("{p0} generations running", { p0: visible.length })
        : generationRunningLabel(job)
      : t("Your design is ready");
  // About money or a result that can get lost, so it never waits behind Details.
  const costly = failed?.interrupted || failed?.damaged;
  const warning = failed
    ? costly && failed.detail
    : !active && job.unsaved && generationUnsavedLabel();
  return (
    <Toast
      // One corner for every state, so it never jumps. It can stay for minutes, so it keeps clear
      // of the Appearance button (top end) and the composer's Send (bottom end).
      placement="bottom-start"
      tone={failed ? "danger" : active ? "info" : "success"}
      durationMs={null}
      title={title}
      message={job.name}
      historyMessage=""
      detail={failed ? (costly ? undefined : failed.detail) : active ? job.startError : undefined}
      action={{
        label: t("Open"),
        ariaLabel: t("Open Generate with AI"),
        onClick: () =>
          openAiStudio({
            kind: job.look ? "themes" : job.kind,
            project: job.project,
            initialView: "activity",
          }),
      }}
      actionOnCardClick
      onDismiss={() => {
        markAppearanceJobsSeen();
        setHidden(running.map((entry) => entry.jobId));
      }}
    >
      {warning ? <Text tone="secondary">{warning}</Text> : null}
    </Toast>
  );
}
