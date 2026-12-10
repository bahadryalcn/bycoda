import { useEffect, useState, type CSSProperties } from "react";
import {
  AccountApiError,
  appearanceMiniature,
  type SharedAppearanceSummary,
} from "@bycoda/account-contracts";
import { t, useLocale } from "../../../../../shared/i18n";
import { errorText } from "../../../../../shared/lib/errors";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import { Badge } from "../../../../../shared/ui/Badge";
import { Button } from "../../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../../shared/ui/Modal";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import { useAccount } from "../../../../account/hooks/useAccount";
import { accountApi, reportAccountFailure } from "../../../../account/model/accountApi";
import { AccountNativeError } from "../../../../account/model/accountNative";
import { startAccount } from "../../../../account/model/accountService";
import { isSignedIn } from "../../../../account/model/accountState";
import { isLightScheme } from "../../../model/appearance";
import { addSavedTheme, loadSavedThemes, saveSavedThemes } from "../../../model/savedThemes";
import {
  notifyCommunityAppearancesChanged,
  parseShareCodeInput,
  sharedPayloadToSnapshot,
} from "../../../model/sharedAppearance";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { applyAppearanceSnapshot } from "../controls/savedThemeActions";
import { AppearanceMiniature } from "./AppearanceMiniature";
import styles from "./CommunitySection.module.css";

export type ImportAppearanceDialogProps = {
  appearance: AppearanceSettings;
  initialInput?: string;
  onClose: () => void;
};

function swatchVar(color: string): CSSProperties {
  return { "--surface-user-color": color } as CSSProperties;
}

function saveImportedThemeLocally(
  loaded: SharedAppearanceSummary,
  preferences: AppearanceSettings["preferences"],
): "saved" | "full" | "failed" {
  const snapshot = sharedPayloadToSnapshot(loaded.payload, preferences);
  const before = loadSavedThemes();
  const after = addSavedTheme(
    before,
    { name: loaded.name, look: snapshot },
    Date.now(),
    crypto.randomUUID(),
  );
  if (after.length === before.length) return "full";
  return saveSavedThemes(after) ? "saved" : "failed";
}

/**
 * Loads a shared appearance by portal link or share code (works both signed out and signed in),
 * renders a live miniature preview, and lets the user apply it, save it locally, or save it to
 * their Bycoda account.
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
  const [loadFailure, setLoadFailure] = useState<{ headline: string; detail?: string } | null>(
    null,
  );
  const [applied, setApplied] = useState(false);
  const [savedLocally, setSavedLocally] = useState(false);
  const [savingAccount, setSavingAccount] = useState(false);
  const [savedAccount, setSavedAccount] = useState(false);
  const [actionFailure, setActionFailure] = useState<{ headline: string; detail?: string } | null>(
    null,
  );

  const parsedCode = parseShareCodeInput(input);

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
    setActionFailure(null);
    setApplied(false);
    setSavedLocally(false);
    setSavedAccount(false);
    try {
      await startAccount();
      const response = await accountApi().getSharedAppearance({ params: { code } });
      setLoaded(response.appearance);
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

  const handleApply = () => {
    if (!loaded) return;
    setActionFailure(null);
    try {
      const snapshot = sharedPayloadToSnapshot(loaded.payload, appearance.preferences);
      applyAppearanceSnapshot(appearance, snapshot);
      setApplied(true);
    } catch (cause) {
      setActionFailure({
        headline: t("Could not apply this appearance."),
        detail: errorText(cause),
      });
    }
  };

  const handleSaveLocally = () => {
    if (!loaded) return;
    setActionFailure(null);
    const outcome = saveImportedThemeLocally(loaded, appearance.preferences);
    if (outcome === "full") {
      setActionFailure({ headline: t("Your saved themes list is full.") });
      return;
    }
    if (outcome === "failed") {
      setActionFailure({ headline: t("Could not save to your local themes.") });
      return;
    }
    setSavedLocally(true);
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

  const resolvedScheme: "light" | "dark" = loaded
    ? loaded.payload.scheme === "system"
      ? isLightScheme()
        ? "light"
        : "dark"
      : loaded.payload.scheme
    : "dark";
  const palette = loaded ? appearanceMiniature(loaded.payload, resolvedScheme) : null;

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
                onClick={() => {
                  handleSaveToAccount().catch((cause: unknown) => console.error(cause));
                }}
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
                success={savedLocally}
                successLabel={t("Saved")}
                onClick={handleSaveLocally}
              >
                {t("Save to my themes")}
              </Button>
              <Button
                variant="primary"
                success={applied}
                successLabel={t("Applied")}
                onClick={handleApply}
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

        {loadFailure ? (
          <InlineError
            details={loadFailure.detail}
            retry={parsedCode ? { onRetry: handleLoad } : undefined}
          >
            {loadFailure.headline}
          </InlineError>
        ) : null}

        {loaded && palette ? (
          <>
            <div {...surfaceAttributes({ frame: "pane", radius: "preview" }, styles.dialogPreview)}>
              <AppearanceMiniature payload={loaded.payload} scheme={resolvedScheme} />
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
              <div className={styles.swatchRow} aria-hidden="true">
                {palette.swatches.map((color) => (
                  <span
                    key={color}
                    {...surfaceAttributes(
                      { variant: "user-color", frame: "pane", radius: "circle" },
                      styles.swatchChip,
                    )}
                    style={swatchVar(color)}
                  />
                ))}
              </div>
            </div>
            <InlineMessage tone="info" live="off">
              {t(
                "Applying keeps your local background image, scale, density, motion and window glass unchanged.",
              )}
            </InlineMessage>
          </>
        ) : null}

        {actionFailure ? (
          <InlineError details={actionFailure.detail}>{actionFailure.headline}</InlineError>
        ) : null}
      </div>
    </Modal>
  );
}
