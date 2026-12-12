import { StatusDot } from "../../../shared/ui/StatusDot";
import { LiveText } from "../../../shared/ui/LiveText";
import { Text } from "../../../shared/ui/Text";
import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useVirtualizer, defaultRangeExtractor } from "@tanstack/react-virtual";
import { ActionHost, InlineAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { Minus, Plus } from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n/git";
import { collator } from "../../../shared/lib/intl";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { deferDuringResize } from "../../../shared/lib/resizeGesture";
import { FileTypeIcon } from "../../files/public/FileTypeIcon";
import { selectTreePaths, type TreeSelectionModifiers } from "../../files/public/treeSelection";

import type { ChangesView } from "../../settings";
import { basename, type GitChangedFile, type GitFileDiffKind } from "../../../platform/tauri/fs";
import { ChangeRow, ChangeSelectionCtx, statusTone, virtualRowStyle } from "./ChangeRow";

const ROW_HEIGHT_FALLBACK = 28;

/** A file row is keyed by its path (`data-git-row`), a folder row by this. */
const dirRowKey = (path: string) => `dir:${path}`;

/** The compact control height in px for the current density (a probe resolves rem and zoom). */
function readRowHeight(list: HTMLElement): number {
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:absolute;visibility:hidden;pointer-events:none;block-size:var(--ui-control-height-compact)";
  list.appendChild(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height > 0 ? height : ROW_HEIGHT_FALLBACK;
}

/** Folders the user collapsed in tree view, keyed `<kind>:<dir>`. */
const collapsedDirs = new Set<string>();

type ChangeDir = {
  name: string;
  /** Path relative to the repo root; "" for the implicit root. */
  path: string;
  dirs: ChangeDir[];
  files: GitChangedFile[];
  /** Status shared by every descendant, or null when they differ. */
  status: string | null;
};

type ChangeRowProps = {
  onOpenInEditor?: (path: string, pin?: boolean) => void;
  files: GitChangedFile[];
  view: ChangesView;
  kind: GitFileDiffKind;
  selected?: string;
  selectedKind?: GitFileDiffKind;
  busy: string | null;
  onOpenFile: (path: string, kind: GitFileDiffKind, pin?: boolean) => void;
  onAction: (file: GitChangedFile, action: "stage" | "unstage" | "discard") => void;
  onSelectionAction?: (
    files: GitChangedFile[],
    action: "stage" | "unstage" | "discard",
  ) => void | Promise<void>;
  onFolderAction: (relative: string, action: "stage" | "unstage") => void;
};

export function ChangeList({ files, view, ...rest }: ChangeRowProps) {
  useLocale();
  const [collapsedVersion, setCollapsedVersion] = useState(0);
  // The row that last held focus (file path or folder key): the grid's one tab stop.
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const tree = useMemo(() => buildChangeTree(files), [files]);
  const listRef = useRef<HTMLDivElement>(null);
  const openFile = useStableCallback(rest.onOpenFile);
  const openEditor = useStableCallback(rest.onOpenInEditor);
  const fileAction = useStableCallback(rest.onAction);

  // Raw selection as the user left it; paths of files that left the list are
  // dropped when read (`paths`) and from the stored set on the next change.
  const [rawPaths, setRawPaths] = useState(() => new Set<string>());
  const anchor = useRef<string | null>(null);
  const visibleRows = useMemo(() => {
    const result: Array<{ file?: GitChangedFile; dir?: ChangeDir; depth?: number }> = [];
    const visit = (dir: ChangeDir, depth: number) => {
      for (const child of dir.dirs) {
        result.push({ dir: child, depth });
        if (!collapsedDirs.has(`${rest.kind}:${child.path}`)) visit(child, depth + 1);
      }
      for (const file of dir.files) result.push({ file, depth });
    };
    if (view === "tree") visit(tree, 0);
    else for (const file of files) result.push({ file });
    return result;
  }, [files, tree, view, rest.kind, collapsedVersion]);
  const visiblePaths = useMemo(
    () => visibleRows.flatMap((row) => (row.file ? [row.file.path] : [])),
    [visibleRows],
  );
  const filesByPath = useMemo(() => new Map(files.map((file) => [file.path, file])), [files]);
  const prunePaths = (current: Set<string>) =>
    [...current].every((path) => filesByPath.has(path))
      ? current
      : new Set([...current].filter((path) => filesByPath.has(path)));
  const paths = useMemo(() => prunePaths(rawPaths), [rawPaths, filesByPath]);
  const visibleKeys = useMemo(
    () => visibleRows.map((row) => (row.file ? row.file.path : dirRowKey(row.dir!.path))),
    [visibleRows],
  );
  // Roving tab stop: the focused row, else the first, so the list is one Tab stop even when the
  // focused row left it. It stays mounted while virtualized so keyboard users can always enter.
  const tabIndexRow = Math.max(0, visibleKeys.indexOf(focusedKey ?? ""));
  const tabKey = visibleKeys[tabIndexRow];
  // Rows are one compact control tall: follow the density token instead of a fixed 28px.
  const [rowHeight, setRowHeight] = useState(ROW_HEIGHT_FALLBACK);
  const virtual = useVirtualizer({
    count: visibleRows.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => rowHeight,
    getItemKey: (index) => visibleKeys[index],
    enabled: visibleRows.length > 80 && !!scrollElement,
    overscan: 8,
    scrollMargin,
    rangeExtractor: (range) => {
      const indexes = defaultRangeExtractor(range);
      if (visibleRows.length > 0 && !indexes.includes(tabIndexRow)) indexes.push(tabIndexRow);
      return indexes.sort((a, b) => a - b);
    },
  });
  const virtualized = visibleRows.length > 80;
  useLayoutEffect(() => {
    virtual.measure();
  }, [rowHeight]);
  // Reason: the virtualizer needs the scroll container, the list's offset in it and the density's
  // row height. A list that renders every row uses none of them, so it measures and observes nothing.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || !virtualized) return;
    let parent = list.parentElement;
    while (parent && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY))
      parent = parent.parentElement;
    setScrollElement(parent);
    if (!parent) return;
    const scroller = parent;
    // The probe forces a layout, and the row height follows the density token and zoom, not the
    // list size: read it on mount, when the root's density, class or style changes (the
    // attributes that set the token and the root font) and when the window is resized (zoom),
    // never from the size observer below. A hidden list probes 0 and keeps the fallback.
    const measureRowHeight = () => {
      setRowHeight((previous) => {
        const next = readRowHeight(list);
        return Math.abs(previous - next) < 0.5 ? previous : next;
      });
    };
    const measureRowHeightSettled = deferDuringResize(measureRowHeight);
    const measure = () => {
      const margin =
        list.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      setScrollMargin((previous) => (Math.abs(previous - margin) < 0.5 ? previous : margin));
    };
    measureRowHeight();
    measure();
    const rootObserver =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(measureRowHeight);
    rootObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-control-density"],
    });
    window.addEventListener("resize", measureRowHeightSettled);
    // Only content above the list inside its scroll container moves it: the list and its
    // ancestors there (a resize includes content inserted later) and their preceding siblings.
    // Observe those sizes instead of forcing layout every render.
    const observer = new ResizeObserver(measure);
    for (let element: Element | null = list; element && element !== scroller;) {
      observer.observe(element);
      for (let sibling = element.previousElementSibling; sibling;) {
        observer.observe(sibling);
        sibling = sibling.previousElementSibling;
      }
      element = element.parentElement;
    }
    return () => {
      observer.disconnect();
      rootObserver?.disconnect();
      window.removeEventListener("resize", measureRowHeightSettled);
      measureRowHeightSettled.cancel();
    };
  }, [view, rest.kind, virtualized]);
  const toggleDir = useStableCallback((path: string) => {
    const key = `${rest.kind}:${path}`;
    if (collapsedDirs.has(key)) collapsedDirs.delete(key);
    else collapsedDirs.add(key);
    setCollapsedVersion((value) => value + 1);
  });
  const focusRow = (key: string) => {
    setFocusedKey(key);
    if (virtualized) virtual.scrollToIndex(visibleKeys.indexOf(key), { align: "auto" });
    const rowSelector = `[data-git-row="${CSS.escape(key)}"] [role="gridcell"] button`;
    const focus = () =>
      listRef.current
        ?.querySelector<HTMLButtonElement>(rowSelector)
        ?.focus({ preventScroll: true });
    if (listRef.current?.querySelector(rowSelector)) focus();
    else requestAnimationFrame(focus);
  };

  // An anchor whose file left the list no longer anchors a range.
  const liveAnchor = () =>
    anchor.current && filesByPath.has(anchor.current) ? anchor.current : null;
  const select = useStableCallback(
    (path: string, modifiers: TreeSelectionModifiers = {}, preserve = false) => {
      setFocusedKey(path);
      if (preserve && paths.has(path)) return;
      const previousAnchor = liveAnchor();
      anchor.current = previousAnchor;
      const visible = modifiers.shiftKey ? visiblePaths : [];
      setRawPaths((current) =>
        selectTreePaths(prunePaths(current), path, previousAnchor, visible, modifiers),
      );
      if (!modifiers.shiftKey) anchor.current = path;
    },
  );
  const selectedFiles = useMemo(() => files.filter((file) => paths.has(file.path)), [files, paths]);
  const targets = useStableCallback((file: GitChangedFile) =>
    paths.has(file.path) ? selectedFiles : [file],
  );
  const action = useStableCallback(
    (file: GitChangedFile, kind: "stage" | "unstage" | "discard") => {
      const chosen = targets(file);
      if (rest.onSelectionAction) void rest.onSelectionAction(chosen, kind);
      else for (const target of chosen) rest.onAction(target, kind);
    },
  );
  const folderAction = useStableCallback(rest.onFolderAction);
  const renderRow = (index: number, start?: number) => {
    const row = visibleRows[index];
    return row.file ? (
      <ChangeRow
        key={`${rest.kind}:${row.file.path}`}
        file={row.file}
        selected={
          paths.size
            ? paths.has(row.file.path)
            : isActive(row.file, rest.selected, rest.selectedKind, rest.kind)
        }
        busy={rest.busy === row.file.relative || !!rest.busy?.startsWith("folder:")}
        kind={rest.kind}
        depth={row.depth}
        virtualStart={start}
        virtualHeight={start === undefined ? undefined : rowHeight}
        position={index + 1}
        tabStop={visibleKeys[index] === tabKey}
        onOpenFile={openFile}
        onOpenInEditor={rest.onOpenInEditor ? openEditor : undefined}
        onAction={fileAction}
      />
    ) : (
      <ChangeDirRow
        key={`dir:${row.dir!.path}`}
        name={row.dir!.name}
        path={row.dir!.path}
        status={row.dir!.status}
        depth={row.depth!}
        kind={rest.kind}
        busy={!!rest.busy}
        virtualStart={start}
        virtualHeight={start === undefined ? undefined : rowHeight}
        position={index + 1}
        tabStop={visibleKeys[index] === tabKey}
        open={!collapsedDirs.has(`${rest.kind}:${row.dir!.path}`)}
        onToggle={toggleDir}
        onFolderAction={folderAction}
      />
    );
  };
  const content = virtualized
    ? virtual.getVirtualItems().map((item) => renderRow(item.index, item.start - scrollMargin))
    : visibleRows.map((_, index) => renderRow(index));
  const context = useMemo(() => ({ select, targets, action }), [select, targets, action]);
  return (
    <ChangeSelectionCtx.Provider value={context}>
      <li className="list-none">
        {selectedFiles.length > 1 ? (
          <LiveText
            size="caption"
            tone="secondary"
            className="block px-3 py-1"
            text={t("{p0} selected entries", { p0: selectedFiles.length })}
          />
        ) : null}
        {/* A grid, not a listbox: every row holds independent buttons, which options may not. The
            grid is one Tab stop (the focused row's open button); arrows move between rows and
            ArrowRight/ArrowLeft between a row's controls. */}
        <div
          ref={listRef}
          role="grid"
          aria-label={rest.kind === "staged" ? t("Staged Changes") : t("Changes")}
          aria-multiselectable
          aria-rowcount={visibleRows.length}
          tabIndex={-1}
          style={virtualized ? { position: "relative", height: virtual.getTotalSize() } : undefined}
          onFocusCapture={(event) => {
            const key = (event.target as HTMLElement).closest<HTMLElement>("[data-git-row]")
              ?.dataset.gitRow;
            if (key) setFocusedKey(key);
          }}
          onKeyDown={(event) => {
            const target = event.target as HTMLElement;
            const rowElement = target.closest<HTMLElement>("[data-git-row]");
            if (!rowElement) return;
            const key = rowElement.dataset.gitRow!;
            // Selection chords, Escape and Enter belong to a file's open button, not to the row's
            // inline actions or a folder row.
            const filePath = target.closest<HTMLElement>("[data-git-file]")?.dataset.gitFile;
            const mod = event.ctrlKey || event.metaKey;
            if (filePath && mod && !event.altKey && event.key.toLowerCase() === "a") {
              event.preventDefault();
              event.stopPropagation();
              setRawPaths(new Set(visiblePaths));
              anchor.current = liveAnchor() ?? filePath;
            } else if (filePath && mod && event.key === " ") {
              event.preventDefault();
              select(filePath, { ctrlKey: true });
            } else if (
              ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) &&
              !event.altKey
            ) {
              event.preventDefault();
              event.stopPropagation();
              const index = visibleKeys.indexOf(key);
              const next =
                event.key === "Home"
                  ? visibleKeys[0]
                  : event.key === "End"
                    ? visibleKeys[visibleKeys.length - 1]
                    : visibleKeys[
                        Math.min(
                          visibleKeys.length - 1,
                          Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)),
                        )
                      ];
              if (next) {
                // Folder rows take focus only; files also follow the selection and open their diff.
                const file = filesByPath.get(next);
                if (file && (!mod || event.shiftKey)) select(next, event);
                focusRow(next);
                if (file && !mod && !event.shiftKey && file.status !== "deleted")
                  rest.onOpenFile(file.path, rest.kind);
              }
            } else if (
              (event.key === "ArrowRight" || event.key === "ArrowLeft") &&
              !event.altKey &&
              !mod &&
              !event.shiftKey
            ) {
              const cells = [
                ...rowElement.querySelectorAll<HTMLButtonElement>(
                  '[role="gridcell"] button:not(:disabled)',
                ),
              ];
              const from = cells.indexOf(target.closest("button") as HTMLButtonElement);
              const to =
                from >= 0 ? cells[from + (event.key === "ArrowRight" ? 1 : -1)] : undefined;
              if (to) {
                event.preventDefault();
                event.stopPropagation();
                to.focus({ preventScroll: true });
              }
            } else if (filePath && event.key === "Escape") {
              setRawPaths(new Set([filePath]));
              anchor.current = filePath;
            } else if (filePath && event.key === "Enter") {
              event.preventDefault();
              const file = filesByPath.get(filePath);
              if (file)
                for (const value of targets(file)) rest.onOpenFile(value.path, rest.kind, true);
            }
          }}
        >
          {content}
        </div>
      </li>
    </ChangeSelectionCtx.Provider>
  );
}

