import { useGracedFailure } from "../../connections/public/transientFailure";
import { reportFailure } from "../../../shared/ui/reportFailure";
import type { CSSProperties } from "react";
/** Different job: Explorer hierarchy owns rename, drag/drop and range selection; TreeRow owns each interactive row. */
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Text, textAttributes } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { MoveRecoveryNotice, type CopyNotice } from "./MoveRecoveryNotice";
import { TextField } from "../../../shared/ui/TextField";
import {
  TreeRow,
  TreeRowIcon,
  TreeRowLabel,
  TreeRowToggle,
  TreeRowTrailing,
} from "../../../shared/ui/TreeRow";
import { Button } from "../../../shared/ui/Button";
import { ActionHost, InlineAction } from "../../../shared/ui/ActionHost";
import { Spinner } from "../../../shared/ui/Spinner";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { LiveText } from "../../../shared/ui/LiveText";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { t, useLocale } from "../../../shared/i18n/technical";
import {
  ChevronRight,
  FilePlus,
  FolderPlus,
  FolderOpen,
  FoldVertical,
  Search,
  MoreHorizontal,
  ListFilter,
} from "../../../shared/ui/icons";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { leafName, validateFileName, type NameIssue } from "../model/fileName";
import { hasMember, membersChanged } from "../model/treeMembership";
import "./explorerDragPreview.css";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useCopyFeedback } from "../../../shared/hooks/useCopyFeedback";
import { isImeComposition } from "../../../shared/lib/keyboard";
import {
  loadShowExcludedFiles,
  saveShowExcludedFiles,
  SHOW_EXCLUDED_FILES_DEFAULT,
  subscribeShowExcludedFiles,
} from "../../settings/public/appearance";
import {
  createParentOf,
  listCachedDir,
  loadExpanded,
  loadSelected,
  peekDir,
  refreshCachedDirs,
  refreshDir,
  verifiedDirAt,
  saveExpanded,
  saveSelected,
  announceDirListings,
  subscribeDirListings,
  TREE_WINDOW_CHUNK,
  windowEntries,
  displayDirEntries,
} from "../model/fileTree";
import { GIT_ACTIONS, useRemoteSupports } from "../../connections/public/remoteCapabilities";
import { useRemoteLoadFailure } from "../../connections/public/remoteHealth";
import { RemoteLoadError } from "../../connections/public/RemoteLoadError";
import { MachineGate } from "../../connections/public/MachineUnavailable";
import { useReloadOnReconnect } from "../../connections/public/useReloadOnReconnect";
import type { RemoteDataState } from "../../connections";
import { basename, clipboardFilePaths, type FsEntry } from "../../../platform/tauri/fs";
import { parentPath } from "../../../shared/lib/paths";
import { MOD } from "../../../platform/tauri/platform";
import type { OpenFileFn } from "../../search/model/search";
import {
  gitStatusForPath,
  type GitStatusMap,
} from "../../source-control/public/useGitFileStatuses";
import {
  announceDrag,
  clearDropFeedback,
  emitExplorerFilePointerDrag,
  setDropFeedback,
  setDropIndicator,
  setGrabbing,
  suppressTextSelection,
} from "../../../shared/lib/drag";
import { ExplorerMenu } from "./ExplorerMenu";
import {
  explorerHeaderItems,
  explorerItems,
  gateBusyMenuItems,
  menuCreateParent,
} from "./explorerMenuItems";
import { FileTypeIcon } from "./FileTypeIcon";
import { ExplorerSyncStatus } from "./ExplorerSyncStatus";
import { useRemoteFolderBrowser } from "./useRemoteFolderBrowser";
import {
  isDirAt,
  treeTabStop,
  useTreeSelection,
  type Clip,
  type Creating,
  type MenuState,
  type RefreshFailure,
} from "./fileTreeSupport";
import { useFileTreeExternalDrop } from "./useFileTreeExternalDrop";
import { FileTreeSiblings, mountedTreeRow, rowPath, visibleTreePaths } from "./FileTreeSiblings";
import { useFileTreeKeyboard } from "./useFileTreeKeyboard";
import { transferVerdict, useFileTreeOperations } from "./useFileTreeOperations";
import { useFileTreePolling } from "./useFileTreePolling";
import { copyAsyncWithFeedback, copyText } from "./clipboard";
import {
  selectTreePaths,
  topLevelTreePaths,
  type TreeSelectionModifiers,
} from "../model/treeSelection";
// Status is never colour-only: each state also carries a letter marker.
const GIT_STATUS_MARK: Record<string, { mark: string }> = {
  modified: { mark: "M" },
  added: { mark: "A" },
  untracked: { mark: "U" },
  deleted: { mark: "D" },
};
const GIT_STATUS_TONE: Record<string, "warning" | "added" | "removed"> = {
  modified: "warning",
  added: "added",
  untracked: "added",
  deleted: "removed",
};

type Props = {
  cwd: string;
  /** Display identity for the root when it differs from the physical folder. */
  rootLabel?: string;
  onOpenFile: OpenFileFn;
  onOpenTerminal?: (cwd: string) => void;
  onFileMoved?: (from: string, to: string) => void;
  onFileDeleted?: (path: string) => void;
  onSearch?: () => void;
  onCloseSearch?: () => void;
  /** Shown under the toolbar in place of the tree while project search is open. */
  search?: ReactNode;
  gitStatuses?: GitStatusMap;
  /** False while another sidebar tab covers the tree: its refresh poll pauses. */
  visible?: boolean;
};

/** Header widths below this fold Collapse All and Search into the Explorer actions menu. */
const NARROW_HEADER_WIDTH = 200;

// Changing state: only TreeChildren reads it and hands each TreeNode
// primitive per-node props, so a node re-renders only when its own values change.
type TreeStateValue = {
  expanded: Set<string>;
  selectedPaths: Set<string>;
  /** Roving tabindex: the one row that is a Tab stop (see `treeTabStop`); null leaves it to the first root row. */
  tabStop: string | null;
  creating: Creating | null;
  renaming: string | null;
  cutPaths: Set<string>;
  dragOverPath: string | null;
  showExcludedFiles: boolean;
  gitStatuses?: GitStatusMap;
};

// Referentially stable wrappers that call the latest handlers.
type TreeActions = {
  onToggle: (path: string) => void;
  onSelect: (path: string, modifiers?: TreeSelectionModifiers) => void;
  onFilePointerDown: (path: string, event: ReactPointerEvent<HTMLButtonElement>) => void;
  consumeFileClick: () => boolean;
  onOpenFile: OpenFileFn;
  onCreateCommit: (id: number, raw: string) => Promise<void>;
  onCreateCancel: (id: number) => void;
  onRenameCommit: (path: string, raw: string) => Promise<void>;
  onRenameCancel: () => void;
  onItemContextMenu: (entry: { path: string; isDir: boolean }, e: ReactMouseEvent) => void;
  /** A row took focus (Tab entry included): the roving Tab stop and key target follow it. */
  onRowFocus: (path: string) => void;
};

type TreeStore = ReturnType<typeof createTreeStore>;
function createTreeStore(initial: TreeStateValue) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(next: TreeStateValue) {
      if (next === state) return;
      state = next;
      for (const listener of listeners) listener();
    },
  };
}
const TreeStateCtx = createContext<TreeStore | null>(null);
const TreeActionsCtx = createContext<TreeActions | null>(null);
/**
 * The snapshot reader for one directory: it keeps returning the previous state object until
 * something its immediate rows read has changed. The memo is private to that directory. Scalar
 * fields cost one lookup; a set or git map is scanned only when its identity changed.
 */
