import { useRef } from "react";
import { canRunHarnessTextPrompt } from "../../../../../integrations/harness";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { Sparkles } from "../../../../../shared/ui/icons";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { InfoTooltip } from "../../../../../shared/ui/InfoPopover";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import type { ThemeSuggestion } from "../../../model/themeSuggestions";
import { useInstalledFonts } from "../../../model/installedFonts";
import { startAppearanceJob, type AppearanceJobView } from "../../../runtime/appearanceJobs";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { ThemeReviewPreview } from "./ThemeReviewPreview";
import { useGeneratorState } from "./themeGeneratorSession";
import { currentAppearanceForModel } from "./themeSuggestionRequest";
import { useThemeGeneratorModel } from "./useThemeGeneratorModel";

export function ThemeReview({
  look,
  brief,
  batch,
  appearance,
  active,
  applied,
  onApply,
}: {
  look: ThemeSuggestion;
  brief: string;
  batch: number;
  appearance: AppearanceSettings;
  active: AppearanceJobView | undefined;
  applied: boolean;
  onApply: () => void;
}) {
  const [choice] = useThemeGeneratorModel();
  const fonts = useInstalledFonts();
  const [feedback, setFeedback] = useGeneratorState("reviewFeedback", "");
  const [captureError, setCaptureError] = useGeneratorState("reviewCaptureError", false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const vision = choice.harness === "codex" || choice.harness === "claude";
  const supported = canRunHarnessTextPrompt(choice.harness);
  const submit = () => {
    if (active || !supported) return;
    let preview: string | undefined;
    if (vision) {
      try {
        const encoded = canvas.current?.toDataURL("image/jpeg", 0.82);
        if (!encoded?.startsWith("data:image/jpeg;base64,"))
          throw new Error("Preview image is unavailable");
        preview = encoded.slice("data:image/jpeg;base64,".length);
      } catch {
        setCaptureError(true);
        return;
      }
    }
    setCaptureError(false);
    startAppearanceJob(
      {
        kind: "themes",
        name: look.name,
        prompt: brief || look.name,
        harness: choice.harness,
        model: choice.model,
        modelSettings: choice.modelSettings,
        providerAccountId: choice.providerAccountId,
        currentLook: currentAppearanceForModel(),
        installedFonts: { all: fonts.all, monospace: fonts.monospace },
        review: { candidate: look, ...(preview ? { preview } : {}), feedback: feedback.trim() },
      },
      { revisionOf: { batch } },
    );
  };
  return (
    <div className="theme-review" data-theme-review>
      <SectionLabel
        actions={
          <InfoTooltip label={t("AI review")}>
            {vision
              ? t("The model receives this sample image and its appearance settings.")
              : t("The selected provider reviews appearance settings without the sample image.")}
          </InfoTooltip>
        }
      >
        {look.name}
      </SectionLabel>
      <ThemeReviewPreview appearance={appearance} look={look} canvas={canvas} />
      <TextareaField
        label={t("Refinement notes (optional)")}
        value={feedback}
        autosize
        minRows={1}
        maxRows={3}
        fieldSize="sm"
        maxLength={500}
        placeholder={t("For example, make dividers clearer and keep the same colors.")}
        onChange={(event) => setFeedback(event.target.value)}
      />
      {captureError ? (
        <SettingsFeedback state="error" onDismiss={() => setCaptureError(false)}>
          {t("Could not capture the sample preview. Try again.")}
        </SettingsFeedback>
      ) : null}
      <div className="design-studio-actions">
        <Button
          size="sm"
          startIcon={<Sparkles />}
          disabled={!!active || !supported}
          loading={!!active?.revision}
          disabledReason={
            !supported
              ? t("Choose a model that supports text actions to create a design.")
              : undefined
          }
          onClick={submit}
        >
          {vision ? t("Review and refine preview") : t("Review and refine settings")}
        </Button>
        {applied ? (
          <StatusText tone="done">{t("In use")}</StatusText>
        ) : (
          <Button
            size="sm"
            variant="primary"
            tone="accent"
            aria-label={t("Apply {p1}", { p1: look.name })}
            onClick={onApply}
          >
            {t("Apply")}
          </Button>
        )}
      </div>
    </div>
  );
}
