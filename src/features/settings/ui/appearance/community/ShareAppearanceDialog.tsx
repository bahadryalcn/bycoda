import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  APPEARANCE_CATEGORIES,
  type AppearanceCategory,
  type SharedAppearanceSummary,
} from "@bycoda/account-contracts";
import { t, useLocale } from "../../../../../shared/i18n";
import { copyText } from "../../../../../platform/tauri/clipboard";
import { openExternal } from "../../../../../platform/tauri/openExternal";
import { useCopyFeedback } from "../../../../../shared/hooks/useCopyFeedback";
import { chatBackgroundKind } from "../../../../../shared/lib/chatBackgroundKind";
import { errorText } from "../../../../../shared/lib/errors";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import { Button } from "../../../../../shared/ui/Button";
import { Checkbox } from "../../../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../../shared/ui/Modal";
import { SegmentedControl } from "../../../../../shared/ui/SegmentedControl";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import { TextareaField } from "../../../../../shared/ui/TextareaField";
import { Check, Copy, ExternalLink } from "../../../../../shared/ui/icons";
import {
  AccountSignIn,
  AccountSignInNotice,
  accountApi,
  accountAppearanceUrl,
  isSignedIn,
  reportAccountFailure,
  startAccount,
  useAccount,
} from "../../../../account";
import { chatBackgroundSrc, loadChatBackgroundPath } from "../../../model/appearance";
import {
  prepareAppearanceImageRenditions,
  type AppearanceImageRenditions,
} from "../../../model/appearanceImageTransfer";
import { captureAppearanceSnapshot } from "../../../model/appearanceSnapshot";
import { libraryImageSrc, listBackgroundLibrary } from "../../../model/backgroundLibrary";
import { normalizeThemeName, SAVED_THEME_NAME_MAX } from "../../../model/savedThemes";
import {
  notifyCommunityAppearancesChanged,
  toSharedAppearancePayload,
  type SharedBackgroundMedia,
} from "../../../model/sharedAppearance";
import { AppearanceMiniature } from "./AppearanceMiniature";
import type { ShareTarget } from "./shareBridge";
import styles from "./CommunitySection.module.css";

const DESCRIPTION_MAX = 200;

export type ShareAppearanceDialogProps = {
  target: ShareTarget;
  onClose: () => void;
};

/** Visible name of a share category. */
export function appearanceCategoryLabel(category: AppearanceCategory): string {
  switch (category) {
    case "colors":
      return t("Colors & theme");
    case "background":
      return t("Background");
    case "typography":
      return t("Typography");
    case "chat":
      return t("Chat & reading");
    case "interface":
      return t("Interface & layout");
    case "motion":
      return t("Motion & crew");
  }
}

/**
 * One checkbox per share category plus an all toggle. `required` categories stay checked and
 * locked; `captions` explain a category's effect and `nested` holds a category's sub-options.
 */
export function AppearanceCategoryChecklist({
  legend,
  allLabel,
  available,
  selected,
  required = [],
  requiredReason,
  disabled = false,
  disabledReason,
  captions = {},
  nested = {},
  onChange,
}: {
  legend: string;
  allLabel: string;
  available: readonly AppearanceCategory[];
  selected: readonly AppearanceCategory[];
  required?: readonly AppearanceCategory[];
  requiredReason?: string;
  disabled?: boolean;
  disabledReason?: string;
  captions?: Partial<Record<AppearanceCategory, string>>;
  nested?: Partial<Record<AppearanceCategory, ReactNode>>;
  onChange: (next: AppearanceCategory[]) => void;
}) {
  const ordered = (keep: (category: AppearanceCategory) => boolean) =>
    available.filter((category) => required.includes(category) || keep(category));
  const allChecked = available.every((category) => selected.includes(category));
  const optionalChecked = available.some(
    (category) => !required.includes(category) && selected.includes(category),
  );
  return (
    <FieldGroup legend={legend} gap="sm">
      <Checkbox
        label={allLabel}
        checked={allChecked}
        indeterminate={!allChecked && optionalChecked}
        disabled={disabled}
        disabledReason={disabledReason}
        onChange={(event) => onChange(ordered(() => event.target.checked))}
      />
      {available.map((category) => {
        const locked = required.includes(category);
        const checked = locked || selected.includes(category);
        return (
          <div key={category} className={styles.categoryNested}>
            <Checkbox
              label={appearanceCategoryLabel(category)}
              description={captions[category]}
              checked={checked}
              disabled={disabled || locked}
              disabledReason={locked ? requiredReason : disabledReason}
              onChange={(event) =>
                onChange(
                  ordered((entry) =>
                    entry === category ? event.target.checked : selected.includes(entry),
                  ),
                )
              }
            />
            {checked && nested[category] ? (
              <div className={styles.categoryNested}>{nested[category]}</div>
            ) : null}
          </div>
        );
      })}
    </FieldGroup>
  );
}

