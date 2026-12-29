import { TabDirtyDot } from "../../../shared/ui/TabLabel";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { Tab, TabList, Tabs } from "../../../shared/ui/Tabs";
import { ActionHost, InlineAction } from "../../../shared/ui/ActionHost";
import { useT, type t } from "../../../shared/i18n";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  CircleAlert,
  CircleX,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  GitCompare,
  PanelLeftClose,
  PanelRightClose,
  Terminal,
  X,
} from "../../../shared/ui/icons";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { basename, openPathWithDefaultApp, prepareLocalFileCopy } from "../../../platform/tauri/fs";
import { localExplorerPath } from "../../../shared/lib/remoteExplorerPaths";
import {
  isAgentTab,
  isChangesTab,
  isCommitTab,
  isFilesystemTab,
  isPlanTab,
  isReleaseNotesTab,
  isReviewTab,
  isSessionChangesTab,
  isSubagentTab,
  isTerminalTab,
  type FilePaneTab,
  type PaneEdge,
  type PaneTabDropPosition,
} from "../model/layout";
import { paneDropFromPoint, setExternalPaneDrop, useExternalPaneDrop } from "../model/paneDrop";
import { clearDropFeedback, setDropFeedback } from "../../../shared/lib/drag";
import {
  isPointerOutsideWindow,
  pointerWindowMovePosition,
  type WindowMovePosition,
} from "../../../app/model/windowTransferPopout";
import { beginWindowTabDrag } from "../../../app/model/windowDragPreview";
import { displayPath } from "../../../shared/lib/paths";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { releaseNotesTitle } from "../../../app/model/releaseNotes";
import { terminalTabLabel } from "../../terminal/model/terminalTab";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { useAnimatedReorder } from "../../../shared/hooks/useAnimatedReorder";
import { useTabCloseMotion } from "../hooks/useTabCloseMotion";
import { TabWidthMotion } from "../../../app/shell/ClosingTab";
import { ExplorerMenu, type ExplorerMenuItem } from "../../files/ui/ExplorerMenu";
import { FileActionError } from "../../files/ui/FileActionError";
import { FileTypeIcon } from "../../files/ui/FileTypeIcon";
import { useRemoteFolderBrowser } from "../../files/ui/useRemoteFolderBrowser";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { SubagentTabIcon } from "../../sessions/public/SubagentTabView";
import { TabLabel } from "../../../shared/ui/TabLabel";
import { isRemoteProjectPath } from "../../projects/model/recents";
import { describeRemoteError } from "../../connections/public/remoteFailure";
import { adjacentItemId } from "../model/tabKeys";

type Props = {
  files: FilePaneTab[];
  activeFileId: string;
  dirtyFileIds: Set<string>;
  fileErrorCounts: Map<string, number>;
  onSelectFile: (fileId: string) => void;
  onCloseFile: (fileId: string) => void;
  onCloseOtherFiles: (fileId: string, direction?: "left" | "right") => void;
  /** Moves the file into its own window; omitted where that is unsupported. */
  onOpenInNewWindow?: (fileId: string, position?: WindowMovePosition) => void;
  /** Double-click makes a preview tab permanent. */
  onPinFile?: (fileId: string) => void;
  onReorder: (ids: string[]) => void;
  paneId?: string;
  onMoveFile?: (
    fileId: string,
    targetPaneId: string,
    edge: PaneEdge,
    targetFileId?: string,
    position?: PaneTabDropPosition,
  ) => void;
  onPaneDragStart?: (event: ReactPointerEvent<HTMLElement>) => void;
  label?: string;
  trailing?: ReactNode;
};

export type SurfaceTabPresentation = {
  name: string;
  label: string;
  iconName: string;
  tooltip: string;
};

type SurfaceTabMenu = {
  x: number;
  y: number;
  fileId: string;
};

/** Literal `t()` calls per platform, so the locale extractor sees every key. */
function revealLabel(translate: typeof t): string {
  if (IS_MAC) return translate("Reveal in Finder");
  if (IS_WIN) return translate("Reveal in File Explorer");
  return translate("Open containing folder");
}