function createDirectorySnapshot(store: TreeStore, parent: string, entries: FsEntry[] | null) {
  const rows = entries ?? [];
  const members = new Set(rows.map((entry) => entry.path));
  let previous = store.getSnapshot();
  return () => {
    const next = store.getSnapshot();
    if (next === previous) return previous;
    const changed =
      next.showExcludedFiles !== previous.showExcludedFiles ||
      (next.creating?.parent === parent ? next.creating : null) !==
        (previous.creating?.parent === parent ? previous.creating : null) ||
      (next.renaming !== previous.renaming &&
        (hasMember(members, next.renaming) || hasMember(members, previous.renaming))) ||
      (next.dragOverPath !== previous.dragOverPath &&
        (hasMember(members, next.dragOverPath) || hasMember(members, previous.dragOverPath))) ||
      // A null stop hands the Tab stop to the first root row, so every directory re-reads on that edge.
      (next.tabStop !== previous.tabStop &&
        (next.tabStop === null ||
          previous.tabStop === null ||
          hasMember(members, next.tabStop) ||
          hasMember(members, previous.tabStop))) ||
      membersChanged(previous.expanded, next.expanded, members) ||
      membersChanged(previous.selectedPaths, next.selectedPaths, members) ||
      membersChanged(previous.cutPaths, next.cutPaths, members) ||
      (next.gitStatuses !== previous.gitStatuses &&
        rows.some(
          ({ path, isDir }) =>
            gitStatusForPath(isDir ? next.gitStatuses?.dirs : next.gitStatuses?.files, path) !==
            gitStatusForPath(
              isDir ? previous.gitStatuses?.dirs : previous.gitStatuses?.files,
              path,
            ),
        ));
    if (changed) previous = next;
    return previous;
  };
}

/** A directory observes only the state read by its immediate rows. */
function useTreeState(parent: string, entries: FsEntry[] | null): TreeStateValue {
  const store = useContext(TreeStateCtx);
  if (!store) throw new Error("TreeStateCtx missing");
  const snapshot = useMemo(
    () => createDirectorySnapshot(store, parent, entries),
    [store, parent, entries],
  );
  return useSyncExternalStore(store.subscribe, snapshot, snapshot);
}

function useTreeActions(): TreeActions {
  const ctx = useContext(TreeActionsCtx);
  if (!ctx) throw new Error("TreeActionsCtx missing");
  return ctx;
}

/** Click suppression after a drag reads the clock only in event handlers. */
function clickStillSuppressed(until: number): boolean {
  return performance.now() < until;
}

