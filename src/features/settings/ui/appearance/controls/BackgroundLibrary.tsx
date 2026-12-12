import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { useEffect, useRef, useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { Button } from "../../../../../shared/ui/Button";
import { DropdownMenu } from "../../../../../shared/ui/DropdownMenu";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { AppWindow, MoreHorizontal, Pencil, Play, Trash2 } from "../../../../../shared/ui/icons";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { SkeletonList } from "../../../../../shared/ui/SkeletonList";
import { ChatBackgroundMedia } from "../../ChatBackgroundMedia";
import {
  deleteBackgroundLibraryImage,
  ensureCurrentLibraryImage,
  libraryImageSrc,
  useBackgroundLibrary,
  type BackgroundLibraryImage,
} from "../../../model/backgroundLibrary";
import {
  dropImageReference,
  loadSavedThemes,
  saveSavedThemes,
  themesUsingImage,
  useSavedThemes,
} from "../../../model/savedThemes";
import { Row, SettingsFeedback } from "../../../../../shared/ui/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import styles from "./BackgroundLibrary.module.css";
import { generatorSession } from "./themeGeneratorSession";
import { reclaimUnreferencedBackgrounds } from "../../../runtime/reclaimBackgrounds";
import { backgroundKindLabel } from "../../../model/backgroundNames";
import { AppearanceCard } from "./AppearanceCard";
import { useBackgroundNaming } from "./SaveBackgroundButton";

function LibraryCard({
  image,
  selected,
  applying,
  disabled,
  referenced,
  onApply,
  onDelete,
}: {
  image: BackgroundLibraryImage;
  selected: boolean;
  applying: boolean;
  disabled: boolean;
  referenced: boolean;
  onApply: () => void;
  onDelete: () => void;
}) {
  const naming = useBackgroundNaming({ path: image.path, image, disabled });
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const kind = chatBackgroundKind(image.path);
  const kindLabel = backgroundKindLabel(image.path);
  const name = naming.design?.name;
  const label = name ? `${name} · ${kindLabel}` : kindLabel;
  const KindIcon = kind === "html" ? AppWindow : Play;
  const blocked = t("Wait for the current operation to finish");
  return (
    <>
      <AppearanceCard
        as="li"
        title={name ?? ""}
        label={label}
        selected={selected}
        disabled={disabled}
        disabledReason={blocked}
        loading={applying}
        loadingLabel={t("Applying…")}
        onSelect={onApply}
        preview={
          kind === "image" ? (
            <img
              src={libraryImageSrc(image)}
              alt=""
              draggable={false}
              loading="lazy"
              decoding="async"
            />
          ) : (
            <span className={styles.media}>
              <KindIcon className="icon-md" tone="muted" aria-hidden />
              <ChatBackgroundMedia path={image.path} live={false} />
            </span>
          )
        }
        badge={
          kind === "image" ? undefined : (
            <span
              {...surfaceAttributes({ variant: "floating", radius: "pill" }, styles.kindBadge)}
              aria-hidden
            >
              <KindIcon className="icon-xs" />
            </span>
          )
        }
        menu={
          <>
            <Button
              ref={trigger}
              iconOnly
              size="sm"
              variant="ghost"
              label={`${t("More actions")} · ${label}`}
              disabled={disabled || naming.preparing}
              disabledReason={blocked}
              loading={naming.preparing}
              loadingLabel={t("Preparing…")}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((current) => !current)}
            >
              <MoreHorizontal />
            </Button>
            {menuOpen ? (
              <DropdownMenu
                anchor={trigger}
                returnFocusRef={trigger}
                label={t("More actions")}
                items={[
                  {
                    kind: "item",
                    id: "name",
                    label: naming.design ? t("Rename") : t("Name"),
                    icon: <Pencil />,
                    disabled: disabled || naming.preparing,
                    disabledReason: blocked,
                  },
                  {
                    kind: "item",
                    id: "delete",
                    label: t("Delete"),
                    icon: <Trash2 />,
                    danger: true,
                    disabled: disabled || referenced,
                    disabledReason: referenced
                      ? t("This media is used by a saved design. Delete the design first.")
                      : blocked,
                  },
                ]}
                onClose={() => setMenuOpen(false)}
                onPick={(id) => {
                  if (id === "name") void naming.open();
                  if (id === "delete") onDelete();
                }}
              />
            ) : null}
          </>
        }
        footer={naming.feedback}
      />
      {naming.dialog}
    </>
  );
}

