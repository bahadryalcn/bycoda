import { useRef, useState } from "react";
import { t } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { DropdownMenu } from "../../../../../shared/ui/DropdownMenu";
import { MoreHorizontal, Trash2 } from "../../../../../shared/ui/icons";
import { Text } from "../../../../../shared/ui/Text";
import { Heading } from "../../../../../shared/ui/Heading";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { useSavedThemes, loadSavedThemes, type SavedTheme } from "../../../model/savedThemes";
import type { DesignDraft, DesignKind } from "../../../model/designs";
import { exportDesign, importDesign } from "../../../runtime/savedDesigns";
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
  onPick: (action: "rename" | "export" | "delete") => void;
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
            { kind: "item", id: "rename", label: t("Rename") },
            { kind: "item", id: "export", label: t("Export") },
            { kind: "item", id: "delete", label: t("Delete"), icon: <Trash2 />, danger: true },
          ]}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            if (id === "rename" || id === "export" || id === "delete") onPick(id);
          }}
        />
      ) : null}
    </>
  );
}

/** Every saved design of every kind, with its actions. */
export function SavedDesignLibrary({
  filter,
  disabled,
  disabledReason,
  onOpen,
  onApply,
  appliedTheme,
  onRemove,
  onError,
}: {
  filter: "all" | "theme" | DesignKind;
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
  const themes = useSavedThemes().filter(
    (theme) => theme.creation && (filter === "all" || theme.creation.kind === filter),
  );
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
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Heading size="section">{t("Saved designs")}</Heading>
        <Button
          disabled={disabled || pending}
          disabledReason={blockedReason}
          onClick={() =>
            void run(async () => {
              const theme = await importDesign();
              if (theme?.creation) await onOpen(theme);
            })
          }
        >
          {t("Import design")}
        </Button>
      </div>
      {filter === "theme" ? null : themes.length === 0 ? (
        <EmptyState size="inline" context="list" title={t("No saved designs")} />
      ) : (
        <ul className="grid min-w-0 gap-2">
          {themes.map((theme) => (
            <li key={theme.id} className="flex min-w-0 flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <Text as="div" weight="medium" truncate>
                  {theme.name}
                </Text>
                <Text as="div" size="caption" tone="muted">
                  {theme.creation?.kind === "motion"
                    ? t("Motion preset")
                    : theme.creation?.kind === "scene"
                      ? t("Live scene")
                      : t("Background")}
                </Text>
              </div>
              <Button
                size="sm"
                disabled={disabled || pending}
                disabledReason={blockedReason}
                onClick={() => void run(() => onOpen(theme))}
              >
                {t("Open")}
              </Button>
              <Button
                size="sm"
                disabled={disabled || pending}
                disabledReason={blockedReason}
                onClick={() => void run(() => onApply(theme))}
              >
                {t("Apply")}
              </Button>
              <DesignMenu
                name={theme.name}
                disabled={disabled || pending}
                disabledReason={blockedReason}
                onPick={(action) => {
                  if (action === "rename") setRenaming(theme);
                  else if (action === "export") void run(() => exportDesign(theme));
                  else void remove(theme).catch(onError);
                }}
              />
            </li>
          ))}
        </ul>
      )}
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
    </div>
  );
}
