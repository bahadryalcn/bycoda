import { errorText } from "../../../shared/lib/errors";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { Check, Copy, ExternalLink, FolderOpen } from "../../../shared/ui/icons";
import { ImageLightbox } from "../../../shared/ui/ImageLightbox";
import { MediaToolbarButton } from "../../../shared/ui/MediaToolbar";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { lazySurface } from "../../../shared/ui/lazySurface";
import { copyText } from "../../../platform/tauri/clipboard";
import { basename, revealPath } from "../../../platform/tauri/fs";
import { useLocalExplorerPath } from "../../../shared/hooks/useLocalExplorerPath";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { resolveFileOpenRequest } from "../../files/public/fileIndex";
import { mediaKind } from "../../files/public/mediaPreview";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { openTranscriptImage } from "../model/transcriptImageBytes";

/** Image formats a transcript file click previews in a dialog before any tab opens. */
const PREVIEW_IMAGE = /\.(?:png|jpe?g|gif|webp|svg|avif|bmp)$/i;

const MediaView = lazySurface(
  async () => ({
    default: (await import("../../files").then((entry) => entry.loadMediaView())).MediaView,
  }),
  { fallback: <SurfaceLoading /> },
);

export function isTranscriptImagePath(path: string): boolean {
  return PREVIEW_IMAGE.test(path.trim());
}

function isTranscriptMediaPath(path: string): boolean {
  return isTranscriptImagePath(path) || mediaKind(path) !== null;
}

function comparablePath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^\.\//, "");
}

/** A message's inline path (often relative) names the file the click opened (often resolved). */
function namesSameFile(inline: string, opened: string): boolean {
  const a = comparablePath(inline);
  const b = comparablePath(opened);
  return a === b || b.endsWith(`/${a}`);
}

export type TranscriptMediaList = { items: string[]; index: number };

/**
 * The previewable media (images, videos, audio) of the one message holding `from`, in
 * reading order, with the opened `target` at its place. Media outside that message never
 * joins the list; a target the message does not show inline opens alone.
 */
export function messageMediaList(from: Element | null, target: string): TranscriptMediaList {
  const message = from?.closest("[data-selectable-agent-response]");
  const inline = message
    ? [
        ...new Set(
          [...message.querySelectorAll("[data-local-media]")].map(
            (element) => element.getAttribute("data-local-media") ?? "",
          ),
        ),
      ].filter(isTranscriptMediaPath)
    : [];
  const index = inline.findIndex((path) => namesSameFile(path, target));
  if (index < 0) return { items: [target], index: 0 };
  inline[index] = target;
  return { items: inline, index };
}

/**
 * Images, videos and audio that a transcript opens go to the media dialog first, where
 * Left/Right step through the other media of the same message. Other files follow the
 * caller's file routing. Ctrl/Cmd+click skips the dialog. The transcript root reports each
 * click's modifiers and target through `noteClick` (capture phase, before the row's own
 * handler runs), because the file handlers receive only a path.
 */
export function useTranscriptImageOpen(
  cwd: string | undefined,
  onOpenFile: ((path: string) => void) | undefined,
  sessionId?: string,
) {
  const [opened, setOpened] = useState<(TranscriptMediaList & { sessionId?: string }) | null>(null);
  const list = opened?.sessionId === sessionId ? opened : null;
  const directUntil = useRef(0);
  const clicked = useRef<Element | null>(null);
  const openTarget = useStableCallback((target: string, ...rest: unknown[]) => {
    if (!isTranscriptMediaPath(target) || performance.now() < directUntil.current) {
      // Markdown links also pass editor navigation: forward everything unchanged.
      (onOpenFile as (...args: unknown[]) => void)(target, ...rest);
      return;
    }
    setOpened({ ...messageMediaList(clicked.current, target), sessionId });
  });
  const open = onOpenFile ? openTarget : undefined;
  const noteClick = useStableCallback(
    (event: { ctrlKey: boolean; metaKey: boolean; target?: EventTarget | null }) => {
      // Markdown links resolve their path asynchronously, so the modifier stays valid for a moment.
      directUntil.current = event.ctrlKey || event.metaKey ? performance.now() + 1000 : 0;
      clicked.current = event.target instanceof Element ? event.target : null;
    },
  );
  const path = list?.items[list.index];
  const preview: ReactNode =
    list && path !== undefined && onOpenFile ? (
      <TranscriptImagePreview
        key={sessionId}
        path={path}
        cwd={cwd}
        sessionId={sessionId}
        navigation={
          list.items.length > 1
            ? {
                index: list.index,
                count: list.items.length,
                onNavigate: (index) => setOpened({ ...list, index }),
              }
            : undefined
        }
        onClose={() => setOpened(null)}
        onOpenTab={() => onOpenFile(path)}
      />
    ) : null;
  return { open, noteClick, preview };
}

type LoadState =
  | { status: "loading" }
  /** `url` is the image's blob URL, or a player's resolved file path. */
  | { status: "ready"; url: string }
  | { status: "error"; detail?: string; file: string };

type ImageLoad = { signal: AbortSignal; release?: () => void };

/**
 * Resolves the file and, for an image, reads and decodes it; a video or audio file is
 * streamed by its player instead. Lives outside the component so its `try` stays out of
 * render code.
 */
