import type { KeyboardEvent } from "react";
import {
  canAttachTextPromptImage,
  canRunHarnessTextPrompt,
} from "../../../../../integrations/harness";
import { t } from "../../../../../shared/i18n";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import { truncateGraphemes } from "../../../../../shared/lib/text/truncate";
import { Button } from "../../../../../shared/ui/Button";
import { Dices, Sparkles } from "../../../../../shared/ui/icons";
import { SectionLabel } from "../../../../../shared/ui/SectionLabel";
import { Select } from "../../../../../shared/ui/Select";
import { Switch } from "../../../../../shared/ui/Switch";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import type { StudioKind } from "../../../model/aiStudio";
import { isLightScheme } from "../../../model/appearance";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import { imageContextForLook } from "../../../model/backdropAnalysis";
import { useInstalledFonts } from "../../../model/installedFonts";
import { randomThemePrompt } from "../../../model/themePromptIdeas";
import { DEFAULT_AUTO_REFINE } from "../../../runtime/deliverAppearanceJob";
import { themePalette } from "../../../../../shared/theme/palette";
import {
  cancelAppearanceJob,
  isActiveJob,
  startAppearanceJob,
  useAppearanceJobs,
} from "../../../runtime/appearanceJobs";
import { generationRunningLabel } from "./ThemeGenerationActivity";
import { sourcePending, useDraftSlot } from "../../../runtime/designDrafts";
import { AppearanceModelPicker } from "./AppearanceModelPicker";
import {
  DEFAULT_THEME_BACKGROUND_MODE,
  generatorSession,
  useGeneratorState,
  writeGeneratorValue,
} from "./themeGeneratorSession";
import type { ThemeBackgroundMode } from "../../../model/themeSuggestionFields";
import { currentAppearanceForModel, type BackgroundImageProvider } from "./themeSuggestionRequest";
import { useThemeGeneratorModel } from "./useThemeGeneratorModel";

/** The Host's own limits, checked here so a long prompt is never sent to fail. */
const PROMPT_MAX: Record<StudioKind, number> = {
  themes: 500,
  image: 600,
  scene: 2000,
  motion: 2000,
};
const REVISION_SOURCE_MAX = 120_000;

function copy(kind: StudioKind) {
  switch (kind) {
    case "themes":
      return {
        action: t("Generate themes"),
        placeholder: t("For example “midnight ocean” or “warm kiln”"),
      };
    case "image":
      return { action: t("Create image"), placeholder: t("Soft clouds over a blue lake") };
    case "scene":
      return {
        action: t("Create scene"),
        placeholder: t("Pine forest and a mountain lake at dusk"),
      };
    case "motion":
      return {
        action: t("Create motion preset"),
        placeholder: t("Less motion, a calm crew and no tab animations"),
      };
  }
}

