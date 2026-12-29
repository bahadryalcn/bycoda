import { useCallback, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { bytesToBase64, decodeBase64 } from "../../../../shared/lib/base64";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { socialQueryScope } from "../../model/socialQuery";
import { openExternal } from "../../../../platform/tauri/openExternal";
import {
  openAttachmentCopy,
  type AttachmentInfo,
} from "../../../../platform/tauri/fs/openAttachmentCopy";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { ImageLightbox } from "../../../../shared/ui/ImageLightbox";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import type { CampaignVariant, SocialMedia } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { useUploadPreview } from "./useContentKit";

export type ReviewScope =
  | { campaignId: string }
  | { occurrenceId: string }
  | { draftId: string; accountId: string }
  | { youtubeOperationId: string; accountId: string };
type ReviewInfo = AttachmentInfo & { durationSeconds?: number; thumbnail?: string };
async function privateImage(
  client: SocialClient,
  scope: ReviewScope,
  uploadId: string,
  signal: AbortSignal,
) {
  const input = { ...scope, uploadId };
  const info = await client.request<AttachmentInfo>("programs.media-preview", input);
  if (
    !["image/jpeg", "image/png"].includes(info.mime) ||
    !Number.isSafeInteger(info.size) ||
    info.size <= 0 ||
    info.size > 5 * 1024 ** 2
  )
    throw Error("Image preview unavailable.");
  const bytes = new Uint8Array(info.size);
  for (let offset = 0; offset < info.size;) {
    signal.throwIfAborted();
    const chunk = await client.request<{ data: string; offset: number; length: number }>(
      "programs.media-preview",
      { ...input, version: info.version, offset },
    );
    const next = decodeBase64(chunk.data);
    if (offset !== chunk.offset || !next.length || next.length !== chunk.length)
      throw Error("Invalid image chunk.");
    bytes.set(next, offset);
    offset += next.length;
  }
  return "data:" + info.mime + ";base64," + bytesToBase64(bytes);
}
function files(v: CampaignVariant) {
  return v.media.flatMap((item, index) =>
    item.url && item.uploadId
      ? [
          { item: { ...item, url: undefined }, index },
          { item: { ...item, uploadId: undefined }, index },
        ]
      : [{ item, index }],
  );
}
export function useReviewFiles() {
  const [ready, setReady] = useState<Set<string>>(() => new Set());
  return (scope: ReviewScope, revision: number, v: CampaignVariant) => {
    const attachments = files(v).map(({ item, index }) => {
      const key = JSON.stringify([scope, revision, v.accountId, index, item.uploadId, item.url]);
      return {
        item,
        index,
        key,
        scope,
        inspect: (ok: boolean) =>
          setReady((current) => {
            if (current.has(key) === ok) return current;
            const next = new Set(current);
            if (ok) next.add(key);
            else next.delete(key);
            return next;
          }),
      };
    });
    return { attachments, blocked: attachments.some(({ key }) => !ready.has(key)) };
  };
}
export type ReviewFiles = ReturnType<ReturnType<typeof useReviewFiles>>;
export function fileReviewReason() {
  return t("Check each attachment before approving.");
}

type Props = {
  client: SocialClient;
  scope: ReviewScope;
  item: SocialMedia;
  index: number;
  inspect: (ok: boolean) => void;
};
export function ReviewAttachment(props: Props) {
  if (props.item.kind === "image" && props.item.uploadId) {
    if ("accountId" in props.scope) return <PrivatePicture {...props} id={props.item.uploadId} />;
    return <UploadedPicture {...props} id={props.item.uploadId} />;
  }
  return <FilePreview {...props} src={props.item.url} />;
}
function PrivatePicture({ id, ...props }: Props & { id: string }) {
  const image = useQuery({
    queryKey: [...socialQueryScope(props.client), "approval-file", props.scope, id],
    queryFn: ({ signal }) => privateImage(props.client, props.scope, id, signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return <FilePreview {...props} src={image.data} loading={image.isPending} />;
}
function UploadedPicture({ id, ...props }: Props & { id: string }) {
  const image = useUploadPreview(props.client, id);
  return <FilePreview {...props} src={image.data} loading={image.isPending} />;
}
function replyKind(kind: SocialMedia["kind"]) {
  switch (kind) {
    case "audio":
      return t("Audio");
    case "video":
      return t("Video");
    case "document":
      return t("Document");
    case "image":
      return t("Image");
  }
}
function FilePreview({
  item,
  index,
  client,
  scope,
  src,
  loading,
  inspect,
}: Props & { src?: string; loading?: boolean }) {
  const [failed, setFailed] = useState(false);
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"large" | "open">();
  const [large, setLarge] = useState<ReviewInfo>();
  const [checked, setChecked] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const transfer = useRef<AbortController | null>(null);
  const attachmentRef = useCallback((node: HTMLDivElement | null) => {
    if (!node) transfer.current?.abort();
  }, []);
  const label = item.title || item.alt || large?.name || t("Attachment {p0}", { p0: index + 1 });
  const url = item.url?.startsWith("https://") ? item.url : undefined;
  const preview = !failed && src && item.kind === "image";
  const open = async () => {
    if (transfer.current) return;
    const controller = new AbortController();
    transfer.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      if (item.uploadId) {
        const input = { ...scope, uploadId: item.uploadId };
        const info = await client.request<ReviewInfo>("programs.media-preview", input);
        if (
          item.kind === "video" &&
          info.mime.startsWith("video/") &&
          info.version &&
          Number.isSafeInteger(info.size) &&
          info.size > 1024 ** 3
        ) {
          setLarge(info);
          return;
        }
        if (info.size > 1024 ** 3) {
          setError("large");
          return;
        }
        await openAttachmentCopy(
          info,
          (offset) =>
            client.request("programs.media-preview", { ...input, offset, version: info.version }),
          controller.signal,
        );
      } else if (url) await openExternal(url);
      else throw new Error("No attachment.");
      if (!controller.signal.aborted) {
        setOpened(true);
        inspect(true);
      }
    } catch {
      setError("open");
    } finally {
      transfer.current = null;
      setBusy(false);
    }
  };
  return (
    <div ref={attachmentRef} className="flex min-w-0 items-center gap-3">
      {preview ? (
        <div className={"youtubeOperationId" in scope ? "w-64 max-w-full" : "w-20 shrink-0"}>
          <Button
            variant="item"
            layout="media"
            size="sm"
            aria-label={t("Inspect image {p0}", { p0: index + 1 })}
            onClick={() => setExpanded(true)}
          >
            <img
              className={
                "youtubeOperationId" in scope
                  ? "block max-h-44 w-full object-contain"
                  : "block size-20 object-contain"
              }
              referrerPolicy="no-referrer"
              src={src}
              alt={item.alt || label}
              onLoad={() => inspect(true)}
              onError={() => {
                setFailed(true);
                inspect(opened);
              }}
            />
          </Button>
        </div>
      ) : null}
      {expanded && preview ? (
        <ImageLightbox src={src} alt={label} onClose={() => setExpanded(false)} />
      ) : null}
      <div className="flex min-w-0 flex-col items-start gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Text size="secondary">
            {"draftId" in scope ? <>{replyKind(item.kind)} · </> : null}
            {label}
          </Text>
          {!large && (item.uploadId || url) ? (
            <Button
              variant="secondary"
              size="sm"
              loading={busy}
              loadingLabel={t("Opening…")}
              onClick={() => void open()}
            >
              {t("Open file")}
            </Button>
          ) : null}
          {opened ? (
            <Text size="caption" tone="secondary">
              {t("File opened.")}
            </Text>
          ) : null}
        </div>
        {large ? (
          <div className="flex flex-col gap-1">
            <Text size="secondary">
              {t("{p0} GiB · Too large to open on this computer.", {
                p0: Number((large.size / 1024 ** 3).toFixed(2)),
              })}
            </Text>
            {large.durationSeconds !== undefined ? (
              <Text size="secondary">
                {t("Duration: {p0} seconds", { p0: large.durationSeconds })}
              </Text>
            ) : null}
            {large.thumbnail?.match(/^data:image\/(png|jpeg);base64,/) ? (
              <img className="h-24 object-contain" src={large.thumbnail} alt={label} />
            ) : null}
            <Checkbox
              label={t("I checked this file")}
              checked={checked}
              onChange={(event) => {
                setChecked(event.currentTarget.checked);
                inspect(event.currentTarget.checked);
              }}
            />
          </div>
        ) : null}
        {item.title && item.alt ? <Text size="secondary">{item.alt}</Text> : null}
        {url ? (
          <Text size="caption" tone="secondary">
            {url}
          </Text>
        ) : null}
        {item.kind === "image" && !preview && !loading && !opened ? (
          <Text size="secondary" tone="secondary">
            {t("Preview unavailable.")}
          </Text>
        ) : null}
        {error ? (
          <InlineError>
            {error === "large"
              ? t("This computer can open attachments up to 1 GB.")
              : t("Could not open the file.")}
          </InlineError>
        ) : null}
      </div>
    </div>
  );
}
