import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { useT } from "../../../shared/i18n";
import { convertFileSrc } from "@tauri-apps/api/core";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { MediaVisibilityContext } from "../../files/public/mediaVisibility";
import {
  prepareLocalFile,
  remoteMediaStreamUrl,
  releaseRemoteMediaLease,
} from "../../../platform/tauri/fs";
import { chatPathInfo } from "../../files/public/chatPathChecks";
import { isForeignOsLocalPath } from "../../files/public/crossMachinePath";
import { FileReferenceStatus } from "../../files/public/FileReference";
import { isImagePath } from "../../files/public/filePreviewMetadata";
import { mediaKind } from "../../files/public/mediaPreview";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { InlineAudio } from "./InlineAudio";
import { InlineVideo } from "./InlineVideo";
import { useNearViewport } from "./useNearViewport";
import { localMediaFrameStyle } from "./localMediaFrame";
import type { Attachment } from "../model/session";
import {
  isKnownMissingImagePath,
  isMissingImageError,
  openTranscriptImage,
  rememberMissingImagePath,
} from "../model/transcriptImageBytes";
import { TranscriptSessionId } from "./TranscriptSessionId";

export function isLocalMediaPath(path: string): boolean {
  if (path.startsWith(REMOTE_PATH_PREFIX)) {
    return (
      Boolean(parseRemotePath(path)?.environmentId) &&
      (isImagePath(path) || mediaKind(path) !== null)
    );
  }
  return (
    !/^[a-z][a-z0-9+.-]*:\/\//i.test(path) &&
    !/^[\\/]{2}/.test(path) &&
    (isImagePath(path) || mediaKind(path) !== null)
  );
}

/**
 * A sent video or audio attachment that plays inline from its file on this computer.
 * shortcut: an attachment read through another host's reader (remote history, uploaded
 * queue files) or held only as pasted bytes stays a chip that opens the media viewer;
 * stream those through the remote media gateway if inline playback is wanted there.
 */
export function inlineMediaAttachmentPath(attachment: Attachment): string | undefined {
  const { path, missing, kind, hostEnvironmentId, loadPreview } = attachment;
  if (!path || missing || kind === "image" || hostEnvironmentId || loadPreview) return undefined;
  return mediaKind(path) && isLocalMediaPath(path) ? path : undefined;
}

/** Same ceiling as `readProjectImage`; a larger local image shows the fallback card instead. */
export const LOCAL_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** Sources load this far from the transcript viewport and are released beyond the wider margin. */
const LOAD_MARGIN = 400;
const RELEASE_MARGIN = 2400;

/**
 * Near-view sources only. Images, videos and audio all get an exact native file grant
 * after the existing file-access decision. Remote images use bounded reads from
 * their Host and release their URL when leaving the viewport margin. An
 * image leaving the wide margin drops its source while the measured box keeps its size.
 */
