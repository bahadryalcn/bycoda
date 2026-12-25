import { Text } from "../../../shared/ui/Text";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { SurfaceLoading } from "../../../shared/ui/SurfaceLoading";
import { Surface } from "../../../shared/ui/Surface";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HtmlPreview } from "../../files/public/HtmlPreview";
import { Button } from "../../../shared/ui/Button";
import { Modal } from "../../../shared/ui/Modal";
import { Sheet } from "../../../shared/ui/Sheet";
import { CircleAlert, CodeBlock, Maximize2, PanelRight, X } from "../../../shared/ui/icons";
import { useT } from "../../../shared/i18n";
import { SCHEME_CHANGE_EVENT } from "../../settings/public/appearance";
import {
  inlineVisualFillsFrame,
  sandboxedInlineVisual,
  type InlineVisual as InlineVisualValue,
  type InlineVisualScheme,
  type InlineVisualSource,
  type InlineVisualTheme,
} from "../model/inlineVisual";
import {
  readInlineVisualScheme,
  settledInlineVisualHeight,
  settleInlineVisualHeight,
} from "../model/inlineVisualViewer";
import { useInlineVisualSource } from "../hooks/useInlineVisualSource";
import { createInlineVisualFrameHost, moveInlineVisualFrameHost } from "./inlineVisualFrameHost";
import { McpAppCard } from "./McpAppCard";
import { TranscriptChoiceContext } from "./TranscriptChoiceContext";

type View = "inline" | "panel" | "expanded";

/** Keep open visuals in sync with the viewer's scheme and custom palette. */
export function useInlineVisualScheme() {
  const [scheme, setScheme] = useState(readInlineVisualScheme);
  // Accent and tint previews update root styles independently of a scheme switch.
  useEffect(() => {
    const update = () => {
      const next = readInlineVisualScheme();
      setScheme((current) =>
        current.dark === next.dark &&
        Object.entries(next.theme).every(
          ([key, value]) => current.theme[key as keyof InlineVisualTheme] === value,
        )
          ? current
          : next,
      );
    };
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener(SCHEME_CHANGE_EVENT, update);
    return () => {
      observer.disconnect();
      window.removeEventListener(SCHEME_CHANGE_EVENT, update);
    };
  }, []);
  return scheme;
}

/** The snapshot has no file authority: relative resources cannot be resolved. */
export function InlineVisual({ snapshot }: { snapshot: InlineVisualValue }) {
  const t = useT();
  const resolved = useInlineVisualSource(snapshot);
  const scheme = useInlineVisualScheme();
  const visualKey = snapshot.version === 2 ? snapshot.id : snapshot.html;
  // Loading and failed cards take the height the page had before, so nothing around them moves.
  const height = settledInlineVisualHeight(visualKey) ?? snapshot.height;
  if (resolved.state === "ready") {
    const { source } = resolved;
    if (source.app) {
      const visualId = snapshot.version === 2 ? snapshot.id : undefined;
      return (
        <McpAppCard
          key={visualId}
          app={source.app}
          visualId={visualId}
          title={source.title}
          scheme={scheme}
          source={source.html}
        />
      );
    }
    return (
      <InlineVisualFrame key={visualKey} visualKey={visualKey} valid={source} scheme={scheme} />
    );
  }
  if (resolved.state === "error")
    return (
      // Same box as the loaded visual, so a retry that succeeds does not shift the transcript.
      <Surface
        as="section"
        variant="card"
        padding="none"
        aria-label={snapshot.title}
        style={{ "--inline-visual-height": `${height}px` } as React.CSSProperties}
        className="my-2 h-(--inline-visual-height) min-w-0 overflow-hidden font-sans"
        data-inline-visual-error
      >
        <div className="flex h-full items-center gap-2 px-3">
          <CircleAlert className="icon-sm shrink-0" tone="danger" strokeWidth={1.5} aria-hidden />
          <Text
            role="alert"
            size="caption"
            tone="inherit"
            className="min-w-0 flex-1 text-(--transcript-ink-chrome)"
          >
            {t("Preview unavailable")}
          </Text>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            className="shrink-0"
            onClick={resolved.retry}
          >
            {t("Try again")}
          </Button>
        </div>
      </Surface>
    );
  return (
    <Surface
      as="section"
      variant="card"
      padding="none"
      aria-label={snapshot.title}
      aria-busy
      style={{ "--inline-visual-height": `${height}px` } as React.CSSProperties}
      className="my-2 min-w-0 overflow-hidden h-(--inline-visual-height)"
    >
      <SurfaceLoading />
    </Surface>
  );
}

