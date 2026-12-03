import { OverflowTooltip, Tooltip } from "./Tooltip";
import { useT } from "../i18n";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../lib/layers";
import { ChevronLeft, ChevronRight, ImagePlus, Maximize2, Minus, Plus, X } from "./icons";
import { OverlayMenuLayer, OverlayParent, useOverlay } from "./overlay";
import { useImageZoom } from "../hooks/useImageZoom";
import { ImageCompare } from "./ImageCompare";
import { Button } from "./Button";
import { InlineError, InlineMessage } from "./InlineError";
import { Spinner } from "./Spinner";
import { MediaToolbar, MediaToolbarButton } from "./MediaToolbar";
import { usePointContextMenu, type ContextMenuActions } from "./ContextMenu";

type Props = {
  src: string;
  alt: string;
  onClose: () => void;
  /** Icon actions for the header (`MediaToolbarButton`s), shown beside Close. */
  actions?: ReactNode;
  /** Context actions for the image stage. The menu is a child of the preview overlay. */
  contextActions?: ContextMenuActions;
  /** The image is still being read; `src` may be empty. The dialog opens at once and keeps its focus return. */
  loading?: boolean;
  /** The image cannot be shown: this message replaces the stage. `actions` stay available. */
  error?: string;
  /** A failed header action (for example Reveal): shown under the stage while the image stays open. */
  notice?: string;
  /** Offered with `error` as Retry. */
  onRetry?: () => void;
  /**
   * The image element failed to load `src`. When given, the caller owns recovery (reload, or
   * `error`) and the viewer shows its loading state meanwhile instead of its own failure.
   */
  onImageError?: (src: string) => void;
  /** Reset key when `src` is not the image's identity (it changes from empty to a loaded URL). */
  resetKey?: string;
  /**
   * Sibling media (for example one message's images, videos and audio): side arrows and
   * Left/Right step through them, wrapping at the ends, and the header shows the position.
   * The dialog stays open while stepping, so focus and its return are kept.
   */
  navigation?: { index: number; count: number; onNavigate: (index: number) => void };
  /** Replaces the image stage with another viewer (a video or audio player); zoom and compare are hidden. */
  stage?: ReactNode;
};

/** Focus targets that use Left/Right themselves; the viewer does not step media from them. */
const OWN_ARROWS =
  "input, textarea, select, audio, video, [contenteditable=true], [role=slider], [data-handle]";

/**
 * Vector images often declare a tiny intrinsic size (a 24 px icon), so they open fitted to
 * the stage instead of at that size. Callers pass the file name as `alt`.
 */
export function fittedVectorWidth(
  alt: string,
  natural: { width: number; height: number } | null,
): string | undefined {
  if (!natural || natural.width <= 0 || natural.height <= 0 || !/\.svg$/i.test(alt)) return;
  return `min(100cqw, calc(100cqh * ${natural.width / natural.height}))`;
}

/**
 * Modal image preview. Keyboard scope, Escape, inert background and focus return belong to
 * `useOverlay` (one overlay stack); the viewer owns only zoom, the compare state and the
 * load-failure recovery. View, compare and failed are mutually exclusive stage states.
 * @group media
 * @use Enlarging an attachment or generated image, with zoom and pan, or comparing two local images; stepping through one message's media with `navigation` and `stage`.
 * @avoid Drawing on an image: ImageAnnotationCanvas. Non-image files or generic dialogs: Modal.
 */
