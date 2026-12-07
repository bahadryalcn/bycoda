import { useLocale, useT } from "../../../shared/i18n";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { TabStrip } from "../../../shared/ui/Tabs";
import { Button } from "../../../shared/ui/Button";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { CodeBlock, Eye, Minus, Plus } from "../../../shared/ui/icons";
import styles from "./MarkdownModeToggle.module.css";

export type MarkdownViewMode = "preview" | "source";

const remembered = new Map<string, MarkdownViewMode>();
const listeners = new Map<string, Set<() => void>>();

/** Select a view before opening a file, or update an already mounted viewer. */
export function setMarkdownViewMode(key: string, mode: MarkdownViewMode) {
  remembered.set(key, mode);
  listeners.get(key)?.forEach((listener) => listener());
}

export function useMarkdownMode(
  key: string,
  fallback: MarkdownViewMode = "preview",
): [MarkdownViewMode, (mode: MarkdownViewMode) => void] {
  const subscribe = useCallback(
    (listener: () => void) => {
      const subscribers = listeners.get(key) ?? new Set();
      subscribers.add(listener);
      listeners.set(key, subscribers);
      return () => {
        subscribers.delete(listener);
        if (subscribers.size === 0) listeners.delete(key);
      };
    },
    [key],
  );
  const mode = useSyncExternalStore(
    subscribe,
    () => remembered.get(key) ?? fallback,
    () => fallback,
  );
  const setMode = useCallback((next: MarkdownViewMode) => setMarkdownViewMode(key, next), [key]);
  return [mode, setMode];
}

type ToggleProps = {
  mode: MarkdownViewMode;
  onChange: (mode: MarkdownViewMode) => void;
  /** Names for non-Markdown documents (Tree/Raw, Log/Raw); default Preview/Source. */
  labels?: ViewLabels;
};

export type ViewLabels = { group: string; preview: string; source: string };

export function MarkdownModeToggle({ mode, onChange, labels }: ToggleProps) {
  const t = useT();
  const previewLabel = labels?.preview ?? t("Preview");
  const sourceLabel = labels?.source ?? t("Source");
  return (
    <TabStrip
      label={labels?.group ?? t("Markdown view")}
      className="shrink-0"
      value={mode}
      items={[
        {
          value: "preview",
          label: previewLabel,
          tooltip: previewLabel,
          icon: <Eye className="icon-sm" />,
          iconOnly: true,
        },
        {
          value: "source",
          label: sourceLabel,
          tooltip: sourceLabel,
          icon: <CodeBlock className="icon-sm" />,
          iconOnly: true,
        },
      ]}
      onValueChange={(next) => onChange(next as MarkdownViewMode)}
    />
  );
}

type ShellProps = {
  mode: MarkdownViewMode;
  onModeChange: (mode: MarkdownViewMode) => void;
  preview: ReactNode;
  source: ReactNode;
  /** Controls placed before the Preview/Source switch, on the right of the row. */
  actions?: ReactNode;
  /** Optional start-aligned content (for example Save and status) sharing the same row. */
  leading?: ReactNode;
  /** Markdown preview content only; source editors own their existing code zoom. */
  zoomable?: boolean;
  /** Names of the two views when the document is not Markdown. */
  labels?: ViewLabels;
  /** Optional per-file light/dark surface override applied only to the content area. */
  surfaceTheme?: "light" | "dark";
  /** Optional view controls (such as surface theme toggle) placed right beside Zoom and Mode. */
  viewControls?: ReactNode;
};