/** Plain values and stable callbacks only, like `ChangeRow`, so the memo holds when the panel
 *  re-renders or a refresh rebuilds the tree's folder objects. */
const ChangeDirRow = memo(function ChangeDirRow({
  name,
  path,
  status,
  depth,
  kind,
  busy,
  open,
  onToggle,
  onFolderAction,
  virtualStart,
  virtualHeight,
  position,
  tabStop,
}: {
  name: string;
  path: string;
  status: string | null;
  depth: number;
  kind: GitFileDiffKind;
  busy: boolean;
  open: boolean;
  onToggle: (path: string) => void;
  onFolderAction: (relative: string, action: "stage" | "unstage") => void;
  virtualStart?: number;
  virtualHeight?: number;
  position: number;
  tabStop: boolean;
}) {
  useLocale();
  return (
    <div
      role="row"
      data-git-row={dirRowKey(path)}
      aria-rowindex={position}
      style={
        {
          ...(virtualStart === undefined
            ? undefined
            : virtualRowStyle(virtualStart, virtualHeight)),
          "--control-padding-start": `calc(0.5rem + ${depth} * 0.75rem)`,
        } as CSSProperties
      }
    >
      <ActionHost padding={{ start: "md" }} className="flex w-full items-center gap-1">
        <div role="gridcell" className="flex min-w-0 flex-1">
          <Button
            size="sm"
            controlHeight="fill"
            variant="ghost"
            motion="none"
            type="button"
            tooltip={path}
            expanded={open}
            chevron="start"
            data-action-primary=""
            tabIndex={tabStop ? 0 : -1}
            onClick={() => onToggle(path)}
            align="start"
            className="min-w-0 flex-1"
          >
            <FileTypeIcon name={name} isDir isOpen={open} />
            <Text
              as="span"
              size="inherit"
              tone="inherit"
              weight="medium"
              className="flex min-w-0 flex-1"
            >
              <MiddleTruncate
                mode="path"
                size="secondary"
                tone="inherit"
                className="min-w-0 flex-1"
              >
                {name}
              </MiddleTruncate>
            </Text>
          </Button>
        </div>
        <div role="gridcell" className="flex shrink-0 items-center">
          <InlineAction
            label={
              kind === "staged"
                ? t("Unstage Changes in {p1}", { p1: path })
                : t("Stage Changes in {p1}", { p1: path })
            }
            tabIndex={-1}
            disabled={busy}
            onClick={() => onFolderAction(path, kind === "staged" ? "unstage" : "stage")}
          >
            {kind === "staged" ? (
              <Minus className="icon-sm" strokeWidth={1.5} />
            ) : (
              <Plus className="icon-sm" strokeWidth={1.5} />
            )}
          </InlineAction>
        </div>
        <Text
          role="gridcell"
          size="inherit"
          tone={status ? statusTone(status) : "muted"}
          className="grid w-3.5 shrink-0 place-items-center"
          aria-hidden
        >
          <StatusDot tone={status ? statusTone(status) : "secondary"} />
        </Text>
      </ActionHost>
    </div>
  );
});