/**
 * Every image applied before, generated or added, as thumbnails: click to apply it again, delete
 * with a confirmation. A saved theme that uses an image is named in the confirmation and keeps its
 * look without the picture once the image is deleted.
 */
export function BackgroundLibrary({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  const { images, currentId, loaded, loading, error, retry } = useBackgroundLibrary();
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const themes = useSavedThemes();
  const { confirm, dialog } = useConfirm();
  const backfilled = useRef<string | null>(null);
  const path = appearance.chatBackgroundPath;
  const disabled = appearance.chatBackgroundBusy || applyingId !== null || loading;

  // An image applied before the library existed joins it, so it can be picked and saved again.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs pre-library background image into the native background library once per path.
  useEffect(() => {
    if (!loaded || error || !path || currentId || backfilled.current === path) return;
    backfilled.current = path;
    ensureCurrentLibraryImage(path).catch(() => undefined);
  }, [loaded, error, path, currentId]);

  const apply = (image: BackgroundLibraryImage) => {
    if (image.id === currentId || appearance.chatBackgroundBusy || applyingId) return;
    generatorSession.invalidateImageIntent();
    setApplyingId(image.id);
    appearance
      .onChooseChatBackground(image.path, { libraryId: image.id })
      .catch((error: unknown) => console.error(error))
      .finally(() => setApplyingId(null));
  };

  const remove = (image: BackgroundLibraryImage) => {
    const using = themesUsingImage(themes, image.id);
    confirm({
      title: t("Delete image"),
      message:
        using.length > 0
          ? t("Saved themes using this image: {p0}. They keep their look but lose the picture.", {
              p0: using.map((theme) => theme.name).join(", "),
            })
          : t("Delete this image from the library?"),
      confirmLabel: t("Delete"),
      onConfirm: async () => {
        await deleteBackgroundLibraryImage(image.id);
        const currentThemes = loadSavedThemes();
        if (
          themesUsingImage(currentThemes, image.id).length > 0 &&
          !saveSavedThemes(dropImageReference(currentThemes, image.id))
        )
          throw new Error(t("Could not save the theme."));
        // Reclaim files the deleted design left behind; failures are logged inside.
        void reclaimUnreferencedBackgrounds();
      },
    }).catch((error: unknown) => console.error(error));
  };

  return (
    <Row id="background-library" stacked label={t("Library")}>
      {error ? (
        <SettingsFeedback
          state="error"
          action={{ label: t("Retry"), pending: loading, onClick: retry }}
        >
          {t("Could not load the image library. Retry to see your saved images.")}
        </SettingsFeedback>
      ) : !loaded ? (
        <SkeletonList rows={2} lines={2} density="comfortable" label={t("Loading…")} />
      ) : null}
      {loaded && !error && images.length === 0 ? (
        <SettingsFeedback state="empty">{t("Images you use appear here.")}</SettingsFeedback>
      ) : images.length > 0 ? (
        <ul className={styles.grid} aria-label={t("Library")}>
          {images.map((image) => (
            <LibraryCard
              key={image.id}
              image={image}
              selected={image.id === currentId}
              applying={applyingId === image.id}
              disabled={disabled}
              referenced={themes.some((theme) => theme.imageId === image.id)}
              onApply={() => apply(image)}
              onDelete={() => remove(image)}
            />
          ))}
        </ul>
      ) : null}
      {dialog}
    </Row>
  );
}
