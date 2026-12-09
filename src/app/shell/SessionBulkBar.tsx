import { useRef, useState, type ReactNode } from "react";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import type {
  SessionFolder,
  SessionFolderTarget,
} from "../../features/sessions/model/sessionFolders";
import { SessionFolderPicker } from "../../features/sessions/ui/SessionFolderPicker";
import type { SessionSettleCommand } from "../../features/sessions/ui/SessionSettleAction";
import { useT } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { Divider } from "../../shared/ui/Divider";
import { Popover } from "../../shared/ui/Popover";
import { Spinner } from "../../shared/ui/Spinner";
import { surfaceAttributes } from "../../shared/ui/Surface";
import { Text } from "../../shared/ui/Text";
import {
  Archive,
  CheckCheck,
  FolderPlus,
  Pin,
  PinOff,
  SplitSquare,
  Trash2,
  Undo2,
} from "../../shared/ui/icons";

export type SessionLifecycleState = "active" | "settling" | "settled";

export type BatchSettleCommands = {
  /** Settles every eligible active session in the selection. */
  settle?: SessionSettleCommand;
  /** Un-settles (or cancels pending settle for) every eligible settled/settling session. */
  unsettle?: SessionSettleCommand;
};

/**
 * Builds bulk settle and un-settle commands for a selection of sessions.
 * Pure active selections offer Settle; pure settled/settling selections offer Un-settle
 * (or Cancel settle when every target is still settling); mixed selections offer both,
 * each acting only on its eligible subset.
 */
export function buildBatchSettleCommands(
  sessions: readonly SessionSummary[],
  options: {
    canSettle: (session: SessionSummary) => boolean;
    stateOf: (session: SessionSummary) => SessionLifecycleState;
    run: (targets: readonly SessionSummary[], undo: boolean) => Promise<void>;
    labels: { settle: string; unsettle: string; cancelSettle: string };
  },
): BatchSettleCommands {
  const active: SessionSummary[] = [];
  const settled: SessionSummary[] = [];
  let allSettling = true;
  for (const session of sessions) {
    if (!options.canSettle(session)) continue;
    const state = options.stateOf(session);
    if (state === "active") {
      active.push(session);
    } else {
      settled.push(session);
      if (state !== "settling") allSettling = false;
    }
  }
  return {
    ...(active.length > 0
      ? {
          settle: {
            settled: false,
            label: options.labels.settle,
            run: () => options.run(active, false),
          },
        }
      : {}),
    ...(settled.length > 0
      ? {
          unsettle: {
            settled: true,
            label: allSettling ? options.labels.cancelSettle : options.labels.unsettle,
            run: () => options.run(settled, true),
          },
        }
      : {}),
  };
}

export type SessionBulkBarProps = {
  selectedCount: number;
  totalSelectable: number;
  deleting: boolean;
  crewManaged: boolean;
  canMoveToFolder: boolean;
  folders: SessionFolder[];
  onPickFolder: (target: SessionFolderTarget) => void;
  canOpenSideBySide: boolean;
  onOpenSideBySide: () => void;
  canPin: boolean;
  allPinned: boolean;
  onTogglePin: () => void;
  settleCommands: BatchSettleCommands;
  canArchive: boolean;
  allArchived: boolean;
  onToggleArchive: () => void;
  canDelete: boolean;
  onDelete: () => void;
  onSelectAll: () => void;
  onClear: () => void;
};

/**
 * Selection toolbar pinned above the session list while selecting rows.
 * Separates selection scope (count, Select all, Clear/Done) on the top row from
 * bulk actions on the second row so narrow sidebars and long translations never wrap awkwardly.
 */
