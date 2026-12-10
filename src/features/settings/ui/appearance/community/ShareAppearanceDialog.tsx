import { useState } from "react";
import type { SharedAppearanceSummary } from "@bycoda/account-contracts";
import { t, useLocale } from "../../../../../shared/i18n";
import { copyText } from "../../../../../platform/tauri/clipboard";
import { openExternal } from "../../../../../platform/tauri/openExternal";
import { useCopyFeedback } from "../../../../../shared/hooks/useCopyFeedback";
import { errorText } from "../../../../../shared/lib/errors";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import { Button } from "../../../../../shared/ui/Button";
import { Checkbox } from "../../../../../shared/ui/Checkbox";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../../shared/ui/Modal";
import { SegmentedControl } from "../../../../../shared/ui/SegmentedControl";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { Check, Copy, ExternalLink } from "../../../../../shared/ui/icons";
import { useAccount } from "../../../../account/hooks/useAccount";
import { accountApi, reportAccountFailure } from "../../../../account/model/accountApi";
import { accountAppearanceUrl } from "../../../../account/model/accountPortal";
import { startAccount } from "../../../../account/model/accountService";
import { isSignedIn } from "../../../../account/model/accountState";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import { normalizeThemeName, SAVED_THEME_NAME_MAX } from "../../../model/savedThemes";
import {
  notifyCommunityAppearancesChanged,
  toSharedAppearancePayload,
} from "../../../model/sharedAppearance";
import { AppearanceMiniature } from "./AppearanceMiniature";
import type { ShareTarget } from "./shareBridge";
import styles from "./CommunitySection.module.css";

const DESCRIPTION_MAX = 200;

export type ShareAppearanceDialogProps = {
  target: ShareTarget;
  onClose: () => void;
};

/**
 * Publishes the current look or a saved theme to the user's Bycoda account and returns a
 * copyable share link. Prompts signed-out users to sign in first.
 */
