import { useRef, useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { errorText } from "../../../../../shared/lib/errors";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { Select } from "../../../../../shared/ui/Select";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import { scrollAreaAttributes } from "../../../../../shared/ui/ScrollArea";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Modal } from "../../../../../shared/ui/Modal";
import { Tab, TabList, TabPanel, Tabs } from "../../../../../shared/ui/Tabs";
import { setStudioKind, type StudioKind, type StudioTarget } from "../../../model/aiStudio";
import type { DesignDraft } from "../../../model/designs";
import {
  loadAppearanceResult,
  isActiveJob,
  readAppearanceJobs,
  useAppearanceJobs,
  type AppearanceJobView,
} from "../../../runtime/appearanceJobs";
import {
  presentReviewedThemes,
  replaceLookInPlace,
  replaceSuggestions,
} from "../../../runtime/deliverAppearanceJob";
import { generatorSession } from "./themeGeneratorSession";
import { draftReplaceable, openDraft, readDraftSlot } from "../../../runtime/designDrafts";
import { useAppearanceSettings } from "../../useAppearanceSettings";
import { DesignEditor } from "./DesignEditor";
import { GenerationComposer } from "./GenerationComposer";
import { SavedDesigns } from "./SavedDesigns";
import { ThemeGenerationActivity } from "./ThemeGenerationActivity";
import { ThemeGenerator, type LookPreview } from "./ThemeGenerator";
import { fillPrompt, useGeneratorState, writeGeneratorValue } from "./themeGeneratorSession";
import "./ThemeControls.css";

/**
 * The one screen for creating with AI: a theme, image, live scene or motion preset. Generations
 * belong to the Host, so closing this never stops them; drafts stay for the app session.
 */
export function DesignStudio({
  target: { kind, project, onApplied, initialView },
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
  const [applyTo, setApplyTo] = useState<"global" | "project">(project ? "project" : "global");
  const [working, setWorking] = useState(false);
  const [tab, setTab] = useState<string>(initialView ?? "create");
  const operation = useRef(false);
  const { confirm, dialog } = useConfirm();

  /** One action at a time for the editor and the saved designs, also across tabs. */
  const perform = async (action: () => Promise<unknown>) => {
    if (operation.current) return;
    operation.current = true;
    setWorking(true);
    setError(null);
    try {
      await action();
    } catch (cause) {
      setError(cause);
    } finally {
      operation.current = false;
      setWorking(false);
    }
  };
  const actions = { appearance, working, perform, onError: setError, onApplied };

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
    fillPrompt(draft.prompt);
    setStudioKind(draft.kind);
    setTab("create");
  };

  const openResult = async (job: AppearanceJobView) => {
    setError(null);
    const content = await loadAppearanceResult(job.jobId);
    if (content.suggestions) {
      if (
        job.refineOf &&
        job.refineOf.batch === generatorSession.batch() &&
        content.suggestions[0]
      ) {
        replaceLookInPlace(job.refineOf.index, content.suggestions[0]);
        writeGeneratorValue("reviewIndex", job.refineOf.index, null);
      } else if (job.revision) presentReviewedThemes(job.jobId, content.suggestions, job.prompt);
      else replaceSuggestions(content.suggestions, job.prompt);
      fillPrompt(job.prompt);
      setStudioKind("themes");
    } else if (content.image) {
      writeGeneratorValue<LookPreview | null>(
        "lookPreview",
        { image: content.image, name: job.name, look: job.look },
        null,
      );
      fillPrompt(job.prompt);
      setStudioKind("themes");
    } else if (content.draft) {
      await openDesign(content.draft, job.jobId);
      return;
    }
    setTab("create");
  };
  const activityHandlers = {
    onOpen: (job: AppearanceJobView) => void openResult(job).catch(setError),
    onReuse: (job: AppearanceJobView) => {
      setPrompt(job.prompt);
      setStudioKind(job.kind);
      setTab("create");
    },
  };
  const latest = jobs.find((job) => job.kind === kind && !job.look);

  // Each tab scrolls on its own inside the fixed-height studio, with a visible bar as the cue.
  const panel = scrollAreaAttributes(
    { axis: "y", scrollbar: "always", gutter: "stable" },
    "studio-tab-panel",
  );

  return (
    <Modal
      title={t("Generate with AI")}
      size="xl"
      height="tall"
      scroll="none"
      padding="none"
      solid
      initialFocus=".ai-studio-composer textarea"
      onClose={() => {
        // The large preview belongs to this visit; it must not cover the next one.
        writeGeneratorValue<LookPreview | null>("lookPreview", null, null);
        onClose();
      }}
    >
      <div className="ai-studio">
        <Tabs value={tab} onValueChange={setTab}>
          <div {...surfaceAttributes({ edge: "block-end", frame: "pane" }, "studio-nav")}>
            <TabList label={t("Generate with AI")}>
              <Tab value="create" label={t("Create")}>
                {t("Create")}
              </Tab>
              <Tab
                value="activity"
                label={t("Recent activity")}
                count={jobs.filter(isActiveJob).length || undefined}
              >
                {t("Recent activity")}
              </Tab>
              <Tab value="saved" label={t("Saved designs")}>
                {t("Saved designs")}
              </Tab>
            </TabList>
            {tab === "create" ? (
              <div className="studio-kind">
                <Select
                  hideLabel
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
              </div>
            ) : null}
          </div>
          <TabPanel value="create" {...panel}>
            <div className="studio-creation" data-kind={kind}>
              <div
                {...surfaceAttributes({ frame: "pane", edge: "responsive-end" }, "studio-inputs")}
              >
                <GenerationComposer kind={kind} project={project} />
                {latest?.phase === "failed" ? (
                  <ThemeGenerationActivity jobs={[latest]} {...activityHandlers} />
                ) : null}
              </div>
              <div className="studio-results">
                {kind === "themes" ? (
                  <ThemeGenerator appearance={appearance} />
                ) : (
                  <DesignEditor
                    key={kind}
                    {...actions}
                    kind={kind}
                    project={project}
                    target={applyTo}
                    onTarget={setApplyTo}
                    openDesign={openDesign}
                    confirm={confirm}
                  />
                )}
              </div>
            </div>
          </TabPanel>
          <TabPanel value="activity" {...panel}>
            {jobs.length ? (
              <ThemeGenerationActivity jobs={jobs} {...activityHandlers} />
            ) : (
              <EmptyState context="panel" title={t("No recent activity")} />
            )}
          </TabPanel>
          <TabPanel value="saved" {...panel}>
            <SavedDesigns
              {...actions}
              project={applyTo === "project" ? project : undefined}
              openDesign={openDesign}
            />
          </TabPanel>
        </Tabs>
        {error ? (
          <div className="studio-feedback">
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
          </div>
        ) : null}
      </div>
      {dialog}
    </Modal>
  );
}