function isActive(
  file: GitChangedFile,
  selected: string | undefined,
  selectedKind: GitFileDiffKind | undefined,
  kind: GitFileDiffKind,
): boolean {
  return selected === file.relative && (!selectedKind || selectedKind === kind);
}

/** Nests changed files under their directories, VS Code's tree view. */
const changeCollator = collator();

function buildChangeTree(files: GitChangedFile[]): ChangeDir {
  const root: ChangeDir = {
    name: "",
    path: "",
    dirs: [],
    files: [],
    status: null,
  };
  const directories = new Map<string, ChangeDir>();
  for (const file of files) {
    const segments = file.relative.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      const path = node.path ? `${node.path}/${segment}` : segment;
      let next = directories.get(path);
      if (!next) {
        next = { name: segment, path, dirs: [], files: [], status: null };
        node.dirs.push(next);
        directories.set(path, next);
      }
      node = next;
    }
    node.files.push(file);
  }
  sortChangeDir(root);
  return root;
}

/** Sorts each level (folders first) and rolls descendant status upward. */
function sortChangeDir(dir: ChangeDir): string | null {
  dir.dirs.sort((a, b) => changeCollator.compare(a.name, b.name));
  dir.files.sort((a, b) => changeCollator.compare(basename(a.relative), basename(b.relative)));
  let status: string | null = null;
  let mixed = false;
  const merge = (next: string | null) => {
    if (next === null) mixed = true;
    else if (status === null) status = next;
    else if (status !== next) mixed = true;
  };
  for (const child of dir.dirs) merge(sortChangeDir(child));
  for (const file of dir.files) merge(file.status);
  dir.status = mixed ? null : status;
  return dir.status;
}