async function loadTranscriptImage(
  load: ImageLoad,
  path: string,
  cwd: string | undefined,
  sessionId: string | undefined,
  player: boolean,
  setResolved: (file: string) => void,
  setState: (state: LoadState) => void,
): Promise<void> {
  let file = path;
  try {
    file = cwd ? await resolveFileOpenRequest(cwd, path) : path;
    if (load.signal.aborted) return;
    setResolved(file);
    if (player) {
      setState({ status: "ready", url: file });
      return;
    }
    const image = await openTranscriptImage(file, cwd, sessionId, load.signal, { fresh: true });
    if (load.signal.aborted) {
      image?.release();
      return;
    }
    if (!image) {
      setState({ status: "error", file });
      return;
    }
    load.release = image.release;
    setState({ status: "ready", url: image.url });
  } catch (reason) {
    if (load.signal.aborted) return;
    const detail = errorText(reason);
    setState({ status: "error", file, detail });
  }
}

/**
 * The shared media dialog for one transcript file: zoom and pan come from `ImageLightbox`,
 * videos and audio play in the existing player (closing unmounts and pauses it); this adds
 * the file actions (reveal, open in a tab, copy path) and the honest unreadable state.
 */
export function TranscriptImagePreview({
  path,
  cwd,
  sessionId,
  navigation,
  onClose,
  onOpenTab,
}: {
  path: string;
  cwd: string | undefined;
  sessionId?: string;
  navigation?: { index: number; count: number; onNavigate: (index: number) => void };
  onClose: () => void;
  onOpenTab: () => void;
}) {
  const t = useT();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [resolved, setResolved] = useState(path);
  // Stepping to another file starts from its own loading state, never the previous file's.
  const [shown, setShown] = useState(path);
  if (shown !== path) {
    setShown(path);
    setState({ status: "loading" });
    setResolved(path);
  }
  const player = mediaKind(path) !== null;
  const reveal = useCopyFeedback({ resetKeys: [path] });
  const copied = useCopyFeedback({ resetKeys: [path] });

  useEffect(() => {
    // Loads the shown file and releases its URL when the preview changes or closes.
    const controller = new AbortController();
    const load: ImageLoad = { signal: controller.signal };
    void loadTranscriptImage(load, path, cwd, sessionId, player, setResolved, setState);
    return () => {
      controller.abort();
      load.release?.();
    };
  }, [cwd, path, sessionId, player, attempt]);

  const remote = resolved.startsWith(REMOTE_PATH_PREFIX) || !!cwd?.startsWith(REMOTE_PATH_PREFIX);
  const localRevealPath = useLocalExplorerPath(resolved);
  const canReveal = !remote || (resolved.startsWith(REMOTE_PATH_PREFIX) && !!localRevealPath);
  const revealLabel = IS_MAC
    ? t("Reveal in Finder")
    : IS_WIN
      ? t("Reveal in File Explorer")
      : t("Open containing folder");
  const name = basename(path);

  const actions = (
    <>
      <MediaToolbarButton
        label={
          canReveal
            ? revealLabel
            : t("Only files on this computer can be shown in the file manager.")
        }
        tooltip={
          canReveal
            ? revealLabel
            : t("Only files on this computer can be shown in the file manager.")
        }
        disabled={!canReveal || reveal.pending}
        onClick={() => reveal.copy(() => revealPath(resolved))}
      >
        <FolderOpen className="icon-sm" aria-hidden />
      </MediaToolbarButton>
      <MediaToolbarButton
        label={t("Open in new tab")}
        onClick={() => {
          onClose();
          // After the dialog's focus return, so the opened tab keeps the focus.
          window.setTimeout(onOpenTab, 0);
        }}
      >
        <ExternalLink className="icon-sm" aria-hidden />
      </MediaToolbarButton>
      <MediaToolbarButton
        label={t("Copy path")}
        disabled={copied.pending}
        onClick={() => copied.copy(() => copyText(resolved))}
      >
        {copied.copied ? (
          <Check className="icon-sm" aria-hidden />
        ) : (
          <Copy className="icon-sm" aria-hidden />
        )}
      </MediaToolbarButton>
    </>
  );
  const failure = reveal.failed
    ? t("Could not open the containing folder: {p0}", { p0: reveal.error ?? "" })
    : copied.failed
      ? t("Could not copy. Try again.")
      : undefined;

  return (
    <ImageLightbox
      src={state.status === "ready" && !player ? state.url : ""}
      resetKey={path}
      alt={name}
      navigation={navigation}
      stage={
        player && state.status === "ready" ? (
          <div
            {...surfaceAttributes(
              { frame: "card", radius: "card" },
              "h-full w-full max-w-[80rem] overflow-hidden",
            )}
          >
            <MediaView key={state.url} path={state.url} />
          </div>
        ) : undefined
      }
      loading={state.status === "loading"}
      error={
        state.status !== "error"
          ? undefined
          : state.detail === undefined
            ? t("{p0} is not a readable image.", { p0: basename(state.file) })
            : t("Could not read {p0}: {p1}", { p0: basename(state.file), p1: state.detail })
      }
      notice={failure}
      actions={actions}
      onRetry={() => {
        setState({ status: "loading" });
        setAttempt((value) => value + 1);
      }}
      onClose={onClose}
    />
  );
}