export function LocalMedia({
  path,
  cwd,
  resolvePath,
  label,
  caption,
  gallery,
  streaming,
  onOpen,
  onContextMenu,
  fallback,
}: {
  path: string;
  cwd?: string;
  resolvePath?: (path: string) => Promise<string>;
  label: string;
  caption?: string;
  gallery?: boolean;
  streaming?: boolean;
  onOpen?: () => void;
  onContextMenu?: (event: MouseEvent) => void;
  fallback: ReactNode;
}) {
  const t = useT();
  const sessionId = useContext(TranscriptSessionId);
  // Source and failure are keyed by the path they belong to, so a late reply or an old
  // failure for a previous path is never shown for the current one.
  const [source, setSource] = useState<{ path: string; localPath: string; url: string }>();
  const [failure, setFailure] = useState<{
    path: string;
    missing?: boolean;
    retryAfterStreaming?: boolean;
  }>();
  const streamingRef = useRef(!!streaming);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- records live streaming state without restarting an already-loaded media fetch when the turn ends
  useLayoutEffect(() => {
    streamingRef.current = !!streaming;
  }, [streaming]);
  const currentSource = source?.path === path ? source : undefined;
  const url = currentSource?.url;
  const failed = failure?.path === path && !(failure.retryAfterStreaming && !streaming);
  const onMediaError = () =>
    setFailure({
      path,
      retryAfterStreaming:
        !!streaming && (currentSource?.localPath ?? path).startsWith(REMOTE_PATH_PREFIX),
    });
  // The fallback card replaces the box, so the box is observed again after a failure ends.
  const [box, near] = useNearViewport<HTMLSpanElement>(LOAD_MARGIN, RELEASE_MARGIN, failed);
  // Intrinsic size reported on load; keyed by path so a new file starts at the placeholder.
  const [measured, setMeasured] = useState<{ path: string; width: number; height: number }>();
  const frame = measured?.path === path ? localMediaFrameStyle(measured) : undefined;
  const kind = mediaKind(path);
  const video = kind === "video";
  const audio = kind === "audio";
  const player = useRef<HTMLMediaElement | null>(null);
  const attachPlayer = (element: HTMLMediaElement | null) => {
    player.current = element;
  };
  const visible = useContext(MediaVisibilityContext);
  const pauseUnlessVisible = (element: HTMLMediaElement) => {
    if (!visible || document.hidden) element.pause();
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- pauses the player when its pane or the window is hidden, and on unmount or source change
  useLayoutEffect(() => {
    const element = player.current;
    const pauseWhenHidden = () => {
      if (!visible || document.hidden) element?.pause();
    };
    pauseWhenHidden();
    document.addEventListener("visibilitychange", pauseWhenHidden);
    return () => {
      element?.pause();
      document.removeEventListener("visibilitychange", pauseWhenHidden);
    };
  }, [visible, url]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- prepares the local media source near view and aborts a stale run on path change or release
  useEffect(() => {
    // Prepares the source for this exact path while it is near view. The cleanup aborts
    // the run (path change, release, hidden Activity pane, unmount), so a late reply
    // never publishes into a newer scope.
    if (!near || failed || !isLocalMediaPath(path)) return;
    const controller = new AbortController();
    const maxBytes = kind ? undefined : LOCAL_IMAGE_MAX_BYTES;
    let releaseMedia: (() => void) | undefined;
    // Kept outside the try block: the React Compiler cannot compile value blocks inside one.
    const fail = async (resolved: string | undefined, reason?: unknown) => {
      if (controller.signal.aborted) return;
      const retryAfterStreaming =
        streamingRef.current && !!resolved?.startsWith(REMOTE_PATH_PREFIX);
      let missing = false;
      if (resolved && !retryAfterStreaming) {
        if (!kind && isMissingImageError(reason)) {
          missing = true;
          rememberMissingImagePath(resolved);
        } else {
          missing = !!(await chatPathInfo(resolved)).missing;
          if (!kind && missing) rememberMissingImagePath(resolved);
        }
      }
      if (!controller.signal.aborted) setFailure({ path, missing, retryAfterStreaming });
    };
    void (async () => {
      let resolved: string | undefined;
      const load = async () => {
        if (resolvePath) resolved = await resolvePath(path);
        else resolved = path;
        if (controller.signal.aborted) return;
        if (isForeignOsLocalPath(resolved) || !isLocalMediaPath(resolved)) {
          setFailure({ path });
          return;
        }
        if (resolved.startsWith(REMOTE_PATH_PREFIX)) {
          if (kind) {
            const owner = cwd && parseRemotePath(cwd);
            if (
              !owner ||
              owner.environmentId !== parseRemotePath(resolved)?.environmentId ||
              mediaKind(resolved) !== kind
            ) {
              setFailure({ path });
              return;
            }
            const stream = await remoteMediaStreamUrl(resolved);
            const release = () => {
              void releaseRemoteMediaLease(stream.lease).catch(() => {});
            };
            if (controller.signal.aborted) return release();
            releaseMedia = release;
            setSource({ path, localPath: resolved, url: stream.url });
            return;
          }
          if (!streamingRef.current && isKnownMissingImagePath(resolved)) {
            setFailure({ path, missing: true });
            return;
          }
          const image = await openTranscriptImage(resolved, cwd, sessionId, controller.signal);
          if (controller.signal.aborted) {
            if (image) image.release();
            return;
          }
          if (!image) {
            setFailure({ path });
            return;
          }
          releaseMedia = image.release;
          setSource({ path, localPath: resolved, url: image.url });
          return;
        }
        // shortcut: the native size gate runs once at preparation; a file that grows
        // afterwards is still streamed by the asset protocol, add a native read cap
        // to the asset grant if that matters.
        const local = await prepareLocalFile(resolved, {
          signal: controller.signal,
          maxBytes,
        });
        if (controller.signal.aborted) return;
        setSource({ path, localPath: local, url: convertFileSrc(local) });
      };
      await load().catch((reason: unknown) => fail(resolved, reason));
    })();
    return () => {
      controller.abort();
      releaseMedia?.();
      // A released or hidden image drops its source so the browser frees the decoded
      // bitmap; the measured box keeps the layout until it loads again. A video or
      // audio player keeps its element, which pauses on its own when hidden.
      if (!kind || releaseMedia) setSource(undefined);
    };
  }, [near, failed, path, kind, resolvePath, cwd, sessionId]);

  if (failed && failure.missing) {
    return fallback ? <FileReferenceStatus missing>{fallback}</FileReferenceStatus> : null;
  }
  if (failed || !isLocalMediaPath(path)) return <>{fallback}</>;
  const image = url ? (
    <img
      src={url}
      alt={label}
      draggable={false}
      decoding="async"
      onLoad={(event) =>
        setMeasured({
          path,
          width: event.currentTarget.naturalWidth,
          height: event.currentTarget.naturalHeight,
        })
      }
      onError={onMediaError}
      className="block size-full object-contain"
    />
  ) : null;

  if (audio)
    return (
      <>
        <span
          ref={box}
          data-local-media={path}
          className="[margin-block:0.5rem] block min-h-11 w-[26rem] max-w-full"
        >
          {currentSource ? (
            <InlineAudio
              path={currentSource.localPath}
              url={currentSource.url}
              label={label}
              playerRef={attachPlayer}
              onFailed={onMediaError}
              onPlay={pauseUnlessVisible}
              onOpen={onOpen}
            />
          ) : null}
        </span>
        {fallback}
      </>
    );
  const frameLayout = gallery
    ? "grid aspect-video w-full"
    : `${caption ? "" : "[margin-block:0.5rem] "}inline-grid align-top${frame ? "" : " aspect-video w-80"}`;
  const mediaBox = (
    <span
      ref={box}
      data-local-media={path}
      style={gallery ? undefined : frame}
      className={`${frameLayout} max-w-full grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-clip rounded-xl border border-(--ui-tone-neutral-border) bg-(--ui-surface-raised)`}
    >
      {url && video ? (
        <InlineVideo
          url={url}
          label={label}
          playerRef={attachPlayer}
          onFailed={onMediaError}
          onPlay={pauseUnlessVisible}
          onMetadata={(size) => setMeasured({ path, ...size })}
        />
      ) : onOpen && image ? (
        <Tooltip label={t("Open {p0}", { p0: label })}>
          <Button
            variant="item"
            layout="media"
            controlHeight="fill"
            motion="none"
            fullWidth
            type="button"
            aria-label={label}
            onClick={onOpen}
            onContextMenu={onContextMenu}
            className="min-w-0"
          >
            {image}
          </Button>
        </Tooltip>
      ) : (
        image
      )}
    </span>
  );
  if (gallery) {
    return (
      <span data-media-gallery-item className="flex min-w-0 flex-col gap-1.5">
        {mediaBox}
        {caption ? (
          <Text as="span" size="caption" tone="secondary" truncate>
            {caption}
          </Text>
        ) : null}
      </span>
    );
  }
  if (caption) {
    return (
      <>
        <span className="[margin-block:0.5rem] inline-flex max-w-full flex-col gap-1.5 align-top">
          {mediaBox}
          {measured?.path === path ? (
            <Text as="span" size="caption" tone="secondary" truncate>
              {caption}
            </Text>
          ) : null}
        </span>
        {video || measured?.path !== path ? fallback : null}
      </>
    );
  }
  return (
    <>
      {mediaBox}
      {video || measured?.path !== path ? fallback : null}
    </>
  );
}
