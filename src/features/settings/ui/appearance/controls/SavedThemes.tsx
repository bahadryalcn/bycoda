import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { useRef, useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { DropdownMenu } from "../../../../../shared/ui/DropdownMenu";
import { EmptyState } from "../../../../../shared/ui/EmptyState";
import { MoreHorizontal, Pencil, RefreshCw, Share, Trash2 } from "../../../../../shared/ui/icons";
import { ACCENT_COLOR_DEFAULT, THEME_DARK_LIGHTNESS_DEFAULT } from "../../../model/appearance";
import { libraryImageSrc, useBackgroundLibrary } from "../../../model/backgroundLibrary";
import { useSavedThemes, type SavedTheme } from "../../../model/savedThemes";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { openShareAppearance } from "../community/shareBridge";
import { AppearanceCard } from "./AppearanceCard";
import { SaveLookButton } from "./SaveLookButton";
import { paletteSwatches } from "./PaletteCards";
import {
  applySavedTheme,
  deleteTheme,
  overwriteWithCurrentLook,
  renameTheme,
} from "./savedThemeActions";
import { ThemeNameDialog } from "./ThemeNameDialog";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { errorText } from "../../../../../shared/lib/errors";
import "./ThemeControls.css";
import { writeGeneratorValue } from "./themeGeneratorSession";

type SavedThemeAction = "share" | "rename" | "overwrite" | "delete";

/** One "more" button per card in its reserved slot; touch has no hover, so it is always visible. */
function SavedThemeMenu({ onPick }: { onPick: (action: SavedThemeAction) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <span className="theme-saved-actions">
      <Button
        ref={trigger}
        iconOnly
        size="sm"
        variant="ghost"
        label={t("More actions")}
        title=""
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
            { kind: "item", id: "share", label: t("Share…"), icon: <Share /> },
            { kind: "item", id: "rename", label: t("Rename"), icon: <Pencil /> },
            {
              kind: "item",
              id: "overwrite",
              label: t("Update with current look"),
              icon: <RefreshCw />,
            },
            { kind: "item", id: "delete", label: t("Delete"), icon: <Trash2 />, danger: true },
          ]}
          onClose={() => setOpen(false)}
          onPick={(id) => onPick(id as SavedThemeAction)}
        />
      ) : null}
    </span>
  );
}

/** The card art: the saved background (or the canvas colour) above the look's four swatches. */
function SavedThemeArt({ swatches, image }: { swatches: string[]; image: string | null }) {
  return (
    <span className="theme-saved-art">
      {image ? (
        <img src={image} alt="" loading="lazy" decoding="async" draggable={false} />
      ) : (
        <span
          {...surfaceAttributes({ variant: "user-color" }, "theme-saved-canvas")}
          style={{ "--surface-user-color": swatches[0] } as React.CSSProperties}
        />
      )}
      <span className="theme-saved-swatches">
        {swatches.map((color, index) => (
          <span
            key={index}
            {...surfaceAttributes({ variant: "user-color" })}
            style={{ "--surface-user-color": color } as React.CSSProperties}
          />
        ))}
      </span>
    </span>
  );
}

/**
 * Every saved look as a wrapping grid of cards, so none hides behind a scroll: a click applies the
 * whole look including its background image. Each card's menu shares, renames, updates it with
 * the current look or deletes it (the last two after a confirmation). `showSave` adds the save
 * button above the grid for callers without a header slot for it.
 */
