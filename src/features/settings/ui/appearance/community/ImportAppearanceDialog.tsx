import { useEffect, useState } from "react";
import {
  AccountApiError,
  appearanceCategoriesOf,
  type AppearanceCategory,
  type SharedAppearanceSummary,
} from "@bycoda/account-contracts";
import { formatNumber, t, useLocale } from "../../../../../shared/i18n";
import { errorText } from "../../../../../shared/lib/errors";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import { Badge } from "../../../../../shared/ui/Badge";
import { Button } from "../../../../../shared/ui/Button";
import { InlineError } from "../../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../../shared/ui/Modal";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import {
  accountApi,
  AccountNativeError,
  isSignedIn,
  reportAccountFailure,
  startAccount,
  useAccount,
} from "../../../../account";
import { isLightScheme } from "../../../model/appearance";
import type { AppearancePreferences } from "../../../model/appearancePreferences";
import {
  downloadAndImportAppearanceImage,
  useSharedAppearanceImageUrl,
} from "../../../model/appearanceImageTransfer";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import { addSavedTheme, loadSavedThemes, saveSavedThemes } from "../../../model/savedThemes";
import {
  defaultImportCategories,
  notifyCommunityAppearancesChanged,
  parseShareCodeInput,
  sharedBackgroundAction,
  sharedLayoutChanges,
  sharedPayloadToSnapshot,
  toSharedAppearancePayload,
} from "../../../model/sharedAppearance";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { applyAppearanceSnapshot } from "../controls/savedThemeActions";
import { AppearanceMiniature } from "./AppearanceMiniature";
import { AppearanceCategoryChecklist } from "./ShareAppearanceDialog";
import styles from "./CommunitySection.module.css";

export type ImportAppearanceDialogProps = {
  appearance: AppearanceSettings;
  initialInput?: string;
  onClose: () => void;
};

type SharedItem = Pick<SharedAppearanceSummary, "code" | "name" | "payload" | "backgroundImage">;

/** Categories an import ticks by default for this computer's scale and density. */
export function importCategoriesFor(
  item: SharedItem,
  appearance: AppearanceSettings,
): AppearanceCategory[] {
  return defaultImportCategories(item.payload, Boolean(item.backgroundImage), {
    uiScale: appearance.uiScale,
    controlDensity: appearance.preferences.controlDensity,
  });
}

/** The shared background image could not be downloaded, verified or applied; nothing changed. */
export class SharedImageError extends Error {}

async function importSharedImage(item: SharedItem) {
  try {
    return await downloadAndImportAppearanceImage(item);
  } catch (cause) {
    throw new SharedImageError(errorText(cause), { cause });
  }
}

function percentText(fraction: number): string {
  return formatNumber(fraction, { style: "percent", maximumFractionDigits: 0 });
}

/**
 * Applies the selected categories of a shared look. With `withImage`, its background image is
 * downloaded, verified and applied first; a failed image throws `SharedImageError` before
 * anything changes.
 */
export async function applySharedAppearance(
  appearance: AppearanceSettings,
  item: SharedItem,
  categories: readonly AppearanceCategory[],
  withImage = true,
): Promise<void> {
  const action = sharedBackgroundAction(item.payload, categories, Boolean(item.backgroundImage));
  const snapshot = sharedPayloadToSnapshot(item.payload, appearance.preferences, categories);
  if (action === "import" && withImage) {
    const imported = await importSharedImage(item);
    const path = await appearance.onChooseChatBackground(imported.path, {
      libraryId: imported.id,
    });
    if (!path) throw new SharedImageError(t("Could not apply the background image."));
  } else if (action === "clear" && appearance.chatBackgroundPath) {
    await appearance.onClearChatBackground();
  }
  applyAppearanceSnapshot(appearance, snapshot);
  // Saved themes never move chat width or word wrap; a shared look's ticked Chat category does.
  const transcript = categories.includes("chat") ? item.payload.transcript : undefined;
  if (
    snapshot.preferences &&
    (transcript?.chatWidth !== undefined || transcript?.wordWrap !== undefined)
  )
    appearance.onPreferences(snapshot.preferences);
}

/**
 * Saves the selected categories as a local theme. With `withImage`, the background image is
 * imported into the library first and the theme refers to it.
 */
