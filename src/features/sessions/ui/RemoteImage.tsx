import { useEffect, useState, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { openExternal } from "../../../platform/tauri/openExternal";
import { Button } from "../../../shared/ui/Button";
import { ImageLightbox } from "../../../shared/ui/ImageLightbox";
import { ImageReveal } from "../../../shared/ui/ImageReveal";
import { MediaToolbarButton } from "../../../shared/ui/MediaToolbar";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { ExternalLink } from "../../../shared/ui/icons";
import { fetchRemoteImage, isSuspiciousRemoteImageUrl } from "../model/linkPreview";
import { parseHttpUrl } from "../model/userHttpLink";
import { localMediaFrameStyle } from "./localMediaFrame";
import { useNearViewport } from "./useNearViewport";

const LOAD_MARGIN = 400;
const RELEASE_MARGIN = 2400;
/** 1x1 / 2x2 tracking pixels are dropped back to their plain link instead of rendering invisibly. */
const MIN_VISIBLE_IMAGE_PX = 3;

/**
 * A remote Markdown image (`![alt](https://...)`) rendered inline in a chat reply.
 * Bytes are fetched through the native host when near the viewport so the webview CSP stays
 * narrow. Suspicious URLs (long/sensitive query strings) wait for an explicit click, and
 * tracking pixels or failures fall back to the original link.
 */
export function RemoteImage({
  url,
  alt,
  caption,
  gallery = false,
  fallback,
}: {
  url: string;
  alt?: string;
  caption?: string;
  gallery?: boolean;
  fallback: ReactNode;
}) {
  const t = useT();
  const label = alt?.trim() || url;
  const suspicious = isSuspiciousRemoteImageUrl(url);
  const [approvedUrl, setApprovedUrl] = useState<string>();
  const [source, setSource] = useState<{ url: string; objectUrl: string }>();
  const [failedUrl, setFailedUrl] = useState<string>();
  const [measured, setMeasured] = useState<{ url: string; width: number; height: number }>();
  const [expanded, setExpanded] = useState(false);

  const allowed = !suspicious || approvedUrl === url;
  const objectUrl = source?.url === url ? source.objectUrl : undefined;
  const failed = failedUrl === url;
  const [box, near] = useNearViewport<HTMLSpanElement>(
    LOAD_MARGIN,
    RELEASE_MARGIN,
    `${failed}:${!!objectUrl}:${allowed}`,
  );
  const frame = measured?.url === url ? localMediaFrameStyle(measured) : undefined;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads the remote image through the native host when allowed and near the viewport, revoking its object URL on release or unmount
  useEffect(() => {
    if (!near || failed || !allowed) return;
    let cancelled = false;
    let createdUrl: string | null = null;
    void fetchRemoteImage(url)
      .then(({ bytes, mime }) => {
        if (cancelled) return;
        createdUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setSource({ url, objectUrl: createdUrl });
      })
      .catch(() => {
        if (!cancelled) setFailedUrl(url);
      });
    return () => {
      cancelled = true;
      setSource((current) => (current?.url === url ? undefined : current));
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [near, failed, allowed, url]);

  if (failed) return <>{fallback}</>;

  if (!allowed) {
    const host = parseHttpUrl(url)?.host ?? url;
    return (
      <span
        ref={box}
        data-remote-image={url}
        data-remote-image-gated="true"
        className="my-1 inline-flex items-center gap-2"
      >
        <Button
          variant="chip"
          size="xs"
          motion="none"
          type="button"
          onClick={() => setApprovedUrl(url)}
        >
          {t("Load image ({p0})", { p0: host })}
        </Button>
      </span>
    );
  }

  if (!objectUrl) {
    return (
      <span ref={box} data-remote-image={url} className="inline-flex">
        {fallback}
      </span>
    );
  }

  return (
    <>
      <span
        ref={box}
        data-remote-image={url}
        style={gallery ? undefined : frame}
        {...surfaceAttributes(
          { variant: "card", radius: "popup" },
          `relative ${gallery ? "grid w-full" : `my-2 inline-grid max-w-full align-top${frame ? "" : " aspect-video w-80"}`} grid-cols-[minmax(0,1fr)] overflow-clip`,
        )}
      >
        <Tooltip label={t("Open {p0}", { p0: label })}>
          <Button
            variant="item"
            layout="media"
            controlHeight="fill"
            motion="none"
            fullWidth
            type="button"
            aria-label={label}
            onClick={() => setExpanded(true)}
            className="min-w-0"
          >
            <img
              src={objectUrl}
              alt={alt ?? ""}
              draggable={false}
              decoding="async"
              onLoad={(event) => {
                const width = event.currentTarget.naturalWidth;
                const height = event.currentTarget.naturalHeight;
                if (width < MIN_VISIBLE_IMAGE_PX && height < MIN_VISIBLE_IMAGE_PX) {
                  setFailedUrl(url);
                  return;
                }
                setMeasured({ url, width, height });
              }}
              onError={() => setFailedUrl(url)}
              className={
                gallery
                  ? "block aspect-video w-full object-cover"
                  : "block size-full object-contain"
              }
            />
          </Button>
        </Tooltip>
        <ImageReveal loading={measured?.url !== url} />
        {caption ? (
          <Text size="caption" tone="muted" truncate className="px-2.5 py-1.5">
            {caption}
          </Text>
        ) : null}
      </span>
      {expanded ? (
        <ImageLightbox
          src={objectUrl}
          alt={label}
          onClose={() => setExpanded(false)}
          onImageError={() => {
            setExpanded(false);
            setFailedUrl(url);
          }}
          actions={
            <MediaToolbarButton
              label={t("Open in browser")}
              onClick={() => {
                void openExternal(url).catch(() => {});
              }}
            >
              <ExternalLink className="icon-sm" />
            </MediaToolbarButton>
          }
        />
      ) : null}
    </>
  );
}
