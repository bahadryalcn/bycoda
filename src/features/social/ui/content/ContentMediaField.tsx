import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { X } from "../../../../shared/ui/icons";
import { Text } from "../../../../shared/ui/Text";
import { FileField } from "../../../../shared/ui/FileField";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Select } from "../../../../shared/ui/Select";
import { TextField } from "../../../../shared/ui/TextField";
import { INSTAGRAM_CAROUSEL_MAX } from "../../../../integrations/social/adapters/instagram-publish";
import type { SocialClient } from "../../model/socialClient";
import { uploadForSocialEditor, type SocialMediaEditor } from "../../model/socialMediaEditor";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { ContentMedia } from "./contentDraft";
import { libraryInput } from "./contentLibrary";
import { MediaLibraryDialog } from "./MediaLibraryDialog";
import { kitErrorText, kitKey } from "./useContentKit";
import { pickedFileSizeProblem } from "../../model/socialUploadLimits";
import { probeVideo } from "./mediaProbe";
import { isPublicMediaUrl } from "./contentRules";
import { presentRemoteError } from "../../../connections/public/remoteFailure";

const IMAGE_TYPES = ["image/jpeg", "image/png"];
const VIDEO_TYPE = "video/mp4";
const PDF_TYPE = "application/pdf";

export type ContentMediaFieldProps = {
  client: SocialClient;
  editor: SocialMediaEditor;
  projectId?: string;
  media: ContentMedia[];
  allowTikTokPhotoUrls?: boolean;
  disabled: boolean;
  allowDocument?: boolean;
  /** Why attaching is off (for example the account cannot upload media). */
  disabledReason?: string;
  /** A chosen account reads its media from public addresses: only that, or beside uploaded files. */
  publicMedia?: "public-only" | "mixed";
  /** Changes the attachments the draft has by then: an upload or a library pick ends later. */
  onChange: (change: (media: ContentMedia[]) => ContentMedia[]) => void;
  onBusyChange?: (busy: boolean) => void;
  youtubeAccountId?: string;
};

