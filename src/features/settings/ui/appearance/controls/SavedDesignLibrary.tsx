import { useRef, useState } from "react";
import { t } from "../../../../../shared/i18n";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { Badge } from "../../../../../shared/ui/Badge";
import { Button } from "../../../../../shared/ui/Button";
import { DropdownMenu } from "../../../../../shared/ui/DropdownMenu";
import {
  ImagePlus,
  MoreHorizontal,
  Play,
  Trash2,
  WandSparkles,
} from "../../../../../shared/ui/icons";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { libraryImageSrc, useBackgroundLibrary } from "../../../model/backgroundLibrary";
import { loadSavedThemes, type SavedTheme } from "../../../model/savedThemes";
import type { DesignDraft, DesignKind } from "../../../model/designs";
import { exportDesign } from "../../../runtime/savedDesigns";
import { AppearanceCard } from "./AppearanceCard";
import { LookArt } from "./LookArt";
import { renameTheme, deleteTheme } from "./savedThemeActions";
import { ThemeNameDialog } from "./ThemeNameDialog";

function DesignMenu({
  name,
  disabled,
  disabledReason,
  onPick,
}: {
  name: string;
  disabled: boolean;
  disabledReason?: string;
  onPick: (action: "open" | "rename" | "export" | "delete") => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={trigger}
        iconOnly
        size="sm"
        variant="ghost"
        label={`${t("More actions")} ${name}`}
        disabled={disabled}
        disabledReason={disabledReason}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <MoreHorizontal />
      </Button>
      {open ? (
        <DropdownMenu
          anchor={trigger}
          returnFocusRef={trigger}
          label={t("More actions")}
          items={[
            { kind: "item", id: "open", label: t("Open") },
            { kind: "item", id: "rename", label: t("Rename") },
            { kind: "item", id: "export", label: t("Export") },
            { kind: "item", id: "delete", label: t("Delete"), icon: <Trash2 />, danger: true },
          ]}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            if (id === "open" || id === "rename" || id === "export" || id === "delete") onPick(id);
          }}
        />
      ) : null}
    </>
  );
}

function kindLabel(kind: DesignKind) {
  switch (kind) {
    case "image":
      return t("Image");
    case "scene":
      return t("Live scene");
    case "motion":
      return t("Motion preset");
  }
}

function kindIcon(kind: DesignKind) {
  switch (kind) {
    case "image":
      return <ImagePlus className="icon-lg" />;
    case "scene":
      return <Play className="icon-lg" />;
    case "motion":
      return <WandSparkles className="icon-lg" />;
  }
}

/**
 * Saved images, live scenes and motion presets as one wrapping card grid: a click applies the
 * design, and its menu opens, renames, exports or deletes it.
 */
export function SavedDesignLibrary({
  designs,
  disabled,
  disabledReason,
  onOpen,
  onApply,
  appliedTheme,
  onRemove,
  onError,
}: {
  /** Saved entries that carry a `creation`. */
  designs: readonly SavedTheme[];
  disabled: boolean;
  /** Why the parent disabled the library; shown on each disabled action. */
  disabledReason?: string;
  onOpen: (theme: SavedTheme) => Promise<void>;
  onApply: (theme: SavedTheme) => Promise<void>;
  /** The design behind this entry when the app shows it now, else `null`. */
  appliedTheme: (theme: SavedTheme) => Promise<DesignDraft | null>;
  /** Takes an applied design off the app. */
  onRemove: (applied: DesignDraft) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const { images } = useBackgroundLibrary();
  const [renaming, setRenaming] = useState<SavedTheme | null>(null);
  const [pending, setPending] = useState(false);
  const { confirm, dialog } = useConfirm();
  const blockedReason = pending ? t("Wait for the current action to finish.") : disabledReason;
  const guard = (theme: SavedTheme) => {
    if (
      JSON.stringify(loadSavedThemes().find((item) => item.id === theme.id)) !==
      JSON.stringify(theme)
    )
      throw new Error(t("The saved design changed. Reopen it before saving again."));
  };
  const run = async (action: () => Promise<unknown>) => {
    if (disabled || pending) return;
    setPending(true);
    try {
      await action();
    } catch (error) {
      onError(error);
    } finally {
      setPending(false);
    }
  };
  const remove = async (theme: SavedTheme) => {
    const applied = await appliedTheme(theme);
    await confirm({
      title: t("Delete design"),
      message: applied
        ? t(
            "{p0} is in use. Deleting it also removes it from the app. Imported media stays on this device.",
            {
              p0: theme.name,
            },
          )
        : t("Delete {p0}? Imported media stays on this device.", { p0: theme.name }),
      confirmLabel: t("Delete"),
      onConfirm: async () => {
        guard(theme);
        // Take it off first: when that fails, the design is still saved and still in use.
        if (applied && (await appliedTheme(theme))) await onRemove(applied);
        if (!deleteTheme(theme.id)) throw new Error(t("Could not save the theme."));
      },
    });
  };
  return (
    <>
      <ul className="theme-saved" aria-label={t("Saved designs")}>
        {designs.map((theme) => {
          const kind = theme.creation?.kind ?? "image";
          const image = images.find((entry) => entry.id === theme.imageId);
          return (
            <AppearanceCard
              key={theme.id}
              as="li"
              className="theme-saved-card"
              title={theme.name}
              label={t("Apply {p1}", { p1: theme.name })}
              disabled={disabled || pending}
              disabledReason={blockedReason}
              onSelect={() => void run(() => onApply(theme))}
              badge={<Badge size="sm">{kindLabel(kind)}</Badge>}
              badgePlacement="start"
              preview={
                <LookArt
                  swatches={[]}
                  image={
                    image && chatBackgroundKind(image.path) === "image"
                      ? libraryImageSrc(image)
                      : null
                  }
                  icon={kindIcon(kind)}
                />
              }
              menu={
                <DesignMenu
                  name={theme.name}
                  disabled={disabled || pending}
                  disabledReason={blockedReason}
                  onPick={(action) => {
                    if (action === "open") void run(() => onOpen(theme));
                    else if (action === "rename") setRenaming(theme);
                    else if (action === "export") void run(() => exportDesign(theme));
                    else void remove(theme).catch(onError);
                  }}
                />
              }
            />
          );
        })}
      </ul>
      {renaming ? (
        <ThemeNameDialog
          title={t("Rename")}
          confirmLabel={t("Save")}
          initialName={renaming.name}
          onClose={() => setRenaming(null)}
          onSubmit={(name) => {
            guard(renaming);
            if (!renameTheme(renaming.id, name)) throw new Error(t("Could not save the theme."));
          }}
        />
      ) : null}
      {dialog}
    </>
  );
}
