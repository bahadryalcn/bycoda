import { MetaLine } from "../../../shared/ui/MetaLine";
import {
  actionContentAttributes,
  actionContentScopeAttributes,
} from "../../../shared/ui/ActionHost";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { motionAttributes } from "../../../shared/ui/Motion";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useT } from "../../../shared/i18n";
import { Download, Link, X } from "../../../shared/ui/icons";
import { tokenLabel } from "../model/attachmentTokens";
import {
  attachmentPresentation,
  formatAttachmentSize,
  isPastedTextAttachment,
} from "../model/attachmentPresentation";
import { AttachmentGalleryLightbox } from "./AttachmentGalleryLightbox";
import { AttachmentIdentity } from "./AttachmentIdentity";
import styles from "./AttachmentChip.module.css";
import type { Attachment } from "../model/session";
import { ImageLightbox } from "../../../shared/ui/ImageLightbox";
import { usePointContextMenu, type ContextMenuActions } from "../../../shared/ui/ContextMenu";
import { BrowserAnnotationDetails } from "../../host-tools/BrowserAnnotationDetails";
import { useAttachmentPreview } from "./useAttachmentPreview";
import { useNearViewport } from "./useNearViewport";
import { useState, type CSSProperties } from "react";
import { attachmentPreviewSrc } from "../model/attachments";
import {
  AttachmentFilePreview,
  canOpenFileAttachment,
  sameFilePreviewSource,
} from "./AttachmentFilePreview";
import { useAttachmentMenu } from "./useAttachmentMenu";
import { isPointerPress, useReturnToText } from "./useReturnToText";

type Props = {
  attachment: Attachment;
  onRemove?: () => void;
  draft?: { projectRoot: string };
  /** Focuses the draft's text; a preview or menu that a mouse click opened then returns there. */
  onReturnToText?: () => void;
  /** The token that refers to this attachment in the message text. */
  token?: string;
  /** Puts the token into the message text again. */
  onInsertToken?: () => void;
  /** Sent user transcript image presentation; unset keeps compact composer chips. */
  transcriptImage?: "single" | "gallery";
  /** Opens the message's gallery at this image instead of the chip's own viewer. */
  onOpenImage?: () => void;
  /** Images this last tile stands for, itself included; shown as "+N" over it. */
  moreImages?: number;
  /** A line of a file list instead of a card. */
  fileRow?: boolean;
};

const knownImageDimensions = new Map<string, { width: number; height: number }>();

function pressedButton(target: EventTarget): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>("button") : null;
}
const KNOWN_IMAGE_DIMENSION_LIMIT = 200;

function imageDimensionKey(attachment: Attachment): string {
  return `${attachment.id}\0${attachment.path ?? ""}\0${attachment.size}`;
}

function rememberImageDimensions(key: string, width: number, height: number) {
  knownImageDimensions.delete(key);
  knownImageDimensions.set(key, { width, height });
  if (knownImageDimensions.size > KNOWN_IMAGE_DIMENSION_LIMIT) {
    knownImageDimensions.delete(knownImageDimensions.keys().next().value!);
  }
}

/** True when `AttachmentChip` renders this attachment as an interactive image frame. */
export function isTranscriptImageAttachment(attachment: Attachment): boolean {
  if (attachment.kind !== "image" || attachment.missing || attachment.browserAnnotation)
    return false;
  const canReadPath =
    Boolean(attachment.path) &&
    Number.isSafeInteger(attachment.size) &&
    attachment.size >= 0 &&
    attachment.size <= 25 * 1024 * 1024;
  return Boolean(attachmentPreviewSrc(attachment) || attachment.loadPreview || canReadPath);
}

/** The translated type name of an attachment kind, through literal keys. */
function attachmentTypeLabel(
  translate: ReturnType<typeof useT>,
  kind: ReturnType<typeof attachmentPresentation>["kind"],
): string {
  switch (kind) {
    case "image":
      return translate("Image");
    case "audio":
      return translate("Audio");
    case "video":
      return translate("Video");
    case "pdf":
      return translate("PDF");
    case "markdown":
      return translate("Markdown");
    case "text":
      return translate("Text");
    case "spreadsheet":
      return translate("Spreadsheet");
    case "code":
      return translate("Code");
    case "archive":
      return translate("Compressed archive");
    case "folder":
      return translate("Folder");
    case "file":
      return translate("File");
  }
}

