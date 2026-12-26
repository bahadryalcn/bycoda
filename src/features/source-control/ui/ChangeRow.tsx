import { Tooltip } from "../../../shared/ui/Tooltip";
import { DiffStat } from "../../../shared/ui/DiffStat";
import { Text } from "../../../shared/ui/Text";
import {
  memo,
  createContext,
  useContext,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { ActionHost, InlineAction, InlineMoreAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { WorkingIndicator } from "../../../shared/ui/WorkingIndicator";
import { Minus, Plus, Undo2 } from "../../../shared/ui/icons";
import { t, useLocale } from "../../../shared/i18n/git";
import { relativeDirname as dirname } from "../../../shared/lib/paths";
import { FileTypeIcon } from "../../files/public/FileTypeIcon";
import type { TreeSelectionModifiers } from "../../files";
import { useChangedFileMenu } from "../../files/public/useChangedFileMenu";
import { basename, type GitChangedFile, type GitFileDiffKind } from "../../../platform/tauri/fs";

/** Stable selection actions. Each row gets its own `selected` flag instead of the path set, so a
 *  selection change re-renders only the rows whose state changed. */
export type ChangeSelection = {
  select: (path: string, modifiers?: TreeSelectionModifiers, preserve?: boolean) => void;
  targets: (file: GitChangedFile) => GitChangedFile[];
  action: (file: GitChangedFile, action: "stage" | "unstage" | "discard") => void;
};
export const ChangeSelectionCtx = createContext<ChangeSelection | null>(null);

export const ChangeRow = memo(function ChangeRow({
  file,
  selected,
  busy,
  kind,
  depth,
  virtualStart,
  virtualHeight,
  position,
  tabStop,
  onOpenFile,
  onOpenInEditor,
  onAction,
}: {
  file: GitChangedFile;
  onOpenInEditor?: (path: string, pin?: boolean) => void;
  /** In the multi-selection, or the open diff while nothing is selected. */
  selected: boolean;
  busy: boolean;
  kind: GitFileDiffKind;
  /** Set in tree view: nesting level, and the folder path moves to the tree. */
  depth?: number;
  /** Set while the list is virtualized: the row's offset and height in px. Numbers, not a style
   *  object, so the memo holds for rows that stay in the window while the list scrolls. */
  virtualStart?: number;
  virtualHeight?: number;
  /** 1-based `aria-rowindex` among every row of the grid, so a virtualized list keeps its place. */
  position?: number;
  /** The list's roving tab stop: only this row's open button is in the Tab order. The inline
   *  actions are never tab stops; the list reaches them with ArrowRight/ArrowLeft. */
  tabStop?: boolean;
  onOpenFile: (path: string, kind: GitFileDiffKind, pin?: boolean) => void;
  onAction: (file: GitChangedFile, action: "stage" | "unstage" | "discard") => void;
}) {
  useLocale();
  const selection = useContext(ChangeSelectionCtx);
  const perform = (action: "stage" | "unstage" | "discard") =>
    selection ? selection.action(file, action) : onAction(file, action);
  const name = basename(file.relative);
  const tree = depth !== undefined;
  const dir = tree ? "" : dirname(file.relative);
  const {
    menu,
    openFrom,
    isOpen: menuOpen,
    ...menuHandlers
  } = useChangedFileMenu({
    languageDomain: "git",
    path: file.path,
    relative: file.relative,
    deleted: file.status === "deleted",
    selection: () => {
      const chosen = selection?.targets(file) ?? [file];
      return chosen.map((value) => ({
        path: value.path,
        relative: value.relative,
        deleted: value.status === "deleted",
        onOpenChanges: () =>
          chosen.length > 1 ? onOpenFile(value.path, kind, true) : onOpenFile(value.path, kind),
        onOpenFile: onOpenInEditor ? () => onOpenInEditor(value.path, true) : undefined,
      }));
    },
    onOpenChanges: () => onOpenFile(file.path, kind),
    onOpenFile: onOpenInEditor ? () => onOpenInEditor(file.path, true) : undefined,
    actions: [
      {
        id: "index",
        label: kind === "staged" ? "Unstage Changes" : "Stage Changes",
        icon:
          kind === "staged" ? (
            <Minus className="icon-sm" strokeWidth={1.5} />
          ) : (
            <Plus className="icon-sm" strokeWidth={1.5} />
          ),
        disabled: busy,
        run: () => perform(kind === "staged" ? "unstage" : "stage"),
      },
      ...(kind === "unstaged"
        ? [
            {
              id: "discard",
              get label() {
                return t("Discard Changes");
              },
              icon: <Undo2 className="icon-sm" strokeWidth={1.5} />,
              danger: true,
              disabled: busy,
              run: () => perform("discard"),
            },
          ]
        : []),
    ],
  });
  return (
    <div
      style={
        {
          ...(virtualStart === undefined
            ? undefined
            : virtualRowStyle(virtualStart, virtualHeight)),
          "--control-padding-start": tree ? `${8 + depth * 12}px` : "0.5rem",
        } as CSSProperties
      }
      role="row"
      data-git-row={file.path}
      aria-selected={selected}
      aria-rowindex={position}
      onContextMenu={(event) => {
        selection?.select(file.path, {}, true);
        menuHandlers.onContextMenu(event);
      }}
      onKeyDown={(event) => {
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
          selection?.select(file.path, {}, true);
        menuHandlers.onKeyDown(event);
      }}
    >
      <ActionHost
        selected={selected}
        hoverReveal
        padding={{ start: "md", end: "md" }}
        className="flex w-full items-center gap-1"
      >
        <div role="gridcell" className="flex min-w-0 flex-1">
          <Button
            size="sm"
            controlHeight="fill"
            variant="item"
            motion="none"
            type="button"
            aria-label={file.relative}
            data-action-primary=""
            data-git-file={file.path}
            tabIndex={tabStop ? 0 : -1}
            onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
              event.currentTarget.focus({ preventScroll: true });
              selection?.select(file.path, event);
              if (event.ctrlKey || event.metaKey || event.shiftKey) return;
              onOpenFile(file.path, kind);
            }}
            onDoubleClick={(event) => {
              if (!event.ctrlKey && !event.metaKey && !event.shiftKey)
                onOpenFile(file.path, kind, true);
            }}
            align="start"
            className="min-w-0 flex-1 select-none"
          >
            {tree ? <span className="size-4 shrink-0" /> : null}
            <FileTypeIcon name={name} isDir={false} />
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <Text
                size="secondary"
                tone="inherit"
                weight="medium"
                truncate
                className={`max-w-full shrink-0 ${file.status === "deleted" ? "line-through" : ""}`}
              >
                {name}
              </Text>
              {dir ? (
                <Text
                  as="span"
                  size="inherit"
                  tone="inherit"
                  weight="regular"
                  className="flex min-w-0 flex-1"
                >
                  <MiddleTruncate
                    mode="path"
                    title={false}
                    size="caption"
                    tone="muted"
                    className="min-w-0 flex-1"
                  >
                    {dir}
                  </MiddleTruncate>
                </Text>
              ) : null}
            </span>
          </Button>
        </div>
        {/* Counts and status sit at the row end and yield to the actions on hover, keyboard
            focus or an open menu; they are at least as wide as the action slot so the actions
            never cover the file name, and grow with large counts so the name truncates instead of
            running under them. When busy, the WorkingIndicator covers the hidden counts, which
            keep their width so there is zero layout shift. */}
        <Text
          role="gridcell"
          data-action-yield=""
          size="caption"
          tone="primary"
          weight="medium"
          className={`relative flex shrink-0 items-center justify-end tabular-nums ${
            kind === "unstaged"
              ? "@min-[220px]/changes:[--action-yield-floor:--spacing(17)]"
              : "[--action-yield-floor:--spacing(11)]"
          }`}
        >
          {busy ? (
            <span className="absolute inset-y-0 end-0 flex items-center">
              <WorkingIndicator label={t("Working")} />
            </span>
          ) : null}
          <span className={`flex items-center gap-1.5 ${busy ? "invisible" : ""}`}>
            <DiffStat additions={file.additions} deletions={file.deletions} />
            <Tooltip label={statusLabel(file.status)} asChild>
              <Text
                size="inherit"
                tone={statusTone(file.status)}
                className="w-3.5 text-center font-mono"
              >
                {statusLetter(file.status)}
              </Text>
            </Tooltip>
          </span>
        </Text>
        {/* Independent actions are not tab stops: the list moves into them with ArrowRight. */}
        <div
          role="gridcell"
          data-action-slot="collapse"
          className="flex shrink-0 items-center gap-1 pointer-fine:pe-2"
        >
          {kind === "unstaged" ? (
            <InlineAction
              label={t("Discard Changes")}
              disabled={busy}
              tabIndex={-1}
              onClick={() => perform("discard")}
            >
              <Undo2 className="icon-sm" strokeWidth={1.5} />
            </InlineAction>
          ) : null}
          {kind === "staged" ? (
            <InlineAction
              label={t("Unstage Changes")}
              disabled={busy}
              tabIndex={-1}
              onClick={() => perform("unstage")}
            >
              <Minus className="icon-sm" strokeWidth={1.5} />
            </InlineAction>
          ) : (
            <InlineAction
              label={t("Stage Changes")}
              disabled={busy}
              tabIndex={-1}
              onClick={() => perform("stage")}
            >
              <Plus className="icon-sm" strokeWidth={1.5} />
            </InlineAction>
          )}
          <InlineMoreAction
            label={t("Actions for {p0}", { p0: file.relative })}
            tabIndex={-1}
            expanded={menuOpen}
            onOpen={(anchor) => {
              selection?.select(file.path, {}, true);
              openFrom(anchor);
            }}
          />
        </div>
      </ActionHost>
      {menu}
    </div>
  );
});

/** Absolute placement of one row inside a virtualized list. */
export function virtualRowStyle(start: number, height?: number): CSSProperties {
  return {
    position: "absolute",
    insetBlockStart: 0,
    insetInlineStart: 0,
    width: "100%",
    height,
    transform: `translateY(${start}px)`,
  };
}

function statusLetter(status: string): string {
  if (status === "untracked") return "U";
  if (status === "added") return "A";
  if (status === "deleted") return "D";
  return "M";
}

function statusLabel(status: string): string {
  if (status === "untracked") return t("Untracked");
  if (status === "added") return t("Added");
  if (status === "deleted") return t("Deleted");
  return t("Modified");
}

// The marker carries the status; plain modifications stay neutral so the list is not an amber wall.
export function statusTone(status: string): "info" | "added" | "removed" | "secondary" {
  if (status === "untracked") return "info";
  if (status === "added") return "added";
  if (status === "deleted") return "removed";
  return "secondary";
}