/** The background image the shared look can carry, as far as this computer knows it. */
type ShareImage =
  | { status: "loading" }
  | { status: "none" }
  | { status: "image"; url: string }
  | { status: "unsupported" }
  | { status: "missing" };

function initialShareImage(target: ShareTarget): ShareImage {
  if (target.kind === "current") {
    const path = loadChatBackgroundPath();
    const url = chatBackgroundSrc(path);
    if (!path || !url) return { status: "none" };
    return chatBackgroundKind(path) === "image"
      ? { status: "image", url }
      : { status: "unsupported" };
  }
  if (target.theme.look.themeOnly) return { status: "missing" };
  return target.theme.imageId ? { status: "loading" } : { status: "none" };
}

/** An image upload that failed after the look was published privately. */
type ImageFailure = { draft: SharedAppearanceSummary; detail: string };

/**
 * Publishes the current look or a saved theme to the user's Bycoda account and returns a
 * copyable share link. The owner picks the categories to include; a static background image is
 * re-encoded and uploaded while the look stays private, so a failed upload never exposes it.
 * Prompts signed-out users to sign in first.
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
  const [categories, setCategories] = useState<AppearanceCategory[]>(() => [
    ...APPEARANCE_CATEGORIES,
  ]);
  const [shareImage, setShareImage] = useState<ShareImage>(() => initialShareImage(target));
  const [includeImage, setIncludeImage] = useState(true);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [imageFailure, setImageFailure] = useState<ImageFailure | null>(null);
  const [published, setPublished] = useState<SharedAppearanceSummary | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const renditions = useRef<AppearanceImageRenditions | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- looks up a saved theme's library image once so the dialog can offer to share it.
  useEffect(() => {
    if (target.kind !== "saved" || target.theme.look.themeOnly || !target.theme.imageId) return;
    const imageId = target.theme.imageId;
    let active = true;
    listBackgroundLibrary().then(
      (images) => {
        if (!active) return;
        const image = images.find((entry) => entry.id === imageId);
        if (!image) setShareImage({ status: "missing" });
        else if (chatBackgroundKind(image.path) !== "image")
          setShareImage({ status: "unsupported" });
        else setShareImage({ status: "image", url: libraryImageSrc(image) });
      },
      () => {
        if (active) setShareImage({ status: "missing" });
      },
    );
    return () => {
      active = false;
    };
  }, [target]);

  const backgroundSelected = categories.includes("background");
  const hasImage = shareImage.status === "image";
  const sharesImage = backgroundSelected && hasImage && includeImage;
  const media: SharedBackgroundMedia = sharesImage
    ? "image"
    : shareImage.status === "none"
      ? "none"
      : "omitted";
  const payload = toSharedAppearancePayload(snapshot, { categories, media });
  const imageUrl = sharesImage && shareImage.status === "image" ? shareImage.url : null;
  const shareUrl = published ? accountAppearanceUrl(published.code) : null;
  const shareText = published ? (shareUrl ?? published.code) : "";
  const copy = useCopyFeedback({ resetKeys: [shareText] });

  const cleanName = normalizeThemeName(name);
  const accountState = account.state;
  const signedIn = isSignedIn(accountState);
  const needsRights = sharesImage && !rightsConfirmed;

  const finish = (summary: SharedAppearanceSummary) => {
    setImageFailure(null);
    setPublished(summary);
    notifyCommunityAppearancesChanged();
  };

  const attachImage = async (draft: SharedAppearanceSummary) => {
    if (shareImage.status !== "image") return;
    try {
      renditions.current ??= await prepareAppearanceImageRenditions(shareImage.url);
      const { full, thumb, contentType } = renditions.current;
      const api = accountApi();
      await api.uploadAppearanceImage({
        id: draft.id,
        size: "full",
        bytes: full,
        contentType,
        rightsConfirmed: true,
      });
      await api.uploadAppearanceImage({
        id: draft.id,
        size: "thumb",
        bytes: thumb,
        contentType,
        rightsConfirmed: true,
      });
      const released = await api.updateMyAppearance({
        params: { id: draft.id },
        body: { visibility },
      });
      finish(released.appearance);
    } catch (cause) {
      await reportAccountFailure(cause).catch(() => undefined);
      setImageFailure({ draft, detail: errorText(cause) });
      notifyCommunityAppearancesChanged();
    }
  };

  const publish = async () => {
    if (!cleanName || publishing || !signedIn || needsRights || imageFailure) return;
    setPublishing(true);
    setError(null);
    try {
      await startAccount();
      if (sharesImage && shareImage.status === "image")
        renditions.current = await prepareAppearanceImageRenditions(shareImage.url);
      const response = await accountApi().publishAppearance({
        body: {
          name: cleanName,
          description: description.trim(),
          tags: [],
          // A look with an image stays private until its image is uploaded.
          visibility: sharesImage ? "off" : visibility,
          showAuthor,
          payload,
        },
      });
      if (sharesImage) await attachImage(response.appearance);
      else finish(response.appearance);
    } catch (cause) {
      await reportAccountFailure(cause).catch(() => undefined);
      setError(errorText(cause));
    } finally {
      setPublishing(false);
    }
  };

  const retryImage = async () => {
    if (!imageFailure || publishing) return;
    setPublishing(true);
    try {
      await startAccount();
      await attachImage(imageFailure.draft);
    } finally {
      setPublishing(false);
    }
  };

  const publishWithoutImage = async () => {
    if (!imageFailure || publishing) return;
    const { draft } = imageFailure;
    setPublishing(true);
    try {
      await startAccount();
      const api = accountApi();
      // Delete unconditionally (server route is idempotent) so a timed-out upload never leaves an orphan blob.
      await api.deleteAppearanceImage({ id: draft.id });
      const response = await api.updateMyAppearance({
        params: { id: draft.id },
        body: {
          visibility,
          payload: toSharedAppearancePayload(snapshot, { categories, media: "omitted" }),
        },
      });
      finish(response.appearance);
    } catch (cause) {
      await reportAccountFailure(cause).catch(() => undefined);
      setImageFailure({ draft, detail: errorText(cause) });
    } finally {
      setPublishing(false);
    }
  };

  const run = (action: () => Promise<void>) => () => {
    action().catch((cause: unknown) => console.error(cause));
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
    const supabase = account.authProvider === "supabase" && !starting;
    const cancelAndClose = () => {
      // Cancel abandons the sign-in too, not only this dialog.
      if (signingIn) account.cancelSignIn().catch((cause: unknown) => console.error(cause));
      onClose();
    };
    return (
      <Modal
        size="sm"
        title={t("Share appearance")}
        onClose={cancelAndClose}
        footer={
          <ModalActions>
            <Button variant="ghost" onClick={cancelAndClose}>
              {t("Cancel")}
            </Button>
            {!supabase ? (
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
            ) : null}
          </ModalActions>
        }
      >
        <div className={styles.dialogBody}>
          <div {...surfaceAttributes({ frame: "pane", radius: "preview" }, styles.dialogPreview)}>
            <AppearanceMiniature payload={payload} variant="detail" imageUrl={imageUrl} />
          </div>
          <InlineMessage tone="info" live="off">
            {t(
              "Sign in with your Bycoda account to publish appearances and create shareable links.",
            )}
          </InlineMessage>
          {supabase &&
          (accountState.phase === "signed-out" || accountState.phase === "signing-in") ? (
            <AccountSignIn
              embedded
              showOptionalInfo={false}
              showDetails={false}
              state={accountState}
              authProvider={account.authProvider}
              onSignIn={() => {
                account.signIn().catch((cause: unknown) => console.error(cause));
              }}
              onSignInWithProvider={account.signInWithProvider}
              onCancel={() => {
                account.cancelSignIn().catch((cause: unknown) => console.error(cause));
              }}
              onRequestEmailCode={account.requestEmailCode}
              onVerifyEmailCode={account.verifyEmailCode}
              onSignInWithPassword={account.signInWithPassword}
            />
          ) : accountState.phase === "signed-out" && accountState.notice ? (
            <AccountSignInNotice
              notice={accountState.notice}
              message={accountState.message}
              showDetails={false}
            />
          ) : null}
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
            <AppearanceMiniature
              payload={published.payload}
              variant="detail"
              imageUrl={published.backgroundImage ? imageUrl : null}
            />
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
  const locked = publishing || Boolean(imageFailure);
  const lockedReason = imageFailure
    ? t("Retry the image upload or publish without it.")
    : t("Wait for publishing to finish.");
  const backgroundOptions =
    shareImage.status === "image" ? (
      <>
        <Checkbox
          label={t("Include background image")}
          checked={includeImage}
          disabled={locked}
          disabledReason={lockedReason}
          onChange={(event) => setIncludeImage(event.target.checked)}
        />
        {includeImage ? (
          <Checkbox
            label={t("I have the right to share this image")}
            description={t("Anyone with the link can download it.")}
            checked={rightsConfirmed}
            disabled={locked}
            disabledReason={lockedReason}
            onChange={(event) => setRightsConfirmed(event.target.checked)}
          />
        ) : null}
      </>
    ) : shareImage.status === "unsupported" ? (
      <Checkbox
        label={t("Include background image")}
        checked={false}
        disabled
        disabledReason={t("Video and HTML backgrounds cannot be shared.")}
      />
    ) : null;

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
            disabled={!cleanName || needsRights || Boolean(imageFailure)}
            disabledReason={
              !cleanName
                ? t("Enter a name.")
                : imageFailure
                  ? t("Retry the image upload or publish without it.")
                  : t("Confirm that you have the right to share this image.")
            }
            onClick={run(publish)}
          >
            {t("Publish")}
          </Button>
        </ModalActions>
      }
    >
      <div className={styles.dialogBody}>
        <div {...surfaceAttributes({ frame: "pane", radius: "preview" }, styles.dialogPreview)}>
          <AppearanceMiniature payload={payload} variant="detail" imageUrl={imageUrl} />
        </div>
        <TextField
          label={t("Name")}
          value={name}
          maxLength={SAVED_THEME_NAME_MAX}
          autoFocus
          disabled={locked}
          placeholder={t("e.g. Midnight Indigo")}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) {
              event.preventDefault();
              run(publish)();
            }
          }}
        />
        <TextareaField
          label={t("Description")}
          value={description}
          maxLength={DESCRIPTION_MAX}
          minRows={2}
          maxRows={4}
          disabled={locked}
          placeholder={t("Short note about this look (optional)")}
          onChange={(event) => setDescription(event.target.value)}
        />
        <div className={styles.fieldRow}>
          <Text as="span" size="secondary" tone="primary">
            {t("Visibility")}
          </Text>
          <SegmentedControl
            label={t("Visibility")}
            disabled={locked}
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
          disabled={locked}
          disabledReason={lockedReason}
          onChange={(event) => setShowAuthor(event.target.checked)}
        />
        <AppearanceCategoryChecklist
          legend={t("What to include")}
          allLabel={t("Select all")}
          available={APPEARANCE_CATEGORIES}
          selected={categories}
          required={["colors"]}
          requiredReason={t("Required for every shared appearance.")}
          disabled={locked}
          disabledReason={lockedReason}
          nested={backgroundOptions ? { background: backgroundOptions } : {}}
          onChange={setCategories}
        />
        {error ? (
          <InlineError details={error}>{t("Could not publish this appearance.")}</InlineError>
        ) : null}
        {imageFailure ? (
          <InlineError
            details={imageFailure.detail}
            retry={{ onRetry: run(retryImage), pending: publishing }}
            action={{ label: t("Publish without image"), onClick: run(publishWithoutImage) }}
          >
            {t(
              "Could not upload the background image. The appearance stays private until it does.",
            )}
          </InlineError>
        ) : null}
      </div>
    </Modal>
  );
}