export function ImageLightbox({
  src,
  alt,
  onClose,
  actions,
  contextActions,
  loading = false,
  error,
  notice,
  onRetry,
  onImageError,
  resetKey,
  navigation,
  stage,
}: Props) {
  const t = useT();
  const contextMenu = usePointContextMenu(contextActions);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [comparison, setComparison] = useState<{
    url: string;
    name: string;
  } | null>(null);
  const [compareError, setCompareError] = useState(false);
  const [natural, setNatural] = useState<{
    width: number;
    height: number;
  } | null>(null);
  // `src` whose element finished loading; until then the stage shows the loading status.
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  // A different image starts clean (load failure, retry attempt, comparison). The dialog itself
  // stays mounted so stepping between media keeps its overlay entry and focus return.
  const identity = resetKey ?? src;
  const [shown, setShown] = useState(identity);
  if (shown !== identity) {
    setShown(identity);
    setFailed(false);
    setAttempt(0);
    setComparison(null);
    setCompareError(false);
    setNatural(null);
    setLoadedSrc(null);
  }
  const decoding = !!src && loadedSrc !== src;
  const vectorWidth = fittedVectorWidth(alt, natural);
  const viewportRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const hasStage = !!stage;
  const unavailable = !loading && !!error;
  const viewing = !failed && !comparison && !loading && !unavailable && !hasStage;
  const stepping = navigation && navigation.count > 1 ? navigation : undefined;
  const step = (delta: number) => {
    if (stepping) stepping.onNavigate((stepping.index + delta + stepping.count) % stepping.count);
  };
  const imageZoom = useImageZoom(viewportRef, src, viewing);
  const zoomed = Math.abs(imageZoom.value.scale - 1) > 0.005;
  // Stage changes can remove the focused View or Retry control. Keep keyboard focus in the viewer
  // while it loads, then hand it to the stage so Escape stays in the dialog's overlay scope.
  const wasLoading = useRef(loading);
  useLayoutEffect(() => {
    const finished = wasLoading.current && !loading;
    wasLoading.current = loading;
    const focused = document.activeElement;
    // The image viewport can be reused as an unfocusable error container after a decode error.
    if (!failed && focused && focused !== document.body) {
      if (!finished || !dialogRef.current?.contains(focused)) return;
    }
    (viewportRef.current ?? stageRef.current ?? retryRef.current ?? closeRef.current)?.focus({
      preventScroll: true,
    });
  }, [failed, loading, unavailable, hasStage]);
  useEffect(
    () => () => {
      if (comparison) URL.revokeObjectURL(comparison.url);
    },
    [comparison],
  );
  // The stage control (viewport, compare divider or Retry) takes initial focus, before the Close button.
  const overlayId = useOverlay(
    dialogRef,
    true,
    onClose,
    true,
    "[data-lightbox-focus], [data-handle]",
  );

  const stopComparison = () => {
    setComparison(null);
    setCompareError(false);
  };

  return createPortal(
    // Tooltips and menus opened inside the viewer are its children: they stack above it and stay
    // inside the modal's keyboard and inert scope.
    <OverlayMenuLayer.Provider value={LAYER.dialogPopover}>
      <OverlayParent.Provider value={overlayId}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={
            stage ? t("Preview {p0}", { p0: alt }) : t("Image preview: {p0}", { p0: alt })
          }
          data-modal-layer="media"
          className="fixed inset-0 flex flex-col gap-3 p-4 max-[520px]:p-2"
          style={{ zIndex: LAYER.dialog }}
          onKeyDown={(event) => {
            if (
              !stepping ||
              (event.key !== "ArrowLeft" && event.key !== "ArrowRight") ||
              event.defaultPrevented ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              (event.target instanceof Element && event.target.closest(OWN_ARROWS))
            )
              return;
            event.preventDefault();
            step(event.key === "ArrowLeft" ? -1 : 1);
          }}
          onMouseDown={(event) => {
            event.stopPropagation();
            if (event.target === event.currentTarget) onClose();
          }}
          onClick={(event) => event.stopPropagation()}
        >
          {/* The shared modal scrim, behind the viewer controls (they keep the media-on-dark ink). */}
          <div
            aria-hidden="true"
            className="modal-backdrop pointer-events-none absolute inset-0 -z-10"
          />
          <div className="flex shrink-0 items-center justify-between gap-3">
            <OverflowTooltip label={alt}>
              <p className="text-ui-secondary text-on-solid min-w-0 flex-1 truncate">{alt}</p>
            </OverflowTooltip>
            {stepping ? (
              <span className="text-ui-caption text-on-solid shrink-0 tabular-nums">
                {t("{p0} of {p1}", { p0: stepping.index + 1, p1: stepping.count })}
              </span>
            ) : null}
            <MediaToolbar label={t("Image actions")} className="shrink-0">
              {actions}
              <MediaToolbarButton
                ref={closeRef}
                type="button"
                label={t("Close image preview")}
                aria-keyshortcuts="Escape"
                onClick={onClose}
              >
                <X className="icon-sm" strokeWidth={1.75} />
              </MediaToolbarButton>
            </MediaToolbar>
          </div>
          <div className="flex min-h-0 min-w-0 flex-1 items-center gap-2">
            {stepping ? (
              <MediaToolbarButton
                type="button"
                label={t("Previous")}
                shortcut="Left"
                aria-keyshortcuts="ArrowLeft"
                className="shrink-0"
                onClick={() => step(-1)}
              >
                <ChevronLeft className="icon-sm" aria-hidden />
              </MediaToolbarButton>
            ) : null}
            <div className="relative flex h-full min-h-0 min-w-0 flex-1 items-center justify-center">
              {loading ? (
                <div
                  role="status"
                  className="text-ui-secondary text-on-solid flex items-center gap-2"
                >
                  <Spinner size="sm" />
                  <p>{t("Loading image preview…")}</p>
                </div>
              ) : unavailable ? (
                <div className="flex max-w-[40rem] flex-col items-center gap-3 text-center">
                  <InlineError overlay details={error} />
                  {onRetry ? (
                    <Button
                      ref={retryRef}
                      data-lightbox-focus=""
                      variant="secondary"
                      onClick={onRetry}
                    >
                      {t("Retry")}
                    </Button>
                  ) : null}
                </div>
              ) : stage ? (
                <div
                  ref={stageRef}
                  tabIndex={-1}
                  data-lightbox-focus=""
                  className="flex h-full w-full min-h-0 min-w-0 items-center justify-center outline-none"
                >
                  {stage}
                </div>
              ) : failed ? (
                <div className="flex flex-col items-center gap-3 text-center">
                  <InlineError overlay>{t("Preview unavailable. Try again.")}</InlineError>
                  <Button
                    ref={retryRef}
                    data-lightbox-focus=""
                    variant="secondary"
                    onClick={() => {
                      setFailed(false);
                      setLoadedSrc(null);
                      setAttempt((value) => value + 1);
                      onRetry?.();
                    }}
                  >
                    {t("Retry")}
                  </Button>
                </div>
              ) : comparison ? (
                <ImageCompare
                  key={comparison.url}
                  className="h-full max-w-[80rem]"
                  before={
                    <img
                      src={src}
                      alt={alt}
                      style={{
                        objectFit: "contain",
                        background: "var(--ui-image-backdrop)",
                      }}
                      draggable={false}
                    />
                  }
                  after={
                    <img
                      src={comparison.url}
                      alt={comparison.name}
                      style={{
                        objectFit: "contain",
                        background: "var(--ui-image-backdrop)",
                      }}
                      draggable={false}
                      onError={() => setCompareError(true)}
                    />
                  }
                  labels={[alt, comparison.name]}
                  aspectRatio="auto"
                />
              ) : (
                <div
                  ref={viewportRef}
                  tabIndex={0}
                  data-lightbox-focus=""
                  role="group"
                  aria-label={t("Image preview: {p0}", { p0: alt })}
                  className="grid h-full w-full min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center overflow-clip [container-type:size] focus-visible:outline-offset-[-2px]"
                  {...imageZoom.bindings}
                  {...contextMenu.trigger}
                  onClick={(event) => {
                    if (event.target === event.currentTarget && !imageZoom.consumeClick())
                      onClose();
                  }}
                >
                  {contextMenu.menu}
                  {decoding ? (
                    <div
                      role="status"
                      className="text-ui-secondary text-on-solid pointer-events-none col-start-1 row-start-1 flex items-center gap-2"
                    >
                      <Spinner size="sm" />
                      <p>{t("Loading image preview…")}</p>
                    </div>
                  ) : null}
                  <img
                    key={attempt}
                    src={src}
                    alt={alt}
                    draggable={false}
                    onError={() => {
                      if (onImageError) onImageError(src);
                      else setFailed(true);
                    }}
                    onLoad={(event) => {
                      setLoadedSrc(event.currentTarget.getAttribute("src"));
                      setNatural({
                        width: event.currentTarget.naturalWidth,
                        height: event.currentTarget.naturalHeight,
                      });
                    }}
                    className={`col-start-1 row-start-1 max-h-full max-w-full select-none object-contain ${decoding ? "invisible" : ""}`}
                    style={{
                      ...imageZoom.style,
                      background: "var(--ui-image-backdrop)",
                      ...(vectorWidth ? { width: vectorWidth, height: "auto" } : {}),
                    }}
                  />
                </div>
              )}
            </div>
            {stepping ? (
              <MediaToolbarButton
                type="button"
                label={t("Next")}
                shortcut="Right"
                aria-keyshortcuts="ArrowRight"
                className="shrink-0"
                onClick={() => step(1)}
              >
                <ChevronRight className="icon-sm" aria-hidden />
              </MediaToolbarButton>
            ) : null}
          </div>
          {compareError || notice ? (
            <InlineMessage
              overlay
              tone={compareError ? "danger" : "info"}
              live="assertive"
              className="shrink-0 justify-center text-center"
            >
              {compareError ? t("Preview unavailable. Try again.") : notice}
            </InlineMessage>
          ) : null}
          <div className="flex shrink-0 flex-wrap items-center justify-center gap-2">
            {viewing ? (
              <MediaToolbar label={t("Zoom")}>
                <MediaToolbarButton label={t("Zoom out")} onClick={() => imageZoom.zoom(1 / 1.5)}>
                  <Minus className="icon-sm" aria-hidden />
                </MediaToolbarButton>
                <Tooltip label={t("Zoom level")} asChild>
                  <span
                    aria-live="polite"
                    className="text-ui-caption text-on-solid min-w-[3.25rem] text-center tabular-nums"
                  >
                    {Math.round(imageZoom.value.scale * 100)}%
                  </span>
                </Tooltip>
                <MediaToolbarButton label={t("Zoom in")} onClick={() => imageZoom.zoom(1.5)}>
                  <Plus className="icon-sm" aria-hidden />
                </MediaToolbarButton>
                <MediaToolbarButton
                  label={t("Reset zoom")}
                  disabled={!zoomed}
                  onClick={() => imageZoom.reset()}
                >
                  <Maximize2 className="icon-sm" aria-hidden />
                </MediaToolbarButton>
              </MediaToolbar>
            ) : null}
            <input
              ref={pickerRef}
              type="file"
              accept="image/*"
              aria-hidden="true"
              tabIndex={-1}
              className="sr-only"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (!file) return;
                if (!file.type.startsWith("image/")) {
                  setCompareError(true);
                  return;
                }
                setCompareError(false);
                setComparison({ url: URL.createObjectURL(file), name: file.name });
              }}
            />
            {loading || unavailable || failed || stage ? null : (
              <Button
                variant="secondary"
                startIcon={<ImagePlus className="icon-sm" aria-hidden />}
                onClick={() => pickerRef.current?.click()}
              >
                {t("Compare with image")}
              </Button>
            )}
            {comparison ? (
              <Button variant="secondary" onClick={stopComparison}>
                {t("Stop comparison")}
              </Button>
            ) : null}
          </div>
        </div>
      </OverlayParent.Provider>
    </OverlayMenuLayer.Provider>,
    document.body,
  );
}