export function SavedThemes({
  appearance,
  themeOnly = false,
  showSave = true,
}: {
  appearance: AppearanceSettings;
  themeOnly?: boolean;
  showSave?: boolean;
}) {
  useLocale();
  const themes = useSavedThemes().filter((theme) => !theme.creation);
  const { images } = useBackgroundLibrary();
  const { confirm, dialog } = useConfirm();
  const [renaming, setRenaming] = useState<SavedTheme | null>(null);
  const [notice, setNotice] = useState<{ text: string; detail?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const blocked = busy || appearance.chatBackgroundBusy;

  const apply = async (theme: SavedTheme) => {
    if (blocked) return;
    setBusy(true);
    setNotice(null);
    try {
      const outcome = await applySavedTheme(appearance, theme);
      writeGeneratorValue("selectedLookName", theme.name, "");
      if (outcome === "image-missing")
        setNotice({ text: t("Saved media is missing. Your current design is unchanged.") });
    } catch (error) {
      setNotice({ text: t("Could not apply the theme."), detail: errorText(error) });
    } finally {
      setBusy(false);
    }
  };
  const overwrite = (theme: SavedTheme) =>
    confirm({
      title: t("Overwrite theme"),
      message: t("Replace “{p0}” with the current look?", { p0: theme.name }),
      confirmLabel: t("Overwrite"),
      tone: "neutral",
      onConfirm: async () => {
        if (!(await overwriteWithCurrentLook(appearance, theme.id)))
          throw new Error(t("Could not save the theme."));
      },
    }).catch((error: unknown) => console.error(error));
  const remove = (theme: SavedTheme) =>
    confirm({
      title: t("Delete theme"),
      message: t("Delete “{p0}”? Its image stays in the library.", {
        p0: theme.name,
      }),
      confirmLabel: t("Delete"),
      onConfirm: () => {
        if (!deleteTheme(theme.id)) throw new Error(t("Could not save the theme."));
      },
    }).catch((error: unknown) => console.error(error));
  const pick = (theme: SavedTheme, action: SavedThemeAction) => {
    if (action === "share") openShareAppearance(theme);
    else if (action === "rename") setRenaming(theme);
    else if (action === "overwrite") overwrite(theme);
    else remove(theme);
  };

  return (
    <div className="theme-saved-panel">
      {showSave ? (
        <div className="theme-saved-toolbar">
          <SaveLookButton appearance={appearance} themeOnly={themeOnly} />
        </div>
      ) : null}
      {themes.length === 0 ? (
        <EmptyState
          size="inline"
          context="list"
          description={t("Save your current look, or import one shared from the community.")}
        />
      ) : (
        <ul className="theme-saved" aria-label={t("Saved themes")}>
          {themes.map((theme) => {
            const look = theme.look;
            const image = images.find((entry) => entry.id === theme.imageId);
            const swatches = paletteSwatches(
              look.hue ?? appearance.themeHue,
              look.saturation ?? appearance.themeSaturation,
              look.darkLightness ?? THEME_DARK_LIGHTNESS_DEFAULT,
              look.accent ?? ACCENT_COLOR_DEFAULT,
            );
            return (
              <AppearanceCard
                key={theme.id}
                as="li"
                className="theme-saved-card"
                title={theme.name}
                disabled={blocked}
                disabledReason={t("Wait for the current operation to finish")}
                onSelect={() => {
                  apply(theme).catch((error: unknown) => console.error(error));
                }}
                preview={
                  <SavedThemeArt
                    swatches={swatches}
                    image={
                      image && chatBackgroundKind(image.path) === "image"
                        ? libraryImageSrc(image)
                        : null
                    }
                  />
                }
                menu={<SavedThemeMenu onPick={(action) => pick(theme, action)} />}
              />
            );
          })}
        </ul>
      )}
      {notice ? (
        <SettingsFeedback
          state="warning"
          onDismiss={() => setNotice(null)}
          extra={
            notice.detail ? <ErrorDetails title={notice.text} detail={notice.detail} /> : undefined
          }
        >
          {notice.text}
        </SettingsFeedback>
      ) : null}
      {renaming ? (
        <ThemeNameDialog
          title={t("Rename theme")}
          confirmLabel={t("Rename")}
          initialName={renaming.name}
          onClose={() => setRenaming(null)}
          onSubmit={(name) => {
            if (!renameTheme(renaming.id, name)) throw new Error(t("Could not save the theme."));
            writeGeneratorValue<string>(
              "selectedLookName",
              (current) => (current === renaming.name ? name : current),
              "",
            );
          }}
        />
      ) : null}
      {dialog}
    </div>
  );
}