export function SessionBulkBar({
  selectedCount,
  totalSelectable,
  deleting,
  crewManaged,
  canMoveToFolder,
  folders,
  onPickFolder,
  canOpenSideBySide,
  onOpenSideBySide,
  canPin,
  allPinned,
  onTogglePin,
  settleCommands,
  canArchive,
  allArchived,
  onToggleArchive,
  canDelete,
  onDelete,
  onSelectAll,
  onClear,
}: SessionBulkBarProps) {
  const t = useT();
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const folderTriggerRef = useRef<HTMLButtonElement>(null);

  const hasOrganizeActions = canMoveToFolder || canOpenSideBySide;
  const hasLifecycleActions =
    canPin || Boolean(settleCommands.settle) || Boolean(settleCommands.unsettle) || canArchive;
  const hasAnyAction = hasOrganizeActions || hasLifecycleActions || canDelete;

  return (
    <Text
      role="toolbar"
      aria-label={t("Selected sessions")}
      data-session-bulk-bar
      data-session-selection-keep
      as="div"
      size="caption"
      tone="secondary"
      {...surfaceAttributes(
        { frame: "pane", edge: "bottom" },
        "flex shrink-0 flex-col gap-1 px-2 py-1.5",
      )}
    >
      <div className="flex items-center justify-between gap-1">
        <Text
          size="inherit"
          tone="primary"
          weight="medium"
          className="shrink-0 pl-0.5 tabular-nums"
        >
          {t("{p0} selected", { p0: selectedCount })}
        </Text>
        <span className="flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="xs"
            motion="none"
            type="button"
            disabled={totalSelectable === 0 || selectedCount === totalSelectable}
            disabledReason={
              totalSelectable === 0
                ? t("No sessions to select.")
                : t("Everything shown is already selected.")
            }
            onClick={onSelectAll}
            className="disabled:pointer-events-none"
          >
            {t("Select all")}
          </Button>
          <Button variant="ghost" size="xs" motion="none" type="button" onClick={onClear}>
            {selectedCount > 0 ? t("Clear") : t("Done")}
          </Button>
        </span>
      </div>
      {selectedCount > 0 && hasAnyAction ? (
        <div data-session-bulk-actions className="flex items-center gap-0.5">
          {canMoveToFolder ? (
            <>
              <Button
                ref={folderTriggerRef}
                iconOnly
                size="xs"
                label={t("Move to folder")}
                tooltip={t("Move to folder")}
                variant="ghost"
                motion="none"
                type="button"
                aria-haspopup="dialog"
                aria-expanded={folderPickerOpen}
                selected={folderPickerOpen}
                disabled={deleting}
                disabledReason={deleting ? t("Deleting…") : undefined}
                onClick={() => setFolderPickerOpen((open) => !open)}
                className="grid place-items-center disabled:pointer-events-none"
              >
                <FolderPlus className="icon-xs" strokeWidth={1.75} />
              </Button>
              {folderPickerOpen ? (
                <Popover
                  anchor={folderTriggerRef}
                  side="bottom"
                  align="start"
                  minWidth={240}
                  kind="dialog"
                  aria-label={t("Move to folder")}
                  onDismiss={() => setFolderPickerOpen(false)}
                >
                  <SessionFolderPicker
                    folders={folders}
                    onPick={(target) => {
                      setFolderPickerOpen(false);
                      onPickFolder(target);
                    }}
                    onDismiss={() => setFolderPickerOpen(false)}
                  />
                </Popover>
              ) : null}
            </>
          ) : null}
          {canOpenSideBySide ? (
            <BulkBarAction label={t("Open Side by Side")} onClick={onOpenSideBySide}>
              <SplitSquare className="icon-xs" strokeWidth={1.75} />
            </BulkBarAction>
          ) : null}
          {hasOrganizeActions && hasLifecycleActions ? (
            <Divider orientation="vertical" inset="sm" decorative className="mx-0.5" />
          ) : null}
          {canPin ? (
            <BulkBarAction
              label={allPinned ? t("Unpin") : t("Pin")}
              disabled={deleting}
              disabledReason={deleting ? t("Deleting…") : undefined}
              onClick={onTogglePin}
            >
              {allPinned ? (
                <PinOff className="icon-xs" strokeWidth={1.75} />
              ) : (
                <Pin className="icon-xs" strokeWidth={1.75} />
              )}
            </BulkBarAction>
          ) : null}
          {settleCommands.settle ? (
            <BulkBarAction
              label={settleCommands.settle.label}
              disabled={deleting}
              disabledReason={deleting ? t("Deleting…") : undefined}
              onClick={() => void settleCommands.settle?.run().catch(() => {})}
            >
              <CheckCheck className="icon-xs" strokeWidth={1.75} />
            </BulkBarAction>
          ) : null}
          {settleCommands.unsettle ? (
            <BulkBarAction
              label={settleCommands.unsettle.label}
              disabled={deleting}
              disabledReason={deleting ? t("Deleting…") : undefined}
              onClick={() => void settleCommands.unsettle?.run().catch(() => {})}
            >
              <Undo2 className="icon-xs" strokeWidth={1.75} />
            </BulkBarAction>
          ) : null}
          {canArchive ? (
            <BulkBarAction
              label={allArchived ? t("Unarchive") : t("Archive")}
              disabled={deleting || crewManaged}
              disabledReason={
                deleting ? t("Deleting…") : crewManaged ? t("Managed from Crews") : undefined
              }
              onClick={onToggleArchive}
            >
              <Archive className="icon-xs" strokeWidth={1.75} />
            </BulkBarAction>
          ) : null}
          {canDelete ? (
            <BulkBarAction
              label={deleting ? t("Deleting…") : t("Delete")}
              disabled={deleting || crewManaged}
              disabledReason={
                deleting ? t("Deleting…") : crewManaged ? t("Managed from Crews") : undefined
              }
              danger
              className="ml-auto"
              onClick={onDelete}
            >
              {deleting ? <Spinner size="xs" /> : <Trash2 className="icon-xs" strokeWidth={1.75} />}
            </BulkBarAction>
          ) : null}
        </div>
      ) : null}
    </Text>
  );
}

function BulkBarAction({
  label,
  danger = false,
  disabled = false,
  disabledReason,
  className,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  className?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <Button
      tone={danger ? "danger" : "neutral"}
      size="xs"
      iconOnly
      label={t("{p0} selected", { p0: label })}
      tooltip={label}
      variant="ghost"
      motion="none"
      type="button"
      disabled={disabled}
      disabledReason={disabledReason}
      onClick={onClick}
      className={
        className
          ? `grid place-items-center disabled:pointer-events-none ${className}`
          : "grid place-items-center disabled:pointer-events-none"
      }
    >
      {children}
    </Button>
  );
}
