import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { chatBackgroundKind } from "../../../shared/lib/chatBackgroundKind";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import {
  useBackgroundMotionVisible,
  useBackgroundPlaybackEnabled,
  useSystemReducedMotion,
} from "../model/decorativeMotion";
import { t } from "../../../shared/i18n";

type BackgroundMediaProps = {
  path: string | null;
  /** The layer is wanted here at all; false renders nothing. */
  active?: boolean;
  /**
   * Only one pane runs a live video or scene. Elsewhere (or under reduced motion or with decorative
   * motion off) a video shows its first frame and a scene renders one still frame and stops.
   */
  live?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Told once the video or scene cannot be shown, so a preview does not pass for an empty one. */
  onFail?: () => void;
};

/** Decorative media only. Each selection owns its failures and native resources. */
export function ChatBackgroundMedia(props: BackgroundMediaProps) {
  return props.path ? <BackgroundMedia key={props.path} {...props} /> : null;
}

function BackgroundMedia({
  path,
  active = true,
  live = true,
  className = "",
  style,
  onFail,
}: BackgroundMediaProps) {
  const motion = useBackgroundPlaybackEnabled();
  const reduced = useSystemReducedMotion();
  // False only while unfocused with "Pause backgrounds when unfocused" on: the still frame shows.
  const windowActive = useBackgroundMotionVisible();
  const container = useRef<HTMLDivElement>(null);
  const videoElement = useRef<HTMLVideoElement>(null);
  const [visible, setVisible] = useState(false);
  const [pageVisible, setPageVisible] = useState(document.visibilityState !== "hidden");
  const [frame, setFrame] = useState<{ path: string; url: string } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const kind = chatBackgroundKind(path);
  const running = active && live && motion && windowActive && !reduced && visible && pageVisible;
  const stillVideo = active && !running && visible && pageVisible && kind === "video";
  const stillScene = active && !running && visible && pageVisible && kind === "html";
  const sceneMode = running ? "live" : stillScene ? "still" : null;
  const reportFailure = useStableCallback(() => onFail?.());

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Report a failed selection to the surface that previews it.
  useEffect(() => {
    if (path && failed === path) reportFailure();
  }, [path, failed, reportFailure]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Observe DOM intersection and document visibility while this decorative layer is mounted.
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(element);
    const visibility = () => setPageVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", visibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Release the detached video's decoder and source immediately on failure, hiding or selection change.
  useEffect(() => {
    const video = videoElement.current;
    if (!video) return;
    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [running, stillVideo, path, failed]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Hold one native preview token while this visible scene is live or still; fence late replies and close on teardown.
  useEffect(() => {
    if (!sceneMode || !path || kind !== "html" || failed === path) return;
    let disposed = false;
    const token = crypto.randomUUID();
    const close = () => {
      void invoke("close_html_preview", { token }).catch(console.error);
    };
    const timeout = window.setTimeout(() => {
      disposed = true;
      setFailed(path);
      close();
    }, 10_000);
    void invoke<string>("read_chat_background_html", { path })
      .then((content) => {
        if (disposed) return null;
        return invoke<string>("create_html_preview", {
          token,
          path: "background://scene.html",
          content,
          still: sceneMode === "still",
        });
      })
      .then((id) => {
        clearTimeout(timeout);
        if (disposed) {
          close();
          return;
        }
        if (id) setFrame({ path, url: `${convertFileSrc(id, "html-preview")}/index.html` });
      })
      .catch(() => {
        clearTimeout(timeout);
        if (!disposed) setFailed(path);
        close();
      });
    return () => {
      disposed = true;
      clearTimeout(timeout);
      setFrame(null);
      close();
    };
  }, [path, kind, sceneMode, failed]);

  const sceneFrame =
    path && failed !== path && kind === "html" && frame?.path === path ? (
      <iframe
        title={t("Chat background")}
        src={frame.url}
        sandbox="allow-scripts"
        allow="microphone 'none'; camera 'none'; display-capture 'none'; geolocation 'none'"
        referrerPolicy="no-referrer"
        tabIndex={-1}
      />
    ) : null;

  return (
    <div
      ref={container}
      className={`chat-background-media ${className}`}
      style={style}
      aria-hidden="true"
      inert
    >
      {path && failed !== path && stillVideo ? (
        <video
          ref={videoElement}
          key={`${path}:still`}
          src={`${convertFileSrc(path)}#t=0.001`}
          muted
          playsInline
          preload="metadata"
          onError={() => setFailed(path)}
          tabIndex={-1}
        />
      ) : path && failed !== path && running ? (
        kind === "video" ? (
          <video
            ref={videoElement}
            key={path}
            src={convertFileSrc(path)}
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
            onError={() => setFailed(path)}
            tabIndex={-1}
          />
        ) : (
          sceneFrame
        )
      ) : (
        sceneMode === "still" && sceneFrame
      )}
    </div>
  );
}