function FileTreeInner({
  cwd,
  rootLabel,
  onOpenFile,
  onOpenTerminal,
  onFileMoved,
  onFileDeleted,
  onSearch,
  onCloseSearch,
  search,
  gitStatuses,
  visible = true,
}: Props) {
  useLocale();
  const [expanded, setExpanded] = useState(() => loadExpanded(cwd));
  const [selectedPath, setSelectedPath] = useState(() => loadSelected(cwd));
  // Handlers compute the next expansion/selection from these (the latest
  // committed or just-issued value) and persist once, outside state updaters.
  const expandedRef = useRef(expanded);
  const selectedPathRef = useRef(selectedPath);
  useLayoutEffect(() => {
    expandedRef.current = expanded;
    selectedPathRef.current = selectedPath;
  }, [expanded, selectedPath]);
  const commitExpanded = (next: Set<string>) => {
    expandedRef.current = next;
    setExpanded(next);
    if (activeRoot.current === cwd) saveExpanded(cwd, next);
  };
  const commitSelectedPath = (next: string | null) => {
    selectedPathRef.current = next;
    setSelectedPath(next);
    if (activeRoot.current === cwd) saveSelected(cwd, next);
  };
  const [selectedPaths, setSelectedPaths, selectionAnchor, setSelectionAnchor] =
    useTreeSelection(selectedPath);
  const [children, setChildren] = useState<FsEntry[] | null>(() => peekDir(cwd));
  const [error, setError] = useState<unknown>(null);
  const [rootRefreshing, setRootRefreshing] = useState(false);
  const [rootUpdatedAt, setRootUpdatedAt] = useState<number | undefined>(() =>
    peekDir(cwd) ? verifiedDirAt(cwd) : undefined,
  );
  const rootRefreshRequest = useRef(0);
  useEffect(
    () => () => {
      rootRefreshRequest.current++;
    },
    [],
  );
  const [creating, setCreating] = useState<Creating | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);
  const [opNotice, setOpNotice] = useState<string | null>(null);
  const [operationPending, setOperationPending] = useState(false);
  // An inline create/rename that has been submitted and is waiting on the filesystem.
  const [editPending, setEditPending] = useState(false);
  const [copyNotice, setCopyNotice] = useState<CopyNotice | null>(null);
  const [copyFailedText, setCopyFailedText] = useState<string | null>(null);
  const copyFeedback = useCopyFeedback({ resetKeys: [cwd] });
  const [headerMenu, setHeaderMenu] = useState(false);
  const headerMenuRef = useRef<HTMLButtonElement>(null);
  // The tree is keyed by cwd, so its root never changes for this instance.
  const activeRoot = useRef(cwd);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Invalidate the original tree's async actions on unmount and restore ownership on StrictMode replay.
  useLayoutEffect(() => {
    activeRoot.current = cwd;
    return () => {
      activeRoot.current = "";
    };
  }, [cwd]);
  const [refreshFailure, setRefreshFailure] = useState<RefreshFailure | null>(null);
  const { revealInFileManager, folderBrowser } = useRemoteFolderBrowser(onOpenFile);
  // Re-runs the root listing effect only when the root's own listing changes.
  const rootListing = useSyncExternalStore(
    subscribeDirListings,
    () => peekDir(cwd),
    () => peekDir(cwd),
  );
  const showExcludedFiles = useSyncExternalStore(
    subscribeShowExcludedFiles,
    loadShowExcludedFiles,
    loadShowExcludedFiles,
  );
  const creatingRef = useRef(creating);
  useLayoutEffect(() => {
    creatingRef.current = creating;
  }, [creating]);
  const fileDragCleanup = useRef<(() => void) | null>(null);
  const suppressFileClickUntil = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const name = rootLabel?.trim() || basename(cwd);
  const rootOpen = expanded.has(cwd);
  // File History and Blame need this computer or a host with `git.actions`.
  const canInspectGit = useRemoteSupports(cwd, GIT_ACTIONS) === true;
  const connectionFailure = useRemoteLoadFailure(cwd, "files");
  // Why creating cannot start at all: no folder to create in, or a Host too old to do it. A
  // machine that cannot be asked at all never shows the tree (see `FileTree`); there is no per-folder
  // permission. An offline machine keeps its listing but cannot be changed.
  const createUnavailableReason =
    !cwd || cwd === "~"
      ? t("Open a project folder first")
      : connectionFailure?.kind === "unreachable"
        ? t("This machine is unreachable")
        : connectionFailure?.kind === "outdated"
          ? t("Update the host to change files")
          : undefined;

  const toggle = (path: string) => {
    const next = new Set(expandedRef.current);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    commitExpanded(next);
  };

  const onSelect = (path: string, modifiers: TreeSelectionModifiers = {}) => {
    const visible = modifiers.shiftKey
      ? visibleTreePaths(rootRef.current).filter((value) => value !== cwd)
      : [];
    const anchor = selectionAnchor.current;
    setSelectedPaths((current) =>
      path === cwd ? new Set() : selectTreePaths(current, path, anchor, visible, modifiers),
    );
    if (!modifiers.shiftKey) setSelectionAnchor(path);
    commitSelectedPath(path);
  };

  // Focus-only: moves the roving Tab stop and the key target without touching the (multi)selection.
  const onRowFocus = (path: string) => {
    if (selectedPathRef.current !== path) commitSelectedPath(path);
  };

  const actionPaths = (path: string) =>
    path === cwd
      ? []
      : selectedPaths.size
        ? [...selectedPaths].filter((value) => value !== cwd)
        : [path];

  // Keep the selection stable, but make hidden mutation targets explicit.
  const hiddenSelectedPaths = [...selectedPaths].filter((path) => {
    if (path === cwd) return false;
    let current = path;
    while (current !== cwd) {
      const parent = parentPath(current);
      if (!parent || parent === current) return true;
      if (!expanded.has(parent)) return true;
      const entry = peekDir(parent)?.find((value) => value.path === current);
      if (!showExcludedFiles && entry?.ignored) return true;
      current = parent;
    }
    return false;
  });

  const copyPathText = async (value: string) => {
    setCopyNotice(null);
    setCopyFailedText(null);
    setOpNotice(null);
    try {
      const { copied, error } = await copyAsyncWithFeedback(copyFeedback.copyAsync, () =>
        copyText(value),
      );
      if (!copied) throw error ?? new Error(t("Could not copy. Try again."));
      if (activeRoot.current === cwd) setCopyNotice(t("Copied"));
    } catch (error) {
      if (activeRoot.current === cwd) {
        setCopyFailedText(value);
        void reportFailure(error, {
          toast: {
            show: ({ message }) => {
              if (activeRoot.current === cwd) setOpNotice(message);
            },
          },
        });
      }
    }
  };

  const setClipboard = (mode: "copy" | "cut", path: string) => {
    setClip({
      mode,
      systemFiles: clipboardFilePaths().catch(() => null),
      entries: topLevelTreePaths(actionPaths(path)).map((value) => ({
        path: value,
        isDir: isDirAt(cwd, value),
      })),
    });
  };

  const internalDropTarget = (x: number, y: number): string | null => {
    const element = document.elementFromPoint?.(x, y);
    if (!element || !rootRef.current?.contains(element)) return null;
    const row = element.closest<HTMLElement>("[role='treeitem'], [data-explorer-root]");
    return row ? createParentOf(cwd, rowPath(row)) : null;
  };

  const onFilePointerDown = (path: string, event: ReactPointerEvent<HTMLButtonElement>) => {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      fileDragCleanup.current
    )
      return;
    const dragPaths = topLevelTreePaths(selectedPaths.has(path) ? [...selectedPaths] : [path]);
    const attachmentPaths = dragPaths.filter((value) => !isDirAt(cwd, value));
    const dragDetail = attachmentPaths.length > 1 ? { paths: attachmentPaths } : {};
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let lastX = startX;
    let lastY = startY;
    let active = false;
    let restoreSelection: (() => void) | undefined;
    let preview: HTMLDivElement | null = null;
    // True while this gesture owns the cursor badge and the folder mark (a tree row is the target).
    let showingTarget = false;
    let announcedTarget = "";
    let copyIntent = false;

    const movePreview = () => {
      if (!preview) return;
      const edge = 8;
      const grabX = 12;
      const grabY = 13;
      const width = preview.offsetWidth;
      const height = preview.offsetHeight;
      const x = Math.min(
        Math.max(edge, lastX - grabX),
        Math.max(edge, window.innerWidth - width - edge),
      );
      const y = Math.min(
        Math.max(edge, lastY - grabY),
        Math.max(edge, window.innerHeight - height - edge),
      );
      preview.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
    };

    const createPreview = () => {
      preview = document.createElement("div");
      preview.setAttribute("aria-hidden", "true");
      const surface = surfaceAttributes({
        variant: "floating",
        frame: "pane",
        radius: "popup",
        elevation: "floating",
      });
      const typography = textAttributes({ size: "caption", tone: "primary", leading: "none" });
      const { className: surfaceClass, ...surfaceAttrs } = surface;
      const { className: textClass, ...textAttrs } = typography;
      preview.className = `explorer-file-drag-preview ${surfaceClass} ${textClass}`;
      for (const [name, value] of Object.entries({ ...surfaceAttrs, ...textAttrs })) {
        if (value !== undefined) preview.setAttribute(name, String(value));
      }

      // Keep the useful identity of the row without dragging its full-width
      // layout, indentation spacer, selection state, or button behavior.
      const icon = handle.children.item(1)?.cloneNode(true);
      const label = handle.children.item(2)?.cloneNode(true);
      if (icon) preview.append(icon);
      if (label) preview.append(label);
      if (dragPaths.length > 1) {
        const count = document.createElement("span");
        count.textContent = ` (${dragPaths.length})`;
        preview.append(count);
      }

      document.body.append(preview);
      movePreview();
    };

    // One badge says whether releasing moves or copies and where; the folder row carries the mark
    // (inside, or blocked with the reason in the badge). Copy follows Ctrl/Cmd/Alt, as on release.
    const showTarget = (target: string) => {
      const verdict = operationRunning.current
        ? "busy"
        : transferVerdict(cwd, dragPaths, target, copyIntent);
      const folder = parentLabel(target);
      const label =
        verdict === "busy"
          ? t("Wait for the current file operation to finish")
          : verdict === "into-itself"
            ? t("Cannot drop a folder into itself")
            : verdict === "same-folder"
              ? t("Already in {p0}", { p0: folder })
              : copyIntent
                ? t("Copy to {p0}", { p0: folder })
                : t("Move to {p0}", { p0: folder });
      const blocked = verdict !== "ok";
      setDropFeedback(blocked ? "blocked" : "move", { clientX: lastX, clientY: lastY }, label);
      setDropIndicator(
        mountedTreeRow(rootRef.current, target) ?? null,
        blocked ? "blocked" : "inside",
      );
      showingTarget = true;
      if (label !== announcedTarget) {
        announcedTarget = label;
        announceDrag(label);
      }
    };

    const hideTarget = () => {
      if (!showingTarget) return;
      showingTarget = false;
      announcedTarget = "";
      clearDropFeedback();
    };

    const release = () => {
      delete handle.dataset.explorerDragging;
      preview?.remove();
      preview = null;
      if (restoreSelection) {
        restoreSelection();
        restoreSelection = undefined;
        setGrabbing(false);
      }
      try {
        if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
      } catch {
        /* already released */
      }
    };

    const reset = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", onCancel);
      release();
      if (active && attachmentPaths.length)
        emitExplorerFilePointerDrag({ type: "end", path: attachmentPaths[0] });
      setDragOverPath(null);
      fileDragCleanup.current = null;
    };

    const activate = () => {
      active = true;
      if (!selectedPaths.has(path)) onSelect(path);
      restoreSelection = suppressTextSelection();
      setGrabbing(true);
      createPreview();
      handle.dataset.explorerDragging = "true";
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        /* window listeners still track the gesture */
      }
    };

    function onMove(moveEvent: PointerEvent) {
      if (moveEvent.pointerId !== pointerId) return;
      lastX = moveEvent.clientX;
      lastY = moveEvent.clientY;
      if (!active) {
        if (Math.hypot(lastX - startX, lastY - startY) < 5) return;
        activate();
      }
      moveEvent.preventDefault();
      movePreview();
      copyIntent = moveEvent.ctrlKey || moveEvent.metaKey || moveEvent.altKey;
      const target = internalDropTarget(lastX, lastY);
      if (target) showTarget(target);
      else {
        hideTarget();
        if (attachmentPaths.length)
          emitExplorerFilePointerDrag({
            type: "move",
            path: attachmentPaths[0],
            ...dragDetail,
            x: lastX,
            y: lastY,
          });
      }
    }

    function finish(commit: boolean, upEvent?: PointerEvent) {
      if (commit && upEvent) onMove(upEvent);
      if (active) {
        suppressFileClickUntil.current = performance.now() + 400;
        if (!commit) announceDrag(t("Drag cancelled"));
        if (commit) {
          const target = internalDropTarget(lastX, lastY);
          const copy = !!(upEvent?.ctrlKey || upEvent?.metaKey || upEvent?.altKey);
          if (target) {
            const verdict = transferVerdict(cwd, dragPaths, target, copy);
            void run(async () => {
              await transferPaths(dragPaths, target, copy);
              if (verdict === "ok")
                announceDrag(
                  copy
                    ? t("Copied to {p0}", { p0: parentLabel(target) })
                    : t("Moved to {p0}", { p0: parentLabel(target) }),
                );
            });
          } else if (attachmentPaths.length)
            emitExplorerFilePointerDrag({
              type: "drop",
              path: attachmentPaths[0],
              ...dragDetail,
              x: lastX,
              y: lastY,
            });
        }
      }
      reset();
    }

    function onUp(upEvent: PointerEvent) {
      if (upEvent.pointerId === pointerId) finish(true, upEvent);
    }
    function onCancel() {
      finish(false);
    }
    function onKey(keyEvent: KeyboardEvent) {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        finish(false);
        return;
      }
      // Pressing or releasing the copy modifier switches the badge without moving the pointer.
      if (!active || !["Control", "Meta", "Alt"].includes(keyEvent.key)) return;
      copyIntent = keyEvent.ctrlKey || keyEvent.metaKey || keyEvent.altKey;
      const target = internalDropTarget(lastX, lastY);
      if (target) showTarget(target);
    }

    fileDragCleanup.current = onCancel;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", onCancel);
  };

  const consumeFileClick = () => clickStillSuppressed(suppressFileClickUntil.current);

  useEffect(() => () => fileDragCleanup.current?.(), []);

  const {
    operationRunning,
    dropFilesRef,
    refreshAfterMutation,
    startCreate,
    startRename,
    onCreateCancel,
    onCreateCommit,
    onRenameCancel,
    onRenameCommit,
    removeEntries,
    transferPaths,
    pasteAt,
    run,
    openMenu,
    runAction,
  } = useFileTreeOperations({
    cwd,
    createUnavailable: Boolean(createUnavailableReason),
    activeRoot,
    expandedRef,
    selectedPath,
    selectedPathRef,
    selectionAnchor,
    creatingRef,
    clip,
    selectedPaths,
    hiddenSelectedPaths,
    commitExpanded,
    commitSelectedPath,
    onSelect,
    actionPaths,
    setClipboard,
    copyPathText,
    revealInFileManager,
    onOpenFile,
    onOpenTerminal,
    onFileMoved,
    onFileDeleted,
    setRefreshFailure,
    setSelectedPaths,
    setClip,
    setCreating,
    setRenaming,
    setMenu,
    setOperationPending,
    setEditPending,
    setOpError: setOpNotice,
    setCopyNotice,
    setCopyFailedText,
  });

  const onItemContextMenu = (entry: { path: string; isDir: boolean }, e: ReactMouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu({ path: entry.path, isDir: entry.isDir, isRoot: false }, e.clientX, e.clientY);
  };

  const onBackgroundMenu = (e: ReactMouseEvent) => {
    if ((e.target as HTMLElement).closest("input")) return;
    e.preventDefault();
    openMenu({ path: cwd, isDir: true, isRoot: true }, e.clientX, e.clientY);
  };

  // Toolbar and header menu share one create owner (startCreate) with the context menu and keyboard.
  const runHeaderAction = (id: string) => {
    if (id === "new-file" || id === "new-folder") {
      if (search) onCloseSearch?.();
      startCreate(id === "new-folder");
    } else if (id === "collapse") {
      if (search) onCloseSearch?.();
      collapseAll();
    }
  };
  // Collapse keeps the root, the selection and any open name editor (and its draft) in view.
  const collapseAll = () => {
    const keep = new Set([cwd]);
    const keepChain = (start: string) => {
      let current = start;
      while (current && current !== cwd && !keep.has(current)) {
        keep.add(current);
        const parent = parentPath(current);
        if (!parent || parent === current) break;
        current = parent;
      }
    };
    if (creating) keepChain(creating.parent);
    if (renaming) keepChain(parentPath(renaming));
    commitExpanded(keep);
  };
  // Creating is unavailable without a usable root and while any file operation or inline name commit is in flight.
  const createBlockedReason =
    createUnavailableReason ??
    (operationPending || editPending
      ? t("Wait for the current file operation to finish")
      : undefined);
  // Visible name of a folder in this tree: the root keeps its display identity (worktree/branch label).
  const parentLabel = (path: string) => (path === cwd ? name : basename(path));
  const headerRef = useRef<HTMLDivElement>(null);
  const [narrowHeader, setNarrowHeader] = useState(false);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setNarrowHeader(header.clientWidth > 0 && header.clientWidth < NARROW_HEADER_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  const { onKeyDown } = useFileTreeKeyboard({
    cwd,
    rootRef,
    rootOpen,
    expanded,
    selectedPath,
    selectedPaths,
    selectionAnchorRef: selectionAnchor,
    operationRunning,
    toggle,
    onSelect,
    commitSelectedPath,
    actionPaths,
    openMenu,
    copyPathText,
    setClipboard,
    startRename,
    run,
    pasteAt,
    removeEntries,
    onOpenFile,
    setSelectedPath,
    setSelectedPaths,
    setClip,
  });

  // Dismisses the open context menu on tree or page scroll, never when the menu itself scrolls.
  useEffect(() => {
    if (!menu) return;
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Element && target.closest("[data-explorer-menu], [role='menu']")) {
        return;
      }
      setMenu(null);
    };
    const scrollParent = rootRef.current?.closest(".overflow-y-auto") ?? window;
    scrollParent.addEventListener("scroll", onScroll, true);
    return () => scrollParent.removeEventListener("scroll", onScroll, true);
  }, [menu]);

  useFileTreeExternalDrop({ cwd, rootRef, dropFilesRef, setDragOverPath, operationRunning });

  useFileTreePolling(cwd, visible);

  // A cached listing (first read or any later change to it) is adopted while rendering, so the
  // tree never paints a stale listing for a frame; only a cache miss needs the effect below.
  const [adoptedListing, setAdoptedListing] = useState(rootListing);
  if (rootListing !== adoptedListing) {
    setAdoptedListing(rootListing);
    if (rootListing) {
      setChildren(rootListing);
      setRootUpdatedAt(verifiedDirAt(cwd));
      setError(null);
    }
  }
  useEffect(() => {
    if (peekDir(cwd)) return;
    let cancelled = false;
    const request = rootRefreshRequest.current;
    void listCachedDir(cwd)
      .then((entries) => {
        if (!cancelled && request === rootRefreshRequest.current) {
          setChildren(entries);
          setError(null);
          setRootUpdatedAt(Date.now());
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && request === rootRefreshRequest.current) {
          setError(err);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [cwd, rootListing]);

  const refreshRoot = () => {
    if (rootRefreshing) return;
    const request = ++rootRefreshRequest.current;
    const previous = children ?? peekDir(cwd);
    setRootRefreshing(true);
    const root = refreshDir(cwd);
    // Expanded folders refresh with the root; their failures keep the last listing.
    const nested = refreshCachedDirs([...expandedRef.current].filter((path) => path !== cwd)).catch(
      () => [],
    );
    return Promise.all([root, nested])
      .then(([entries]) => {
        if (request !== rootRefreshRequest.current) return;
        setChildren(entries);
        setError(null);
        setRootUpdatedAt(Date.now());
        announceDirListings();
      })
      .catch((err: unknown) => {
        if (request !== rootRefreshRequest.current) return;
        setChildren(previous);
        setError(err);
      })
      .finally(() => {
        if (request === rootRefreshRequest.current) {
          setRootRefreshing(false);
        }
      });
  };

  const { visibleError: rootError, pending: rootPending } = useGracedFailure({
    error: error ?? connectionFailure?.message,
    retry: refreshRoot,
    loading: rootRefreshing,
  });
  const visibleConnectionFailure = rootError ? connectionFailure : undefined;
  const activeRefreshFailure = refreshFailure?.cwd === cwd ? refreshFailure : null;
  const { visibleError: refreshError, pending: refreshPending } = useGracedFailure({
    error: activeRefreshFailure?.error,
    retry: activeRefreshFailure
      ? () => refreshAfterMutation(activeRefreshFailure.touched, activeRefreshFailure.forget)
      : undefined,
  });
  const refreshFailureShownCentrally = useConnectionErrorShownCentrally(refreshError);
  // Recheck listings on an observed reconnect without waiting for the next timed read.
  useReloadOnReconnect(cwd, refreshRoot, {
    active: error !== null || connectionFailure?.kind === "unreachable",
  });
  const rootDataState: RemoteDataState = {
    phase: rootError
      ? children === null
        ? "error"
        : "stale"
      : rootRefreshing || rootPending || refreshPending
        ? children === null
          ? "loading"
          : "refreshing"
        : children === null
          ? "loading"
          : rootUpdatedAt === undefined
            ? "stale"
            : children.length
              ? "ready"
              : "empty",
    error: rootError,
    updatedAt: verifiedDirAt(cwd) ?? rootUpdatedAt,
  };

  const latestActions = useRef<TreeActions>(null as unknown as TreeActions);
  // Rebuilt every render, so the stable `actions` wrappers below always call the latest closures.
  useLayoutEffect(() => {
    latestActions.current = {
      onToggle: toggle,
      onSelect,
      onFilePointerDown,
      consumeFileClick,
      onOpenFile,
      onCreateCommit,
      onCreateCancel,
      onRenameCommit,
      onRenameCancel,
      onItemContextMenu,
      onRowFocus,
    };
  });
  const actions = useMemo<TreeActions>(
    () => ({
      onToggle: (path) => latestActions.current.onToggle(path),
      onSelect: (path, modifiers) => latestActions.current.onSelect(path, modifiers),
      onFilePointerDown: (path, event) => latestActions.current.onFilePointerDown(path, event),
      consumeFileClick: () => latestActions.current.consumeFileClick(),
      onOpenFile: (...args) => latestActions.current.onOpenFile(...args),
      onCreateCommit: (id, raw) => latestActions.current.onCreateCommit(id, raw),
      onCreateCancel: (id) => latestActions.current.onCreateCancel(id),
      onRenameCommit: (path, raw) => latestActions.current.onRenameCommit(path, raw),
      onRenameCancel: () => latestActions.current.onRenameCancel(),
      onItemContextMenu: (entry, e) => latestActions.current.onItemContextMenu(entry, e),
      onRowFocus: (path) => latestActions.current.onRowFocus(path),
    }),
    [],
  );
  const cutPaths = useMemo(
    () => new Set(clip?.mode === "cut" ? clip.entries.map((entry) => entry.path) : []),
    [clip],
  );
  const tabStop = treeTabStop(cwd, selectedPath, expanded);
  const treeState = useMemo<TreeStateValue>(
    () => ({
      expanded,
      selectedPaths,
      tabStop,
      creating,
      renaming,
      cutPaths,
      dragOverPath,
      showExcludedFiles,
      gitStatuses,
    }),
    [
      expanded,
      selectedPaths,
      tabStop,
      creating,
      renaming,
      cutPaths,
      dragOverPath,
      showExcludedFiles,
      gitStatuses,
    ],
  );

  const [treeStore] = useState(() => createTreeStore(treeState));
  useLayoutEffect(() => treeStore.publish(treeState), [treeStore, treeState]);
  return (
    <TreeActionsCtx.Provider value={actions}>
      <TreeStateCtx.Provider value={treeStore}>
        <div
          ref={rootRef}
          data-external-drop-owner="file-tree"
          tabIndex={-1}
          onKeyDown={onKeyDown}
          onContextMenu={onBackgroundMenu}
          className="flex h-full min-h-0 flex-col"
        >
          <ActionHost
            ref={headerRef}
            selected={dragOverPath === cwd}
            className="@container/explorer-root shrink-0 gap-0.5"
          >
            <Button
              size="sm"
              variant="ghost"
              align="start"
              selected={dragOverPath === cwd}
              data-explorer-root
              data-path={cwd}
              expanded={rootOpen}
              chevron="start"
              tooltip={cwd}
              onClick={() => {
                onSelect(cwd);
                toggle(cwd);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openMenu({ path: cwd, isDir: true, isRoot: true }, e.clientX, e.clientY);
              }}
              className="min-w-0 flex-1"
            >
              <Text truncate size="caption" tone="secondary" weight="medium" className="min-w-0">
                {name}
              </Text>
            </Button>
            {/* Creation, then tree management, then view/search; narrow headers fold the last two into the menu. */}
            <InlineAction
              reveal="always"
              label={t("New file")}
              disabled={Boolean(createBlockedReason)}
              disabledReason={createBlockedReason}
              data-explorer-action="new-file"
              onClick={() => runHeaderAction("new-file")}
            >
              <FilePlus className="icon-sm" strokeWidth={1.5} />
            </InlineAction>
            <InlineAction
              reveal="always"
              label={t("New folder")}
              disabled={Boolean(createBlockedReason)}
              disabledReason={createBlockedReason}
              data-explorer-action="new-folder"
              onClick={() => runHeaderAction("new-folder")}
            >
              <FolderPlus className="icon-sm" strokeWidth={1.5} />
            </InlineAction>
            {narrowHeader ? null : (
              <InlineAction
                reveal="always"
                label={t("Collapse all")}
                data-explorer-action="collapse"
                onClick={() => runHeaderAction("collapse")}
              >
                <FoldVertical className="icon-sm" strokeWidth={1.5} />
              </InlineAction>
            )}
            {onSearch && !narrowHeader ? (
              <InlineAction
                reveal="always"
                label={t("Search in files ({p0}Shift+F)", { p0: MOD })}
                aria-pressed={!!search}
                onClick={search ? onCloseSearch : onSearch}
              >
                <Search className="icon-sm" strokeWidth={1.5} />
              </InlineAction>
            ) : null}
            <InlineAction
              reveal="always"
              ref={headerMenuRef}
              label={t("Explorer actions")}
              aria-haspopup="menu"
              aria-expanded={headerMenu}
              selected={showExcludedFiles}
              onClick={() => setHeaderMenu((open) => !open)}
            >
              {showExcludedFiles ? (
                <ListFilter className="icon-sm" strokeWidth={1.5} />
              ) : (
                <MoreHorizontal className="icon-sm" strokeWidth={1.5} />
              )}
            </InlineAction>
            <ExplorerSyncStatus state={rootDataState} onRefresh={refreshRoot} />
          </ActionHost>
          {headerMenu ? (
            <DropdownMenu
              anchor={headerMenuRef}
              label={t("Explorer actions")}
              returnFocusRef={headerMenuRef}
              onClose={() => setHeaderMenu(false)}
              items={explorerHeaderItems(
                {
                  narrow: narrowHeader,
                  canSearch: !!onSearch,
                  busyReason: createBlockedReason,
                  showExcluded: showExcludedFiles,
                  excludedDefault: SHOW_EXCLUDED_FILES_DEFAULT,
                },
                (id) => {
                  const Icon = {
                    "new-file": FilePlus,
                    "new-folder": FolderPlus,
                    collapse: FoldVertical,
                    search: Search,
                    reveal: FolderOpen,
                  }[id];
                  return <Icon className="icon-sm" strokeWidth={1.5} />;
                },
              )}
              onPick={(id) => {
                setHeaderMenu(false);
                if (id === "excluded" || id === "reset") {
                  saveShowExcludedFiles(
                    id === "reset" ? SHOW_EXCLUDED_FILES_DEFAULT : !showExcludedFiles,
                  );
                  return;
                }
                if (id === "search") {
                  onSearch?.();
                  return;
                }
                if (id === "reveal") void run(() => revealInFileManager(cwd));
                else runHeaderAction(id);
              }}
            />
          ) : null}
          {hiddenSelectedPaths.length ? (
            // Only the hidden part of a selection needs a notice: a destructive action would reach it.
            <Text
              data-explorer-selection-scope
              as="div"
              size="caption"
              tone="secondary"
              className="px-2 py-1"
            >
              <LiveText
                text={`${t("Selection includes hidden items")}: ${hiddenSelectedPaths.length}`}
              />
            </Text>
          ) : null}
          {copyNotice ? <MoveRecoveryNotice notice={copyNotice} /> : null}
          {operationPending ? (
            <div className="px-3 py-1">
              <LoadingText>{t("Working…")}</LoadingText>
            </div>
          ) : null}
          {opNotice ? (
            <InlineError
              className="mx-2 my-1"
              action={
                copyFailedText !== null
                  ? { label: t("Retry"), onClick: () => void copyPathText(copyFailedText) }
                  : undefined
              }
            >
              {opNotice}
            </InlineError>
          ) : null}
          {activeRefreshFailure && refreshError && !refreshFailureShownCentrally ? (
            <InlineError
              className="mx-2 my-1"
              details={refreshError}
              action={{
                label: t("Retry"),
                pending: operationPending,
                onClick: () => {
                  const failure = activeRefreshFailure;
                  void run(() => refreshAfterMutation(failure.touched, failure.forget));
                },
              }}
            >
              {t("File change saved. Refresh failed.")}
            </InlineError>
          ) : null}
          {search ?? (
            <div className="flex min-h-0 flex-1 flex-col">
              <div ref={lockOverscroll} className="min-h-0 flex-1 overflow-y-auto overscroll-none">
                {visibleConnectionFailure ? (
                  <RemoteLoadError
                    cwd={cwd}
                    failure={visibleConnectionFailure}
                    stale={children !== null}
                    onRetry={refreshRoot}
                  />
                ) : null}
                {rootOpen ? (
                  <div
                    role="tree"
                    aria-multiselectable="true"
                    aria-label={t("Files in {p0}", { p0: name })}
                    aria-busy={rootPending || rootRefreshing}
                    className={visibleConnectionFailure ? "opacity-60" : undefined}
                  >
                    <TreeChildren
                      parent={cwd}
                      parentLabel={name}
                      depth={0}
                      entries={children}
                      loading={children === null && !rootError}
                      error={visibleConnectionFailure ? null : (rootError ?? null)}
                      onRetry={refreshRoot}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
        {menu ? (
          <ExplorerMenu
            x={menu.x}
            y={menu.y}
            items={gateBusyMenuItems(
              explorerItems(
                menu.target,
                clip,
                !!onOpenTerminal,
                canInspectGit,
                selectedPaths.size,
                actionPaths(menu.target.path).some((path) => !isDirAt(cwd, path)),
                parentLabel(menuCreateParent(menu.target)),
              ),
              operationPending || editPending,
              createBlockedReason,
            )}
            onPick={(id) => {
              const target = menu.target;
              setMenu(null);
              void runAction(id, target);
            }}
            onClose={() => setMenu(null)}
          />
        ) : null}
        {folderBrowser}
      </TreeStateCtx.Provider>
    </TreeActionsCtx.Provider>
  );
}

// Chat updates rerender the sidebar even when Files is hidden. Keep its tree
// intact unless file-tree props, local state, or subscriptions actually change.
// Keyed by root: switching folders remounts the inner tree, so every piece of
// per-root state (selection, expansion, menus, refs, timers) starts fresh.
// A remote project whose machine cannot be asked shows the shared notice and reads no folder,
// except an offline machine whose listing is already loaded: that stays, dimmed, with its notice.
export const FileTree = memo(function FileTree(props: Props) {
  return (
    <MachineGate cwd={props.cwd} hasData={() => peekDir(props.cwd) !== null}>
      <FileTreeInner key={props.cwd} {...props} />
    </MachineGate>
  );
});

function TreeChildren({
  parent,
  parentLabel,
  depth,
  entries,
  loading,
  error,
  onRetry,
}: {
  parent: string;
  /** Visible name of `parent` (the root keeps its display identity), shown in the inline name field. */
  parentLabel: string;
  depth: number;
  entries: FsEntry[] | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}) {
  useLocale();
  const ctx = useTreeState(parent, entries);
  const actions = useTreeActions();
  const creating = ctx.creating;
  const show = creating?.parent === parent;
  const row =
    show && creating ? (
      <NameRow
        key={creating.id}
        depth={depth}
        isDir={creating.isDir}
        siblings={(entries ?? []).map((entry) => entry.name)}
        context={
          creating.isDir
            ? t("New folder in {p0}", { p0: parentLabel })
            : t("New file in {p0}", { p0: parentLabel })
        }
        onCommit={(raw) => actions.onCreateCommit(creating.id, raw)}
        onCancel={() => actions.onCreateCancel(creating.id)}
      />
    ) : null;
  const [limit, setLimit] = useState(TREE_WINDOW_CHUNK);
  const visible = useMemo(() => {
    return displayDirEntries(entries ?? null, ctx.showExcludedFiles);
  }, [entries, ctx.showExcludedFiles]);
  // Big folders render a first chunk (folders first, as below); selection,
  // rename and drag targets stay mounted even past the cut.
  const { shown, hidden } = windowEntries(visible, limit, [
    ...ctx.selectedPaths,
    ctx.tabStop,
    ctx.renaming,
    ctx.dragOverPath,
  ]);
  const folders = shown.filter((e) => e.isDir);
  const files = shown.filter((e) => !e.isDir);
  // Without an active row the first root row is the tree's Tab stop.
  const firstRootPath = depth === 0 ? (folders[0] ?? files[0])?.path : undefined;
  const pad = { paddingLeft: 28 + depth * 12 };
  const renderNode = (child: FsEntry, index: number) => {
    const open = ctx.expanded.has(child.path);
    return (
      <TreeNode
        key={child.path}
        entry={child}
        depth={depth}
        position={index + 1}
        setSize={shown.length}
        open={open}
        selected={ctx.selectedPaths.has(child.path)}
        tabStop={ctx.tabStop === null ? child.path === firstRootPath : ctx.tabStop === child.path}
        editing={ctx.renaming === child.path}
        cut={ctx.cutPaths.has(child.path)}
        dragOver={ctx.dragOverPath === child.path}
        gitStatus={gitStatusForPath(
          child.isDir ? ctx.gitStatuses?.dirs : ctx.gitStatuses?.files,
          child.path,
        )}
      />
    );
  };

  // Small directories and the initial page stay directly mounted. Continued siblings can
  // scroll out together unless one owns focus, an edit, a drop highlight or an expanded folder.
  const renderSiblings = (siblings: FsEntry[], offset: number) => {
    const eager =
      visible.length <= TREE_WINDOW_CHUNK * 2
        ? siblings.length
        : Math.max(0, TREE_WINDOW_CHUNK - offset);
    return (
      <FileTreeSiblings
        entries={siblings}
        eager={eager}
        offset={offset}
        renderRow={renderNode}
        isPinned={(path) =>
          ctx.expanded.has(path) ||
          ctx.tabStop === path ||
          ctx.renaming === path ||
          ctx.dragOverPath === path
        }
      />
    );
  };
  return (
    <>
      {error ? (
        <div style={pad} className="min-w-0 break-words">
          <InlineError inset="row" details={error} retry={{ onRetry }}>
            {t("Couldn’t open this folder")}
          </InlineError>
        </div>
      ) : loading && entries === null ? (
        depth === 0 ? (
          <SkeletonList
            rows={6}
            density="compact"
            leading="icon"
            lines={1}
            seed={1}
            label={t("Loading…")}
            className="px-2 py-1"
          />
        ) : (
          <div style={pad} className="pe-2">
            <SkeletonList
              rows={3}
              density="compact"
              leading="icon"
              lines={1}
              seed={depth + 2}
              label={t("Loading…")}
            />
          </div>
        )
      ) : null}
      {!error && !loading && entries !== null && visible.length === 0 && !show ? (
        <Text
          data-explorer-empty
          as="p"
          size="caption"
          tone="muted"
          className="py-1 pe-2"
          style={pad}
        >
          <LiveText
            text={
              entries.length ? t("Only excluded files in this folder") : t("This folder is empty")
            }
          />
          {entries.length ? (
            <Button variant="link" size="sm" onClick={() => saveShowExcludedFiles(true)}>
              {t("Show excluded files")}
            </Button>
          ) : null}
        </Text>
      ) : null}
      {show && ctx.creating?.isDir ? row : null}
      {renderSiblings(folders, 0)}
      {show && ctx.creating && !ctx.creating.isDir ? row : null}
      {renderSiblings(files, folders.length)}
      {hidden > 0 ? (
        <Text as="p" size="caption" tone="secondary" className="flex gap-3 pe-2" style={pad}>
          <Button size="sm" variant="ghost" onClick={() => setLimit((n) => n + TREE_WINDOW_CHUNK)}>
            {t("Show {p0} more…", { p0: Math.min(TREE_WINDOW_CHUNK, hidden) })}
          </Button>
          {hidden > TREE_WINDOW_CHUNK ? (
            <Button size="sm" variant="ghost" onClick={() => setLimit(Number.POSITIVE_INFINITY)}>
              {t("Show all {p0}", { p0: hidden })}
            </Button>
          ) : null}
        </Text>
      ) : null}
    </>
  );
}

const TreeNode = memo(function TreeNode({
  entry,
  depth,
  position,
  setSize,
  open,
  selected,
  tabStop,
  editing,
  cut,
  dragOver,
  gitStatus,
}: {
  entry: FsEntry;
  depth: number;
  position: number;
  setSize: number;
  open: boolean;
  selected: boolean;
  tabStop: boolean;
  editing: boolean;
  cut: boolean;
  dragOver: boolean;
  gitStatus: string | undefined;
}) {
  useLocale();
  const {
    onToggle,
    onSelect,
    onFilePointerDown,
    consumeFileClick,
    onOpenFile,
    onRenameCommit,
    onRenameCancel,
    onItemContextMenu,
    onRowFocus,
  } = useTreeActions();
  const [loaded, setLoaded] = useState<FsEntry[] | null>(() =>
    entry.isDir ? peekDir(entry.path) : null,
  );
  // How the current read of this folder ended; null while it is still in flight (or not started).
  const [settled, setSettled] = useState<{ error: unknown } | null>(null);
  const [retry, setRetry] = useState(0);
  // Only an open folder watches the cache, and only for its own listing: a
  // change elsewhere leaves this snapshot's identity (and this node) alone.
  const watching = entry.isDir && open;
  const cached = useSyncExternalStore(
    subscribeDirListings,
    () => (watching ? peekDir(entry.path) : null),
    () => (watching ? peekDir(entry.path) : null),
  );
  const children = cached ?? loaded;
  const loading = watching && !cached && settled === null;
  const retryRead = () => setRetry((n) => n + 1);
  const { visibleError: loadError, pending } = useGracedFailure({
    error: watching && !cached ? settled?.error : null,
    loading,
    retry: retryRead,
  });
  const gitTone = gitStatus ? GIT_STATUS_TONE[gitStatus] : undefined;
  const gitMark = gitStatus ? GIT_STATUS_MARK[gitStatus] : undefined;
  const gitLabel =
    gitStatus === "modified"
      ? t("Modified")
      : gitStatus === "added"
        ? t("Added")
        : gitStatus === "untracked"
          ? t("Untracked")
          : t("Deleted");

  useEffect(() => {
    if (!entry.isDir || !open || cached) return;
    let cancelled = false;
    void listCachedDir(entry.path)
      .then((entries) => {
        if (!cancelled) {
          setLoaded(entries);
          setSettled({ error: null });
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setSettled({ error: err });
        }
      });
    return () => {
      cancelled = true;
      // The next read (reopen, retry, cache change) starts from "loading" with no old error.
      setSettled(null);
    };
  }, [entry.isDir, entry.path, open, cached, retry]);

  // A failed read leaves nothing cached for the refresh pass to revisit, so
  // the next tree refresh retries this folder.
  const failed = watching && !cached && settled?.error != null;
  useEffect(() => {
    if (!failed) return;
    return subscribeDirListings(() => setRetry((n) => n + 1));
  }, [failed]);
  useReloadOnReconnect(entry.path, retryRead, { active: failed });

  const onClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (consumeFileClick()) return;
    onSelect(entry.path, event);
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (entry.isDir) onToggle(entry.path);
    else onOpenFile(entry.path, undefined, { exact: true });
  };

  return (
    <div>
      {editing ? (
        <NameRow
          depth={depth}
          isDir={entry.isDir}
          initial={entry.name}
          selectStem={!entry.isDir}
          context={t("Rename {p0}", { p0: entry.name })}
          siblings={(peekDir(parentPath(entry.path)) ?? [])
            .map((child) => child.name)
            .filter((name) => name !== entry.name)}
          onCommit={(raw) => onRenameCommit(entry.path, raw)}
          onCancel={onRenameCancel}
        />
      ) : (
        <TreeRow
          depth={depth}
          cut={cut}
          dropTarget={dragOver}
          type="button"
          role="treeitem"
          title={entry.path}
          aria-selected={selected}
          aria-level={depth + 1}
          aria-posinset={position}
          aria-setsize={setSize}
          aria-expanded={entry.isDir ? open : undefined}
          tabStop={tabStop}
          onFocus={() => onRowFocus(entry.path)}
          onClick={onClick}
          onDoubleClick={(event) => {
            if (!entry.isDir && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
              onOpenFile(entry.path, undefined, { exact: true, pin: true });
            }
          }}
          onPointerDown={(event) => {
            onFilePointerDown(entry.path, event);
          }}
          onContextMenu={(e) => onItemContextMenu(entry, e)}
        >
          <TreeRowToggle expanded={entry.isDir ? open : undefined} />
          <TreeRowIcon>
            <FileTypeIcon name={entry.name} isDir={entry.isDir} isOpen={open} />
          </TreeRowIcon>
          {/* Name stays at content weight; excluded entries recede, Git state lives in the end slot only. */}
          <TreeRowLabel>
            {entry.ignored ? (
              <Text as="em" size="inherit" tone="muted">
                {entry.name}
              </Text>
            ) : (
              entry.name
            )}
          </TreeRowLabel>
          {gitMark ? (
            <TreeRowTrailing>
              <Tooltip label={entry.isDir ? t("Contains changes") : gitLabel} asChild>
                <Text size="inherit" tone={gitTone ?? "inherit"} weight="medium">
                  {entry.isDir ? "•" : gitMark.mark}
                </Text>
              </Tooltip>
            </TreeRowTrailing>
          ) : null}
        </TreeRow>
      )}
      {entry.isDir && open ? (
        <TreeChildren
          parent={entry.path}
          parentLabel={entry.name}
          depth={depth + 1}
          entries={children}
          loading={loading || pending}
          error={loadError ?? null}
          onRetry={() => setRetry((n) => n + 1)}
        />
      ) : null}
    </div>
  );
});

export function NameRow({
  depth,
  isDir,
  initial = "",
  selectStem = false,
  siblings,
  context,
  onCommit,
  onCancel,
}: {
  depth: number;
  isDir: boolean;
  initial?: string;
  selectStem?: boolean;
  siblings: string[];
  /** Short screen-reader description of what this field creates or renames, and where. */
  context?: string;
  onCommit: (raw: string) => Promise<void>;
  onCancel: () => void;
}) {
  useLocale();
  const inputRef = useRef<HTMLInputElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  const contextId = useId();
  const issueId = useId();
  const hintId = useId();
  const [value, setValue] = useState(initial);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const issue = validateFileName(value, siblings);
  const leaf = leafName(value);
  const showIssue =
    submitError ||
    (issue &&
      (issue.severity === "warning" ||
        (issue.kind !== "empty" && value.length > 0) ||
        (issue.kind === "empty" && attempted)));
  const invalid = Boolean(submitError) || (Boolean(showIssue) && issue?.severity === "error");

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    if (!selectStem) return;
    const dot = initial.lastIndexOf(".");
    if (dot > 0) input.setSelectionRange(0, dot);
    else input.select();
  }, [initial, selectStem]);

  // The whole editor (field and its message) stays in view when it opens and when a message appears.
  useEffect(() => {
    rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [showIssue]);

  // A rejected commit returns to the same editable name with focus kept on it.
  useEffect(() => {
    if (submitError) inputRef.current?.focus({ preventScroll: true });
  }, [submitError]);

  const finish = (success: boolean) => {
    if (finished.current) return;
    if (success) {
      const current = validateFileName(value, siblings);
      if (current && current.severity === "error") {
        setAttempted(true);
        return;
      }
      finished.current = true;
      setBusy(true);
      setSubmitError(null);
      void onCommit(value).catch(async (err: unknown) => {
        await reportFailure(err, {
          toast: { show: ({ message }) => setSubmitError(message) },
        });
        finished.current = false;
        setBusy(false);
      });
      return;
    }
    finished.current = true;
    onCancel();
  };

  return (
    <div
      ref={rowRef}
      data-name-row={isDir ? "folder" : "file"}
      // No fill: a hover/selected tone would merge with a selected sibling; the field's own border marks the editor.
      className="scroll-my-1"
    >
      {/* Same grid as TreeRow: depth indent, toggle slot, icon slot, then the field. */}
      <div
        style={{ "--layout-padding-inline-start": `calc(8px + ${depth} * 12px)` } as CSSProperties}
        className="flex w-full min-w-0 items-center gap-2 [padding-inline-start:var(--layout-padding-inline-start)]"
      >
        <TreeRowToggle>
          {isDir ? <ChevronRight className="icon-sm" strokeWidth={1.5} /> : null}
        </TreeRowToggle>
        <TreeRowIcon>
          <FileTypeIcon name={leaf} isDir={isDir} />
        </TreeRowIcon>
        <TextField
          hideLabel
          label=""
          fieldVariant="compact"
          fieldClassName="min-w-0 flex-1"
          ref={inputRef}
          value={value}
          readOnly={busy}
          aria-busy={busy || undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={
            [hintId, context ? contextId : null, showIssue ? issueId : null]
              .filter(Boolean)
              .join(" ") || undefined
          }
          placeholder={isDir ? t("Folder name") : t("File name")}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          aria-label={isDir ? t("Folder name") : t("File name")}
          onChange={(e) => {
            setValue(e.target.value);
            setSubmitError(null);
          }}
          onKeyDown={(e) => {
            // Enter/Escape that drive an IME (candidate confirm/dismiss) belong to the IME. WebKit
            // reports the confirming keydown after compositionend, with keyCode 229 only. The
            // default action stays, and the key must not reach shortcuts or panes outside the field.
            if (isImeComposition(e.nativeEvent)) {
              e.stopPropagation();
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              finish(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              finish(false);
            }
          }}
          onBlur={() => finish(issue === null || issue.severity !== "error")}
          style={
            {
              "--layout-min-height": "calc(var(--ui-control-height-compact) - 0.25rem)",
            } as CSSProperties
          }
          className="min-w-0 flex-1 [min-height:var(--layout-min-height)]"
          leading="none"
        />
        {busy ? <Spinner size="sm" className="shrink-0" /> : null}
        <span id={hintId} className="sr-only">
          {t("Press Enter to confirm or Escape to cancel.")}
        </span>
        {context ? (
          <span id={contextId} className="sr-only">
            {context}
          </span>
        ) : null}
      </div>
      {showIssue ? (
        <NameIssueView id={issueId} depth={depth} issue={issue} fallback={submitError} />
      ) : context ? (
        <NameCaption depth={depth}>{context}</NameCaption>
      ) : null}
    </div>
  );
}

/** The message line starts under the field: depth indent + toggle slot + icon slot + their gaps. */
const nameFieldInset = (depth: number) =>
  `calc(8px + ${depth} * 12px + 2 * var(--ui-icon-md) + 1rem)`;

/** One quiet line saying what the field creates or renames and where (the screen-reader copy is separate). */
function NameCaption({ depth, children }: { depth: number; children: ReactNode }) {
  return (
    <Text
      as="p"
      tone="muted"
      truncate
      aria-hidden="true"
      data-name-caption
      className="pe-2 pb-1 [padding-inline-start:var(--layout-padding-inline-start)]"
      style={{ "--layout-padding-inline-start": nameFieldInset(depth) } as CSSProperties}
    >
      {children}
    </Text>
  );
}

function NameIssueView({
  id,
  depth,
  issue,
  fallback,
}: {
  id: string;
  depth: number;
  issue: NameIssue | null;
  fallback: string | null;
}) {
  useLocale();
  let body: ReactNode = null;
  if (fallback) {
    body = fallback;
  } else if (issue) {
    switch (issue.kind) {
      case "empty":
        body = t("A file or folder name must be provided.");
        break;
      case "slash":
        body = t("A file or folder name cannot start with a slash.");
        break;
      case "exists":
        body = t("{p0} already exists at this location", { p0: issue.name });
        break;
      case "invalid":
        body = t("{p0} is not a valid name", { p0: issue.name });
        break;
      case "whitespace":
        body = t("Leading or trailing whitespace detected in file or folder name.");
        break;
    }
  }
  if (!body) return null;
  const error = Boolean(fallback) || !issue || issue.severity === "error";
  return (
    <InlineMessage
      id={id}
      tone={error ? "danger" : "warning"}
      inset="row"
      className="min-w-0 break-words ms-(--layout-padding-inline-start)"
      style={{ "--layout-padding-inline-start": nameFieldInset(depth) } as CSSProperties}
    >
      {body}
    </InlineMessage>
  );
}