export function MarkdownViewShell({
  mode,
  onModeChange,
  preview,
  source,
  actions,
  leading,
  zoomable = true,
  labels,
  surfaceTheme,
  viewControls,
}: ShellProps) {
  useLocale();
  const t = useT();
  const [zoom, setZoom] = useState(100);
  const zoomButton = useRef<HTMLButtonElement>(null);
  const [zoomOpen, setZoomOpen] = useState(false);
  const content = useRef<HTMLDivElement>(null);
  const changeZoom = useCallback((step: number) => {
    setZoom((value) => Math.max(50, Math.min(200, value + step)));
  }, []);
  useEffect(() => {
    const node = content.current;
    if (!node || !zoomable || mode !== "preview") return;
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || !event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      event.stopPropagation();
      changeZoom(event.deltaY < 0 ? 10 : -10);
    };
    node.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () => node.removeEventListener("wheel", onWheel, { capture: true });
  }, [zoomable, mode, changeZoom]);
  return (
    <div className="markdown-view-shell flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="markdown-view-actions flex shrink-0 items-center gap-2 px-2 py-1">
        {leading ? (
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">{leading}</div>
        ) : null}
        <div className="ms-auto flex flex-wrap items-center justify-end gap-1">
          {actions}
          {zoomable && mode === "preview" ? (
            <>
              {/* oxlint-disable-next-line bycoda/transcript-row-trigger -- opens a zoom menu from the document toolbar */}
              <Button
                ref={zoomButton}
                variant="ghost"
                size="sm"
                aria-haspopup="menu"
                expanded={zoomOpen}
                aria-label={`${t("Zoom")} ${zoom}%`}
                tooltip={t("Zoom")}
                onClick={() => setZoomOpen((open) => !open)}
              >
                {zoom}%
              </Button>
              {zoomOpen ? (
                <DropdownMenu
                  anchor={zoomButton}
                  returnFocusRef={zoomButton}
                  label={t("Zoom")}
                  onClose={() => setZoomOpen(false)}
                  items={[
                    {
                      kind: "item",
                      id: "in",
                      label: t("Zoom in"),
                      icon: <Plus className="icon-sm" />,
                      disabled: zoom === 200,
                    },
                    {
                      kind: "item",
                      id: "out",
                      label: t("Zoom out"),
                      icon: <Minus className="icon-sm" />,
                      disabled: zoom === 50,
                    },
                    { kind: "item", id: "reset", label: t("Reset zoom"), disabled: zoom === 100 },
                  ]}
                  onPick={(id) => {
                    if (id === "reset") setZoom(100);
                    else changeZoom(id === "in" ? 10 : -10);
                  }}
                />
              ) : null}
            </>
          ) : null}
          {viewControls}
          <MarkdownModeToggle mode={mode} onChange={onModeChange} labels={labels} />
        </div>
      </div>
      <div
        ref={content}
        data-surface-theme={surfaceTheme}
        className={`${styles.content} relative min-h-0 min-w-0 flex-1`}
        style={{ "--markdown-document-zoom": zoomable ? zoom / 100 : 1 } as CSSProperties}
      >
        <MarkdownViewPane name="preview" active={mode === "preview"}>
          {preview}
        </MarkdownViewPane>
        <MarkdownViewPane name="source" active={mode === "source"}>
          {source}
        </MarkdownViewPane>
      </div>
    </div>
  );
}

/**
 * The inactive pane stays mounted (drafts, undo, selection, scroll and editor
 * measurement carry over) but cannot paint or take input. Descendants such as the
 * editor overview ruler force `visibility: visible` and `pointer-events: auto`, so
 * inherited visibility alone is not enough: `inert` removes the subtree from
 * focus, hit testing and the accessibility tree, and the inline opacity hides
 * anything a descendant's own rules would still paint.
 */
export function MarkdownViewPane({
  name,
  active,
  children,
}: {
  name: MarkdownViewMode;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-markdown-view-pane={name}
      data-markdown-view-active={active ? "" : undefined}
      inert={!active}
      aria-hidden={active ? undefined : true}
      className={active ? "absolute inset-0" : "pointer-events-none invisible absolute inset-0"}
      style={active ? undefined : { opacity: 0 }}
    >
      {children}
    </div>
  );
}

/**
 * Two views of one fenced block (Tree/Raw, Diagram/Source). It sits in the code block's header, left of the
 * copy button, and changes only how the same text is shown.
 */
export function FenceViewToggle({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <TabStrip
      size="sm"
      label={label}
      className={styles.fenceToggle}
      items={[...options]}
      value={value}
      onValueChange={onChange}
    />
  );
}
