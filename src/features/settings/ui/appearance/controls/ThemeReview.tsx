import { useRef } from "react";
import {
  canAttachTextPromptImage,
  canRunHarnessTextPrompt,
} from "../../../../../integrations/harness";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { Sparkles } from "../../../../../shared/ui/icons";
import { ModalFooter } from "../../../../../shared/ui/Modal";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import { Text } from "../../../../../shared/ui/Text";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { InfoTooltip } from "../../../../../shared/ui/InfoPopover";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import type { ThemeSuggestion } from "../../../model/themeSuggestions";
import type { ThemeBackgroundMode } from "../../../model/themeSuggestionFields";
import { useInstalledFonts } from "../../../model/installedFonts";
import { startAppearanceJob, type AppearanceJobView } from "../../../runtime/appearanceJobs";
import type { LookCalibrationRecord } from "../../../runtime/deliverAppearanceJob";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { renderLookCompositeJpeg } from "./lookCompositeRenderer";
import { ThemeReviewPreview } from "./ThemeReviewPreview";
import { DEFAULT_THEME_BACKGROUND_MODE, useGeneratorState } from "./themeGeneratorSession";
import { currentAppearanceForModel, type BackgroundImageProvider } from "./themeSuggestionRequest";
import { useThemeGeneratorModel } from "./useThemeGeneratorModel";

export function ThemeReview({
  look,
  brief,
  batch,
  appearance,
  active,
  applied,
  imageDrawing,
  polishing = false,
  imageSrc,
  calibration,
  onChangeImage,
  onChangeLiveBackground,
  onApply,
}: {
  look: ThemeSuggestion;
  brief: string;
  batch: number;
  appearance: AppearanceSettings;
  active: AppearanceJobView | undefined;
  applied: boolean;
  imageDrawing: boolean;
  polishing?: boolean;
  imageSrc?: string | null;
  calibration?: LookCalibrationRecord;
  onChangeImage: () => void;
  onChangeLiveBackground: () => void;
  onApply: () => void;
}) {
  const [choice] = useThemeGeneratorModel();
  const fonts = useInstalledFonts();
  const [backgroundMode] = useGeneratorState<ThemeBackgroundMode>(
    "backgroundMode",
    DEFAULT_THEME_BACKGROUND_MODE,
  );
  const [imageProvider] = useGeneratorState<BackgroundImageProvider>("imageProvider", "codex");
  const [feedback, setFeedback] = useGeneratorState("reviewFeedback", "");
  const [captureError, setCaptureError] = useGeneratorState("reviewCaptureError", false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const vision = canAttachTextPromptImage(choice.harness);
  const supported = canRunHarnessTextPrompt(choice.harness);
  const submit = async () => {
    if (active || !supported) return;
    let preview: string | undefined;
    if (vision) {
      try {
        preview = await renderLookCompositeJpeg(look, appearance, imageSrc);
        if (!preview) {
          const encoded = canvas.current?.toDataURL("image/jpeg", 0.8);
          if (!encoded?.startsWith("data:image/jpeg;base64,"))
            throw new Error("Preview image is unavailable");
          preview = encoded.slice("data:image/jpeg;base64,".length);
        }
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
        ...(backgroundMode === "auto" || backgroundMode === "image" ? { imageProvider } : {}),
        currentLook: currentAppearanceForModel(backgroundMode),
        installedFonts: { all: fonts.all, monospace: fonts.monospace },
        review: {
          candidate: look,
          ...(preview ? { preview } : {}),
          ...(calibration?.stats ? { backdrop: calibration.stats } : {}),
          feedback: feedback.trim(),
        },
      },
      { revisionOf: { batch }, backgroundMode },
    );
  };
  return (
    <div className="theme-review" data-theme-review>
      <SectionLabel
        actions={
          <>
            {polishing ? (
              <StatusText tone="running">{t("Polishing look…")}</StatusText>
            ) : imageDrawing ? (
              <StatusText tone="running">{t("Drawing a background image…")}</StatusText>
            ) : calibration?.autoRefined ? (
              <StatusText tone="done">{t("Verified for this background")}</StatusText>
            ) : calibration?.adjustments.length ? (
              <InfoTooltip label={t("Tuned for this background")}>
                {calibration.adjustments.join(" · ")}
              </InfoTooltip>
            ) : null}
            <InfoTooltip label={t("AI review")}>
              {vision
                ? t("The model receives this sample image and its appearance settings.")
                : t("The selected provider reviews appearance settings without the sample image.")}
            </InfoTooltip>
          </>
        }
      >
        {look.name}
      </SectionLabel>
      <ThemeReviewPreview appearance={appearance} look={look} canvas={canvas} imageSrc={imageSrc} />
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
          variant="ghost"
          disabled={imageDrawing}
          disabledReason={t("Wait for the current operation to finish")}
          onClick={onChangeImage}
        >
          {t("Change image")}
        </Button>
        <Button size="sm" variant="ghost" onClick={onChangeLiveBackground}>
          {t("Change live background")}
        </Button>
      </div>
      {/* Pinned below the scrolling studio, so Apply never hides below the fold. */}
      <ModalFooter>
        <Text truncate tone="secondary" className="min-w-0 flex-1">
          {look.name}
        </Text>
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
          onClick={() => void submit().catch(console.error)}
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
      </ModalFooter>
    </div>
  );
}
