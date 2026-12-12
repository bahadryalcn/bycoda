import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { DiffStat } from "../../../shared/ui/DiffStat";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { Button } from "../../../shared/ui/Button";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { ActionHost, InlineAction } from "../../../shared/ui/ActionHost";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { t, useLocale } from "../../../shared/i18n/git";
import {
  ChevronDown,
  ChevronUp,
  FoldVertical,
  MessageSquarePlus,
  Plus,
  Undo2,
  UnfoldVertical,
} from "../../../shared/ui/icons";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
} from "react";
import { FileTypeIcon } from "../../files/public/FileTypeIcon";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useColorScheme } from "../../../shared/hooks/useColorScheme";
import type { ColorScheme, DiffLayout } from "../../settings";
import { basename } from "../../../platform/tauri/fs";
import { highlightDiffFile, type SyntaxToken } from "../../files/public/syntaxTokens";

import { useDiffZoom } from "../hooks/useDiffZoom";
import { useFocusFollow } from "../hooks/useFocusFollow";
import { DiffCommentComposer } from "./DiffCommentComposer";
import { SectionViewport } from "./diffSectionViewport";
import "./UnifiedDiffView.css";
import { SurfaceSelection } from "../../sessions/public/SurfaceSelection";
import {
  DiffOverviewContext,
  DiffOverviewRegistry,
  DiffOverviewRuler,
  useDiffOverviewSource,
} from "./DiffOverviewRuler";
import { DiffLayoutToggle, useResponsiveDiffLayout } from "./DiffLayoutToggle";
import { splitRowMarks, unifiedRowMarks } from "../model/diffOverview";
import { buildSplitRows, type SplitRow } from "../model/splitRows";
import {
  expandFold,
  type FoldReveal,
  type UnifiedBlock,
  type UnifiedLine,
} from "../model/unifiedDiff";
import {
  flattenVisibleRows,
  layoutRows,
  retainedDiffRows,
  UNIFIED_OVERSCAN_PX,
  windowRows,
  type DiffRowMetrics,
  type DiffViewRow,
  type RowWindow,
  type SizedRow,
} from "../model/unifiedDiffWindow";

export type UnifiedDiffFileModel = {
  id: string;
  path: string;
  label: string;
  binary?: boolean;
  tooLarge?: boolean;
  emptyMessage?: string;
  loadingLabel?: string;
  additions: number;
  deletions: number;
  blocks: UnifiedBlock[];
  canStage?: boolean;
  canDiscard?: boolean;
  canStageHunk?: boolean;
};

/** A line a review comment belongs to: `old` for removed lines, `new` for added and context. */
export type DiffLineTarget = { path: string; side: "new" | "old"; line: number };
export type DiffLineCommentDraft = DiffLineTarget & {
  id: string;
  body: string;
  startLine?: number;
};
export type DiffLineCommentDraftsProps = {
  drafts: readonly DiffLineCommentDraft[];
  onEdit: (id: string, body: string) => void;
  onRemove: (id: string) => void;
};
/** Review comments on lines. Without it the line composer only adds the comment to chat. */
export type DiffLineComments = {
  drafts: readonly DiffLineCommentDraft[];
  /** The composer's review action, offered next to "Add to chat". */
  label: string;
  onAdd: (target: DiffLineTarget, body: string) => void;
  /** Whether a line takes a review comment (a whole-file view shows lines outside the diff). */
  canComment?: (target: DiffLineTarget) => boolean;
  onEdit: (id: string, body: string) => void;
  onRemove: (id: string) => void;
  /** Renders one file's drafts under its patch; the drafts' owner supplies it. */
  Drafts: ComponentType<DiffLineCommentDraftsProps>;
};

type FileLayout = "stacked" | "cards";
type InitialExpansion = "all" | "first" | "none";

type Props = {
  files: UnifiedDiffFileModel[];
  /** Keep large working-tree summaries interactive while deferring their decoration. */
  deferFileChrome?: boolean;
  truncated?: boolean;
  fileCount?: number;
  focusPath?: string;
  focusId?: string;
  /** Bumped each time the focused file is picked again, to scroll back to it. */
  focusRequest?: number;
  busyId?: string | null;
  totals?: { additions: number; deletions: number };
  /** Fill the parent pane and scroll inside. Off when the parent already scrolls. */
  fill?: boolean;
  /** Changes uses a continuous stack; embedded review surfaces can use cards. */
  fileLayout?: FileLayout;
  /** Applied when a new set of files is loaded. */
  initialExpansion?: InitialExpansion;
  onStageFile?: (id: string) => void;
  onDiscardFile?: (id: string) => void;
  onStageHunk?: (id: string, pos: number) => void;
  /**
   * A section is expanded and near the viewport (`needed`), or stopped being.
   * Lets a parent that loads bodies lazily fetch only what can be seen.
   */
  onSectionNeeded?: (id: string, needed: boolean) => void;
  /** Extra control at the end of each file's header, such as a review's "Viewed" mark. */
  fileAccessory?: (file: UnifiedDiffFileModel) => ReactNode;
  lineComments?: DiffLineComments;
};