export function AttachmentChip({
  attachment,
  onRemove,
  draft,
  token,
  onInsertToken,
  transcriptImage,
  onOpenImage,
  moreImages,
  fileRow = false,
  onReturnToText,
}: Props) {
  const t = useT();
  const presentation = attachmentPresentation(attachment);
  const pastedText = isPastedTextAttachment(attachment);
  const displayName = pastedText ? t("Pasted text") : attachment.name;
  const [failedThumbnail, setFailedThumbnail] = useState<string>();
  const [measured, setMeasured] = useState<{ src: string; width: number; height: number }>();
  const size = formatAttachmentSize(attachment.size);
  const [openedFile, setOpenedFile] = useState<Attachment | null>(null);
  const fileOpen = sameFilePreviewSource(openedFile, attachment);
  const canOpenFile = canOpenFileAttachment(attachment);
  const { actions, saveCopy } = useAttachmentMenu(attachment, draft?.projectRoot);
  const draftActions: ContextMenuActions | undefined = draft && {
    items: [
      ...actions.items,
      ...(token && onInsertToken
        ? [
            {
              kind: "item" as const,
              id: "insert",
              label: t("Insert {p0} into the message", { p0: token }),
            },
          ]
        : []),
      ...(onRemove
        ? [
            { kind: "sep" as const },
            {
              kind: "item" as const,
              id: "remove",
              label: t("Remove {p0}", { p0: attachment.name }),
              danger: true,
            },
          ]
        : []),
    ],
    onPick: (id) => {
      if (id === "remove") onRemove?.();
      else if (id === "insert") onInsertToken?.();
      else actions.onPick(id);
    },
  };
  const contextMenu = usePointContextMenu(draftActions);
  const [thumbnailBox, nearViewport] = useNearViewport<HTMLDivElement>();
  const {
    src: preview,
    canOpen,
    open: previewOpen,
    loading,
    error: previewError,
    show,
    retry,
    recover,
    close,
  } = useAttachmentPreview(attachment, nearViewport);
  const canPreview = canOpen || canOpenFile;
  const returnFrom = useReturnToText(
    previewOpen || fileOpen || contextMenu.menu !== null,
    onReturnToText,
  );
  // A gone image has no picture worth showing; it reads as a marked file chip.
  const image = attachment.kind === "image" && canOpen;
  const transcriptImageCard = Boolean(transcriptImage && image);
  const singleTranscriptImage = transcriptImage === "single" && image;
  const dimensionKey = imageDimensionKey(attachment);
  const activeDimensions = singleTranscriptImage
    ? preview &&
      failedThumbnail !== preview &&
      measured?.src === preview &&
      measured.width > 0 &&
      measured.height > 0
      ? measured
      : knownImageDimensions.get(dimensionKey)
    : undefined;
  const imageFrameStyle = activeDimensions
    ? ({
        "--attachment-image-aspect": `${activeDimensions.width} / ${activeDimensions.height}`,
        "--attachment-image-natural-width": `${activeDimensions.width}px`,
      } as CSSProperties)
    : undefined;
  const draftFile = !!draft && !image;
  const inlineActions = pastedText || draftFile;
  const imageSize = draft && size;
  const imageContent =
    preview && failedThumbnail !== preview ? (
      <img
        src={preview}
        alt=""
        draggable={false}
        onLoad={
          singleTranscriptImage
            ? (event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget;
                if (naturalWidth > 0 && naturalHeight > 0) {
                  rememberImageDimensions(dimensionKey, naturalWidth, naturalHeight);
                  setMeasured({ src: preview, width: naturalWidth, height: naturalHeight });
                }
              }
            : undefined
        }
        onError={() => {
          setFailedThumbnail(preview);
          recover(preview, true);
        }}
        className="size-full object-cover"
      />
    ) : transcriptImageCard ? (
      <span className="grid size-full place-items-center">
        <AttachmentIdentity attachment={attachment} />
      </span>
    ) : (
      <AttachmentIdentity attachment={attachment} />
    );
  const label = token ? tokenLabel(token).replace(/\u00a0·\u00a0/g, ",\u00a0") : null;
  const imageDetails = (label ? [label, attachment.name] : [attachment.name, size])
    .filter(Boolean)
    .join(", ");

  const typeText = presentation.typeExtension ?? attachmentTypeLabel(t, presentation.kind);
  // The app tooltip carries what a native `title` would: the full path (or name), type and size.
  const fileTooltip = {
    label: attachment.path ?? attachment.name,
    details: [[typeText, size].filter(Boolean).join(", ")],
  };
  const fileBody = (
    <span className={styles.fileBody}>
      <span
        {...(pastedText
          ? surfaceAttributes({ variant: "inset", radius: "control" }, styles.fileIcon)
          : { className: styles.fileIcon })}
      >
        <AttachmentIdentity attachment={attachment} size={pastedText ? 16 : undefined} />
      </span>
      <Text as="span" tone="inherit" weight="medium" truncate className={styles.name}>
        {displayName}
      </Text>
      <Text
        as="span"
        size="caption"
        tone="secondary"
        weight={draft ? "regular" : undefined}
        className={styles.metadata}
      >
        {attachment.missing ? (
          <Text size="inherit" tone="warning">
            {t("missing")}
          </Text>
        ) : pastedText ? (
          size
        ) : (
          <>
            {typeText}
            {size ? `, ${size}` : ""}
          </>
        )}
      </Text>
    </span>
  );

  const chip = (
    <>
      <div
        ref={thumbnailBox}
        data-attachment-chip={image ? "image" : "file"}
        data-attachment-kind={presentation.kind}
        data-attachment-name={attachment.name}
        data-pasted-text-attachment={pastedText ? "" : undefined}
        style={imageFrameStyle}
        {...contextMenu.trigger}
        onClickCapture={(event) =>
          returnFrom(isPointerPress(event) ? pressedButton(event.target) : null)
        }
        onContextMenuCapture={(event) =>
          returnFrom(isPointerPress(event) ? pressedButton(event.target) : null)
        }
        {...actionContentScopeAttributes()}
        {...surfaceAttributes(
          transcriptImage === "gallery" && image
            ? { variant: "inset" }
            : transcriptImageCard
              ? { variant: "card", frame: "card", radius: "card" }
              : fileRow
                ? { radius: "row" }
                : { radius: pastedText ? "popup" : "card", variant: "attachment" },
          `group ${styles.card} ${image ? styles.image : styles.file} ${draftFile ? styles.draftFile : ""} ${fileRow ? styles.fileRow : ""}`,
        )}
      >
        {image ? (
          <span
            className={
              transcriptImageCard ? "absolute inset-0 flex" : "relative flex size-full shrink-0"
            }
          >
            <Button
              motion="none"
              layout="media"
              iconOnly
              stretch
              label={
                moreImages
                  ? t("{p0} more", { p0: moreImages })
                  : t("Open {p0} full screen", { p0: attachment.name })
              }
              variant="ghost"
              type="button"
              tooltip={moreImages ? undefined : imageDetails}
              disabled={loading}
              loading={loading}
              aria-busy={loading}
              aria-haspopup="dialog"
              onClick={(event) => {
                event.stopPropagation();
                if (onOpenImage) onOpenImage();
                else void show();
              }}
              className={styles.thumbnail}
            >
              {moreImages ? (
                <Text
                  aria-hidden
                  size="title"
                  weight="medium"
                  tone="primary"
                  className="absolute inset-0 z-1 grid place-items-center"
                >
                  +{moreImages}
                </Text>
              ) : null}
              {imageSize ? (
                <span className="flex size-full min-h-0 flex-col">
                  <span className="grid min-h-0 flex-1 place-items-center overflow-clip">
                    {imageContent}
                  </span>
                  <Text
                    as="span"
                    size="caption"
                    tone="secondary"
                    weight="regular"
                    truncate
                    className="shrink-0 px-1 pb-0.5"
                  >
                    {imageSize}
                  </Text>
                </span>
              ) : moreImages ? (
                <span className="flex size-full opacity-30">{imageContent}</span>
              ) : (
                imageContent
              )}
            </Button>
          </span>
        ) : (
          <>
            {canPreview || draft ? (
              <Button
                motion="none"
                layout="media"
                variant="ghost"
                className={styles.thumbnail}
                type="button"
                disabled={loading}
                loading={loading}
                aria-busy={loading}
                aria-haspopup={canPreview ? "dialog" : "menu"}
                aria-label={
                  canPreview
                    ? pastedText
                      ? t("Open {p0}", { p0: displayName })
                      : t("Open {p0} full screen", { p0: displayName })
                    : undefined
                }
                tooltip={fileTooltip.label}
                tooltipDetails={fileTooltip.details}
                tooltipWide
                onClick={(event) => {
                  event.stopPropagation();
                  if (canOpenFile) {
                    event.currentTarget.focus({ preventScroll: true });
                    setOpenedFile(attachment);
                  } else if (canOpen) void show();
                  else contextMenu.openAt(event.currentTarget);
                }}
              >
                {fileBody}
              </Button>
            ) : (
              <Tooltip {...fileTooltip} wide>
                <span className={styles.thumbnail}>{fileBody}</span>
              </Tooltip>
            )}
          </>
        )}
        {(!draft && !moreImages && ((token && onInsertToken) || saveCopy.canSave)) || onRemove ? (
          <div
            {...motionAttributes({ transition: "opacity" })}
            {...actionContentAttributes(
              {
                phase: inlineActions ? "always" : "interaction",
                hide: "opacity",
                focus: "within",
              },
              inlineActions
                ? `flex ${styles.inlineActions}`
                : transcriptImageCard
                  ? "absolute end-1 top-1 flex"
                  : "absolute end-0 top-1 flex",
            )}
          >
            {!draft && token && onInsertToken ? (
              <Button
                motion="none"
                size="sm"
                iconOnly
                label={t("Insert {p0} into the message", { p0: token })}
                variant={pastedText ? "ghost" : "secondary"}
                shape="pill"
                type="button"
                // Keep the composer caret where the token will be inserted.
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => {
                  event.stopPropagation();
                  onInsertToken();
                }}
              >
                <Link className="icon-sm" strokeWidth={1.5} />
              </Button>
            ) : null}
            {!draft && saveCopy.canSave ? (
              <Button
                motion="none"
                size="sm"
                iconOnly
                label={t("Save {p0}", { p0: displayName })}
                variant={pastedText ? "ghost" : "secondary"}
                shape="pill"
                type="button"
                disabled={saveCopy.saving}
                loading={saveCopy.saving}
                onClick={(event) => {
                  event.stopPropagation();
                  saveCopy.save();
                }}
              >
                <Download className="icon-sm" strokeWidth={1.5} />
              </Button>
            ) : null}
            {onRemove ? (
              <Button
                motion="none"
                size={draft ? "xs" : "sm"}
                iconOnly
                label={t("Remove {p0}", { p0: displayName })}
                variant={inlineActions ? "ghost" : "secondary"}
                shape="pill"
                type="button"
                onClick={(event) => {
                  event.stopPropagation();
                  onRemove();
                }}
              >
                <X className="icon-sm" strokeWidth={1.5} />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {contextMenu.menu}
      {previewError && !previewOpen ? (
        <InlineMessage tone="warning" live="assertive">
          {t("Preview unavailable. Try again.")}
        </InlineMessage>
      ) : null}
      {saveCopy.error ? (
        <InlineError details={saveCopy.error}>
          {t("Could not save attachment {p0}.", { p0: displayName })}
        </InlineError>
      ) : null}
      {attachment.browserAnnotation ? (
        <Disclosure
          size="sm"
          interactionTone="accent"
          summary={t("Inspect browser element")}
          {...surfaceAttributes({ frame: "card", radius: "card" }, "browser-annotation-chip")}
        >
          <BrowserAnnotationDetails annotation={attachment.browserAnnotation} />
        </Disclosure>
      ) : null}
      {previewOpen ? (
        <ImageLightbox
          src={preview ?? ""}
          alt={attachment.name}
          onClose={close}
          resetKey={attachment.id}
          loading={loading}
          error={previewError ? t("Preview unavailable. Try again.") : undefined}
          onRetry={retry}
          onImageError={recover}
          contextActions={draft ? actions : undefined}
          notice={draft ? saveCopy.error : undefined}
        />
      ) : null}
      {fileOpen ? (
        <AttachmentFilePreview
          attachment={attachment}
          onClose={() => setOpenedFile(null)}
          contextActions={draft ? actions : undefined}
          notice={draft ? saveCopy.error : undefined}
        />
      ) : null}
    </>
  );
  return attachment.browserAnnotation ? (
    <div className="browser-annotation-attachment">{chip}</div>
  ) : transcriptImage ? (
    <div data-user-image-item="">{chip}</div>
  ) : (
    chip
  );
}

/** Tiles of a sent image mosaic; the rest open in the viewer from the last one. */
const MAX_IMAGE_TILES = 6;
/** From this many files on, a message lists them in one card. */
const FILE_LIST_FROM = 4;
const FILE_LIST_ROWS = 3;

/** Four or more sent files: their count and size, the first rows, and the rest on demand. */
function UserAttachmentFileList({
  items,
}: {
  items: { file: Attachment; token: string | undefined }[];
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? items : items.slice(0, FILE_LIST_ROWS);
  const size = formatAttachmentSize(items.reduce((sum, { file }) => sum + (file.size || 0), 0));
  return (
    <div
      data-user-attachment-files="list"
      {...surfaceAttributes({ frame: "card", edge: "all", radius: "card" }, styles.fileList)}
    >
      <Text as="div" size="caption" tone="secondary" className="px-2 py-1">
        <MetaLine items={[t("{p0} files", { p0: items.length }), size]} />
      </Text>
      {visible.map(({ file, token }) => (
        <AttachmentChip key={file.id} attachment={file} token={token} fileRow />
      ))}
      <Button
        variant="item"
        size="sm"
        fullWidth
        type="button"
        padding={{ inline: "sm" }}
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="text-start"
      >
        {expanded
          ? t("Show less")
          : items.length - FILE_LIST_ROWS === 1
            ? t("Show {p0} more file", { p0: 1 })
            : t("Show {p0} more files", { p0: items.length - FILE_LIST_ROWS })}
      </Button>
    </div>
  );
}

/**
 * What a sent message carries, laid out by how much there is: one image at its own shape, several
 * as one mosaic of at most six tiles, up to three files as small cards and more as one list.
 */
export function UserAttachmentItems({
  files,
  tokens,
  isInlineMedia,
}: {
  files: Attachment[];
  tokens: (string | undefined)[];
  isInlineMedia: (file: Attachment) => boolean;
}) {
  const items = files.flatMap((file, index) =>
    isInlineMedia(file) ? [] : [{ file, token: tokens[index] }],
  );
  const fileItems = items.filter(({ file }) => !isTranscriptImageAttachment(file));
  const imageItems = items.filter(({ file }) => isTranscriptImageAttachment(file));
  const imageMode = imageItems.length === 1 ? "single" : "gallery";
  const [opened, setOpened] = useState<number | null>(null);
  const images = imageItems.map(({ file }) => file);
  const tiles = imageItems.slice(0, MAX_IMAGE_TILES);

  return (
    <>
      {imageItems.length ? (
        <div
          data-user-attachment-images={imageMode}
          data-image-count={imageMode === "gallery" ? tiles.length : undefined}
        >
          {tiles.map(({ file, token }, index) => (
            <AttachmentChip
              key={file.id}
              attachment={file}
              token={token}
              transcriptImage={imageMode}
              onOpenImage={imageMode === "gallery" ? () => setOpened(index) : undefined}
              moreImages={
                index === MAX_IMAGE_TILES - 1 && images.length > MAX_IMAGE_TILES
                  ? images.length - index
                  : undefined
              }
            />
          ))}
        </div>
      ) : null}
      {fileItems.length >= FILE_LIST_FROM ? (
        <UserAttachmentFileList items={fileItems} />
      ) : fileItems.length ? (
        <div data-user-attachment-files="">
          {fileItems.map(({ file, token }) => (
            <AttachmentChip key={file.id} attachment={file} token={token} />
          ))}
        </div>
      ) : null}
      {opened !== null && images[opened] ? (
        <AttachmentGalleryLightbox
          images={images}
          index={opened}
          onNavigate={setOpened}
          onClose={() => setOpened(null)}
        />
      ) : null}
    </>
  );
}
