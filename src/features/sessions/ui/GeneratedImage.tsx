import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Button } from "../../../shared/ui/Button";
import { useT } from "../../../shared/i18n";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { readBinaryFile, saveFileCopy } from "../../../platform/tauri/fs";
import { bytesToBase64, decodeBase64 } from "../../../shared/lib/base64";
import { errorText } from "../../../shared/lib/errors";
import { observeResize } from "../../../shared/lib/observeResize";
import { Download } from "../../../shared/ui/icons";
import { formatFileSize, sniffImageMime } from "../../files/public/filePreviewMetadata";
import { ImageLightbox } from "../../../shared/ui/ImageLightbox";
import {
  isKnownMissingImagePath,
  isMissingImageError,
  rememberMissingImagePath,
} from "../model/transcriptImageBytes";
import type { GeneratedImageMeta, ImageGenerationMeta } from "../model/session";
import { useNearViewport } from "./useNearViewport";

// Images start loading well before they scroll into view so their final height
// is settled by then; the last measured height is reused after a remount.
const NEAR_MARGIN_PX = 1000;
const knownHeights = new Map<string, number>();
const KNOWN_HEIGHT_LIMIT = 200;

/**
 * Keeps the visible transcript still when this image changes height entirely
 * above the viewport (scroll anchoring is disabled on the transcript).
 */
function useAboveViewportCompensation(
  ref: { current: HTMLElement | null },
  key: string,
  gallery: boolean,
) {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- observes image container height changes to keep transcript scroll steady when above the viewport
  useEffect(() => {
    const element = ref.current;
    if (gallery || !element) return;
    let previous = element.offsetHeight;
    return observeResize(element, () => {
      const height = element.offsetHeight;
      const delta = height - previous;
      const oldBottom = element.getBoundingClientRect().top + previous;
      const measured = previous > 0 && height > 0;
      previous = height;
      if (!measured) return; // hidden panes collapse to 0; reveals restore scroll themselves
      if (element.querySelector("img")) {
        knownHeights.delete(key);
        knownHeights.set(key, height);
        if (knownHeights.size > KNOWN_HEIGHT_LIMIT)
          knownHeights.delete(knownHeights.keys().next().value!);
      }
      const scroller = element.closest<HTMLElement>(".agent-transcript");
      // useTurnScrollAnchor holds the reader's place in every turn that is not virtualized.
      const turn = element.closest<HTMLElement>("[data-transcript-turn]");
      const turnCompensated = turn != null && turn.dataset.transcriptVirtualizedTurn !== "true";
      if (
        delta !== 0 &&
        scroller &&
        !turnCompensated &&
        oldBottom <= scroller.getBoundingClientRect().top
      )
        scroller.scrollTop += delta;
    });
  }, [ref, key, gallery]);
}

/** The session reader (remote Host) wins over a local path, like the preview. */
function readImageBytes(image: GeneratedImageMeta): Promise<Uint8Array<ArrayBuffer>> {
  return image.data !== undefined || image.loadPreview
    ? Promise.resolve(image.data ?? image.loadPreview!()).then((data) => decodeBase64(data))
    : readBinaryFile(image.path);
}

// Module-level so the try/finally stays out of the component the React Compiler compiles.
async function saveImageCopy(
  image: GeneratedImageMeta,
  update: (saving: boolean, error?: string) => void,
) {
  try {
    update(true);
    // The native dialog picks the destination; bytes are written as data, never opened.
    await saveFileCopy({ name: image.name, data: bytesToBase64(await readImageBytes(image)) });
    update(false);
  } catch (cause) {
    update(false, errorText(cause));
  }
}

type State =
  | { status: "loading" }
  | { status: "ready"; url: string; size: number }
  | { status: "error" };