/** Attach images or one video. Rules per platform are checked in the preview and the publish gate. */
export function ContentMediaField({
  client,
  editor,
  projectId,
  media,
  allowTikTokPhotoUrls,
  disabled,
  allowDocument,
  disabledReason,
  publicMedia,
  onChange,
  onBusyChange,
  youtubeAccountId,
}: ContentMediaFieldProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [address, setAddress] = useState("");
  const [remoteKind, setRemoteKind] = useState<"image" | "video">("image");
  const [urlError, setUrlError] = useState<string>();
  const atCarouselLimit = !!publicMedia && media.length >= INSTAGRAM_CAROUSEL_MAX;
  const [photoUrl, setPhotoUrl] = useState("");
  const [photoUrlError, setPhotoUrlError] = useState<string>();
  const queryClient = useQueryClient();
  const saving = useSocialPending();
  const [picking, setPicking] = useState(false);
  const [inLibrary, setInLibrary] = useState<string[]>([]);
  const [libraryError, setLibraryError] = useState<string>();
  const addToLibrary = (item: ContentMedia) =>
    void saving
      .run(item.localId, async () => {
        setLibraryError(undefined);
        await client.request("library.add", libraryInput(item, projectId));
        setInLibrary((ids) => [...ids, item.localId]);
        await queryClient.invalidateQueries({
          queryKey: kitKey(client, "library.list", projectId),
        });
      })
      .catch((caught: unknown) => setLibraryError(kitErrorText(caught)));
  const addTikTokPhotoUrl = () => {
    const url = URL.parse(photoUrl.trim());
    if (!url || url.protocol !== "https:" || url.username || url.password) {
      setPhotoUrlError(t("Enter a public HTTPS photo URL."));
      return;
    }
    if (media.some((item) => item.media.url === url.href)) {
      setPhotoUrlError(t("This TikTok photo is already attached."));
      return;
    }
    const photo: ContentMedia = {
      localId: crypto.randomUUID(),
      name: url.hostname,
      media: { kind: "image", url: url.href },
    };
    onChange((current) => [...current, photo]);
    setPhotoUrl("");
    setPhotoUrlError(undefined);
  };
  const add = async (files: File[]) => {
    setBusy(true);
    onBusyChange?.(true);
    setError(undefined);
    try {
      // Refuse the whole pick before any upload, so a batch with one bad file uploads nothing.
      if (publicMedia && media.length + files.length > INSTAGRAM_CAROUSEL_MAX)
        throw new Error(t("One post takes up to 20 images and videos."));
      const types = [
        ...IMAGE_TYPES,
        VIDEO_TYPE,
        ...(allowDocument ? [PDF_TYPE] : []),
        ...(youtubeAccountId ? ["video/webm"] : []),
      ];
      if (files.some((file) => !types.includes(file.type)))
        throw new Error(
          allowDocument
            ? t("Use JPEG or PNG images, one MP4 video, or one PDF document.")
            : youtubeAccountId
              ? t("Use JPEG or PNG images, or one MP4 or WebM video.")
              : t("Use JPEG or PNG images, or one MP4 video."),
        );
      if (
        (files.some((file) => file.type === PDF_TYPE) ||
          media.some((item) => item.media.kind === "document")) &&
        files.length + media.length !== 1
      )
        throw new Error(t("Attach one PDF document by itself."));
      for (const file of files) {
        const problem = pickedFileSizeProblem(file, youtubeAccountId);
        if (problem) throw new Error(problem);
      }
      const added: ContentMedia[] = [];
      for (const file of files) {
        const isDocument = file.type === PDF_TYPE;
        const upload = await uploadForSocialEditor(
          editor,
          client,
          file,
          undefined,
          youtubeAccountId,
        );
        const isVideo = file.type.startsWith("video/");
        const probe = isVideo ? await probeVideo(file).catch(() => undefined) : undefined;
        added.push({
          localId: upload.uploadId,
          name: file.name,
          media: {
            kind: isDocument ? "document" : isVideo ? "video" : "image",
            uploadId: upload.uploadId,
            ...(isDocument ? { title: file.name.replace(/\.pdf$/i, "").slice(0, 58) } : {}),
          },
          probe,
          ...(isVideo && file.size > 64 * 1024 * 1024 ? { youtubeApiOnly: true } : {}),
          mediaId: upload.managed?.mediaId,
        });
      }
      onChange((current) => [...current, ...added]);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? presentRemoteError(caught, { explicit: true })
          : t("The file could not be attached."),
      );
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  };
  const addPublicMedia = () => {
    const url = address.trim();
    if (!isPublicMediaUrl(url)) {
      setUrlError(t("Enter a public HTTPS media URL without credentials."));
      return;
    }
    const path = new URL(url).pathname.split("/").filter(Boolean).pop();
    const remote: ContentMedia = {
      localId: crypto.randomUUID(),
      name: path || (remoteKind === "image" ? t("Image") : t("Video")),
      media: { kind: remoteKind, url },
    };
    onChange((current) => [...current, remote]);
    setAddress("");
    setUrlError(undefined);
  };
  const remove = (item: ContentMedia) => {
    onChange((current) => current.filter((other) => other.localId !== item.localId));
    if (item.mediaId) void editor.releaseCurrent(item.mediaId).catch(() => {});
  };
  return (
    <div className="content-media">
      {publicMedia !== "public-only" ? (
        <FileField
          label={
            publicMedia
              ? t("Images and videos")
              : allowDocument
                ? t("Images, video or PDF")
                : t("Images or one video")
          }
          multiple
          accept={
            allowDocument
              ? "image/jpeg,image/png,video/mp4,application/pdf"
              : youtubeAccountId
                ? "image/jpeg,image/png,video/mp4,video/webm"
                : "image/jpeg,image/png,video/mp4"
          }
          disabled={disabled || busy || atCarouselLimit}
          description={disabledReason ?? (busy ? t("Uploading…") : undefined)}
          error={error}
          onFiles={(files) =>
            void add(files).catch(() => setError(t("The file could not be attached.")))
          }
        />
      ) : null}
      <Button
        variant="secondary"
        size="sm"
        className="content-action"
        disabled={disabled || busy}
        disabledReason={disabledReason ?? t("Wait for the current action to finish.")}
        onClick={() => setPicking(true)}
      >
        {t("Library")}
      </Button>
      {picking && !disabled ? (
        <MediaLibraryDialog
          client={client}
          editor={editor}
          projectId={projectId}
          rules={{ media, allowDocument, allowTikTokPhotoUrls, publicMedia }}
          onPick={(item) => {
            onChange((current) => [...current, item]);
            setInLibrary((ids) => [...ids, item.localId]);
          }}
          onClose={() => setPicking(false)}
        />
      ) : null}
      {publicMedia ? (
        <FieldGroup
          legend={t("Media from a web address")}
          disabled={disabled || busy || atCarouselLimit}
          description={disabledReason ?? t("One post takes up to 20 images and videos.")}
          descriptionVisible
        >
          <Select
            label={t("Media type")}
            value={remoteKind}
            disabled={disabled || busy || atCarouselLimit}
            options={[
              { value: "image", label: t("Image") },
              { value: "video", label: t("Video") },
            ]}
            onValueChange={(value) => setRemoteKind(value === "video" ? "video" : "image")}
          />
          <TextField
            label={t("Public media URL")}
            type="url"
            maxLength={2048}
            value={address}
            error={urlError}
            onChange={(event) => {
              setAddress(event.target.value);
              setUrlError(undefined);
            }}
          />
          <Button
            size="sm"
            className="content-action"
            disabled={!address.trim()}
            onClick={addPublicMedia}
          >
            {t("Attach media URL")}
          </Button>
        </FieldGroup>
      ) : null}
      {allowTikTokPhotoUrls ? (
        <>
          <TextField
            label={t("TikTok photo URL")}
            description={t("Use photo URLs on a TikTok-verified domain or URL prefix.")}
            type="url"
            value={photoUrl}
            disabled={disabled || busy || media.length >= 4}
            error={photoUrlError}
            onChange={(event) => {
              setPhotoUrl(event.target.value);
              setPhotoUrlError(undefined);
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            className="content-action"
            disabled={disabled || busy || media.length >= 4 || !photoUrl.trim()}
            disabledReason={
              disabled || busy
                ? t("Wait for the current action to finish.")
                : media.length >= 4
                  ? t("A TikTok photo post can have at most 4 photos.")
                  : t("Enter a photo URL first.")
            }
            onClick={addTikTokPhotoUrl}
          >
            {t("Add")}
          </Button>
        </>
      ) : null}
      {media.length ? (
        <ul className="content-media-list">
          {media.map((item) => (
            <Text as="li" size="secondary" tone="inherit" leading="inherit" key={item.localId}>
              <Text as="span" size="inherit" tone="inherit" leading="inherit" truncate>
                {item.name}
              </Text>
              {inLibrary.includes(item.localId) ? (
                <Text size="caption" tone="muted">
                  {t("In library")}
                </Text>
              ) : (
                <Button
                  variant="ghost"
                  size="xs"
                  loading={saving.is(item.localId)}
                  disabled={disabled || busy}
                  disabledReason={disabledReason ?? t("Wait for the current action to finish.")}
                  aria-label={t("Add {p0} to library", { p0: item.name })}
                  onClick={() => addToLibrary(item)}
                >
                  {t("Add to library")}
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                label={t("Remove {p0}", { p0: item.name })}
                disabled={disabled || busy}
                disabledReason={t("Wait for the current action to finish.")}
                onClick={() => remove(item)}
              >
                <X className="icon-sm" aria-hidden />
              </Button>
            </Text>
          ))}
        </ul>
      ) : null}
      {libraryError ? (
        <InlineError details={libraryError}>
          {t("The file could not be added to the library.")}
        </InlineError>
      ) : null}
      {media.map((item) =>
        item.media.kind === "document" ? (
          <TextField
            key={item.localId}
            label={t("Document title")}
            required
            maxLength={58}
            disabled={disabled || busy}
            value={item.media.title ?? ""}
            onChange={(event) =>
              onChange((current) =>
                current.map((other) =>
                  other.localId === item.localId
                    ? { ...other, media: { ...other.media, title: event.target.value } }
                    : other,
                ),
              )
            }
          />
        ) : null,
      )}
    </div>
  );
}
