import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { errorText } from "../../../../../shared/lib/errors";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { ImageLightbox } from "../../../../../shared/ui/ImageLightbox";
import { Modal } from "../../../../../shared/ui/Modal";
import { scrollAreaAttributes } from "../../../../../shared/ui/ScrollArea";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Tab, TabList, TabPanel, Tabs } from "../../../../../shared/ui/Tabs";
import { setStudioKind, type StudioTarget } from "../../../model/aiStudio";
import { libraryImageSrc } from "../../../model/backgroundLibrary";
import type { DesignDraft } from "../../../model/designs";
import {
  loadAppearanceResult,
  readAppearanceJobs,
  type AppearanceJobView,
} from "../../../runtime/appearanceJobs";
import {
  draftReplaceable,
  openDraft,
  readDraftSlot,
  useDraftSlot,
} from "../../../runtime/designDrafts";
import { presentThemes, useLooks, type LookPreview } from "../../../runtime/themeTurns";
import { useAppearanceSettings } from "../../useAppearanceSettings";
import { DesignEditor } from "./DesignEditor";
import { DesignSources } from "./DesignSources";
import { GenerationChat } from "./GenerationChat";
import { SavedDesigns } from "./SavedDesigns";
import { generatorSession, useGeneratorState, writeGeneratorValue } from "./themeGeneratorSession";
import { ThemeStage } from "./ThemeStage";
import { useGeneration } from "./useGeneration";
import "./ThemeControls.css";

/**
 * The one screen for creating with AI: a conversation about a theme, image, live scene or motion
 * preset, beside a stage that shows the chosen result. Generations belong to the Host, so closing
 * this never stops them; drafts stay for the app session.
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
  const generation = useGeneration({ kind, project, appearance });
  const looks = useLooks();
  const slot = useDraftSlot(kind === "themes" ? "image" : kind);
  const [shown] = useGeneratorState<number | null>("reviewIndex", null);
  const [preview, setPreview] = useGeneratorState<LookPreview | null>("lookPreview", null);
  const [, setChangeCurrent] = useGeneratorState("changeCurrent", true);
  const [error, setError] = useState<unknown>(null);
  const [applyTo, setApplyTo] = useState<"global" | "project">(project ? "project" : "global");
  const [working, setWorking] = useState(false);
  const [tab, setTab] = useState("create");
  const operation = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { confirm, dialog } = useConfirm();
  const session = generatorSession;
  // Background work applies through the newest mounted Appearance, or the last one if closed.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- binds the session store's appearance handle while mounted
  useEffect(() => session.bindAppearance(appearance), [session, appearance]);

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
    setChangeCurrent(true);
    setStudioKind(draft.kind);
    setTab("create");
  };

  const openResult = async (job: AppearanceJobView) => {
    setError(null);
    const content = await loadAppearanceResult(job.jobId);
    if (content.suggestions) {
      presentThemes(job.jobId, content.suggestions, job.prompt);
      setChangeCurrent(true);
      setStudioKind("themes");
    } else if (content.image) setPreview({ image: content.image, name: job.name });
    else if (content.draft) await openDesign(content.draft, job.jobId);
  };

  /** Continues from the shown result: the next message changes it. */
  const change = () => {
    setChangeCurrent(true);
    field.current?.focus();
  };

  const look = kind === "themes" && shown !== null ? looks[shown] : undefined;
  const stage =
    kind === "themes" ? (
      look && shown !== null ? (
        <ThemeStage
          appearance={appearance}
          look={look}
          index={shown}
          generation={generation}
          onChange={change}
        />
      ) : null
    ) : slot || generation.running ? (
      <DesignEditor
        key={kind}
        {...actions}
        kind={kind}
        project={project}
        target={applyTo}
        onTarget={setApplyTo}
        generation={generation}
        onChange={change}
        confirm={confirm}
      />
    ) : null;

  return (
    <>
      <Modal
        title={t("Generate with AI")}
        size="xl"
        height="tall"
        scroll="none"
        padding="none"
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
                <Tab value="saved" label={t("Saved designs")}>
                  {t("Saved designs")}
                </Tab>
              </TabList>
            </div>
            <TabPanel value="create" className="studio-create-panel">
              <div className="studio-creation" data-stage={stage ? "" : undefined}>
                <GenerationChat
                  kind={kind}
                  generation={generation}
                  field={field}
                  sources={
                    kind === "themes" || stage ? undefined : (
                      <DesignSources
                        kind={kind}
                        project={applyTo === "project" ? project : undefined}
                        working={working}
                        perform={perform}
                        openDesign={openDesign}
                      />
                    )
                  }
                  onOpen={(job) => void openResult(job).catch(setError)}
                  onError={setError}
                />
                {stage ? (
                  <section
                    aria-label={t("Preview")}
                    {...surfaceAttributes(
                      { frame: "pane", edge: "responsive-start" },
                      "studio-stage",
                    )}
                  >
                    <div
                      {...scrollAreaAttributes(
                        { axis: "y", scrollbar: "always", gutter: "stable" },
                        "studio-stage-scroll",
                      )}
                    >
                      {stage}
                    </div>
                  </section>
                ) : null}
              </div>
            </TabPanel>
            <TabPanel
              value="saved"
              {...scrollAreaAttributes(
                { axis: "y", scrollbar: "always", gutter: "stable" },
                "studio-tab-panel",
              )}
            >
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
        {preview ? (
          <ImageLightbox
            src={libraryImageSrc(preview.image)}
            alt={preview.name}
            onClose={() => setPreview(null)}
          />
        ) : null}
        {dialog}
      </Modal>
    </>
  );
}