export function surfaceTabMenuItems(
  translate: typeof t,
  file: FilePaneTab,
  canCloseOthers = true,
  newWindow?: { dirty: boolean },
  sides: { left: boolean; right: boolean } = { left: false, right: false },
  /** Offer Move Left / Move Right, the menu alternative to dragging a tab. */
  movable = false,
): ExplorerMenuItem[] {
  const moveActions: ExplorerMenuItem[] = movable
    ? [
        {
          kind: "item",
          id: "move-left",
          get label() {
            return translate("Move left");
          },
          disabled: !sides.left,
          icon: <ArrowLeft className="icon-sm" strokeWidth={1.5} />,
        },
        {
          kind: "item",
          id: "move-right",
          get label() {
            return translate("Move right");
          },
          disabled: !sides.right,
          icon: <ArrowRight className="icon-sm" strokeWidth={1.5} />,
        },
        { kind: "sep" },
      ]
    : [];
  const close: ExplorerMenuItem = {
    kind: "item",
    id: "close",
    get label() {
      return translate("Close");
    },
    icon: <X className="icon-sm" strokeWidth={1.5} />,
  };
  const closeOthers: ExplorerMenuItem = {
    kind: "item",
    id: "close-others",
    get label() {
      return translate("Close others");
    },
    disabled: !canCloseOthers,
    icon: <CircleX className="icon-sm" strokeWidth={1.5} />,
  };
  const closeActions: ExplorerMenuItem[] = [
    close,
    closeOthers,
    {
      kind: "item",
      id: "close-right",
      get label() {
        return translate("Close tabs to the right");
      },
      disabled: !sides.right,
      icon: <PanelRightClose className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "close-left",
      get label() {
        return translate("Close tabs to the left");
      },
      disabled: !sides.left,
      icon: <PanelLeftClose className="icon-sm" strokeWidth={1.5} />,
    },
  ];
  if (!isFilesystemTab(file) || isChangesTab(file)) {
    return [...moveActions, ...closeActions];
  }

  return [
    ...(newWindow
      ? [
          {
            kind: "item" as const,
            id: "new-window",
            get label() {
              return translate("Open in new window");
            },
            disabled: newWindow.dirty,
            description: newWindow.dirty ? translate("Save the file first") : undefined,
            icon: <AppWindow className="icon-sm" strokeWidth={1.5} />,
          },
          { kind: "sep" as const },
        ]
      : []),
    ...(!isRemoteProjectPath(file.path) || localExplorerPath(file.path)
      ? [
          {
            kind: "item" as const,
            id: "open-default",
            get label() {
              return translate("Open in default app");
            },
            icon: <ExternalLink className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
    ...(isRemoteProjectPath(file.path)
      ? [
          {
            kind: "item" as const,
            id: "open-copy",
            label: translate("Open local copy"),
            icon: <Download className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
    {
      kind: "item" as const,
      id: "reveal",
      label: revealLabel(translate),
      icon: <FolderOpen className="icon-sm" strokeWidth={1.5} />,
    },
    { kind: "sep" as const },
    {
      kind: "item",
      id: "copy-path",
      get label() {
        return translate("Copy path");
      },
      icon: <Copy className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "copy-relative-path",
      get label() {
        return translate("Copy relative path");
      },
      icon: <Copy className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "copy-name",
      get label() {
        return translate("Copy file name");
      },
      icon: <Copy className="icon-sm" strokeWidth={1.5} />,
    },
    { kind: "sep" },
    ...moveActions,
    ...closeActions,
  ];
}

export function surfaceTabPresentation(
  translate: typeof t,
  file: FilePaneTab,
): SurfaceTabPresentation {
  if (file.integration) {
    const label = file.path;
    return {
      name: label,
      label,
      iconName: "issue.md",
      tooltip: "url" in file.integration ? file.integration.url : label,
    };
  }
  if (isReleaseNotesTab(file)) {
    const title = releaseNotesTitle(file.releaseNotes.version);
    return {
      name: title,
      label: title,
      iconName: "CHANGELOG.md",
      tooltip: title,
    };
  }

  if (isChangesTab(file)) {
    const staged = file.changeKind === "staged";
    return {
      name: translate(staged ? "Staged Changes" : "Changes"),
      label: translate(staged ? "Staged Changes" : "Changes"),
      iconName: "CHANGES",
      tooltip: translate(staged ? "Staged changes" : "Working tree changes"),
    };
  }

  if (isSessionChangesTab(file)) {
    return {
      name: "Session Changes",
      get label() {
        return translate("Session Changes");
      },
      iconName: "CHANGES",
      get tooltip() {
        return translate("Changes captured for this session only");
      },
    };
  }

  if (isAgentTab(file)) {
    const name = file.path.trim() || translate("Agent");
    return {
      name,
      label: name,
      iconName: "AGENT",
      get tooltip() {
        return translate("{p0}, orchestration agent", { p0: name });
      },
    };
  }

  if (isSubagentTab(file)) {
    const name = file.subagent.title.trim() || file.path.trim() || translate("Subagent");
    return {
      name,
      label: name,
      iconName: "AGENT",
      get tooltip() {
        return translate("Subagent: {p0}", { p0: name });
      },
    };
  }

  if (isCommitTab(file)) {
    const name = file.commit.subject.trim() || file.commit.shortSha;
    return {
      name,
      label: name,
      iconName: "CHANGES",
      tooltip: `${file.commit.shortSha} — ${file.commit.subject}`,
    };
  }

  const review = isReviewTab(file);
  const terminal = isTerminalTab(file);
  const name = isPlanTab(file)
    ? file.plan.title.trim() || translate("Plan")
    : terminal
      ? terminalTabLabel(file)
      : basename(file.path);
  return {
    name,
    label: review ? translate("{p0} (Working Tree)", { p0: name }) : name,
    iconName: isPlanTab(file) ? "plan.md" : name,
    tooltip: isPlanTab(file)
      ? name
      : terminal
        ? `${name} — ${file.cwd}`
        : review
          ? translate("{p0} (Working Tree)", { p0: file.path })
          : file.path,
  };
}

/** Tab tooltip: the path, then what is wrong with it. */
export function appendProblems(translate: typeof t, title: string, errors: number): string {
  if (!errors) return title;
  return translate(errors === 1 ? "{p0} \u2014 {p1} problem" : "{p0} \u2014 {p1} problems", {
    p0: title,
    p1: errors,
  });
}

function fileTarget(event: PointerEvent) {
  const element = document.elementFromPoint(event.clientX, event.clientY);
  const strip = element?.closest<HTMLElement>("[data-surface-pane-id]");
  const targetPaneId = strip?.dataset.surfacePaneId;
  const target: ReturnType<typeof paneDropFromPoint> = targetPaneId
    ? { id: targetPaneId, edge: "center" as const, invalid: Boolean(strip?.closest("[inert]")) }
    : paneDropFromPoint(event.clientX, event.clientY);
  if (!target) return null;
  const targetTab = targetPaneId ? element?.closest<HTMLElement>("[data-surface-tab-id]") : null;
  const rect = targetTab?.getBoundingClientRect();
  return {
    ...target,
    targetFileId: targetTab?.dataset.surfaceTabId,
    position: rect
      ? event.clientX < rect.left + rect.width / 2
        ? ("before" as const)
        : ("after" as const)
      : target.tabPosition,
  };
}

export function SurfaceTabs({
  files,
  activeFileId,
  dirtyFileIds,
  fileErrorCounts,
  onSelectFile,
  onCloseFile,
  onCloseOtherFiles,
  onOpenInNewWindow,
  onPinFile,
  onReorder,
  paneId,
  onMoveFile,
  onPaneDragStart,
  label,
  trailing,
}: Props) {
  "use memo";
  const t = useT();
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const activeTabRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const closingFocus = useRef<{ id: string; index: number; node: HTMLElement } | null>(null);
  const [menu, setMenu] = useState<SurfaceTabMenu | null>(null);
  const [fileActionError, setFileActionError] = useState<{
    title: string;
    details: string;
  } | null>(null);
  const { revealInFileManager, folderBrowser } = useRemoteFolderBrowser();
  const fileIds = files.map((file) => file.id);
  const focusFileTab = useCallback((id: string | undefined) => {
    Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>("[role=tab]") ?? [])
      .find((node) => node.dataset.fileTabId === id)
      ?.focus();
  }, []);
  useLayoutEffect(() => {
    const fileIds = files.map((file) => file.id);
    const pending = closingFocus.current;
    if (!pending || fileIds.includes(pending.id)) return;
    closingFocus.current = null;
    if (document.activeElement !== pending.node && document.activeElement !== document.body) return;
    focusFileTab(
      fileIds.includes(activeFileId)
        ? activeFileId
        : fileIds[Math.min(pending.index, fileIds.length - 1)],
    );
  }, [files, activeFileId, focusFileTab]);
  const externalDrop = useExternalPaneDrop(Boolean(paneId));
  const nativeFileDrag = useRef<ReturnType<typeof beginWindowTabDrag> | null>(null);
  useLayoutEffect(
    () => () => {
      nativeFileDrag.current?.finish();
      nativeFileDrag.current = null;
    },
    [],
  );
  // The release notes title reads the product name, a value set once at startup, and the
  // menu reads the platform; the guard cannot see that, so both go through callback hooks.
  const menuItemsFor = useCallback(
    (
      ...args: Parameters<typeof surfaceTabMenuItems> extends [unknown, ...infer Rest]
        ? Rest
        : never
    ) => surfaceTabMenuItems(t, ...args),
    [t],
  );
  const presentationOf = useCallback((file: FilePaneTab) => surfaceTabPresentation(t, file), [t]);
  // Callback hooks keep the window-drag and shared drop-state reads of a file drag out of render
  // (the React Compiler guard opts out any function that reaches them during render).
  const moveNativeFileDrag = useCallback((fileId: string, event: PointerEvent) => {
    const drag = nativeFileDrag.current ?? beginWindowTabDrag(`file:${fileId}`, [fileId]);
    nativeFileDrag.current = drag;
    drag.move(event);
  }, []);
  const moveFile = useCallback(
    (fileId: string, event: PointerEvent) => {
      const file = files.find((entry) => entry.id === fileId);
      if (
        onOpenInNewWindow &&
        file &&
        isFilesystemTab(file) &&
        !file.terminal &&
        !dirtyFileIds.has(fileId)
      ) {
        moveNativeFileDrag(fileId, event);
      }
      const target = fileTarget(event);
      if (target && target.id === paneId && target.edge === "center") {
        setExternalPaneDrop(null);
        clearDropFeedback();
        return false;
      }
      const outside = isPointerOutsideWindow(
        event.clientX,
        event.clientY,
        window.innerWidth,
        window.innerHeight,
      );
      const invalid =
        !file ||
        file.terminal ||
        target?.invalid ||
        dirtyFileIds.has(fileId) ||
        (!target && (!outside || !onOpenInNewWindow || !isFilesystemTab(file)));
      setExternalPaneDrop(
        target
          ? {
              fromId: `file:${fileId}`,
              overId: target.id,
              edge: target.edge,
              targetFileId: target.targetFileId,
              tabPosition: target.position,
              invalid,
            }
          : null,
      );
      setDropFeedback(
        invalid ? "blocked" : outside ? "window" : "move",
        event,
        dirtyFileIds.has(fileId)
          ? t("Save the file first")
          : target?.edge === "center"
            ? t("Move to pane")
            : undefined,
      );
      return true;
    },
    [files, onOpenInNewWindow, dirtyFileIds, paneId, moveNativeFileDrag, t],
  );
  const dropFile = useCallback(
    (fileId: string, event: PointerEvent) => {
      const target = fileTarget(event);
      if (target && target.id === paneId && target.edge === "center") return false;
      const file = files.find((entry) => entry.id === fileId);
      if (!file || file.terminal || target?.invalid || dirtyFileIds.has(fileId)) return true;
      if (target)
        onMoveFile?.(fileId, target.id, target.edge, target.targetFileId, target.position);
      else if (
        onOpenInNewWindow &&
        isFilesystemTab(file) &&
        isPointerOutsideWindow(event.clientX, event.clientY, window.innerWidth, window.innerHeight)
      )
        onOpenInNewWindow(fileId, pointerWindowMovePosition(event));
      return true;
    },
    [files, onOpenInNewWindow, dirtyFileIds, paneId, onMoveFile],
  );
  const endFileDrag = useCallback(() => {
    nativeFileDrag.current?.finish();
    nativeFileDrag.current = null;
    setExternalPaneDrop(null);
    clearDropFeedback();
  }, []);
  const sortable = useAnimatedReorder(
    fileIds,
    onReorder,
    "x",
    onMoveFile ? { onMove: moveFile, onDrop: dropFile, onEnd: endFileDrag } : undefined,
  );
  const activeFileIdRef = useRef(activeFileId);
  useLayoutEffect(() => {
    activeFileIdRef.current = activeFileId;
  });
  const setSortableItemRef = sortable.setItemRef;
  const setFileTabNode = useCallback(
    (id: string, node: HTMLElement | null) => {
      setSortableItemRef(id, node);
      if (id === activeFileIdRef.current) activeTabRef.current = node as HTMLDivElement | null;
    },
    [setSortableItemRef],
  );
  const { displayed, tabRef, tabNode, finishMotion } = useTabCloseMotion(files, setFileTabNode);
  const menuFile = menu ? files.find((file) => file.id === menu.fileId) : undefined;
  const menuFileIndex = menuFile ? files.indexOf(menuFile) : -1;

  const onMenuPick = (id: string) => {
    if (!menuFile) return;
    setMenu(null);
    setFileActionError(null);
    if (id === "close") {
      onCloseFile(menuFile.id);
      return;
    }
    if (id === "close-others") {
      onCloseOtherFiles(menuFile.id);
      return;
    }
    if (id === "move-left" || id === "move-right") {
      sortable.moveBy(menuFile.id, id === "move-left" ? -1 : 1);
      // The menu held focus; hand it back to the tab that moved.
      requestAnimationFrame(() => focusFileTab(menuFile.id));
      return;
    }
    if (id === "close-left" || id === "close-right") {
      onCloseOtherFiles(menuFile.id, id === "close-left" ? "left" : "right");
      return;
    }
    if (id === "new-window") {
      onOpenInNewWindow?.(menuFile.id);
      return;
    }
    if (!isFilesystemTab(menuFile) || isChangesTab(menuFile)) return;

    let action: Promise<void>;
    switch (id) {
      case "open-default":
        action = openPathWithDefaultApp(menuFile.path);
        break;
      case "open-copy":
        action = prepareLocalFileCopy(menuFile.path).then(openPathWithDefaultApp);
        break;
      case "reveal":
        action = revealInFileManager(menuFile.path);
        break;
      case "copy-path":
        action = copyText(menuFile.path);
        break;
      case "copy-relative-path":
        action = copyText(displayPath(menuFile.path, menuFile.cwd));
        break;
      case "copy-name":
        action = copyText(basename(menuFile.path));
        break;
      default:
        return;
    }
    void action.catch((error) => {
      console.error(`Failed to run file-tab action ${id}:`, error);
      const { message, details } = describeRemoteError(error);
      const actionTitle =
        id === "open-default"
          ? t("Couldn’t open the file in its default app")
          : id === "open-copy"
            ? t("Could not open the file.")
            : id === "reveal"
              ? t("Could not open the folder.")
              : id === "copy-path" || id === "copy-relative-path"
                ? t("Could not copy the path to the clipboard.")
                : id === "copy-name"
                  ? t("Could not copy to clipboard.")
                  : t("Could not complete this action.");
      setFileActionError({
        title: message && message !== details ? `${actionTitle} ${message}` : actionTitle,
        details: details || message,
      });
    });
  };

  useLayoutEffect(() => {
    activeTabRef.current = tabNode(activeFileId) as HTMLDivElement | null;
    if (sortable.draggingId) return;
    activeTabRef.current?.scrollIntoView({
      inline: "nearest",
      block: "nearest",
    });
  }, [activeFileId, sortable.draggingId, tabNode]);

  return (
    <PaneHeader ref={rootRef} titleAs="div" className="min-w-0">
      <Tabs value={activeFileId} onValueChange={onSelectFile} activation="manual" panels="none">
        <TabList
          ref={lockOverscroll}
          data-surface-pane-id={paneId}
          label={label ?? t("Open files")}
          className="scrollbar-none flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overscroll-none pe-1"
        >
          {displayed.map((entry) => {
            const file = entry.item;
            const closing = entry.closing;
            const opening = entry.opening;
            const active = !closing && file.id === activeFileId;
            const dirty = dirtyFileIds.has(file.id);
            const errors = fileErrorCounts.get(file.id) ?? 0;
            const changes = isChangesTab(file);
            const commit = isCommitTab(file);
            const review = isReviewTab(file) && !changes;
            const terminal = isTerminalTab(file);
            const agent = isAgentTab(file) ? file.agent : null;
            const subagent = isSubagentTab(file) ? file.subagent : null;
            const { label, iconName, tooltip } = presentationOf(file);
            const tab = (
              <ActionHost
                selected={active}
                controlHeight="fill"
                ref={closing ? undefined : tabRef(file.id)}
                className={
                  closing || opening
                    ? "tab-motion group relative flex w-full min-w-0 overflow-hidden items-center"
                    : "reorder-item tab-motion group relative flex w-56 min-w-28 shrink touch-none items-center"
                }
                data-tab-slot-id={closing ? undefined : file.id}
                data-surface-tab-id={closing ? undefined : file.id}
                onMouseDownCapture={(event) => {
                  if (closing) return;
                  if (event.button === 1) event.preventDefault();
                }}
                onAuxClick={(event) => {
                  if (closing || event.button !== 1) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onCloseFile(file.id);
                }}
                onPointerDown={(event) => {
                  if (closing) return;
                  if (event.button !== 0) return;
                  if ((event.target as HTMLElement | null)?.closest("[data-no-drag]")) {
                    return;
                  }
                  onSelectFile(file.id);
                  sortable.onItemPointerDown(file.id, event);
                }}
                onContextMenu={(event) => {
                  if (closing) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onSelectFile(file.id);
                  setMenu({
                    x: event.clientX,
                    y: event.clientY,
                    fileId: file.id,
                  });
                }}
              >
                {externalDrop &&
                externalDrop.overId === paneId &&
                externalDrop.targetFileId === file.id &&
                externalDrop.tabPosition ? (
                  <span
                    data-file-tab-drop={externalDrop.tabPosition}
                    {...surfaceAttributes(
                      {
                        radius: "pill",
                        variant: externalDrop.invalid ? "drop-blocked" : "drop-line",
                      },
                      `pointer-events-none absolute inset-y-0 z-1 w-(--ui-drop-line-size) ${externalDrop.tabPosition === "before" ? "start-0" : "end-0"}`,
                    )}
                  />
                ) : null}
                <Tab
                  value={file.id}
                  type="button"
                  aria-description={dirty ? t("Unsaved changes") : undefined}
                  data-file-tab-id={closing ? undefined : file.id}
                  aria-keyshortcuts="Delete Shift+F10 F2"
                  onKeyDown={(event) => {
                    if (closing || event.nativeEvent.isComposing) return;
                    // Alt + Left/Right moves the tab: the keyboard way to reorder.
                    if (sortable.onItemKeyDown(file.id, event)) return;
                    if (event.ctrlKey || event.metaKey || event.altKey) return;
                    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                      event.preventDefault();
                      event.stopPropagation();
                      const rect = event.currentTarget.getBoundingClientRect();
                      onSelectFile(file.id);
                      setMenu({ x: rect.left, y: rect.bottom, fileId: file.id });
                      return;
                    }
                    if (event.shiftKey) return;
                    if (event.key === "Delete") {
                      event.preventDefault();
                      event.stopPropagation();
                      closingFocus.current = {
                        id: file.id,
                        index: fileIds.indexOf(file.id),
                        node: event.currentTarget,
                      };
                      onCloseFile(file.id);
                      return;
                    }
                    if (event.key === "F2" && onPinFile) {
                      event.preventDefault();
                      event.stopPropagation();
                      onPinFile(file.id);
                      return;
                    }
                    const next =
                      event.key === "Home"
                        ? fileIds[0]
                        : event.key === "End"
                          ? fileIds[fileIds.length - 1]
                          : event.key === "ArrowLeft"
                            ? adjacentItemId(fileIds, file.id, -1)
                            : event.key === "ArrowRight"
                              ? adjacentItemId(fileIds, file.id, 1)
                              : null;
                    if (!next) return;
                    event.preventDefault();
                    event.stopPropagation();
                    onSelectFile(next);
                    focusFileTab(next);
                  }}
                  tooltip={appendProblems(
                    t,
                    dirty ? `${tooltip} (${t("Unsaved changes")})` : tooltip,
                    errors,
                  )}
                  tooltipWhen={
                    (isPlanTab(file) || isSubagentTab(file)) && !dirty && !errors
                      ? "overflow"
                      : "always"
                  }
                  onClick={(event) => {
                    // Selection stays here: a drag's trailing click must not select.
                    event.preventDefault();
                    if (sortable.consumeClick()) return;
                    onSelectFile(file.id);
                  }}
                  onDoubleClick={() => onPinFile?.(file.id)}
                  reserveEndAction="control"
                  className="relative flex min-w-0 flex-1 cursor-default items-center gap-1.5 self-center"
                >
                  {terminal ? (
                    <Terminal className="icon-sm shrink-0" strokeWidth={1.5} />
                  ) : agent ? (
                    <HarnessIcon harness={agent.harness} />
                  ) : subagent ? (
                    <SubagentTabIcon subagent={subagent} />
                  ) : changes || commit || review ? (
                    <GitCompare className="icon-sm shrink-0" strokeWidth={1.5} />
                  ) : (
                    <FileTypeIcon name={iconName} isDir={false} size="sm" />
                  )}
                  <TabLabel className={`flex-1 ${file.preview ? "italic" : ""}`}>{label}</TabLabel>
                  {errors ? (
                    <CircleAlert
                      aria-hidden
                      className="icon-xs shrink-0 text-(--ui-tone-danger-fg)"
                    />
                  ) : null}
                  {dirty ? <TabDirtyDot /> : null}
                </Tab>
                <InlineAction
                  label={t("Close {p0}", { p0: label })}
                  motion="none"
                  type="button"
                  data-no-drag
                  tabIndex={-1}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCloseFile(file.id);
                  }}
                  onAuxClick={(event) => {
                    // InlineAction keeps the host from seeing the click, so a middle click on the X closes here.
                    if (closing || event.button !== 1) return;
                    event.preventDefault();
                    onCloseFile(file.id);
                  }}
                  className="absolute end-1 inset-y-0 my-auto"
                >
                  <X className="icon-xs" strokeWidth={1.5} />
                </InlineAction>
              </ActionHost>
            );
            return closing || opening ? (
              <TabWidthMotion
                key={file.id}
                phase={closing ? "closing" : "opening"}
                width={entry.width}
                onFinish={() => finishMotion(file.id)}
              >
                {tab}
              </TabWidthMotion>
            ) : (
              <div key={file.id} className="contents">
                {tab}
              </div>
            );
          })}
          {onPaneDragStart ? (
            <div
              className="min-w-4 flex-1 cursor-grab active:cursor-grabbing"
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                onPaneDragStart(event);
              }}
            />
          ) : null}
        </TabList>
      </Tabs>
      {trailing}
      {folderBrowser}
      {menu && menuFile ? (
        <ExplorerMenu
          x={menu.x}
          y={menu.y}
          items={menuItemsFor(
            menuFile,
            files.length > 1,
            onOpenInNewWindow ? { dirty: dirtyFileIds.has(menuFile.id) } : undefined,
            { left: menuFileIndex > 0, right: menuFileIndex < files.length - 1 },
            files.length > 1,
          )}
          ariaLabel={t("File tab actions")}
          onPick={onMenuPick}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {fileActionError ? (
        <FileActionError
          title={fileActionError.title}
          details={fileActionError.details}
          onDismiss={() => setFileActionError(null)}
        />
      ) : null}
    </PaneHeader>
  );
}
