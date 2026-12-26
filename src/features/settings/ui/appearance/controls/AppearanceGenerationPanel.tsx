import { t, useLocale } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { WandSparkles, X } from "../../../../../shared/ui/icons";
import { StatusText, type StatusTextTone } from "../../../../../shared/ui/StatusText";
import { openAiStudio, useAiStudio } from "../../../model/aiStudio";
import { markAppearanceJobsSeen, useAppearanceJobStatus } from "../../../runtime/appearanceJobs";

/** Opens the AI studio and shows every generation's state, whichever screen started it. */
export function AppearanceGenerationLauncher() {
  useLocale();
  const open = useAiStudio() !== null;
  const { running, finished } = useAppearanceJobStatus();
  const status: { tone: StatusTextTone; label: string } | null = running.length
    ? running.every((job) => job.waiting)
      ? { tone: "idle", label: t("Waiting") }
      : { tone: "running", label: t("{p0} running", { p0: running.length }) }
    : finished
      ? finished.phase === "failed"
        ? { tone: "failed", label: t("Failed") }
        : { tone: "done", label: t("Ready") }
      : null;
  const job = running[0] ?? finished;
  return (
    <div className="appearance-generation-launcher" data-has-status={status ? "" : undefined}>
      <Button
        size="sm"
        variant="secondary"
        aria-label={t("Generate with AI")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-description={status?.label}
        // App settings always open for the app; only the toast returns to a job's project.
        onClick={() => openAiStudio({ kind: job && !job.look ? job.kind : "themes" })}
      >
        <WandSparkles className="icon-sm" />
        <span className="appearance-generation-label">{t("Generate with AI")}</span>
        {status ? <span className="appearance-generation-short-label">{t("AI")}</span> : null}
        {status ? <StatusText tone={status.tone}>{status.label}</StatusText> : null}
      </Button>
      {status && !running.length && !open ? (
        <Button
          size="sm"
          variant="ghost"
          iconOnly
          label={t("Dismiss")}
          onClick={markAppearanceJobsSeen}
        >
          <X />
        </Button>
      ) : null}
    </div>
  );
}