export function GeneratedImage({
  image,
  generation,
  gallery = false,
}: {
  image?: GeneratedImageMeta;
  generation?: ImageGenerationMeta;
  gallery?: boolean;
}) {
  const t = useT();
  const [state, setState] = useState<State>({ status: "loading" });
  const [measured, setMeasured] = useState<{ url: string; width: number; height: number }>();
  const [open, setOpen] = useState(false);
  const [held, setHeld] = useState<{ owner: string; saving: boolean; error?: string }>();
  // A save result belongs to the image it was started for; a swapped image ignores it.
  const save = held && held.owner === image?.path ? held : { saving: false, error: undefined };
  const [nearBoxRef, near] = useNearViewport<HTMLDivElement>(NEAR_MARGIN_PX);
  const box = useRef<HTMLDivElement | null>(null);
  const attachBox = (element: HTMLDivElement | null) => {
    box.current = element;
    nearBoxRef.current = element;
  };
  useAboveViewportCompensation(box, generation?.itemId ?? image?.path ?? "", gallery);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- loads generated image bytes near viewport and revokes the object URL on release or unmount
  useEffect(() => {
    // Read only after the provider publishes the asset and the frame nears the viewport.
    if (!near || !image) return;
    const readsDisk = image.data === undefined && !image.loadPreview;
    if (readsDisk && isKnownMissingImagePath(image.path)) {
      setState({ status: "error" });
      return;
    }
    let cancelled = false;
    let created: string | null = null;
    setState({ status: "loading" });
    void readImageBytes(image).then(
      (bytes) => {
        if (cancelled) return;
        const mime = sniffImageMime(bytes);
        if (!mime) {
          setState({ status: "error" });
          return;
        }
        created = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setState({ status: "ready", url: created, size: bytes.byteLength });
      },
      (reason: unknown) => {
        if (readsDisk && isMissingImageError(reason)) rememberMissingImagePath(image.path);
        if (!cancelled) setState({ status: "error" });
      },
    );
    return () => {
      cancelled = true;
      if (created) {
        // Hibernating or unmounting drops the blob and the decoded bitmap with it.
        URL.revokeObjectURL(created);
        setState({ status: "loading" });
      }
    };
  }, [near, image?.path, image?.data, image?.loadPreview]);

  const ready = image && state.status === "ready";
  const alt = image?.alt || image?.name || "";
  const activeMeasured =
    ready && measured?.url === state.url && measured.width > 0 && measured.height > 0
      ? measured
      : undefined;
  const aspectRatio = activeMeasured
    ? activeMeasured.width / activeMeasured.height
    : generation?.aspectRatio;
  const frameStyle =
    !gallery && (aspectRatio !== undefined || activeMeasured)
      ? ({
          ...(aspectRatio !== undefined ? { "--generated-image-aspect": aspectRatio } : {}),
          ...(activeMeasured
            ? { "--generated-image-natural-width": `${activeMeasured.width}px` }
            : {}),
        } as CSSProperties)
      : undefined;
  const fillFrame = Boolean(generation || gallery || activeMeasured);
  const loadingHeight =
    !gallery && !generation && image && state.status === "loading"
      ? knownHeights.get(image.path)
      : undefined;
  return (
    <div
      ref={attachBox}
      className="min-w-0 min-h-(--generated-image-loading-height)"
      style={
        loadingHeight === undefined
          ? undefined
          : ({ "--generated-image-loading-height": `${loadingHeight}px` } as CSSProperties)
      }
    >
      {generation?.status === "stopped" ? (
        <InlineMessage tone="neutral">{t("Stopped")}</InlineMessage>
      ) : generation?.status === "failed" ? (
        <InlineError>{t("Could not generate image.")}</InlineError>
      ) : state.status === "error" ? (
        <InlineError>{t("Could not open generated image.")}</InlineError>
      ) : (
        <div className={gallery ? "min-w-0" : "min-w-0 px-4 py-3"}>
          <div
            {...surfaceAttributes(
              { frame: "card", radius: "card" },
              gallery
                ? "relative aspect-video w-full overflow-hidden"
                : generation || activeMeasured
                  ? "relative overflow-hidden"
                  : ready
                    ? "w-fit max-w-full overflow-hidden"
                    : "aspect-video w-[min(100%,32.5rem)] overflow-hidden",
            )}
            data-generated-image-fixed-frame={generation && !gallery ? "" : undefined}
            data-generated-image-fitted-frame={
              !generation && !gallery && activeMeasured ? "" : undefined
            }
            data-generated-image-placeholder={ready ? undefined : ""}
            style={frameStyle}
          >
            {ready ? (
              <Button
                fullWidth
                layout="media"
                label={t("Open {p0} full screen", { p0: image.name })}
                variant="item"
                type="button"
                onClick={() => setOpen(true)}
                className={fillFrame ? "absolute inset-0 max-w-full" : "max-w-full"}
              >
                <img
                  src={state.url}
                  alt={alt}
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  onLoad={(event) => {
                    const width = event.currentTarget.naturalWidth;
                    const height = event.currentTarget.naturalHeight;
                    if (width > 0 && height > 0) setMeasured({ url: state.url, width, height });
                  }}
                  className={
                    fillFrame
                      ? "block size-full object-contain"
                      : "mx-auto block h-auto w-auto max-h-[min(45dvh,22rem)] max-w-full object-contain"
                  }
                />
              </Button>
            ) : generation || gallery ? (
              <Skeleton
                delay={false}
                label={generation?.status === "running" ? t("Generating image…") : undefined}
                className="absolute inset-0"
                placeholder={<SkeletonBar height="100%" className="absolute inset-0" />}
              />
            ) : (
              <Skeleton delay={false} className="h-full w-full" />
            )}
          </div>
          {ready ? (
            <>
              <Text
                as="div"
                size="caption"
                tone="inherit"
                className="mt-1.5 flex min-w-0 items-center gap-2 text-(--transcript-ink-chrome)"
                data-generated-image-caption={generation ? "" : undefined}
              >
                <Text size="inherit" tone="inherit" truncate>
                  {image.name}
                </Text>
                <span>{formatFileSize(state.size)}</span>
                <Button
                  size="sm"
                  iconOnly
                  variant="ghost"
                  type="button"
                  label={t("Save {p0}", { p0: image.name })}
                  disabled={save.saving}
                  loading={save.saving}
                  onClick={() => {
                    if (save.saving) return;
                    const owner = image.path;
                    void saveImageCopy(image, (saving, error) => setHeld({ owner, saving, error }));
                  }}
                >
                  <Download className="icon-sm" strokeWidth={1.5} />
                </Button>
              </Text>
              {save.error ? <InlineError details={save.error} /> : null}
              {open ? (
                <ImageLightbox src={state.url} alt={alt} onClose={() => setOpen(false)} />
              ) : null}
            </>
          ) : generation ? (
            <div className="mt-1.5" data-generated-image-caption />
          ) : null}
        </div>
      )}
    </div>
  );
}
