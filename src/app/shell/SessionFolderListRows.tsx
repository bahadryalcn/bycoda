import { ActionHost, actionDragAttributes } from "../../shared/ui/ActionHost";
import { useState, type CSSProperties, type ReactNode } from "react";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { folderShellFill } from "../../features/sessions/model/sessionFolders";
import { railBackgroundColor } from "../../features/workspace/model/tabGroups";
import styles from "./Sidebar.module.css";
import { useT } from "../../shared/i18n";
import { ContextMenu, type ContextMenuItem } from "../../shared/ui/ContextMenu";
import { Archive, CheckCheck, Clock, Pin, Trash2 } from "../../shared/ui/icons";
import { WorkingIndicator } from "../../shared/ui/WorkingIndicator";
import { FolderRow, FolderRenameRow } from "./SessionFolderRows";
import type { FolderEntry, SessionListRow, SessionListVirtualProps } from "./sessionListWindow";
import { surfaceAttributes } from "../../shared/ui/Surface";

export function SessionFolderListHeader({
  entry,
  depth,
  virtual,
  expanded,
  renaming,
  busy,
  done,
  needsApproval,
  nameNode,
  menuOpen,
  dropActive = false,
  onRenameCommit,
  onRenameCancel,
  onPointerDown,
  onToggle,
  onContextMenu,
  onRename,
  onNewSession,
  onOpenMenu,
  stripeAlt,
}: {
  entry: FolderEntry;
  depth: number;
  virtual: SessionListVirtualProps;
  expanded: boolean;
  renaming: boolean;
  busy: boolean;
  done: boolean;
  needsApproval: boolean;
  nameNode: ReactNode;
  menuOpen: boolean;
  dropActive?: boolean;
  onRenameCommit: (name: string) => void;
  onRenameCancel: () => void;
  onPointerDown?: React.PointerEventHandler<HTMLButtonElement>;
  onToggle: () => void;
  onContextMenu: React.MouseEventHandler<HTMLButtonElement>;
  onRename: () => void;
  onNewSession?: () => void;
  onOpenMenu: (anchor: HTMLButtonElement) => void;
  stripeAlt?: boolean;
}) {
  const topLevel = depth === 0 && !entry.folder.pinned;
  const ground =
    railBackgroundColor(entry.folder.background) ??
    folderShellFill(entry.folder.colorIndex, entry.folder.customColor);
  return (
    <li
      {...virtual}
      key={entry.folder.id}
      data-session-folder={entry.folder.id}
      data-folder-depth={depth || undefined}
      data-folder-collapsed={expanded ? undefined : "true"}
      data-section-divided={topLevel ? "" : undefined}
      data-section-collapsed={expanded ? undefined : ""}
      data-row-stripe={stripeAlt ? "session-folder" : undefined}
      {...actionDragAttributes(
        { appearance: "faded" },
        `${virtual.className ?? "relative"} ${styles.folder}`,
      )}
      style={
        {
          ...virtual.style,
          "--session-folder-indent": depth ? `${depth * 1.375}rem` : undefined,
        } as CSSProperties
      }
    >
      <div {...surfaceAttributes({ radius: "row" }, "overflow-hidden")}>
        {renaming ? (
          <ActionHost ground={ground}>
            <FolderRenameRow
              folder={entry.folder}
              onCommit={onRenameCommit}
              onCancel={onRenameCancel}
            />
          </ActionHost>
        ) : (
          <FolderRow
            folder={entry.folder}
            ground={ground}
            nameNode={nameNode}
            sessions={entry.allSessions}
            expanded={expanded}
            dropActive={dropActive}
            busy={busy}
            done={done}
            needsApproval={needsApproval}
            onPointerDown={onPointerDown}
            onToggle={onToggle}
            onContextMenu={onContextMenu}
            onRename={onRename}
            onNewSession={onNewSession}
            onOpenMenu={onOpenMenu}
            menuOpen={menuOpen}
          />
        )}
      </div>
    </li>
  );
}

/**
 * The header of a built-in group: Reminders/Snoozed, Pinned, Working or the Settled shelf.
 * The Settled shelf gets a menu that archives or deletes the sessions it lists; deletion confirms in its own owner.
 */