export async function saveSharedAppearanceLocally(
  item: SharedItem,
  preferences: AppearancePreferences,
  categories: readonly AppearanceCategory[],
  withImage = true,
): Promise<"saved" | "full" | "failed"> {
  const action = sharedBackgroundAction(item.payload, categories, Boolean(item.backgroundImage));
  const imageId = action === "import" && withImage ? (await importSharedImage(item)).id : undefined;
  const baseLook = sharedPayloadToSnapshot(item.payload, preferences, categories);
  // Keep the recipient's existing background image unless the shared look explicitly clears or imports one.
  const look =
    !imageId && action !== "clear" ? { ...baseLook, themeOnly: true as const } : baseLook;
  const before = loadSavedThemes();
  const after = addSavedTheme(
    before,
    { name: item.name, look, ...(imageId ? { imageId } : {}) },
    Date.now(),
    crypto.randomUUID(),
  );
  if (after.length === before.length) return "full";
  return saveSavedThemes(after) ? "saved" : "failed";
}

function densityLabel(density: AppearancePreferences["controlDensity"]): string {
  if (density === "comfortable") return t("Comfortable");
  if (density === "touch") return t("Touch");
  return t("Compact");
}

type Failure = { headline: string; detail?: string };
/** A background image download that failed; nothing was applied or saved. */
type ImageFailure = { mode: "apply" | "save"; detail: string };

/**
 * Loads a shared appearance by portal link or share code (works both signed out and signed in),
 * previews the recipient's look with the ticked categories applied, and lets the user apply them,
 * save them as a local theme, or save the look to their Bycoda account.
 */