export function UnifiedDiffView({
  files,
  deferFileChrome = false,
  truncated,
  fileCount,
  focusPath,
  focusId,
  focusRequest,
  busyId,
  totals,
  fill = true,
  fileLayout = "stacked",
  initialExpansion = "all",
  onStageFile: onStageFileProp,
  onDiscardFile: onDiscardFileProp,
  onStageHunk: onStageHunkProp,
  onSectionNeeded: onSectionNeededProp,
  fileAccessory,
  lineComments,
}: Props) {
  useLocale();
  // Callers rebuild these whenever their file list changes. A new identity wakes every
  // loaded section (rows, layout and overview marks are rebuilt), so sections get stable
  // wrappers that call the latest handler and keep its presence.
  const onStageFile = useStableCallback(onStageFileProp);
  const onDiscardFile = useStableCallback(onDiscardFileProp);
  const onStageHunk = useStableCallback(onStageHunkProp);
  const onSectionNeeded = useStableCallback(onSectionNeededProp);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const colorScheme = useColorScheme();
  const [open, setOpen] = useState<Set<string>>(() => initiallyOpenFiles(files, initialExpansion));
  const [reveals, setReveals] = useState<Record<string, Record<string, FoldReveal>>>({});
  const fileRefs = useRef(new Map<string, HTMLElement>());
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const largeWorkingTree = deferFileChrome && fill && files.length >= 100;
  const viewport = useMemo(
    () => (largeWorkingTree ? new SectionViewport() : null),
    [largeWorkingTree],
  );
  const overview = useMemo(() => new DiffOverviewRegistry(), []);
  const fileKey = useMemo(() => files.map((file) => file.id).join("\n"), [files]);
  const resolvedFocusId = useMemo(
    () => focusId ?? files.find((file) => file.path === focusPath || file.id === focusPath)?.id,
    [fileKey, files, focusId, focusPath],
  );
  // Expansion and fold reveals belong to the current file set. When it changes, rebuild
  // them during render instead of in an effect so no frame shows stale state.
  const [synced, setSynced] = useState(() => ({
    fileKey,
    ids: new Set(files.map((file) => file.id)),
    initialExpansion,
  }));
  if (synced.fileKey !== fileKey || synced.initialExpansion !== initialExpansion) {
    const ids = new Set(files.map((file) => file.id));
    const defaults = initiallyOpenFiles(files, initialExpansion);
    setSynced({ fileKey, ids, initialExpansion });
    if (synced.initialExpansion !== initialExpansion) {
      setOpen(defaults);
    } else {
      // Keep the reader's choices for surviving files; only new files use defaults.
      const next = new Set(
        [...ids].filter((id) => (synced.ids.has(id) ? open.has(id) : defaults.has(id))),
      );
      if (next.size !== open.size || ![...next].every((id) => open.has(id))) setOpen(next);
    }
    setReveals({});
  }

  const rootRef = useRef<HTMLDivElement | null>(null);
  const diffLayout = useResponsiveDiffLayout(rootRef, files.length > 0) ?? "inline";
  const hasFiles = files.length > 0;
  const { rowMetrics, zoomStyle } = useDiffZoom(rootRef, scrollerRef, hasFiles);
  const { releaseFocus, bindContent } = useFocusFollow({
    fileRefs,
    scrollerRef,
    fileLayout,
    resolvedFocusId,
    focusRequest,
    fileKey,
    initialExpansion,
    open,
    setOpen,
  });

  const bindScroller = useCallback(
    (el: HTMLDivElement | null) => {
      // In embedded mode an ancestor owns vertical scrolling. Leaving this
      // null makes each file discover that real scroll root.
      scrollerRef.current = fill ? el : null;
      lockOverscroll(fill ? el : null);
    },
    [fill, lockOverscroll],
  );

  const toggleFile = useCallback((id: string) => {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const revealFold = useCallback(
    (fileId: string, foldId: string, total: number, direction: "up" | "down" | "all") => {
      setReveals((current) => ({
        ...current,
        [fileId]: {
          ...current[fileId],
          [foldId]: expandFold(current[fileId]?.[foldId], total, direction),
        },
      }));
    },
    [],
  );

  const bindFileRef = useCallback((id: string, node: HTMLElement | null) => {
    if (node) fileRefs.current.set(id, node);
    else fileRefs.current.delete(id);
  }, []);

  if (files.length === 0) {
    return (
      <EmptyState size="inline" kind="empty" inset="panel" description={t("No file changes")} />
    );
  }

  const count = fileCount ?? files.length;
  const fileLabel =
    truncated && files.length < count
      ? t("{p0} of {p1} files", { p0: files.length, p1: count })
      : count === 1
        ? t("1 file")
        : t("{p0} files", { p0: count });
  const additions = totals?.additions ?? files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = totals?.deletions ?? files.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <div
      ref={rootRef}
      data-diff-layout={diffLayout}
      className={
        fill
          ? "relative isolate flex h-full min-h-0 flex-1 flex-col overflow-hidden"
          : "isolate flex flex-col"
      }
    >
      <PaneHeader
        data-diff-toolbar=""
        titleAs="div"
        title={
          <OverflowTooltip label={fileLabel}>
            <span className="min-w-0 truncate">{fileLabel}</span>
          </OverflowTooltip>
        }
        meta={<DiffCounts additions={additions} deletions={deletions} />}
        actions={
          <span
            role="group"
            aria-label={t("Diff view")}
            className="flex shrink-0 items-center gap-0.5"
          >
            <DiffLayoutToggle className="me-0.5" />
            {files.length > 1 ? (
              <>
                <Button
                  size="sm"
                  iconOnly
                  label={t("Expand all files")}
                  variant="ghost"
                  motion="none"
                  type="button"
                  onClick={() => setOpen(new Set(files.map((file) => file.id)))}
                >
                  <UnfoldVertical className="icon-sm" strokeWidth={1.5} />
                </Button>
                <Button
                  size="sm"
                  iconOnly
                  label={t("Collapse all files")}
                  variant="ghost"
                  motion="none"
                  type="button"
                  disabled={open.size === 0}
                  disabledReason={open.size === 0 ? t("All files are collapsed.") : undefined}
                  onClick={() => setOpen(new Set())}
                >
                  <FoldVertical className="icon-sm" strokeWidth={1.5} />
                </Button>
              </>
            ) : null}
          </span>
        }
      />
      <div
        ref={bindScroller}
        onWheel={releaseFocus}
        onTouchStart={releaseFocus}
        onPointerDown={releaseFocus}
        onKeyDown={releaseFocus}
        className={
          fill ? "unified-diff min-h-0 flex-1 overflow-y-auto overscroll-none" : "unified-diff"
        }
        style={zoomStyle}
      >
        {truncated ? (
          <InlineMessage tone="warning" inset="row">
            {t("Diff is too large to display in full. File list is shown without patches.")}
          </InlineMessage>
        ) : null}
        <div
          ref={bindContent}
          className={fileLayout === "cards" ? "flex flex-col gap-2 pt-2" : "flex flex-col"}
        >
          <DiffOverviewContext.Provider value={fill ? overview : null}>
            {files.map((file) => (
              <FileSection
                key={file.id}
                file={file}
                viewport={viewport}
                expanded={open.has(file.id)}
                focused={resolvedFocusId === file.id}
                busy={busyId === file.id}
                reveals={reveals[file.id] ?? EMPTY_REVEALS}
                fileLayout={fileLayout}
                diffLayout={diffLayout}
                rowMetrics={rowMetrics}
                colorScheme={colorScheme}
                scrollerRef={scrollerRef}
                onToggle={toggleFile}
                onReveal={revealFold}
                onStageFile={onStageFile}
                onDiscardFile={onDiscardFile}
                onStageHunk={onStageHunk}
                bindRef={bindFileRef}
                onNeeded={onSectionNeeded}
                accessory={fileAccessory}
                lineComments={lineComments}
              />
            ))}
          </DiffOverviewContext.Provider>
        </div>
      </div>
      {fill ? <DiffOverviewRuler scrollerRef={scrollerRef} registry={overview} /> : null}
    </div>
  );
}

type FileSectionProps = {
  file: UnifiedDiffFileModel;
  viewport: SectionViewport | null;
  expanded: boolean;
  focused: boolean;
  busy: boolean;
  reveals: Record<string, FoldReveal>;
  fileLayout: FileLayout;
  diffLayout: DiffLayout;
  rowMetrics: DiffRowMetrics;
  colorScheme: ColorScheme;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  onToggle: (id: string) => void;
  onReveal: (
    fileId: string,
    foldId: string,
    total: number,
    direction: "up" | "down" | "all",
  ) => void;
  onStageFile?: (id: string) => void;
  onDiscardFile?: (id: string) => void;
  onStageHunk?: (id: string, pos: number) => void;
  bindRef: (path: string, node: HTMLElement | null) => void;
  onNeeded?: (id: string, needed: boolean) => void;
  accessory?: (file: UnifiedDiffFileModel) => ReactNode;
  lineComments?: DiffLineComments;
};

const FileSection = memo(function FileSection({
  file,
  viewport,
  expanded,
  focused,
  busy,
  reveals,
  fileLayout,
  diffLayout,
  rowMetrics,
  colorScheme,
  scrollerRef,
  onToggle,
  onReveal,
  onStageFile,
  onDiscardFile,
  onStageHunk,
  bindRef,
  onNeeded,
  accessory,
  lineComments,
}: FileSectionProps) {
  useLocale();
  const name = basename(file.path);
  const sectionRef = useRef<HTMLElement | null>(null);
  const [near, setNear] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const showChrome = !viewport || near || focused || focusWithin;
  // Keep highlighting and text selection mounted after the reader first reaches the patch.
  const [highlightReady, setHighlightReady] = useState(false);
  if (!highlightReady && expanded && near) setHighlightReady(true);
  const [tokens, setTokens] = useState<Map<UnifiedLine, SyntaxToken[]> | null>(null);

  useEffect(() => {
    if (!expanded || !highlightReady) return;
    let cancelled = false;
    void highlightDiffFile(file, colorScheme).then((next) => {
      if (!cancelled) setTokens(next);
    });
    return () => {
      cancelled = true;
    };
  }, [colorScheme, expanded, file, highlightReady]);

  useEffect(() => {
    if (!onNeeded || !expanded || !near) return;
    onNeeded(file.id, true);
    return () => onNeeded(file.id, false);
  }, [expanded, file.id, near, onNeeded]);

  const setSection = useCallback(
    (node: HTMLElement | null) => {
      sectionRef.current = node;
      bindRef(file.id, node);
    },
    [bindRef, file.id],
  );

  useLayoutEffect(() => {
    if (!expanded || viewport) return;
    const section = sectionRef.current;
    if (!section) return;
    const root = scrollerRef.current ?? verticalScrollParent(section);
    setNear(isNearViewport(section, root, 800));
  }, [expanded, scrollerRef, file.id, viewport]);

  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    if (viewport && scrollerRef.current)
      return viewport.observe(section, scrollerRef.current, setNear);
    if (!expanded) return;
    const root = scrollerRef.current ?? verticalScrollParent(section);
    const observer = new IntersectionObserver(
      ([entry]) => {
        const next = entry.isIntersecting;
        setNear((current) => (current === next ? current : next));
      },
      { root, rootMargin: "800px 0px", threshold: 0 },
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, [expanded, scrollerRef, viewport]);

  const body = expanded ? (
    <FileBody
      file={file}
      reveals={reveals}
      near={near}
      tokens={tokens}
      diffLayout={diffLayout}
      rowMetrics={rowMetrics}
      scrollerRef={scrollerRef}
      onReveal={(foldId, direction) => {
        const block = file.blocks.find((entry) => entry.kind === "fold" && entry.id === foldId);
        const total = block?.kind === "fold" ? block.lines.length : 0;
        onReveal(file.id, foldId, total, direction);
      }}
      onStageHunk={onStageHunk}
      lineComments={lineComments}
    />
  ) : null;
  const drafts = lineComments?.drafts.filter((draft) => draft.path === file.path) ?? [];
  // Keep a visited body mounted across viewport transitions: the live selection,
  // comment target and row window all belong to that subtree.
  const selectable =
    highlightReady ||
    (!viewport && (file.binary || file.tooLarge || file.emptyMessage || file.blocks.length === 0));

  return (
    <section
      ref={setSection}
      onFocusCapture={viewport ? () => setFocusWithin(true) : undefined}
      onBlurCapture={
        viewport
          ? (event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setFocusWithin(false);
            }
          : undefined
      }
      data-diff-file={file.path}
      className={`${
        fileLayout === "cards" ? "overflow-hidden rounded-md border border-stroke" : ""
      } ${focused ? "bg-(--ui-surface-hover)" : ""}`}
    >
      <ActionHost
        role="group"
        aria-label={file.label}
        selected={focused}
        padding={{ inline: "xl", block: "sm" }}
        className={`${
          fileLayout === "stacked" ? "sticky top-0 z-3 " : ""
        } flex items-center gap-2 bg-(--ui-surface) ${
          fileLayout === "stacked" || expanded ? "border-b border-stroke" : ""
        }`}
      >
        <Button
          variant="ghost"
          motion="none"
          type="button"
          aria-expanded={expanded}
          expanded={showChrome ? expanded : undefined}
          chevron="start"
          onClick={() => onToggle(file.id)}
          align="start"
          className="min-w-0 flex-1"
        >
          {showChrome && <FileTypeIcon name={name} isDir={false} />}
          <MiddleTruncate
            mode="path"
            className="min-w-0 flex-1 font-mono text-ui-caption font-medium text-(--color-content)"
          >
            {file.label}
          </MiddleTruncate>
          <DiffCounts additions={file.additions} deletions={file.deletions} />
        </Button>
        {file.canDiscard && onDiscardFile ? (
          <InlineAction
            reveal="always"
            label={t("Discard file")}
            motion="none"
            type="button"
            disabled={busy}
            onClick={() => onDiscardFile(file.id)}
          >
            {showChrome && <Undo2 className="icon-sm" strokeWidth={1.5} />}
          </InlineAction>
        ) : null}
        {file.canStage && onStageFile ? (
          <InlineAction
            reveal="always"
            label={t("Stage file")}
            motion="none"
            type="button"
            disabled={busy}
            onClick={() => onStageFile(file.id)}
          >
            {showChrome && <Plus className="icon-sm" strokeWidth={1.5} />}
          </InlineAction>
        ) : null}
        {accessory?.(file)}
      </ActionHost>
      {body && selectable ? (
        <SurfaceSelection context={`@${file.path}`} contentVersion={file.blocks}>
          {body}
        </SurfaceSelection>
      ) : (
        body
      )}
      {expanded && lineComments && drafts.length > 0 ? (
        <lineComments.Drafts
          drafts={drafts}
          onEdit={lineComments.onEdit}
          onRemove={lineComments.onRemove}
        />
      ) : null}
    </section>
  );
}, equalFileSectionProps);

const EMPTY_REVEALS: Record<string, FoldReveal> = {};

function equalFileSectionProps(previous: FileSectionProps, next: FileSectionProps): boolean {
  return (
    previous.viewport === next.viewport &&
    equalFileModel(previous.file, next.file) &&
    previous.expanded === next.expanded &&
    previous.focused === next.focused &&
    previous.busy === next.busy &&
    previous.reveals === next.reveals &&
    previous.fileLayout === next.fileLayout &&
    previous.diffLayout === next.diffLayout &&
    previous.rowMetrics === next.rowMetrics &&
    previous.colorScheme === next.colorScheme &&
    previous.scrollerRef === next.scrollerRef &&
    previous.onToggle === next.onToggle &&
    previous.onReveal === next.onReveal &&
    previous.onStageFile === next.onStageFile &&
    previous.onDiscardFile === next.onDiscardFile &&
    previous.onStageHunk === next.onStageHunk &&
    previous.bindRef === next.bindRef &&
    previous.onNeeded === next.onNeeded &&
    previous.accessory === next.accessory &&
    previous.lineComments === next.lineComments
  );
}

function equalFileModel(previous: UnifiedDiffFileModel, next: UnifiedDiffFileModel): boolean {
  return (
    previous.id === next.id &&
    previous.path === next.path &&
    previous.label === next.label &&
    previous.binary === next.binary &&
    previous.tooLarge === next.tooLarge &&
    previous.emptyMessage === next.emptyMessage &&
    previous.loadingLabel === next.loadingLabel &&
    previous.additions === next.additions &&
    previous.deletions === next.deletions &&
    (previous.blocks === next.blocks ||
      (previous.blocks.length === 0 && next.blocks.length === 0)) &&
    previous.canStage === next.canStage &&
    previous.canDiscard === next.canDiscard &&
    previous.canStageHunk === next.canStageHunk
  );
}

function FileBody({
  file,
  reveals,
  near,
  tokens,
  diffLayout,
  rowMetrics,
  scrollerRef,
  onReveal,
  onStageHunk,
  lineComments,
}: {
  file: UnifiedDiffFileModel;
  reveals: Record<string, FoldReveal>;
  near: boolean;
  tokens: Map<UnifiedLine, SyntaxToken[]> | null;
  diffLayout: DiffLayout;
  rowMetrics: DiffRowMetrics;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  onReveal: (foldId: string, direction: "up" | "down" | "all") => void;
  onStageHunk?: (id: string, pos: number) => void;
  lineComments?: DiffLineComments;
}) {
  useLocale();
  if (file.binary) return <EmptyBody>{t("Binary file changed")}</EmptyBody>;
  if (file.tooLarge) return <EmptyBody>{t("Diff is too large to display")}</EmptyBody>;
  if (file.loadingLabel)
    return <Skeleton label={file.loadingLabel} lines={3} className="px-3 py-2" />;
  if (file.emptyMessage) return <EmptyBody>{file.emptyMessage}</EmptyBody>;
  if (file.blocks.length === 0) return <EmptyBody>{t("No textual diff")}</EmptyBody>;

  return (
    <VirtualRows
      fileId={file.id}
      filePath={file.path}
      blocks={file.blocks}
      reveals={reveals}
      near={near}
      tokens={tokens}
      split={diffLayout === "split"}
      rowMetrics={rowMetrics}
      canStageHunk={file.canStageHunk}
      scrollerRef={scrollerRef}
      onReveal={onReveal}
      onStageHunk={onStageHunk}
      lineComments={lineComments}
    />
  );
}

function VirtualRows({
  fileId,
  filePath,
  blocks,
  reveals,
  near,
  tokens,
  split,
  rowMetrics,
  canStageHunk,
  scrollerRef,
  onReveal,
  onStageHunk,
  lineComments,
}: {
  fileId: string;
  filePath: string;
  blocks: UnifiedBlock[];
  reveals: Record<string, FoldReveal>;
  near: boolean;
  tokens: Map<UnifiedLine, SyntaxToken[]> | null;
  /** Before | after columns instead of one. */
  split: boolean;
  rowMetrics: DiffRowMetrics;
  canStageHunk?: boolean;
  scrollerRef: React.RefObject<HTMLDivElement | null>;
  onReveal: (foldId: string, direction: "up" | "down" | "all") => void;
  onStageHunk?: (id: string, pos: number) => void;
  lineComments?: DiffLineComments;
}) {
  useLocale();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const codeRef = useRef<HTMLDivElement | null>(null);
  // The after column's own scroller, in split layout only.
  const codeRightRef = useRef<HTMLDivElement | null>(null);
  const mouseRef = useRef<{ x: number; y: number } | null>(null);
  const hover = useRef<DiffHover | null>(null);
  const hoverNodes = useRef(new Map<string, HTMLElement[]>());
  const hoverActions = useRef(new Map<HTMLElement, HTMLElement[]>());
  const markedHoverNodes = useRef<HTMLElement[]>([]);
  const [selectionRows, setSelectionRows] = useState<{ start: number; end: number } | null>(null);
  const [focusedRow, setFocusedRow] = useState<number | null>(null);
  const [commentTarget, setCommentTarget] = useState<DiffCommentDraft | null>(null);
  const stageRows = !!canStageHunk && !!onStageHunk;
  const rows = useMemo(
    () => flattenVisibleRows(blocks, (foldId) => reveals[foldId], stageRows, rowMetrics),
    [blocks, fileId, reveals, rowMetrics, stageRows],
  );
  const splitRows = useMemo(
    () => (split ? buildSplitRows(rows, rowMetrics) : null),
    [rowMetrics, rows, split],
  );
  // Either way every row has a fixed height, so one window helper serves both.
  const sizedRows: readonly SizedRow[] = splitRows ?? rows;
  const rowLayout = useMemo(() => layoutRows(sizedRows), [sizedRows]);
  const totalHeight = rowLayout.totalHeight;
  const overviewMarks = useMemo(
    () => (splitRows ? splitRowMarks(splitRows, rowLayout) : unifiedRowMarks(rows, rowLayout)),
    [rows, rowLayout, splitRows],
  );
  useDiffOverviewSource(fileId, overviewMarks, bodyRef);
  const minWidthCh = useMemo(() => {
    let before = 40;
    let after = 40;
    if (splitRows) {
      for (const row of splitRows) {
        if (row.type === "hunk") {
          before = Math.max(before, row.line.text.length);
        } else if (row.type === "pair") {
          if (row.left) before = Math.max(before, row.left.text.length);
          if (row.right) after = Math.max(after, row.right.text.length);
        }
      }
    } else {
      for (const row of rows) {
        if (row.type === "line") {
          before = Math.max(before, row.line.text.length);
        }
      }
    }
    return { before: before + 10, after: after + 10 };
  }, [rows, splitRows]);
  const [range, setRange] = useState<RowWindow>(() => ({
    start: 0,
    end: 0,
    padTop: 0,
    padBottom: totalHeight,
  }));

  const commentRow = commentTarget?.row ?? null;
  const mounted = useMemo(
    () =>
      retainedDiffRows(rowLayout, [
        near ? range : null,
        selectionRows,
        focusedRow === null ? null : { start: focusedRow, end: focusedRow + 1 },
        commentRow === null ? null : { start: commentRow, end: commentRow + 1 },
      ]),
    [rowLayout, near, range, selectionRows, focusedRow, commentRow],
  );

  const updateWindow = useCallback(() => {
    const body = bodyRef.current;
    if (!body) return;
    const root = scrollerRef.current ?? verticalScrollParent(body);
    const rootRect = root
      ? root.getBoundingClientRect()
      : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    const bodyRect = body.getBoundingClientRect();
    const next = windowRows(
      sizedRows,
      rootRect.top - bodyRect.top,
      rootRect.bottom - bodyRect.top,
      UNIFIED_OVERSCAN_PX,
      rowLayout,
    );
    setRange((current) =>
      current.start === next.start &&
      current.end === next.end &&
      current.padTop === next.padTop &&
      current.padBottom === next.padBottom
        ? current
        : next,
    );
  }, [rowLayout, scrollerRef, sizedRows]);

  const hoverAt = useCallback(
    (point: { x: number; y: number } | null) => {
      const body = bodyRef.current;
      const mark = (next: DiffHover | null) => {
        const syncActions = (node: HTMLElement) => {
          for (const action of hoverActions.current.get(node) ?? []) {
            const pointerSelected =
              node.dataset.pointerRow === "true" &&
              (action.dataset.gutterAction === "stage" || node.dataset.pointerHover === "true");
            action.toggleAttribute(
              "data-selected",
              action.dataset.retainedAction === "true" || pointerSelected,
            );
          }
        };
        if (hover.current?.key === next?.key && hover.current?.side === next?.side) {
          // A comment draft may have closed since the last pointer movement.
          for (const node of markedHoverNodes.current) syncActions(node);
          return;
        }
        hover.current = next;
        for (const node of markedHoverNodes.current) {
          node.dataset.pointerRow = "false";
          node.dataset.pointerHover = "false";
          syncActions(node);
        }
        markedHoverNodes.current = [];
        if (!next || !body) return;
        markedHoverNodes.current = hoverNodes.current.get(next.key) ?? [];
        for (const node of markedHoverNodes.current) {
          node.dataset.pointerRow = "true";
          node.dataset.pointerHover =
            !splitRows || node.dataset.diffSide === next.side ? "true" : "false";
          syncActions(node);
        }
      };
      const clear = () => mark(null);
      if (point == null || !body) return clear();
      const bounds = body.getBoundingClientRect();
      let y = point.y - bounds.top - range.padTop;
      if (y < 0) return clear();
      // Only the split layout cares which column the pointer is over.
      const side: DiffSide =
        splitRows && point.x < bounds.left + bounds.width / 2 ? "before" : "after";
      for (let index = range.start; index < range.end; index += 1) {
        const row = sizedRows[index];
        if (!row) break;
        if (y < row.height) {
          const key = splitRows
            ? splitRowKey(splitRows[index], index)
            : diffRowKey(rows[index], index);
          mark({ key, side });
          return;
        }
        y -= row.height;
      }
      clear();
    },
    [range.end, range.padTop, range.start, rows, sizedRows, splitRows],
  );

  // Re-index hover nodes only when the mounted DOM can change: the virtual window,
  // the row set, the comment draft (it mounts its own gutter actions), or visibility.
  // Unrelated commits (comment keystrokes, staging state, hover) must not rescan.
  useLayoutEffect(() => {
    const nodes = new Map<string, HTMLElement[]>();
    const actions = new Map<HTMLElement, HTMLElement[]>();
    const marked: HTMLElement[] = [];
    for (const node of bodyRef.current?.querySelectorAll<HTMLElement>("[data-diff-hover-key]") ??
      []) {
      const key = node.dataset.diffHoverKey!;
      const group = nodes.get(key) ?? [];
      group.push(node);
      nodes.set(key, group);
      actions.set(node, [...node.querySelectorAll<HTMLElement>("[data-gutter-action]")]);
      if (node.dataset.pointerRow === "true") marked.push(node);
    }
    hoverNodes.current = nodes;
    hoverActions.current = actions;
    markedHoverNodes.current = marked;
    if (!marked.length) hover.current = null;
  }, [commentTarget, mounted, near, rows, splitRows]);

  useLayoutEffect(() => {
    if (!near) return;
    updateWindow();
  }, [near, updateWindow, totalHeight]);

  useLayoutEffect(() => {
    if (!near) return;
    hoverAt(mouseRef.current);
  }, [hoverAt, near]);

  useLayoutEffect(() => {
    if (!near) return;
    const body = bodyRef.current;
    if (!body) return;
    const apply = () => {
      // A custom property write restyles every row under it, so skip an unchanged width
      // (a height-only resize fires this observer too).
      const next = `${body.clientWidth}px`;
      if (body.style.getPropertyValue("--unified-body-width") !== next) {
        body.style.setProperty("--unified-body-width", next);
      }
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(body);
    return () => observer.disconnect();
  }, [near, totalHeight]);

  useEffect(() => {
    if (!near) return;
    const body = bodyRef.current;
    const root = scrollerRef.current ?? (body ? verticalScrollParent(body) : null);
    const target: HTMLElement | Window = root ?? window;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        updateWindow();
        hoverAt(mouseRef.current);
      });
    };
    target.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      target.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [hoverAt, near, scrollerRef, updateWindow]);

  useEffect(() => {
    if (!near) return;
    const body = bodyRef.current;
    if (!body) return;

    // WebKit can latch a wheel gesture to a horizontal scroller instead of
    // chaining its vertical delta to the surrounding unified diff.
    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey || event.deltaY === 0) return;
      const target = event.target instanceof Node ? event.target : null;
      const code = [codeRef.current, codeRightRef.current].find(
        (node) => node && target && node.contains(target),
      );
      const ownScroller = scrollerRef.current;
      const verticalScroller =
        ownScroller && ownScroller.scrollHeight > ownScroller.clientHeight + 1
          ? ownScroller
          : verticalScrollParent(body, true);
      if (!verticalScroller) return;

      const scale =
        event.deltaMode === 1
          ? rowMetrics.line
          : event.deltaMode === 2
            ? verticalScroller.clientHeight
            : 1;
      const before = verticalScroller.scrollTop;
      const max = verticalScroller.scrollHeight - verticalScroller.clientHeight;
      const next = Math.min(max, Math.max(0, before + event.deltaY * scale));
      if (next === before) return;

      event.preventDefault();
      verticalScroller.scrollTop = next;
      // Cancelling the native gesture also cancels its horizontal component.
      // Preserve diagonal touchpad scrolling in the column under the pointer.
      if (code && event.deltaX !== 0) {
        const horizontalScale = event.deltaMode === 2 ? code.clientWidth : scale;
        code.scrollLeft += event.deltaX * horizontalScale;
      }
    };

    body.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      body.removeEventListener("wheel", onWheel);
    };
  }, [near, rowMetrics, scrollerRef, split]);

  const hasSelection = selectionRows !== null;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keep selected rows mounted while the DOM selection crosses virtualized diff lines.
  useEffect(() => {
    if (!near && !hasSelection) return;
    const onSelectionChange = () => {
      const body = bodyRef.current;
      const selection = document.getSelection();
      const indices = [
        diffRowIndex(body, selection?.anchorNode),
        diffRowIndex(body, selection?.focusNode),
      ].filter((index): index is number => index !== null);
      const next =
        !selection?.isCollapsed && indices.length
          ? { start: Math.min(...indices), end: Math.max(...indices) + 1 }
          : null;
      setSelectionRows((current) =>
        current?.start === next?.start && current?.end === next?.end ? current : next,
      );
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, [hasSelection, near]);

  const stageHunk = useStableCallback(onStageHunk);
  const revealFold = useStableCallback(onReveal);
  const commentOnLine = useCallback(
    (key: string, line: UnifiedLine, button: HTMLElement) =>
      setCommentTarget({
        key,
        line,
        anchor: button.getBoundingClientRect(),
        row: diffRowIndex(bodyRef.current, button),
      }),
    [],
  );

  const renderBody = near || hasSelection || focusedRow !== null || !!commentTarget;
  const lanePad = { paddingTop: mounted.items[0]?.gap ?? 0, paddingBottom: mounted.padBottom };
  const renderLane = (lane: Lane) =>
    mounted.items.map(({ index: rowIndex, gap }, slot) => {
      const row = rows[rowIndex];
      const key = diffRowKey(row, rowIndex);
      return (
        <div
          key={`${lane}-${key}`}
          data-row-index={rowIndex}
          className="relative"
          style={slot && gap ? { paddingTop: gap } : undefined}
        >
          <DiffLane
            hoverKey={key}
            fileId={fileId}
            row={row}
            lane={lane}
            hovered={false}
            commenting={commentTarget?.key === key}
            tokens={row.type === "line" ? tokens?.get(row.line) : undefined}
            onReveal={revealFold}
            onStage={
              row.type === "line" && row.stage && row.line.pos != null ? stageHunk : undefined
            }
            onComment={
              lane === "gutter" && row.type === "line" && row.line.kind !== "hunk"
                ? commentOnLine
                : undefined
            }
          />
        </div>
      );
    });

  const renderSplitLane = (side: DiffSide, lane: Lane) =>
    mounted.items.map(({ index: rowIndex, gap }, slot) => {
      const row = splitRows![rowIndex];
      const key = splitRowKey(row, rowIndex);
      const sideKey = `${key}:${side}`;
      const line = row.type === "pair" ? (side === "before" ? row.left : row.right) : null;
      // One stage button per row, on the after side unless that side is empty.
      const stageHere =
        row.type === "pair" &&
        row.stagePos !== undefined &&
        (side === "after" || row.right === null);
      return (
        <div
          key={`${side}-${lane}-${key}`}
          data-row-index={rowIndex}
          className="relative"
          style={slot && gap ? { paddingTop: gap } : undefined}
        >
          <SplitLane
            hoverKey={key}
            fileId={fileId}
            row={row}
            side={side}
            lane={lane}
            hovered={false}
            rowHovered={false}
            commenting={commentTarget?.key === sideKey}
            tokens={line ? tokens?.get(line) : undefined}
            onReveal={revealFold}
            stagePos={row.type === "pair" ? row.stagePos : undefined}
            onStage={
              stageHere && row.type === "pair" && row.stagePos !== undefined ? stageHunk : undefined
            }
            onComment={
              lane === "gutter" && line && line.kind !== "hunk" ? commentOnLine : undefined
            }
          />
        </div>
      );
    });

  return (
    <>
      {splitRows ? (
        <div
          aria-hidden="true"
          dir="ltr"
          className="flex border-b border-stroke text-ui-caption text-(--ui-text-muted)"
        >
          <span className="min-w-0 flex-1 px-3 py-0.5">{t("Before")}</span>
          <span className="min-w-0 flex-1 border-l border-stroke px-3 py-0.5">{t("After")}</span>
        </div>
      ) : null}
      {renderBody ? (
        <div
          ref={bodyRef}
          dir="ltr"
          onFocusCapture={(event) => setFocusedRow(diffRowIndex(event.currentTarget, event.target))}
          onBlurCapture={(event) =>
            setFocusedRow(diffRowIndex(event.currentTarget, event.relatedTarget))
          }
          data-diff-body
          className="flex"
          onMouseMove={(event) => {
            mouseRef.current = { x: event.clientX, y: event.clientY };
            hoverAt(mouseRef.current);
          }}
          onMouseLeave={() => {
            mouseRef.current = null;
            hoverAt(null);
          }}
        >
          {splitRows ? (
            <>
              {/* Each column scrolls sideways on its own, as the inline view
                does; the before gutter sits above the after one so a fold
                bar spanning both stays clickable. */}
              <div className="flex min-w-0 flex-1">
                <div
                  className="relative z-2 w-[var(--diff-gutter-w,3rem)] shrink-0"
                  style={lanePad}
                >
                  {renderSplitLane("before", "gutter")}
                </div>
                <div ref={codeRef} className="min-w-0 flex-1 overflow-x-auto overscroll-x-none">
                  <div
                    style={{
                      ...lanePad,
                      minWidth: `max(100%, calc(${minWidthCh.before}ch * var(--diff-zoom, 1)))`,
                    }}
                  >
                    {renderSplitLane("before", "code")}
                  </div>
                </div>
              </div>
              <div className="flex min-w-0 flex-1 border-l border-stroke">
                <div
                  className="relative z-1 w-[var(--diff-gutter-w,3rem)] shrink-0"
                  style={lanePad}
                >
                  {renderSplitLane("after", "gutter")}
                </div>
                <div
                  ref={codeRightRef}
                  className="min-w-0 flex-1 overflow-x-auto overscroll-x-none"
                >
                  <div
                    style={{
                      ...lanePad,
                      minWidth: `max(100%, calc(${minWidthCh.after}ch * var(--diff-zoom, 1)))`,
                    }}
                  >
                    {renderSplitLane("after", "code")}
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="relative z-1 w-[var(--diff-gutter-w,3rem)] shrink-0" style={lanePad}>
                {renderLane("gutter")}
              </div>
              <div ref={codeRef} className="min-w-0 flex-1 overflow-x-auto overscroll-x-none">
                <div
                  style={{
                    ...lanePad,
                    minWidth: `max(100%, calc(${minWidthCh.before}ch * var(--diff-zoom, 1)))`,
                  }}
                >
                  {renderLane("code")}
                </div>
              </div>
            </>
          )}
        </div>
      ) : (
        <div ref={bodyRef} style={{ height: totalHeight }} />
      )}
      {commentTarget ? (
        <DiffCommentComposer
          path={filePath}
          target={commentTarget}
          onDismiss={() => setCommentTarget(null)}
          review={lineComments ? lineReview(lineComments, filePath, commentTarget.line) : undefined}
        />
      ) : null}
    </>
  );
}

/**
 * The composer's review action for one line; a line without a number on its side, or one the
 * owner says takes no review comment, has none.
 */
function lineReview(comments: DiffLineComments, path: string, line: UnifiedLine) {
  const side = line.kind === "del" ? "old" : "new";
  const number = side === "old" ? line.oldNumber : line.newNumber;
  if (number == null) return undefined;
  const target = { path, side, line: number } as const;
  if (comments.canComment && !comments.canComment(target)) return undefined;
  return {
    label: comments.label,
    onAdd: (body: string) => comments.onAdd(target, body),
  };
}

type Lane = "gutter" | "code";
type DiffSide = "before" | "after";

type DiffHover = { key: string; side: DiffSide };

type DiffCommentDraft = {
  key: string;
  line: UnifiedLine;
  anchor: DOMRect;
  row: number | null;
};

function diffRowIndex(body: HTMLElement | null, node: Node | null | undefined) {
  const element = node instanceof Element ? node : node?.parentElement;
  const row = element?.closest<HTMLElement>("[data-row-index]");
  return row && body?.contains(row) ? Number(row.dataset.rowIndex) : null;
}

function diffRowKey(row: DiffViewRow, index: number) {
  if (row.type === "fold") return `fold-${row.id}`;
  return `${index}-${row.line.kind}-${row.line.oldNumber ?? "x"}-${row.line.newNumber ?? "x"}`;
}

function splitRowKey(row: SplitRow, index: number) {
  if (row.type === "fold") return `fold-${row.id}`;
  if (row.type === "hunk") return `${index}-hunk`;
  return `${index}-${row.left?.oldNumber ?? "x"}-${row.right?.newNumber ?? "x"}`;
}

// Row heights follow the zoom variables set on the diff scroller.
const LINE_HEIGHT: CSSProperties = { height: "var(--diff-line-h, 20px)" };
const FOLD_HEIGHT: CSSProperties = { height: "var(--diff-fold-h, 32px)" };
const HUNK_HEIGHT: CSSProperties = { height: "var(--diff-hunk-h, 22px)" };

/** One cell of a split row: a lane of one column. */
const SplitLane = memo(function SplitLane({
  hoverKey,
  fileId,
  stagePos,
  row,
  side,
  lane,
  hovered,
  rowHovered,
  commenting,
  tokens,
  onReveal,
  onStage,
  onComment,
}: {
  hoverKey: string;
  fileId: string;
  stagePos?: number;
  row: SplitRow;
  side: DiffSide;
  lane: Lane;
  /** The pointer is over this column of the row. */
  hovered: boolean;
  /** The pointer is over the row, in either column. */
  rowHovered: boolean;
  commenting: boolean;
  tokens?: SyntaxToken[];
  onReveal?: (foldId: string, direction: "up" | "down" | "all") => void;
  onStage?: (fileId: string, pos: number) => void;
  onComment?: (key: string, line: UnifiedLine, button: HTMLElement) => void;
}) {
  useLocale();
  if (row.type === "fold") {
    // The bar is drawn once, from the before gutter, across both columns.
    if (side === "before" && lane === "gutter") {
      return (
        <div className="relative z-2" style={FOLD_HEIGHT}>
          <div
            className="absolute inset-y-0 left-0"
            style={{ width: "var(--unified-body-width, 100%)" }}
          >
            <FoldBar foldId={row.id} hidden={row.hidden} onReveal={onReveal!} />
          </div>
        </div>
      );
    }
    return <div style={FOLD_HEIGHT} />;
  }
  if (row.type === "hunk") {
    return side === "before" ? (
      <DiffLineRow line={row.line} lane={lane} hovered={false} commenting={false} />
    ) : (
      <div className="bg-(--ui-workspace-canvas-surface)" style={HUNK_HEIGHT} />
    );
  }
  const line = side === "before" ? row.left : row.right;
  if (!line) {
    return <div className="bg-(--ui-workspace-canvas-surface)" style={LINE_HEIGHT} />;
  }
  return (
    <DiffLineRow
      line={line}
      hoverKey={hoverKey}
      fileId={fileId}
      stagePos={stagePos}
      side={side}
      lane={lane}
      numberFrom={side === "before" ? "old" : "new"}
      hovered={hovered}
      stageVisible={rowHovered}
      commenting={commenting}
      tokens={tokens}
      onStage={onStage}
      onComment={onComment}
    />
  );
});

const DiffLane = memo(function DiffLane({
  hoverKey,
  fileId,
  row,
  lane,
  hovered,
  commenting,
  tokens,
  onReveal,
  onStage,
  onComment,
}: {
  hoverKey: string;
  fileId: string;
  stagePos?: number;
  row: DiffViewRow;
  lane: Lane;
  hovered: boolean;
  commenting: boolean;
  tokens?: SyntaxToken[];
  onReveal?: (foldId: string, direction: "up" | "down" | "all") => void;
  onStage?: (fileId: string, pos: number) => void;
  onComment?: (key: string, line: UnifiedLine, button: HTMLElement) => void;
}) {
  useLocale();
  if (row.type === "fold") {
    if (lane === "gutter") {
      return (
        <div className="relative z-2" style={FOLD_HEIGHT}>
          <div
            className="absolute inset-y-0 left-0"
            style={{ width: "var(--unified-body-width, 100%)" }}
          >
            <FoldBar foldId={row.id} hidden={row.hidden} onReveal={onReveal!} />
          </div>
        </div>
      );
    }
    return <div style={FOLD_HEIGHT} />;
  }
  return (
    <DiffLineRow
      line={row.line}
      hoverKey={hoverKey}
      fileId={fileId}
      stagePos={row.line.pos}
      lane={lane}
      hovered={hovered}
      commenting={commenting}
      tokens={tokens}
      onStage={onStage}
      onComment={onComment}
    />
  );
});

function FoldBar({
  foldId,
  hidden,
  onReveal,
}: {
  hidden: number;
  foldId: string;
  onReveal: (foldId: string, direction: "up" | "down" | "all") => void;
}) {
  useLocale();
  return (
    <div
      className="flex items-center gap-1 bg-(--ui-workspace-reading-muted) px-2"
      style={FOLD_HEIGHT}
    >
      <Button
        size="sm"
        inset
        iconOnly
        label={t("Expand unmodified lines upward")}
        variant="ghost"
        motion="none"
        type="button"
        onClick={() => onReveal(foldId, "up")}
      >
        <ChevronUp className="icon-sm" strokeWidth={1.5} />
      </Button>
      <Button
        size="sm"
        inset
        iconOnly
        label={t("Expand unmodified lines downward")}
        variant="ghost"
        motion="none"
        type="button"
        onClick={() => onReveal(foldId, "down")}
      >
        <ChevronDown className="icon-sm" strokeWidth={1.5} />
      </Button>
      <Button
        size="sm"
        inset
        variant="ghost"
        motion="none"
        type="button"
        onClick={() => onReveal(foldId, "all")}
        align="start"
        className="min-w-0 flex-1 font-mono"
      >
        {hidden === 1
          ? t("{p0} unmodified line", { p0: hidden })
          : t("{p0} unmodified lines", { p0: hidden })}
      </Button>
    </div>
  );
}

const DiffLineRow = memo(function DiffLineRow({
  line,
  hoverKey,
  fileId,
  stagePos,
  side,
  lane,
  numberFrom,
  hovered,
  stageVisible = hovered,
  commenting,
  tokens,
  onStage,
  onComment,
}: {
  line: UnifiedLine;
  hoverKey?: string;
  fileId?: string;
  stagePos?: number;
  side?: DiffSide;
  lane: Lane;
  /** Which of the line's numbers to show. Default: the one its kind implies. */
  numberFrom?: "old" | "new";
  hovered: boolean;
  /** Show the stage button. Default: whenever `hovered`. */
  stageVisible?: boolean;
  commenting: boolean;
  tokens?: SyntaxToken[];
  onStage?: (fileId: string, pos: number) => void;
  onComment?: (key: string, line: UnifiedLine, button: HTMLElement) => void;
}) {
  useLocale();
  if (line.kind === "hunk") {
    return (
      <div className="flex items-center bg-(--ui-workspace-canvas-surface)" style={HUNK_HEIGHT}>
        {lane === "code" ? (
          <span className="px-3 font-mono diff-meta-text leading-none text-(--ui-text-muted)">
            {line.text}
          </span>
        ) : null}
      </div>
    );
  }
  const added = line.kind === "add";
  const deleted = line.kind === "del";
  const number =
    numberFrom === "old" || (numberFrom === undefined && deleted) ? line.oldNumber : line.newNumber;
  const row = added ? "bg-diff-add-bg" : deleted ? "bg-diff-del-bg" : "";
  const gutterTint = added ? "bg-diff-add-gutter" : deleted ? "bg-diff-del-gutter" : "";
  const gutterText = added
    ? "text-diff-add-fg"
    : deleted
      ? "text-diff-del-fg"
      : "text-(--ui-text-muted)";

  if (lane === "gutter") {
    return (
      <div
        data-diff-hover-key={hoverKey}
        data-diff-side={side}
        data-pointer-row="false"
        data-pointer-hover="false"
        className={`relative flex items-center ${row}`}
        style={LINE_HEIGHT}
      >
        {gutterTint ? (
          <span className={`pointer-events-none absolute inset-0 ${gutterTint}`} />
        ) : null}
        <span
          className={`relative block w-full pe-2 text-end font-mono diff-meta-text leading-none tabular-nums ${gutterText}`}
        >
          {number ?? ""}
        </span>
        {onComment ? (
          <ActionHost
            selected={hovered || commenting}
            data-gutter-action="comment"
            data-retained-action={hovered || commenting ? "true" : "false"}
            className="absolute top-0.5 left-0.5 z-1"
          >
            <InlineAction
              label={t("Comment on line {p0}", { p0: number ?? "" }).trim()}
              motion="none"
              type="button"
              onClick={(event) =>
                onComment(
                  side ? `${hoverKey}:${side}` : (hoverKey ?? ""),
                  line,
                  event.currentTarget,
                )
              }
            >
              <MessageSquarePlus className="icon-xs" strokeWidth={1.5} />
            </InlineAction>
          </ActionHost>
        ) : null}
        {onStage ? (
          <ActionHost
            selected={stageVisible}
            data-gutter-action="stage"
            data-retained-action={stageVisible ? "true" : "false"}
            className="absolute top-0.5 left-full z-1 ms-0.5"
          >
            <InlineAction
              label={t("Stage hunk")}
              motion="none"
              type="button"
              onClick={() => {
                if (fileId !== undefined && stagePos !== undefined) onStage(fileId, stagePos);
              }}
            >
              <Plus className="icon-xs" strokeWidth={1.5} />
            </InlineAction>
          </ActionHost>
        ) : null}
      </div>
    );
  }

  return (
    <div className={`flex items-center ${row}`} style={LINE_HEIGHT}>
      {/* Width is counted in minWidthCh. select-none keeps the glyph and the
          screen-reader cue out of copied code. */}
      <span
        className={`w-7 shrink-0 select-none ps-3 font-mono diff-code-text leading-none font-medium ${gutterText}`}
      >
        <span aria-hidden="true">{added ? "+" : deleted ? "−" : ""}</span>
        {added || deleted ? (
          <span className="sr-only">{added ? t("Added: ") : t("Removed: ")}</span>
        ) : null}
      </span>
      <span
        className={`whitespace-pre pe-3 font-mono diff-code-text leading-none ${line.kind === "context" ? "text-(--ui-text-secondary)" : "text-content"}`}
      >
        {renderLineText(line, tokens)}
      </span>
    </div>
  );
});

function renderLineText(line: UnifiedLine, tokens?: SyntaxToken[]) {
  const pieces = tokens && tokens.length > 0 ? tokens : [{ text: line.text }];
  if (pieces.length === 1 && !pieces[0]?.color) {
    return line.text;
  }
  return (
    <>
      {pieces.map((piece, index) => (
        <span key={index} style={piece.color ? { color: piece.color } : undefined}>
          {piece.text}
        </span>
      ))}
    </>
  );
}

function EmptyBody({ children }: { children: string }) {
  useLocale();
  return (
    <InlineMessage tone="info" inset="row">
      {children}
    </InlineMessage>
  );
}

function DiffCounts({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <DiffStat
      additions={additions}
      deletions={deletions}
      size="caption"
      weight="medium"
      className="font-sans"
    />
  );
}

function verticalScrollParent(el: HTMLElement, requireScrollable = false): HTMLElement | null {
  let current = el.parentElement;
  while (current) {
    const overflowY = getComputedStyle(current).overflowY;
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      (!requireScrollable || current.scrollHeight > current.clientHeight + 1)
    ) {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function isNearViewport(section: HTMLElement, root: HTMLElement | null, margin: number) {
  const bounds = section.getBoundingClientRect();
  const view = root
    ? root.getBoundingClientRect()
    : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  return bounds.bottom + margin > view.top && bounds.top - margin < view.bottom;
}

function initiallyOpenFiles(
  files: readonly UnifiedDiffFileModel[],
  mode: InitialExpansion,
): Set<string> {
  if (mode === "none" || files.length === 0) return new Set();
  if (mode === "first") return new Set([files[0].id]);
  return new Set(files.map((file) => file.id));
}
