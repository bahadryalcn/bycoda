import { useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { errorText } from "../../../../../shared/lib/errors";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { Divider } from "../../../../../shared/ui/Divider";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { SegmentedControl } from "../../../../../shared/ui/SegmentedControl";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import { Sheet } from "../../../../../shared/ui/Sheet";
import { setStudioKind, type StudioKind, type StudioTarget } from "../../../model/aiStudio";
import type { DesignDraft } from "../../../model/designs";
import {
  loadAppearanceResult,
  readAppearanceJobs,
  useAppearanceJobs,
  type AppearanceJobView,
} from "../../../runtime/appearanceJobs";
import { replaceSuggestions } from "../../../runtime/deliverAppearanceJob";
import { draftReplaceable, openDraft, readDraftSlot } from "../../../runtime/designDrafts";
import { useAppearanceSettings } from "../../useAppearanceSettings";
import { DesignEditor } from "./DesignEditor";
import { GenerationComposer } from "./GenerationComposer";
import { ThemeGenerationActivity } from "./ThemeGenerationActivity";
import { ThemeGenerator, type LookPreview } from "./ThemeGenerator";
import { useGeneratorState, writeGeneratorValue } from "./themeGeneratorSession";
import "./ThemeControls.css";

/**
 * The one screen for creating with AI: a theme, image, live scene or motion preset. Generations
 * belong to the Host, so closing this never stops them; drafts stay for the app session.
 */
export function DesignStudio({
  target: { kind, project, onApplied },
  onClose,
}: {
  target: StudioTarget;
  onClose: () => void;
}) {
  useLocale();
  const appearance = useAppearanceSettings();
  const jobs = useAppearanceJobs();
  const [, setPrompt] = useGeneratorState("prompt", "");
  const [error, setError] = useState<unknown>(null);
  const { confirm, dialog } = useConfirm();

  /** Opens a design as the draft of its kind. Unsaved edits are replaced only after a question. */
  const openDesign = async (draft: DesignDraft, jobId?: string) => {
    if (
      !draftReplaceable(draft.kind, readAppearanceJobs()) &&
      !(await confirm({
        title: t("Replace the current draft?"),
        message: t("Unsaved changes to {p0} will be lost.", {
          p0: readDraftSlot(draft.kind)?.draft.name ?? "",
        }),
        confirmLabel: t("Replace"),
      }))
    )
      return;
    openDraft(draft, jobId);
    setStudioKind(draft.kind);
  };

  const openResult = async (job: AppearanceJobView) => {
    setError(null);
    const content = await loadAppearanceResult(job.jobId);
    if (content.suggestions) {
      replaceSuggestions(content.suggestions, job.prompt);
      setStudioKind("themes");
    } else if (content.image) {
      writeGeneratorValue<LookPreview | null>(
        "lookPreview",
        { image: content.image, name: job.name, look: job.look },
        null,
      );
      setStudioKind("themes");
    } else if (content.draft) await openDesign(content.draft, job.jobId);
  };

  return (
    <Sheet
      title={t("Generate with AI")}
      size="xl"
      initialFocus=".ai-studio-composer textarea"
      onClose={() => {
        // The large preview belongs to this visit; it must not cover the next one.
        writeGeneratorValue<LookPreview | null>("lookPreview", null, null);
        onClose();
      }}
    >
      <div className="ai-studio">
        <SegmentedControl
          label={t("What to create")}
          value={kind}
          options={[
            { value: "themes", label: t("Theme") },
            { value: "image", label: t("Image") },
            { value: "scene", label: t("Live scene") },
            { value: "motion", label: t("Motion preset") },
          ]}
          onValueChange={(value) => setStudioKind(value as StudioKind)}
        />
        <GenerationComposer kind={kind} project={project} />
        <ThemeGenerationActivity
          jobs={jobs}
          onOpen={(job) => void openResult(job).catch(setError)}
          onReuse={(job) => {
            setPrompt(job.prompt);
            setStudioKind(job.kind);
          }}
        />
        {error ? (
          <SettingsFeedback
            state="error"
            onDismiss={() => setError(null)}
            extra={
              <ErrorDetails
                title={t("Could not complete this action.")}
                detail={errorText(error)}
              />
            }
          >
            {t("Could not complete this action.")}
          </SettingsFeedback>
        ) : null}
        <Divider />
        {kind === "themes" ? (
          <ThemeGenerator appearance={appearance} />
        ) : (
          <DesignEditor
            key={kind}
            kind={kind}
            appearance={appearance}
            project={project}
            onApplied={onApplied}
            openDesign={openDesign}
            confirm={confirm}
          />
        )}
      </div>
      {dialog}
    </Sheet>
  );
}