function InlineVisualFrame({
  visualKey,
  valid,
  scheme,
}: {
  visualKey: string;
  valid: InlineVisualSource;
  scheme: InlineVisualScheme;
}) {
  const t = useT();
  const onPickChoice = useContext(TranscriptChoiceContext);
  const [view, setView] = useState<View>("inline");
  const [sourceOpen, setSourceOpen] = useState(false);
  const [expandedToolbar, setExpandedToolbar] = useState<HTMLDivElement | null>(null);
  // The declared height is the agent's estimate for its own width and font. The card follows the
  // page instead, unless the page takes its height from the card.
  const [height, setHeight] = useState(() => settledInlineVisualHeight(visualKey) ?? valid.height);
  const [followsPage] = useState(() => !inlineVisualFillsFrame(valid.html));
  const fit = (needed: number) => {
    // A panel or dialog has another width, so what the page needs there says nothing here.
    if (view === "inline" && followsPage) setHeight(settleInlineVisualHeight(visualKey, needed));
  };
  // One host element holds the preview for the card's whole life; the views only provide the slot
  // it sits in. The card slot stays mounted in every view, so the host always has a place to
  // wait in while a panel or dialog is torn down, and the card keeps its transcript height.
  const [host] = useState(createInlineVisualFrameHost);
  const [inlineSlot, setInlineSlot] = useState<HTMLDivElement | null>(null);
  const [panelSlot, setPanelSlot] = useState<HTMLDivElement | null>(null);
  const [expandedSlot, setExpandedSlot] = useState<HTMLDivElement | null>(null);
  const slot = view === "inline" ? inlineSlot : view === "panel" ? panelSlot : expandedSlot;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Move the existing iframe DOM host into the mounted view before paint.
  useLayoutEffect(() => {
    if (slot) moveInlineVisualFrameHost(host, slot);
  }, [host, slot]);
  // Every view change goes through here: the host leaves a panel or dialog before React removes
  // it, so closing never takes the live frame down with the overlay.
  const go = (next: View) => {
    if (view !== "inline" && inlineSlot) moveInlineVisualFrameHost(host, inlineSlot);
    setView(next);
  };
  const root = useRef<HTMLElement>(null);
  const previousView = useRef(view);
  useEffect(() => {
    if (view === "inline" && previousView.current !== "inline") {
      root.current
        ?.querySelector<HTMLButtonElement>(`[data-visual-action="${previousView.current}"]`)
        ?.focus({ preventScroll: true });
    }
    previousView.current = view;
  }, [view]);
  const source = sandboxedInlineVisual(valid.html, scheme.dark, scheme.theme);
  const controls = (location: View) => (
    <>
      {location === "panel" ? (
        <OverflowTooltip label={valid.title}>
          <Text
            size="caption"
            tone="inherit"
            truncate
            className="min-w-0 flex-1 text-(--transcript-ink-chrome)"
          >
            {valid.title}
          </Text>
        </OverflowTooltip>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Source")}
        selected={sourceOpen}
        aria-expanded={sourceOpen}
        onClick={() => setSourceOpen(!sourceOpen)}
      >
        <CodeBlock className="icon-sm" strokeWidth={1.5} aria-hidden />
      </Button>
      {location !== "panel" ? (
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          label={t("Open in panel")}
          data-visual-action="panel"
          onClick={() => go("panel")}
        >
          <PanelRight className="icon-sm" strokeWidth={1.5} aria-hidden />
        </Button>
      ) : null}
      {location !== "expanded" ? (
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          label={t("Expand")}
          data-visual-action="expanded"
          onClick={() => go("expanded")}
        >
          <Maximize2 className="icon-sm" strokeWidth={1.5} aria-hidden />
        </Button>
      ) : null}
      {location === "panel" ? (
        <Button variant="ghost" size="sm" iconOnly label={t("Close")} onClick={() => go("inline")}>
          <X className="icon-sm" strokeWidth={1.5} aria-hidden />
        </Button>
      ) : null}
    </>
  );
  return (
    <section
      ref={root}
      aria-label={valid.title}
      className="group/visual relative my-2 min-w-0 overflow-hidden font-sans"
    >
      {/* ui-drift-ignore: portal-outside-shared -- The portal keeps one preview mounted across inline, Sheet and Modal slots. */}
      {createPortal(
        <HtmlPreview
          path="remote://inline-visual/snapshot.html"
          source={source}
          active
          compact
          floatingToolbar={view === "inline"}
          openActions={false}
          toolbar={controls(view)}
          toolbarTarget={view === "expanded" ? expandedToolbar : undefined}
          sourceVisible={sourceOpen}
          originalSource={valid.html}
          onPickChoice={onPickChoice}
          onContentHeight={fit}
        />,
        host,
      )}
      {/* Same height in every view, so opening a panel or dialog never shifts the transcript. */}
      <div
        className="relative h-(--inline-visual-height)"
        style={{ "--inline-visual-height": `${height}px` } as React.CSSProperties}
      >
        <div ref={setInlineSlot} className="h-full min-h-0" />
        {view !== "inline" ? (
          <div
            data-inline-visual-row
            className="absolute inset-0 flex items-center justify-center px-3 py-2"
          >
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <PanelRight className="icon-sm shrink-0" strokeWidth={1.5} aria-hidden />
              <OverflowTooltip label={valid.title}>
                <Text size="caption" tone="inherit" truncate className="min-w-0">
                  {valid.title}
                </Text>
              </OverflowTooltip>
              <Button
                variant="ghost"
                size="sm"
                iconOnly
                label={t("Close")}
                onClick={() => go("inline")}
              >
                <X className="icon-sm" strokeWidth={1.5} aria-hidden />
              </Button>
            </div>
          </div>
        ) : null}
      </div>
      {view === "panel" ? (
        <Sheet
          padding="none"
          modal={false}
          side="end"
          title={valid.title}
          header={false}
          scroll="none"
          dismissOnOutside={false}
          resizable={{
            min: 320,
            max: 960,
            defaultSize: Math.max(320, Math.min(640, window.innerWidth / 2)),
          }}
          onClose={() => go("inline")}
        >
          <div ref={setPanelSlot} className="h-full min-h-0" />
        </Sheet>
      ) : null}
      {view === "expanded" ? (
        <Modal
          padding="none"
          title={valid.title}
          size="full"
          scroll="none"
          toolbar={<div ref={setExpandedToolbar} />}
          height="fill"
          onClose={() => go("inline")}
        >
          <div ref={setExpandedSlot} className="h-full min-h-0" />
        </Modal>
      ) : null}
    </section>
  );
}