export function ImportAppearanceDialog({
  appearance,
  initialInput = "",
  onClose,
}: ImportAppearanceDialogProps) {
  useLocale();
  const account = useAccount();
  const signedIn = isSignedIn(account.state);

  const [input, setInput] = useState(initialInput);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState<SharedAppearanceSummary | null>(null);
  // `null` until the user changes a box: the defaults follow the loaded look and local layout.
  const [chosenCategories, setCategories] = useState<AppearanceCategory[] | null>(null);
  const [current] = useState(captureAppearanceSnapshot);
  const [loadFailure, setLoadFailure] = useState<Failure | null>(null);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState(false);
  const [savingLocally, setSavingLocally] = useState(false);
  const [savedLocally, setSavedLocally] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [savedAccount, setSavedAccount] = useState(false);
  const [actionFailure, setActionFailure] = useState<Failure | null>(null);
  const [imageFailure, setImageFailure] = useState<ImageFailure | null>(null);
  const imageUrl = useSharedAppearanceImageUrl(
    loaded ?? { code: "", backgroundImage: null },
    "full",
  );

  const parsedCode = parseShareCodeInput(input);
  const categories = chosenCategories ?? (loaded ? importCategoriesFor(loaded, appearance) : []);

  const resetOutcome = () => {
    setActionFailure(null);
    setImageFailure(null);
    setApplied(false);
    setSavedLocally(false);
  };

  const loadCode = async (rawValue: string) => {
    const code = parseShareCodeInput(rawValue);
    if (!code) {
      setLoadFailure({
        headline: t("Enter a valid appearance link or share code."),
      });
      return;
    }
    setLoading(true);
    setLoadFailure(null);
    resetOutcome();
    setSavedAccount(false);
    try {
      await startAccount();
      const response = await accountApi().getSharedAppearance({ params: { code } });
      setLoaded(response.appearance);
      setCategories(null);
    } catch (cause) {
      if (cause instanceof AccountNativeError && cause.kind === "notConfigured") {
        setLoadFailure({
          headline: t("Community appearances are not configured in this build."),
        });
      } else if (cause instanceof AccountApiError && cause.code === "not_found") {
        setLoadFailure({
          headline: t("No appearance was found for that link or code."),
        });
      } else {
        setLoadFailure({
          headline: t("Could not load that appearance."),
          detail: errorText(cause),
        });
      }
      setLoaded(null);
    } finally {
      setLoading(false);
    }
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- fetches the pre-filled share code once when opened from a gallery card or inline link field.
  useEffect(() => {
    if (!initialInput.trim()) return;
    if (!parseShareCodeInput(initialInput)) return;
    loadCode(initialInput).catch((cause: unknown) => console.error(cause));
  }, [initialInput]);

  const handleLoad = () => {
    loadCode(input).catch((cause: unknown) => console.error(cause));
  };

  const handleApply = async (withImage = true) => {
    if (!loaded || applying || !categories.length) return;
    resetOutcome();
    setApplying(true);
    try {
      await applySharedAppearance(appearance, loaded, categories, withImage);
      setApplied(true);
    } catch (cause) {
      const detail = errorText(cause);
      if (cause instanceof SharedImageError) setImageFailure({ mode: "apply", detail });
      else setActionFailure({ headline: t("Could not apply this appearance."), detail });
    } finally {
      setApplying(false);
    }
  };

  const handleSaveLocally = async (withImage = true) => {
    if (!loaded || savingLocally || !categories.length) return;
    resetOutcome();
    setSavingLocally(true);
    try {
      const outcome = await saveSharedAppearanceLocally(
        loaded,
        appearance.preferences,
        categories,
        withImage,
      );
      if (outcome === "full") setActionFailure({ headline: t("Your saved themes list is full.") });
      else if (outcome === "failed")
        setActionFailure({ headline: t("Could not save to your local themes.") });
      else setSavedLocally(true);
    } catch (cause) {
      const detail = errorText(cause);
      if (cause instanceof SharedImageError) setImageFailure({ mode: "save", detail });
      else setActionFailure({ headline: t("Could not save to your local themes."), detail });
    } finally {
      setSavingLocally(false);
    }
  };

  const handleSaveToAccount = async () => {
    if (!loaded || !signedIn || savingAccount) return;
    setSavingAccount(true);
    setActionFailure(null);
    try {
      await startAccount();
      const response = await accountApi().saveAppearance({ params: { code: loaded.code } });
      setLoaded(response.appearance);
      setSavedAccount(true);
      notifyCommunityAppearancesChanged();
    } catch (cause) {
      await reportAccountFailure(cause).catch(() => undefined);
      setActionFailure({
        headline: t("Could not save to your account."),
        detail: errorText(cause),
      });
    } finally {
      setSavingAccount(false);
    }
  };

  const run = (action: () => Promise<void>) => () => {
    action().catch((cause: unknown) => console.error(cause));
  };

  const busy = applying || savingLocally;
  const noneSelected = categories.length === 0;
  const resolvedScheme = (scheme: "system" | "light" | "dark"): "light" | "dark" =>
    scheme === "system" ? (isLightScheme() ? "light" : "dark") : scheme;
  const preview = loaded
    ? toSharedAppearancePayload({
        ...current,
        ...sharedPayloadToSnapshot(
          loaded.payload,
          current.preferences ?? appearance.preferences,
          categories,
        ),
      })
    : null;
  const layoutChanges = loaded
    ? sharedLayoutChanges(loaded.payload, {
        uiScale: appearance.uiScale,
        controlDensity: appearance.preferences.controlDensity,
      })
    : {};
  const interfaceCaption = [
    layoutChanges.uiScale
      ? t("Scale {p0} → {p1}", {
          p0: percentText(layoutChanges.uiScale.from),
          p1: percentText(layoutChanges.uiScale.to),
        })
      : null,
    layoutChanges.controlDensity
      ? t("Density {p0} → {p1}", {
          p0: densityLabel(layoutChanges.controlDensity.from),
          p1: densityLabel(layoutChanges.controlDensity.to),
        })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Modal
      size="md"
      title={t("Import appearance")}
      onClose={onClose}
      footer={
        <ModalActions
          start={
            loaded && signedIn ? (
              <Button
                variant="ghost"
                loading={savingAccount}
                loadingLabel={t("Saving…")}
                success={savedAccount}
                successLabel={t("Saved to account")}
                onClick={run(handleSaveToAccount)}
              >
                {t("Save to my account")}
              </Button>
            ) : undefined
          }
        >
          <Button variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
          {loaded ? (
            <>
              <Button
                variant="secondary"
                loading={savingLocally}
                loadingLabel={t("Saving…")}
                success={savedLocally}
                successLabel={t("Saved")}
                disabled={noneSelected || applying}
                disabledReason={
                  noneSelected
                    ? t("Select at least one category.")
                    : t("Wait for the appearance to apply.")
                }
                onClick={run(() => handleSaveLocally())}
              >
                {t("Save to my themes")}
              </Button>
              <Button
                variant="primary"
                loading={applying}
                loadingLabel={t("Applying…")}
                success={applied}
                successLabel={t("Applied")}
                disabled={noneSelected || savingLocally}
                disabledReason={
                  noneSelected
                    ? t("Select at least one category.")
                    : t("Wait for saving to finish.")
                }
                onClick={run(() => handleApply())}
              >
                {t("Apply now")}
              </Button>
            </>
          ) : null}
        </ModalActions>
      }
    >
      <div className={styles.dialogBody}>
        <div className={styles.inlineActionRow}>
          <div className={styles.grow}>
            <TextField
              label={t("Share link or code")}
              value={input}
              autoFocus={!initialInput.trim()}
              disabled={loading}
              placeholder={t("https://account.bycoda.codes/appearances/… or share code")}
              onChange={(event) => {
                setInput(event.target.value);
                setLoadFailure(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) {
                  event.preventDefault();
                  handleLoad();
                }
              }}
            />
          </div>
          <Button
            variant={loaded ? "secondary" : "primary"}
            loading={loading}
            loadingLabel={t("Loading…")}
            disabled={!parsedCode}
            disabledReason={t("Paste a valid appearance link or code.")}
            onClick={handleLoad}
          >
            {t("Load preview")}
          </Button>
        </div>

        {/* Load preview above is the retry; a second button would repeat it. */}
        {loadFailure ? (
          <InlineError details={loadFailure.detail}>{loadFailure.headline}</InlineError>
        ) : null}

        {loaded && preview ? (
          <>
            <div {...surfaceAttributes({ frame: "pane", radius: "preview" }, styles.dialogPreview)}>
              <AppearanceMiniature
                payload={preview}
                scheme={resolvedScheme(preview.scheme)}
                variant="detail"
                imageUrl={categories.includes("background") ? imageUrl : null}
              />
            </div>
            <div className={styles.dialogMeta}>
              <div className={styles.dialogTitleRow}>
                <Text as="strong" size="body" tone="primary" weight="medium">
                  {loaded.name}
                </Text>
                <Badge size="xs" tone="neutral">
                  {loaded.payload.scheme === "dark"
                    ? t("Dark")
                    : loaded.payload.scheme === "light"
                      ? t("Light")
                      : t("System")}
                </Badge>
              </div>
              {loaded.description ? (
                <Text as="p" size="secondary" tone="secondary">
                  {loaded.description}
                </Text>
              ) : null}
              <Text as="span" size="caption" tone="muted">
                {loaded.showAuthor && loaded.author?.displayName
                  ? t("By {p0} · {p1} saves", {
                      p0: loaded.author.displayName,
                      p1: loaded.saveCount,
                    })
                  : t("{p0} saves", { p0: loaded.saveCount })}
              </Text>
            </div>
            <AppearanceCategoryChecklist
              legend={t("What to apply")}
              allLabel={t("All")}
              available={appearanceCategoriesOf(loaded.payload, Boolean(loaded.backgroundImage))}
              selected={categories}
              disabled={busy}
              disabledReason={
                savingLocally
                  ? t("Wait for saving to finish.")
                  : t("Wait for the appearance to apply.")
              }
              captions={interfaceCaption ? { interface: interfaceCaption } : {}}
              onChange={(next) => {
                setCategories(next);
                resetOutcome();
              }}
            />
          </>
        ) : null}

        {imageFailure ? (
          <InlineError
            details={imageFailure.detail}
            retry={{
              onRetry: run(() =>
                imageFailure.mode === "apply" ? handleApply() : handleSaveLocally(),
              ),
              pending: busy,
            }}
            action={{
              label:
                imageFailure.mode === "apply" ? t("Apply without image") : t("Save without image"),
              onClick: run(() =>
                imageFailure.mode === "apply" ? handleApply(false) : handleSaveLocally(false),
              ),
            }}
          >
            {t("Could not download the background image. Nothing was changed.")}
          </InlineError>
        ) : null}

        {actionFailure ? (
          <InlineError details={actionFailure.detail}>{actionFailure.headline}</InlineError>
        ) : null}
      </div>
    </Modal>
  );
}
