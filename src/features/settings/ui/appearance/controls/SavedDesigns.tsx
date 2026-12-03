import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Select } from "../../../../../shared/ui/settings";
import { designIsCurrent, type DesignDraft, type DesignKind } from "../../../model/designs";
import { authoredSceneSource } from "../../../model/designSource";
import type { SavedTheme } from "../../../model/savedThemes";
import { applyDesign, canRemoveApplied, openSavedDesign } from "../../../runtime/savedDesigns";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { readSelection, removeCurrentDesign } from "./designSelection";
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

/** The studio's saved designs. Every tab shows them, whatever kind it creates. */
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
  const [filter, setFilter] = useState<"all" | "theme" | DesignKind>("all");
  return (
    <div className="grid min-w-0 gap-4">
      <Select
        hideLabel
        label={t("Type")}
        value={filter}
        onChange={(value) => setFilter(value as typeof filter)}
        options={[
          { value: "all", label: t("All") },
          { value: "theme", label: t("Theme") },
          { value: "image", label: t("Image") },
          { value: "scene", label: t("Live scene") },
          { value: "motion", label: t("Motion preset") },
        ]}
      />
      <SavedDesignLibrary
        filter={filter}
        disabled={working}
        disabledReason={working ? t("Wait for the current action to finish.") : undefined}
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
      {filter === "theme" || filter === "all" ? (
        <SavedThemes appearance={appearance} themeOnly />
      ) : null}
    </div>
  );
}
