import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { designIsCurrent, type DesignDraft } from "../../../model/designs";
import { authoredSceneSource } from "../../../model/designSource";
import { useSavedThemes, type SavedTheme } from "../../../model/savedThemes";
import {
  applyDesign,
  canRemoveApplied,
  importDesign,
  openSavedDesign,
} from "../../../runtime/savedDesigns";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { readSelection, removeCurrentDesign } from "./designSelection";
import { SaveLookButton } from "./SaveLookButton";
import { SavedDesignLibrary } from "./SavedDesignLibrary";
import { SavedThemes } from "./SavedThemes";

/** A saved design with its authored source, without the bundled runtime. */
async function openTheme(theme: SavedTheme): Promise<DesignDraft> {
  const draft = await openSavedDesign(theme);
  return draft.source ? { ...draft, source: authoredSceneSource(draft.source) } : draft;
}

/** The design behind a saved entry, if the app shows it right now. */
async function appliedTheme(theme: SavedTheme): Promise<DesignDraft | null> {
  // Missing media cannot be shown, and it must not stop the owner from deleting the entry.
  const opened = await openSavedDesign(theme).catch(() => null);
  return opened &&
    canRemoveApplied(opened) &&
    designIsCurrent(opened, JSON.parse(readSelection()), false)
    ? opened
    : null;
}

/**
 * The studio's saved looks and designs: one toolbar (save the current look, import a design),
 * then the saved themes and the saved images, scenes and motion presets as card grids. One empty
 * state stands in only when both are empty.
 */
export function SavedDesigns({
  appearance,
  project,
  working,
  perform,
  onError,
  onApplied,
  openDesign,
}: {
  appearance: AppearanceSettings;
  /** Where Apply puts a background; a motion preset always belongs to the app. */
  project?: string;
  working: boolean;
  perform: (action: () => Promise<unknown>) => Promise<void>;
  onError: (error: unknown) => void;
  onApplied?: () => void;
  openDesign: (draft: DesignDraft) => Promise<void>;
}) {
  const saved = useSavedThemes();
  const themes = saved.filter((theme) => !theme.creation);
  const designs = saved.filter((theme) => theme.creation);
  const waitReason = working ? t("Wait for the current action to finish.") : undefined;
  return (
    <div className="studio-saved">
      <div className="studio-saved-toolbar">
        <SaveLookButton appearance={appearance} themeOnly />
        <Button
          disabled={working}
          disabledReason={waitReason}
          onClick={() =>
            void perform(async () => {
              const theme = await importDesign();
              if (theme?.creation) await openDesign(await openTheme(theme));
            })
          }
        >
          {t("Import design")}
        </Button>
      </div>
      {themes.length === 0 && designs.length === 0 ? (
        <EmptyState
          context="panel"
          title={t("No saved designs")}
          description={t("Save your current look, or import one shared from the community.")}
        />
      ) : null}
      <SavedThemes appearance={appearance} themeOnly showSave={false} hideEmpty />
      {designs.length ? (
        <SavedDesignLibrary
          designs={designs}
          disabled={working}
          disabledReason={waitReason}
          onError={onError}
          onOpen={(theme) => perform(async () => openDesign(await openTheme(theme)))}
          onApply={(theme) =>
            perform(async () => {
              const design = await openSavedDesign(theme);
              await applyDesign(appearance, design, design.kind === "motion" ? undefined : project);
              onApplied?.();
            })
          }
          appliedTheme={appliedTheme}
          onRemove={async (applied) => {
            await removeCurrentDesign(appearance, applied);
            onApplied?.();
          }}
        />
      ) : null}
    </div>
  );
}