/** One description, one model and one action for every kind the studio creates. */
export function GenerationComposer({ kind, project }: { kind: StudioKind; project?: string }) {
  const [prompt, setPrompt] = useGeneratorState("prompt", "");
  const [choice] = useThemeGeneratorModel();
  const fonts = useInstalledFonts();
  const [imageProvider, setImageProvider] = useGeneratorState<BackgroundImageProvider>(
    "imageProvider",
    "codex",
  );
  const [backgroundMode, setBackgroundMode] = useGeneratorState<ThemeBackgroundMode>(
    "backgroundMode",
    DEFAULT_THEME_BACKGROUND_MODE,
  );
  const [autoRefine, setAutoRefine] = useGeneratorState("autoRefine", DEFAULT_AUTO_REFINE);
  const [, setWithImage] = useGeneratorState("withImage", false);
  const [revise, setRevise] = useGeneratorState("reviseScene", false);
  const scene = useDraftSlot("scene");
  const activeJob = useAppearanceJobs().find(
    (job) => job.kind === kind && !job.look && isActiveJob(job),
  );
  const busy = Boolean(activeJob);
  const trimmed = prompt.trim();
  const previousSource = kind === "scene" ? scene?.draft.source : undefined;
  const revising = revise && !!previousSource;
  const blocked = !trimmed
    ? t("Describe the result first.")
    : trimmed.length > PROMPT_MAX[kind]
      ? t("Shorten the description to {p0} characters.", { p0: PROMPT_MAX[kind] })
      : kind !== "image" && !canRunHarnessTextPrompt(choice.harness)
        ? t("Choose a model that supports text actions to create a design.")
        : revising && sourcePending(scene)
          ? t("Update the preview before saving or applying source changes.")
          : revising && previousSource.length > REVISION_SOURCE_MAX
            ? t("This source is too large for AI revision. Edit the source directly.")
            : undefined;
  const { action, placeholder } = copy(kind);

  const submit = () => {
    if (blocked || busy) return;
    // The job keeps this text, so opening a design may replace it.
    writeGeneratorValue("replaceablePrompt", prompt, "");
    const activeSnapshot = kind === "image" ? captureAppearanceSnapshot() : undefined;
    const standaloneImageContext = activeSnapshot
      ? imageContextForLook(
          {
            scheme: activeSnapshot.scheme,
            canvas: activeSnapshot.preferences?.canvasBackground,
            hue: activeSnapshot.hue ?? 0,
            saturation: activeSnapshot.saturation ?? 0,
            darkLightness: activeSnapshot.darkLightness,
            accent: activeSnapshot.accent ?? themePalette.accent,
          },
          isLightScheme() ? "light" : "dark",
        )
      : undefined;
    startAppearanceJob(
      {
        kind,
        name: truncateGraphemes(trimmed.replace(/\s+/g, " "), 60).slice(0, 160),
        prompt: trimmed,
        harness: choice.harness,
        model: choice.model,
        modelSettings: choice.modelSettings,
        providerAccountId: choice.providerAccountId,
        ...(kind === "image" ||
        (kind === "themes" && (backgroundMode === "auto" || backgroundMode === "image"))
          ? { imageProvider }
          : {}),
        ...(standaloneImageContext ? { imageContext: standaloneImageContext } : {}),
        ...(kind !== "image"
          ? {
              currentLook: currentAppearanceForModel(
                kind === "themes" ? backgroundMode : undefined,
              ),
            }
          : {}),
        ...(kind === "themes"
          ? { installedFonts: { all: fonts.all, monospace: fonts.monospace } }
          : {}),
        ...(revising ? { previousSource } : {}),
      },
      { project, ...(kind === "themes" ? { backgroundMode } : {}) },
    );
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
    if (isImeComposition(event.nativeEvent)) return;
    event.preventDefault();
    submit();
  };

  return (
    <div className="ai-studio-composer">
      <SectionLabel
        actions={
          kind === "themes" ? (
            <Button
              iconOnly
              label={t("Random prompt")}
              size="sm"
              variant="ghost"
              onClick={() => setPrompt(randomThemePrompt(prompt))}
            >
              <Dices />
            </Button>
          ) : undefined
        }
      >
        {t("Describe the result")}
      </SectionLabel>
      <TextareaField
        hideLabel
        label={t("Describe the result")}
        value={prompt}
        rows={6}
        maxLength={PROMPT_MAX[kind]}
        placeholder={placeholder}
        onChange={(event) => setPrompt(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {previousSource ? (
        <Switch
          labelPosition="start"
          label={t("Change the open scene instead of starting a new one")}
          checked={revise}
          onCheckedChange={setRevise}
        />
      ) : null}
      <div className="ai-studio-bar">
        <div className="ai-studio-config">
          {kind === "image" ? (
            <Select
              label={t("Image provider")}
              value={imageProvider}
              options={[
                { value: "codex", label: "Codex ImageGen" },
                { value: "gemini", label: "Gemini" },
              ]}
              onValueChange={(value) => setImageProvider(value as BackgroundImageProvider)}
            />
          ) : (
            <AppearanceModelPicker />
          )}
          {kind === "themes" ? (
            <>
              <Select
                hideLabel
                fieldSize="sm"
                controlWidth="compact"
                label={t("Background")}
                aria-label={`${t("Background")}: ${
                  backgroundMode === "auto"
                    ? t("Auto")
                    : backgroundMode === "image"
                      ? t("Image")
                      : backgroundMode === "live"
                        ? t("Live")
                        : t("None")
                }`}
                value={backgroundMode}
                options={[
                  { value: "auto", label: `${t("Background")}: ${t("Auto")}` },
                  { value: "image", label: `${t("Background")}: ${t("Image")}` },
                  { value: "live", label: `${t("Background")}: ${t("Live")}` },
                  { value: "none", label: `${t("Background")}: ${t("None")}` },
                ]}
                onValueChange={(value) => {
                  const next = value as ThemeBackgroundMode;
                  if (next === "live" || next === "none") generatorSession.invalidateImageIntent();
                  setBackgroundMode(next);
                  setWithImage(next === "image");
                }}
              />
              {backgroundMode === "auto" || backgroundMode === "image" ? (
                <Select
                  hideLabel
                  fieldSize="sm"
                  controlWidth="compact"
                  label={t("Image provider")}
                  value={imageProvider}
                  options={[
                    { value: "codex", label: "Codex ImageGen" },
                    { value: "gemini", label: "Gemini" },
                  ]}
                  onValueChange={(value) => setImageProvider(value as BackgroundImageProvider)}
                />
              ) : null}
              {canAttachTextPromptImage(choice.harness) ? (
                <Switch
                  labelPosition="start"
                  label={t("Auto-verify visual")}
                  checked={autoRefine}
                  onCheckedChange={setAutoRefine}
                />
              ) : null}
            </>
          ) : null}
        </div>
        <div className="ai-studio-actions">
          {activeJob ? (
            <Button
              variant="ghost"
              size="sm"
              loading={activeJob.phase === "cancelling"}
              loadingLabel={t("Cancelling…")}
              aria-label={`${t("Cancel")} ${activeJob.name}`}
              onClick={() => void cancelAppearanceJob(activeJob.jobId)}
            >
              {t("Cancel")}
            </Button>
          ) : null}
          <Button
            variant="primary"
            tone="accent"
            size="sm"
            className="flex-1"
            loading={busy && activeJob?.phase !== "cancelling"}
            loadingLabel={
              activeJob && activeJob.phase !== "cancelling"
                ? generationRunningLabel(activeJob)
                : undefined
            }
            disabled={!!blocked || busy}
            disabledReason={blocked}
            startIcon={<Sparkles />}
            shortcut="Mod+Enter"
            onClick={submit}
          >
            {action}
          </Button>
        </div>
      </div>
    </div>
  );
}