export function ShareAppearanceDialog({ target, onClose }: ShareAppearanceDialogProps) {
  useLocale();
  const account = useAccount();
  const [snapshot] = useState(() =>
    target.kind === "saved" ? target.theme.look : captureAppearanceSnapshot(),
  );
  const [name, setName] = useState(() => (target.kind === "saved" ? target.theme.name : ""));
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"public" | "link">("public");
  const [showAuthor, setShowAuthor] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [published, setPublished] = useState<SharedAppearanceSummary | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  const payload = toSharedAppearancePayload(snapshot);
  const shareUrl = published ? accountAppearanceUrl(published.code) : null;
  const shareText = published ? (shareUrl ?? published.code) : "";
  const copy = useCopyFeedback({ resetKeys: [shareText] });

  const cleanName = normalizeThemeName(name);
  const accountState = account.state;
  const signedIn = isSignedIn(accountState);

  const publish = async () => {
    if (!cleanName || publishing || !signedIn) return;
    setPublishing(true);
    setError(null);
    try {
      await startAccount();
      const response = await accountApi().publishAppearance({
        body: {
          name: cleanName,
          description: description.trim(),
          tags: [],
          visibility,
          showAuthor,
          payload,
        },
      });
      setPublished(response.appearance);
      notifyCommunityAppearancesChanged();
    } catch (cause) {
      await reportAccountFailure(cause).catch(() => undefined);
      setError(errorText(cause));
    } finally {
      setPublishing(false);
    }
  };

  const runPublish = () => {
    publish().catch((cause: unknown) => console.error(cause));
  };

  const openSharePage = () => {
    if (!shareUrl) return;
    setOpenError(null);
    openExternal(shareUrl).catch((cause: unknown) => setOpenError(errorText(cause)));
  };

  if (account.state.phase === "unavailable") {
    return (
      <Modal
        size="sm"
        title={t("Share appearance")}
        onClose={onClose}
        footer={
          <ModalActions>
            <Button variant="primary" onClick={onClose}>
              {t("Close")}
            </Button>
          </ModalActions>
        }
      >
        <InlineMessage tone="info" live="off">
          {t("Bycoda account sharing is not configured in this build.")}
        </InlineMessage>
      </Modal>
    );
  }

  if (!isSignedIn(accountState)) {
    const signingIn = accountState.phase === "signing-in";
    const starting = accountState.phase === "starting";
    return (
      <Modal
        size="sm"
        title={t("Share appearance")}
        onClose={onClose}
        footer={
          <ModalActions>
            <Button variant="ghost" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button
              variant="primary"
              loading={signingIn || starting}
              loadingLabel={signingIn ? t("Signing in…") : t("Checking account…")}
              onClick={() => {
                account.signIn().catch((cause: unknown) => console.error(cause));
              }}
            >
              {t("Sign in")}
            </Button>
          </ModalActions>
        }
      >
        <div className={styles.dialogBody}>
          <div {...surfaceAttributes({ frame: "pane", radius: "preview" }, styles.dialogPreview)}>
            <AppearanceMiniature payload={payload} />
          </div>
          <InlineMessage tone="info" live="off">
            {t(
              "Sign in with your Bycoda account to publish appearances and create shareable links.",
            )}
          </InlineMessage>
        </div>
      </Modal>
    );
  }

  if (published) {
    return (
      <Modal
        size="md"
        title={t("Appearance shared")}
        onClose={onClose}
        footer={
          <ModalActions
            start={
              shareUrl ? (
                <Button variant="ghost" startIcon={<ExternalLink />} onClick={openSharePage}>
                  {t("Open in browser")}
                </Button>
              ) : undefined
            }
          >
            <Button
              variant="secondary"
              startIcon={copy.copied ? <Check /> : <Copy />}
              loading={copy.pending}
              loadingLabel={t("Copying…")}
              success={copy.copied}
              successLabel={t("Copied")}
              onClick={() => {
                copy.copy(() => copyText(shareText));
              }}
            >
              {shareUrl ? t("Copy link") : t("Copy code")}
            </Button>
            <Button variant="primary" onClick={onClose}>
              {t("Done")}
            </Button>
          </ModalActions>
        }
      >
        <div className={styles.dialogBody}>
          <div {...surfaceAttributes({ frame: "pane", radius: "preview" }, styles.dialogPreview)}>
            <AppearanceMiniature payload={published.payload} />
          </div>
          <InlineMessage tone="success">
            {published.visibility === "public"
              ? t("“{p0}” is now public in the community gallery.", { p0: published.name })
              : t("“{p0}” is ready to share by link.", { p0: published.name })}
          </InlineMessage>
          <TextField
            label={shareUrl ? t("Share link") : t("Share code")}
            value={shareText}
            readOnly
            monospace
            onFocus={(event) => event.currentTarget.select()}
          />
          {copy.failed ? (
            <InlineError details={copy.error}>{t("Could not copy to clipboard.")}</InlineError>
          ) : null}
          {openError ? (
            <InlineError details={openError}>{t("Could not open link in browser.")}</InlineError>
          ) : null}
        </div>
      </Modal>
    );
  }

  const authorName = accountState.context.user.displayName;

  return (
    <Modal
      size="md"
      title={t("Share appearance")}
      closeDisabled={publishing}
      onClose={() => {
        if (!publishing) onClose();
      }}
      footer={
        <ModalActions>
          <Button
            variant="ghost"
            disabled={publishing}
            disabledReason={t("Wait for publishing to finish.")}
            onClick={onClose}
          >
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            loading={publishing}
            loadingLabel={t("Publishing…")}
            disabled={!cleanName}
            disabledReason={t("Enter a name.")}
            onClick={runPublish}
          >
            {t("Publish")}
          </Button>
        </ModalActions>
      }
    >
      <div className={styles.dialogBody}>
        <div {...surfaceAttributes({ frame: "pane", radius: "preview" }, styles.dialogPreview)}>
          <AppearanceMiniature payload={payload} />
        </div>
        <TextField
          label={t("Name")}
          value={name}
          maxLength={SAVED_THEME_NAME_MAX}
          autoFocus
          disabled={publishing}
          placeholder={t("e.g. Midnight Indigo")}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) {
              event.preventDefault();
              runPublish();
            }
          }}
        />
        <TextareaField
          label={t("Description")}
          value={description}
          maxLength={DESCRIPTION_MAX}
          minRows={2}
          maxRows={4}
          disabled={publishing}
          placeholder={t("Short note about this look (optional)")}
          onChange={(event) => setDescription(event.target.value)}
        />
        <div className={styles.fieldRow}>
          <Text as="span" size="secondary" tone="primary">
            {t("Visibility")}
          </Text>
          <SegmentedControl
            label={t("Visibility")}
            disabled={publishing}
            value={visibility}
            onValueChange={(value) => setVisibility(value === "link" ? "link" : "public")}
            options={[
              { value: "public", label: t("Public in gallery") },
              { value: "link", label: t("Private link only") },
            ]}
          />
        </div>
        <Checkbox
          label={t("Show my display name")}
          description={
            authorName
              ? t("Shown as “{p0}” on this appearance.", { p0: authorName })
              : t("Displays your account name on this appearance.")
          }
          checked={showAuthor}
          disabled={publishing}
          disabledReason={t("Wait for publishing to finish.")}
          onChange={(event) => setShowAuthor(event.target.checked)}
        />
        <InlineMessage tone="info" live="off">
          {t(
            "Shares colors, typography, gradient, glass opacity and transcript style. Local background images, scale, density, motion and window glass are never uploaded.",
          )}
        </InlineMessage>
        {error ? (
          <InlineError details={error}>{t("Could not publish this appearance.")}</InlineError>
        ) : null}
      </div>
    </Modal>
  );
}
