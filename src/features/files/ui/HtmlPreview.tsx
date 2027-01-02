import { DocumentMessage } from "./DocumentMessage";
import { errorText } from "../../../shared/lib/errors";
import { t, useLocale } from "../../../shared/i18n/technical";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Portal } from "../../../shared/ui/Portal";
import { RefreshCw } from "../../../shared/ui/icons";
import type { TranscriptSelection } from "../../sessions";
import { readHtmlPreviewSelection, withHtmlSelectionBridge } from "../model/htmlPreviewSelection";
import { readHtmlPreviewHeight, withHtmlHeightReport } from "../model/htmlPreviewHeight";
import {
  readHtmlPreviewScrollbarTheme,
  withHtmlPreviewScrollbar,
} from "../model/htmlPreviewScrollbar";
import { Button } from "../../../shared/ui/Button";
import { PreviewSelectionMenu } from "./PreviewSelection";
import { HtmlPreviewSecurityActions } from "./HtmlPreviewSecurityActions";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { InlineError } from "../../../shared/ui/InlineError";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { MCP_APP_CHANNEL } from "../../sessions/public/mcpApp";

export type McpAppFramePort = {
  source: Window;
  current: () => boolean;
  send: (payload: unknown) => void;
};

/** A separate protocol and opaque sandbox keep generated scripts out of the app. */
export function HtmlPreview({
  path,
  source,
  active,
  toolbar,
  toolbarTarget,
  compact = false,
  floatingToolbar = false,
  sourceVisible = false,
  originalSource = source,
  openActions = true,
  onMcpAppMessage,
  onPickChoice,
  onContentHeight,
}: {
  path: string;
  source: string;
  active: boolean;
  /** Embedded previews compose their actions into this single toolbar. */
  toolbar?: ReactNode;
  /** A surrounding dialog can own the toolbar row without remounting the frame. */
  toolbarTarget?: HTMLElement | null;
  compact?: boolean;
  /** Inline frameless visuals float their compact toolbar in the top-right on hover/focus. */
  floatingToolbar?: boolean;
  sourceVisible?: boolean;
  originalSource?: string;
  /** Sandbox note and open-in-default-app; the file editor offers its own Open in Chrome. */
  openActions?: boolean;
  onMcpAppMessage?: (payload: unknown, port: McpAppFramePort) => void;
  /** Safe one-way choice drop into the chat composer when an inline visual posts `bycoda:pick`. */
  onPickChoice?: (text: string) => void;
  /** Receives the height the page needs, now and whenever it changes. Not sent for MCP apps. */
  onContentHeight?: (height: number) => void;
}) {
  useLocale();
  const [state, setState] = useState<{ url?: string; error?: string }>({});
  const [reload, setReload] = useState(0);
  const opening = useRef(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const mcpApp = path.startsWith("mcp-app://");
  const receiveMcpAppMessage = useStableCallback(onMcpAppMessage);
  const receivePickChoice = useStableCallback(onPickChoice);
  const receiveContentHeight = useStableCallback(onContentHeight);
  const [selection, setSelection] = useState<TranscriptSelection | null>(null);
  useEffect(() => {
    setSelection(null);
    if (!active) return;
    let cancelled = false;
    const requestToken = crypto.randomUUID();
    let token: string = requestToken;
    const close = (id: string) => {
      void invoke("close_html_preview", { token: id }).catch((error: unknown) => {
        console.error("Could not close HTML preview:", error);
      });
    };
    opening.current = true;
    setState({});
    const channel = crypto.randomUUID();
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      if (mcpApp) {
        const source = frame.contentWindow;
        if (!source || event.origin !== "null" || event.data?.channel !== MCP_APP_CHANNEL) return;
        const current = () =>
          !cancelled && frameRef.current === frame && frame.contentWindow === source;
        receiveMcpAppMessage?.(event.data.payload, {
          source,
          current,
          send: (payload) => {
            if (current()) source.postMessage({ channel: MCP_APP_CHANNEL, payload }, "*");
          },
        });
        return;
      }
      if (
        !mcpApp &&
        event.origin === "null" &&
        event.data?.type === "bycoda:pick" &&
        typeof event.data.text === "string"
      ) {
        const picked = event.data.text.trim().slice(0, 2000);
        if (picked) receivePickChoice?.(picked);
        return;
      }
      if (!event.data || event.data.channel !== channel) return;
      const height = readHtmlPreviewHeight(event.data, channel);
      if (height !== null) {
        receiveContentHeight?.(height);
        return;
      }
      setSelection(readHtmlPreviewSelection(event.data, channel, frame.getBoundingClientRect()));
    };
    window.addEventListener("message", onMessage);
    const bridged = () => {
      const page = withHtmlSelectionBridge(
        withHtmlPreviewScrollbar(source, readHtmlPreviewScrollbarTheme(document.documentElement)),
        channel,
      );
      return receiveContentHeight ? withHtmlHeightReport(page, channel) : page;
    };
    void invoke<string>("create_html_preview", {
      token: requestToken,
      path,
      content: mcpApp ? source : bridged(),
    })
      .then((id) => {
        token = id;
        if (cancelled) {
          close(id);
          return;
        }
        // Tauri encodes the full path argument, including slashes. Convert only
        // the token so the preview route and its relative assets stay hierarchical.
        opening.current = false;
        setState({ url: `${convertFileSrc(id, "html-preview")}/index.html` });
      })
      .catch((error: unknown) => {
        close(requestToken);
        if (!cancelled) {
          opening.current = false;
          setState({ error: errorText(error) });
        }
      });
    return () => {
      cancelled = true;
      window.removeEventListener("message", onMessage);
      close(token);
    };
  }, [
    path,
    source,
    active,
    reload,
    mcpApp,
    receiveMcpAppMessage,
    receivePickChoice,
    receiveContentHeight,
  ]);

  if (!active) return null;
  const reloadPreview = () => {
    if (opening.current) return;
    opening.current = true;
    setState({});
    setReload((value) => value + 1);
  };
  // Over the page the toolbar floats; over source text or an error line it would cover them.
  const floating = floatingToolbar && !sourceVisible && !state.error;
  const header = (
    <div
      {...(toolbarTarget
        ? { className: "flex items-center gap-1" }
        : floating
          ? surfaceAttributes(
              { variant: "floating", radius: "control", frame: "pane" },
              "absolute end-1.5 top-1.5 z-1 flex items-center gap-0.5 px-1 py-0.5 transition-opacity [@media(hover:hover)]:opacity-0 group-hover/visual:opacity-100 group-focus-within/visual:opacity-100 focus-within:opacity-100",
            )
          : surfaceAttributes(
              { frame: "pane", edge: "bottom" },
              compact
                ? "flex min-h-(--ui-control-height-compact) shrink-0 items-center gap-1 px-2 py-1"
                : "flex min-h-(--ui-control-height-compact) shrink-0 flex-wrap items-center gap-1 px-3 py-1",
            ))}
    >
      {toolbar}
      {openActions ? <HtmlPreviewSecurityActions key={path} path={path} /> : null}
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Reload preview")}
        tooltip={t("Reload preview")}
        loading={!state.url && !state.error}
        onClick={reloadPreview}
      >
        <RefreshCw className="icon-sm" />
      </Button>
    </div>
  );
  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {toolbarTarget ? <Portal target={toolbarTarget}>{header}</Portal> : header}
      {sourceVisible ? (
        <OutputBlock frame="filled" scroll tabIndex={0} className="m-3 min-h-0 flex-1">
          {originalSource}
        </OutputBlock>
      ) : null}
      {state.error && !sourceVisible ? (
        compact ? (
          // An embedded card has no room for a full message page: one line, retry beside it.
          <InlineError inset="row" details={state.error} retry={{ onRetry: reloadPreview }}>
            {t("Couldn’t preview this file")}
          </InlineError>
        ) : (
          <DocumentMessage title={t("Couldn’t preview this file")} error detail={state.error} />
        )
      ) : state.url ? (
        <iframe
          ref={frameRef}
          title={t("HTML live preview")}
          src={state.url}
          sandbox={mcpApp ? "allow-scripts" : "allow-scripts allow-forms"}
          allow="microphone 'none'; camera 'none'; display-capture 'none'"
          referrerPolicy="no-referrer"
          className="min-h-0 w-full flex-1 border-0"
          hidden={sourceVisible}
        />
      ) : !sourceVisible ? (
        <SurfaceLoading title={t("Opening preview…")} />
      ) : null}
      <PreviewSelectionMenu
        selection={sourceVisible ? null : selection}
        path={path}
        onDismiss={() => setSelection(null)}
      />
    </div>
  );
}