export function SessionGroupListRow({
  entry,
  virtual,
  expanded,
  busyIds,
  doneIds,
  approvalIds,
  reminderColor,
  renderName,
  label,
  icon,
  cardFrame,
  total,
  onToggle,
  onArchiveAll,
  onDeleteAll,
}: {
  entry: Extract<SessionListRow, { kind: "group" }>["entry"];
  /** Optional display label override (e.g. "Snoozed" in All sessions). */
  label?: string;
  /** Leading mark of a `state` group. */
  icon?: ReactNode;
  /** The frame of the section card this row heads (All sessions by status). */
  cardFrame?: ReactNode;
  /** The group's full size when only part of it is loaded. */
  total?: number;
  virtual: SessionListVirtualProps;
  expanded: boolean;
  busyIds: ReadonlySet<string>;
  doneIds: ReadonlySet<string>;
  approvalIds: ReadonlySet<string>;
  reminderColor: string;
  /** Draws the group name, e.g. with the list's search highlight. */
  renderName: (name: string) => ReactNode;
  onToggle: () => void;
  /** Settled shelf only: archives the listed sessions. */
  onArchiveAll?: (sessionIds: readonly string[]) => void;
  /** Settled shelf only: deletes the listed sessions after its own confirmation. */
  onDeleteAll?: (sessionIds: readonly string[]) => void;
}) {
  const t = useT();
  const [menu, setMenu] = useState<{ x: number; y: number } | HTMLElement | null>(null);
  const reminders = entry.kind === "reminders";
  const working = entry.kind === "working";
  const state = entry.kind === "state";
  const card = cardFrame != null;
  const name =
    label ??
    (reminders
      ? t("Reminders")
      : working
        ? t("Working")
        : entry.kind === "settled"
          ? t("Settled")
          : t("Pinned"));
  const sessions: SessionSummary[] =
    entry.kind === "pinned"
      ? [...entry.folders.flatMap((folder) => folder.allSessions), ...entry.sessions]
      : entry.sessions;
  const folder = reminders ? { name, customColor: reminderColor } : { name };
  const ids = sessions.map((session) => session.id);
  const menuItems: ContextMenuItem[] =
    entry.kind === "settled" && ids.length
      ? [
          ...(onArchiveAll
            ? [
                {
                  kind: "item" as const,
                  id: "archive-all",
                  label: t("Archive all"),
                  icon: <Archive className="icon-sm" strokeWidth={1.5} />,
                },
              ]
            : []),
          ...(onDeleteAll
            ? [
                {
                  kind: "item" as const,
                  id: "delete-all",
                  label: t("Delete all"),
                  icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
                  danger: true,
                },
              ]
            : []),
        ]
      : [];
  const onPick = (id: string) => {
    setMenu(null);
    if (id === "delete-all") onDeleteAll?.(ids);
    else if (id === "archive-all") onArchiveAll?.(ids);
  };
  return (
    <li
      {...virtual}
      key={`${entry.kind}-sessions`}
      data-pinned-sessions={entry.kind === "pinned" ? "" : undefined}
      data-working-sessions={working ? "" : undefined}
      data-reminder-sessions={reminders ? "" : undefined}
      data-settled-sessions={entry.kind === "settled" ? "" : undefined}
      data-section-divided={card ? undefined : ""}
      data-section-collapsed={expanded ? undefined : ""}
      className={`${virtual.className ?? "relative"} ${card ? "" : styles.folder}`}
      style={virtual.style}
    >
      {cardFrame}
      <div {...surfaceAttributes({ radius: "row" }, "overflow-hidden")}>
        <FolderRow
          folder={folder}
          nameNode={renderName(name)}
          sessions={sessions}
          total={total}
          card={card}
          expanded={expanded}
          // A state group's name and icon already say what its sessions share.
          busy={!working && !state && sessions.some((session) => busyIds.has(session.id))}
          done={!state && sessions.some((session) => doneIds.has(session.id))}
          needsApproval={!state && sessions.some((session) => approvalIds.has(session.id))}
          groupIcon={
            state ? (
              icon
            ) : reminders ? (
              <Clock className="icon-sm" strokeWidth={1.5} />
            ) : working ? (
              <WorkingIndicator size="sm" />
            ) : entry.kind === "settled" ? (
              <CheckCheck className="icon-sm" strokeWidth={1.5} />
            ) : (
              <Pin className="icon-sm" strokeWidth={1.5} />
            )
          }
          onToggle={onToggle}
          onContextMenu={
            menuItems.length
              ? (event) => {
                  event.preventDefault();
                  setMenu({ x: event.clientX, y: event.clientY });
                }
              : undefined
          }
          onOpenMenu={menuItems.length ? setMenu : undefined}
          menuOpen={menu !== null}
        />
      </div>
      {menu ? (
        <ContextMenu
          {...(menu instanceof HTMLElement ? { anchor: menu } : menu)}
          items={menuItems}
          ariaLabel={t("Settled sessions actions")}
          onPick={onPick}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </li>
  );
}
