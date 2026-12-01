import { useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, useLocale } from "../../../../../shared/i18n";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { errorText } from "../../../../../shared/lib/errors";
import { projectKey } from "../../../../../shared/lib/paths";
import { Badge } from "../../../../../shared/ui/Badge";
import { Button } from "../../../../../shared/ui/Button";
import type { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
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
import {
  loadProjectChatBackgroundSettings,
  subscribeProjectChatBackground,
} from "../../../../projects/public/projectChatBackground";
import {
  loadChatBackgroundPath,
  subscribeChatBackgroundPath,
  subscribeThemeStorage,
} from "../../../model/appearance";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import {
  loadMotionChoice,
  saveDecorativeMotionEnabled,
  useBackgroundPlaybackEnabled,
  useSystemReducedMotion,
} from "../../../model/decorativeMotion";
import {
  designIsCurrent,
  followSavedLibrary,
  type DesignDraft,
  type DesignKind,
} from "../../../model/designs";
import { authoredSceneSource } from "../../../model/designSource";
import { useLiveBackground } from "../../../model/liveBackground";
import { SAVED_THEME_NAME_MAX, useSavedThemes, type SavedTheme } from "../../../model/savedThemes";
import { loadLandscapeExample, previewEditedSource } from "../../../runtime/createDesign";
import {
  readDraftSlot,
  sourcePending,
  useDraftSlot,
  writeDraftSlot,
} from "../../../runtime/designDrafts";
import {
  applyDesign,
  canRemoveApplied,
  openSavedDesign,
  removeAppliedDesign,
  saveDesign,
} from "../../../runtime/savedDesigns";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { DesignPreview } from "./DesignPreview";
import { SavedDesignLibrary } from "./SavedDesignLibrary";

function subscribeSelection(listener: () => void) {
  const releases = [
    subscribeChatBackgroundPath(listener),
    subscribeThemeStorage(listener),
    subscribeProjectChatBackground(listener),
  ];
  return () => releases.forEach((release) => release());
}

function selection(project?: string) {
  if (project) return JSON.stringify(loadProjectChatBackgroundSettings(projectKey(project)));
  const { image, motion, live } = captureAppearanceSnapshot();
  return JSON.stringify({ path: loadChatBackgroundPath(), image, motion, live });
}

async function readSource(path: string) {
  return authoredSceneSource(await invoke<string>("read_chat_background_html", { path }));
}

/** A saved design with its authored source, without the bundled runtime. */
async function openTheme(theme: SavedTheme): Promise<DesignDraft> {
  const draft = await openSavedDesign(theme);
  return draft.source ? { ...draft, source: authoredSceneSource(draft.source) } : draft;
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
      look: { motion: look.motion, live: look.live },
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
  const reduced = useSystemReducedMotion();
  const media = draft.path ? chatBackgroundKind(draft.path) : null;
  const moves = draft.kind === "motion" ? draft.look.motion?.decorative : media !== "image";
  if (!moves) return null;
  if (reduced)
    return (
      <SettingsFeedback state="warning">
        {t("Your system asks for reduced motion, so this stays still.")}
      </SettingsFeedback>
    );
  if (draft.kind === "motion" || loadMotionChoice()) return null;
  return (
    <SettingsFeedback
      state="warning"
      action={{ label: t("Turn on motion"), onClick: () => saveDecorativeMotionEnabled(true) }}
    >
      {t("Motion is off, so this stays still.")}
    </SettingsFeedback>
  );
}

/** Preview, save, apply and remove one kind of design, plus the saved designs. */
export function DesignEditor({
  kind,
  appearance,
  project,
  onApplied,
  openDesign,
  confirm,
}: {
  kind: DesignKind;
  appearance: AppearanceSettings;
  project?: string;
  onApplied?: () => void;
  /** Makes a design the draft of its kind; asks before it replaces unsaved edits. */
  openDesign: (draft: DesignDraft) => Promise<void>;
  confirm: ReturnType<typeof useConfirm>["confirm"];
}) {
  useLocale();
  const slot = useDraftSlot(kind);
  const draft = followSavedLibrary(slot?.draft ?? null, useSavedThemes());
  const pending = sourcePending(slot);
  const [working, setWorking] = useState(false);
  const operation = useRef(false);
  const [error, setError] = useState<unknown>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [target, setTarget] = useState<"global" | "project">(project ? "project" : "global");
  const scopedProject = kind !== "motion" && target === "project" ? project : undefined;
  useLiveBackground(); // The live scene is part of the selection but not of its subscriptions.
  const active = useSyncExternalStore(
    subscribeSelection,
    () => selection(scopedProject),
    () => "null",
  );
  const current = !!draft && designIsCurrent(draft, JSON.parse(active), !!scopedProject);
  const waitReason = working ? t("Wait for the current action to finish.") : undefined;
  const blocked =
    waitReason ??
    (pending ? t("Update the preview before saving or applying source changes.") : undefined);
  const saveBlocked = blocked ?? (draft?.name.trim() ? undefined : t("Enter a design name."));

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
  const run = (action: () => Promise<unknown>) => void perform(action);

  const save = async (copy = false) => {
    if (!draft) return;
    const saved = await saveDesign(draft, !copy && !!draft.saved);
    // The name may have changed while this was saving; that edit stays an unsaved one.
    const now = readDraftSlot(kind);
    if (!now || now.draft.path !== draft.path) return;
    const edited = now.draft.name !== draft.name || sourcePending(now);
    writeDraftSlot(kind, { ...now, draft: { ...now.draft, saved }, dirty: edited });
  };
  const apply = async (next: DesignDraft) => {
    // A preset always belongs to the app, whatever the studio was opened for.
    await applyDesign(appearance, next, next.kind === "motion" ? undefined : scopedProject);
    onApplied?.();
  };
  const remove = async (applied: DesignDraft, from?: string) => {
    await removeAppliedDesign(appearance, applied, from);
    onApplied?.();
  };
  /** The design behind a saved entry, if the app shows it right now. */
  const appliedTheme = async (theme: SavedTheme) => {
    // Missing media cannot be shown, and it must not stop the owner from deleting the entry.
    const opened = await openSavedDesign(theme).catch(() => null);
    return opened &&
      canRemoveApplied(opened) &&
      designIsCurrent(opened, JSON.parse(selection()), false)
      ? opened
      : null;
  };

  return (
    <div className="ai-studio">
      <div className="design-studio-grid">
        <div className="design-studio-column">
          <div className="design-studio-actions">
            <Text weight="medium">{t("Preview")}</Text>
            {draft ? (
              <Badge size="sm">
                {slot?.dirty || !draft.saved ? t("Unsaved draft") : t("Saved")}
              </Badge>
            ) : null}
            {current ? (
              <Badge size="sm" tone="success">
                {t("Current")}
              </Badge>
            ) : null}
          </div>
          <DesignPreview draft={draft} />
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
                  onValueChange={(value) => setTarget(value as "global" | "project")}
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
                      }).catch(setError);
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
                      }).catch(setError)
                    }
                  >
                    {scopedProject ? t("Remove from project") : t("Remove from app")}
                  </Button>
                ) : null}
                {slot.dirty || !draft.saved ? (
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
                      }).catch(setError)
                    }
                  >
                    {t("Discard draft")}
                  </Button>
                ) : null}
              </div>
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
                onClick={() => run(async () => openDesign(await loadLandscapeExample()))}
              >
                {t("Try mountain lake")}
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
                dirty: true,
                jobId: undefined,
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
      <SavedDesignLibrary
        disabled={working}
        disabledReason={waitReason}
        onError={setError}
        onOpen={(theme) => perform(async () => openDesign(await openTheme(theme)))}
        onApply={(theme) => perform(async () => apply(await openSavedDesign(theme)))}
        appliedTheme={appliedTheme}
        onRemove={(applied) => remove(applied)}
      />
    </div>
  );
}
