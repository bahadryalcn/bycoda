import { useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, useLocale } from "../../../../../shared/i18n";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { projectKey } from "../../../../../shared/lib/paths";
import { Badge } from "../../../../../shared/ui/Badge";
import { Button } from "../../../../../shared/ui/Button";
import type { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { InfoPopover } from "../../../../../shared/ui/InfoPopover";
import { Select } from "../../../../../shared/ui/Select";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import { Text } from "../../../../../shared/ui/Text";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { TextField } from "../../../../../shared/ui/TextField";
import {
  pickAndSaveChatBackground,
  validateChatBackgroundMedia,
} from "../../../../projects/public/chatBackground";
import { loadProjectChatBackgroundSettings } from "../../../../projects/public/projectChatBackground";
import {
  chatBackgroundSrc,
  isLightScheme,
  loadChatBackgroundPath,
} from "../../../model/appearance";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import {
  CUSTOM_SCENE_BACKDROP_STATS,
  decodeAndAnalyzeImage,
} from "../../../model/backdropAnalysis";
import { calibrateLook } from "../../../model/lookCalibration";
import { themePalette } from "../../../../../shared/theme/palette";
import { applyImageTuning, applyThemeSuggestion } from "./applyThemeSuggestion";
import {
  loadMotionChoice,
  saveDecorativeMotionEnabled,
  useBackgroundPlaybackEnabled,
  usePrefersReducedMotion,
  useSystemReducedMotion,
} from "../../../model/decorativeMotion";
import {
  designIsCurrent,
  followSavedLibrary,
  type DesignDraft,
  type DesignKind,
} from "../../../model/designs";
import { authoredSceneSource } from "../../../model/designSource";
import { SAVED_THEME_NAME_MAX, useSavedThemes } from "../../../model/savedThemes";
import { dismissAppearanceJob } from "../../../runtime/appearanceJobs";
import { loadLanternRelayExample, previewEditedSource } from "../../../runtime/createDesign";
import {
  readDraftSlot,
  sourcePending,
  useDraftSlot,
  writeDraftSlot,
} from "../../../runtime/designDrafts";
import { applyDesign, canRemoveApplied, saveDesign } from "../../../runtime/savedDesigns";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { DesignPreview } from "./DesignPreview";
import { readSelection, removeCurrentDesign, subscribeSelection } from "./designSelection";

async function readSource(path: string) {
  return authoredSceneSource(await invoke<string>("read_chat_background_html", { path }));
}

async function importedDraft(): Promise<DesignDraft | null> {
  const path = await pickAndSaveChatBackground();
  if (!path) return null;
  await validateChatBackgroundMedia(path);
  const html = chatBackgroundKind(path) === "html";
  return {
    kind: html ? "scene" : "image",
    name: t("Imported background"),
    prompt: "",
    path,
    look: { image: { ...captureAppearanceSnapshot().image!, effect: "none" } },
    ...(html ? { source: await readSource(path) } : {}),
  };
}

async function currentDraft(kind: DesignKind, project?: string): Promise<DesignDraft> {
  const look = captureAppearanceSnapshot();
  if (kind === "motion")
    return {
      kind,
      name: t("Motion preset"),
      prompt: "",
      look: { motion: look.motion, live: look.live, working: look.working },
    };
  const override = project ? loadProjectChatBackgroundSettings(projectKey(project)) : null;
  const path = override?.path ?? loadChatBackgroundPath();
  if (!path) throw new Error(t("Create or import a background first."));
  const html = chatBackgroundKind(path) === "html";
  return {
    kind: html ? "scene" : "image",
    name: t("My background"),
    prompt: "",
    path,
    look: {
      image: {
        ...look.image!,
        ...(override
          ? {
              scope: override.scope,
              emptyOpacity: override.emptyOpacity,
              sessionOpacity: override.sessionOpacity,
              effect: override.effect,
            }
          : {}),
      },
    },
    ...(html ? { source: await readSource(path) } : {}),
  };
}

/** Says why a moving design stands still, and offers the switch when that is the owner's choice. */
function MotionNotice({ draft }: { draft: DesignDraft }) {
  useBackgroundPlaybackEnabled(); // Re-renders when the choice below changes.
  // The app's own scenes follow "Follow system setting"; HTML and video always stop.
  const preferred = usePrefersReducedMotion();
  const system = useSystemReducedMotion();
  const preset = draft.kind === "motion";
  const reduced = preset ? preferred : system;
  const choice = preset ? draft.look.motion?.motionChoice : undefined;
  const media = draft.path ? chatBackgroundKind(draft.path) : null;
  if (preset ? choice === false : media === "image") return null;
  if (reduced)
    return (
      <SettingsFeedback state="warning">
        {t("Your system asks for reduced motion, so this stays still.")}
      </SettingsFeedback>
    );
  if (choice ?? loadMotionChoice()) return null;
  return (
    <SettingsFeedback
      state="warning"
      action={{ label: t("Turn on motion"), onClick: () => saveDecorativeMotionEnabled(true) }}
    >
      {t("Motion is off, so this stays still.")}
    </SettingsFeedback>
  );
}

/** Preview, save, apply and remove one kind of design. */
export function DesignEditor({
  kind,
  appearance,
  project,
  target,
  onTarget,
  working,
  perform,
  onError,
  onApplied,
  openDesign,
  confirm,
}: {
  kind: DesignKind;
  appearance: AppearanceSettings;
  project?: string;
  /** Where Apply puts a background when the studio was opened for a project. */
  target: "global" | "project";
  onTarget: (target: "global" | "project") => void;
  working: boolean;
  /** Runs one studio action at a time and reports its error. */
  perform: (action: () => Promise<unknown>) => Promise<void>;
  onError: (error: unknown) => void;
  onApplied?: () => void;
  /** Makes a design the draft of its kind; asks before it replaces unsaved edits. */
  openDesign: (draft: DesignDraft) => Promise<void>;
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) {
  useLocale();
  const slot = useDraftSlot(kind);
  const draft = followSavedLibrary(slot?.draft ?? null, useSavedThemes());
  const pending = sourcePending(slot);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [matchNotice, setMatchNotice] = useState<string | null>(null);
  const scopedProject = kind !== "motion" && target === "project" ? project : undefined;
  const active = useSyncExternalStore(
    subscribeSelection,
    () => readSelection(scopedProject),
    () => "null",
  );
  const current = !!draft && designIsCurrent(draft, JSON.parse(active), !!scopedProject);
  const waitReason = working ? t("Wait for the current action to finish.") : undefined;
  const blocked =
    waitReason ??
    (pending ? t("Update the preview before saving or applying source changes.") : undefined);
  const saveBlocked = blocked ?? (draft?.name.trim() ? undefined : t("Enter a design name."));

  const run = (action: () => Promise<unknown>) => void perform(action);

  const save = async (copy = false) => {
    if (!draft) return;
    const saved = await saveDesign(draft, !copy && !!draft.saved);
    // The name may have changed while this was saving; that edit stays an unsaved one.
    const now = readDraftSlot(kind);
    if (!now || now.draft.path !== draft.path) return;
    writeDraftSlot(kind, {
      ...now,
      draft: { ...now.draft, saved },
      dirty: now.draft.name !== draft.name,
      resultOf: undefined,
    });
    // Saving synced its file to the background library on disk, so the Host can let go of its
    // copy. A motion preset has no file: it is only in webview storage, which can reach the disk
    // later, so its result stays until the owner dismisses it.
    if (slot?.resultOf && saved.imageId)
      void dismissAppearanceJob(slot.resultOf).catch(console.error);
  };
  const apply = async (next: DesignDraft) => {
    // A preset always belongs to the app, whatever the studio was opened for.
    await applyDesign(appearance, next, next.kind === "motion" ? undefined : scopedProject);
    onApplied?.();
  };
  const remove = async (applied: DesignDraft, from?: string) => {
    await removeCurrentDesign(appearance, applied, from);
    onApplied?.();
  };
  const matchChatToBackdrop = async (targetDraft: DesignDraft) => {
    if (!targetDraft.path) return;
    setMatchNotice(null);
    const stats =
      targetDraft.kind === "image"
        ? await decodeAndAnalyzeImage(chatBackgroundSrc(targetDraft.path) ?? "")
        : CUSTOM_SCENE_BACKDROP_STATS;
    if (!stats) return;
    const snap = captureAppearanceSnapshot();
    const prefs = appearance.preferences;
    const currentLook = {
      name: targetDraft.name || "Current",
      scheme: snap.scheme,
      canvas: prefs.canvasBackground,
      hue: snap.hue ?? 0,
      saturation: snap.saturation ?? 0,
      darkLightness: snap.darkLightness,
      accent: snap.accent ?? themePalette.accent,
      interface: {
        contrast: prefs.contrast,
        accentReadability: prefs.accentReadability,
      },
      chat: {
        surface: prefs.transcriptSurface,
        surfaceOpacity: prefs.transcriptSurfaceOpacity,
        surfaceBlur: prefs.transcriptSurfaceBlur,
        messageColor: prefs.messageColor,
        userMessageOpacity: prefs.userMessageOpacity,
        bodyInk: prefs.transcriptBodyInk,
        letterSpacing: prefs.transcriptLetterSpacing,
        lineSpacing: prefs.transcriptLineSpacing,
        chromeInk: prefs.transcriptChromeInk,
        cards: prefs.transcriptCards,
      },
      ...(targetDraft.kind === "image"
        ? {
            image: {
              scope: appearance.chatBackgroundScope,
              emptyOpacity: Math.round(appearance.chatBackgroundEmptyOpacity * 100),
              sessionOpacity: Math.round(appearance.chatBackgroundSessionOpacity * 100),
              blur: appearance.chatBackgroundBlur,
              layer: prefs.chatBackgroundLayer,
            },
          }
        : {}),
    };
    const calibrated = calibrateLook(currentLook, stats, {
      effectiveScheme: isLightScheme() ? "light" : "dark",
      existingContrast: prefs.contrast,
      existingAccentReadability: prefs.accentReadability,
      allowHueShift: targetDraft.kind === "image",
    });
    if (calibrated.adjustments.length === 0) {
      setMatchNotice(t("Chat already matches this background."));
      return;
    }
    applyThemeSuggestion(appearance, calibrated.look, {
      deferImageTuning: true,
      hasBackgroundImage: true,
      clearChatBackground: false,
    });
    if (calibrated.look.image && targetDraft.kind === "image") {
      applyImageTuning(appearance, calibrated.look.image);
    }
    setMatchNotice(t("Chat adjusted for this background."));
  };

  return (
    <div className="design-studio-column">
      <div className="design-studio-grid">
        <div className="design-studio-column">
          <div className="design-studio-actions">
            <Text weight="medium">{t("Preview")}</Text>
            {draft ? (
              <Badge size="sm">
                {slot?.dirty || pending || !draft.saved ? t("Unsaved draft") : t("Saved")}
              </Badge>
            ) : null}
            {current ? (
              <Badge size="sm" tone="success">
                {t("Current")}
              </Badge>
            ) : null}
          </div>
          <DesignPreview kind={kind} draft={draft} />
          {draft ? <MotionNotice draft={draft} /> : null}
        </div>
        <div className="design-studio-column">
          {draft && slot ? (
            <>
              <TextField
                label={t("Design name")}
                maxLength={SAVED_THEME_NAME_MAX}
                value={draft.name}
                onChange={(event) =>
                  writeDraftSlot(kind, {
                    ...slot,
                    draft: { ...draft, name: event.target.value },
                    dirty: true,
                    jobId: undefined,
                  })
                }
              />
              {project && kind !== "motion" ? (
                <Select
                  label={t("Apply to")}
                  value={target}
                  options={[
                    { value: "global", label: t("App") },
                    { value: "project", label: t("This project") },
                  ]}
                  onValueChange={(value) => onTarget(value as "global" | "project")}
                />
              ) : null}
              <div className="design-studio-actions">
                <Button
                  variant="primary"
                  tone="accent"
                  disabled={!!blocked || current}
                  disabledReason={blocked ?? t("This design is already in use.")}
                  onClick={() => run(() => apply(draft))}
                >
                  {t("Apply")}
                </Button>
                <Button
                  disabled={!!saveBlocked}
                  disabledReason={saveBlocked}
                  onClick={() => {
                    if (!draft.saved) run(() => save());
                    else
                      void confirm({
                        title: t("Save changes"),
                        message: t("Replace the saved version of {p0}?", { p0: draft.saved.name }),
                        confirmLabel: t("Save"),
                        danger: false,
                        onConfirm: () => perform(() => save()),
                      }).catch(onError);
                  }}
                >
                  {draft.saved ? t("Save changes") : t("Save")}
                </Button>
                {draft.saved ? (
                  <Button
                    disabled={!!saveBlocked}
                    disabledReason={saveBlocked}
                    onClick={() => run(() => save(true))}
                  >
                    {t("Save a copy")}
                  </Button>
                ) : null}
              </div>
              <div className="design-studio-actions">
                {draft.kind !== "motion" && draft.path ? (
                  <Button
                    variant="ghost"
                    disabled={!!blocked}
                    disabledReason={blocked}
                    onClick={() => run(() => matchChatToBackdrop(draft))}
                  >
                    {t("Match chat to background")}
                  </Button>
                ) : null}
                {draft.kind === "scene" ? (
                  <Button
                    variant="ghost"
                    aria-expanded={sourceOpen}
                    onClick={() => setSourceOpen(!sourceOpen)}
                  >
                    {t("Edit source")}
                  </Button>
                ) : null}
                {current && canRemoveApplied(draft) ? (
                  <Button
                    variant="ghost"
                    tone="danger"
                    disabled={working}
                    disabledReason={waitReason}
                    onClick={() =>
                      void confirm({
                        title: scopedProject ? t("Remove from project") : t("Remove from app"),
                        message: scopedProject
                          ? t(
                              "This project will use the app background again. The design stays here.",
                            )
                          : t(
                              "The app will show no background in its place. The design stays here.",
                            ),
                        confirmLabel: t("Remove"),
                        onConfirm: () => remove(draft, scopedProject),
                      }).catch(onError)
                    }
                  >
                    {scopedProject ? t("Remove from project") : t("Remove from app")}
                  </Button>
                ) : null}
                {slot.dirty || pending || !draft.saved ? (
                  <Button
                    variant="ghost"
                    tone="danger"
                    disabled={working}
                    disabledReason={waitReason}
                    onClick={() =>
                      void confirm({
                        title: t("Discard draft"),
                        message: t("Unsaved changes to {p0} will be lost.", { p0: draft.name }),
                        confirmLabel: t("Discard"),
                        onConfirm: () => writeDraftSlot(kind, undefined),
                      }).catch(onError)
                    }
                  >
                    {t("Discard draft")}
                  </Button>
                ) : null}
              </div>
              {matchNotice ? (
                <SettingsFeedback state="success" onDismiss={() => setMatchNotice(null)}>
                  {matchNotice}
                </SettingsFeedback>
              ) : null}
            </>
          ) : null}
          <div className="design-studio-actions">
            <Button
              variant="ghost"
              disabled={working}
              disabledReason={waitReason}
              onClick={() => run(async () => openDesign(await currentDraft(kind, scopedProject)))}
            >
              {t("Use current design")}
            </Button>
            {kind === "scene" ? (
              <Button
                variant="ghost"
                disabled={working}
                disabledReason={waitReason}
                onClick={() => run(async () => openDesign(await loadLanternRelayExample()))}
              >
                {t("Try Lantern Relay")}
              </Button>
            ) : null}
            {kind === "motion" ? null : (
              <>
                <Button
                  variant="ghost"
                  disabled={working}
                  disabledReason={waitReason}
                  onClick={() =>
                    run(async () => {
                      const next = await importedDraft();
                      if (next) await openDesign(next);
                    })
                  }
                >
                  {t("Import background")}
                </Button>
                <InfoPopover>{t("Import images, videos or self-contained HTML.")}</InfoPopover>
              </>
            )}
          </div>
        </div>
      </div>
      {draft && slot && kind === "scene" && (sourceOpen || pending) ? (
        <div className="design-studio-column">
          <TextareaField
            label={t("HTML, CSS and JavaScript")}
            monospace
            rows={10}
            value={slot.sourceEdit ?? draft.source ?? ""}
            maxLength={2_097_152}
            disabled={working}
            onChange={(event) =>
              writeDraftSlot(kind, {
                ...slot,
                sourceEdit: event.target.value,
              })
            }
          />
          {pending ? (
            <SettingsFeedback state="warning">
              {t("Update the preview before saving or applying source changes.")}
            </SettingsFeedback>
          ) : null}
          <div className="design-studio-actions">
            <Button
              disabled={!pending || working}
              disabledReason={waitReason}
              onClick={() =>
                run(async () => {
                  const next = await previewEditedSource(draft, slot.sourceEdit ?? "");
                  const now = readDraftSlot(kind);
                  if (!now || now.draft.path !== draft.path) return;
                  writeDraftSlot(kind, {
                    ...now,
                    draft: { ...next, name: now.draft.name },
                    sourceEdit: undefined,
                    dirty: true,
                    jobId: undefined,
                    resultOf: undefined,
                  });
                })
              }
            >
              {t("Update preview")}
            </Button>
            {pending ? (
              <Button
                variant="ghost"
                disabled={working}
                disabledReason={waitReason}
                onClick={() => writeDraftSlot(kind, { ...slot, sourceEdit: undefined })}
              >
                {t("Discard source changes")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
