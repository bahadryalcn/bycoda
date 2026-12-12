import { t } from "../../shared/i18n";
import {
  AppWindow,
  Archive,
  BellOff,
  Calendar,
  CircleAlert,
  Clock,
  Folder,
  FolderOpen,
  FolderPlus,
  FolderTree,
  Server,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  Settings,
  Trash2,
} from "../../shared/ui/icons";
import type { ExternalEditor } from "../../platform/tauri/fs";
import { IS_MAC, IS_WIN } from "../../platform/tauri/platform";
import {
  loadProjectGroupAssignments,
  projectGroupTree,
  type ProjectGroup,
} from "../../features/projects/model/projectGroups";
import type { TabGroupMenuExtraItem } from "../../features/workspace/ui/TabGroupMenu";
import { notificationMuteActions } from "../../features/notifications/ui/notificationMuteActions";
import { connectionIndicator } from "../../features/connections/model/remoteConnection";
import { getGroupLockView } from "../../features/group-lock/model/groupLock";
import type { ContextMenuItem } from "../../shared/ui/ContextMenu";

export const REVEAL_LABEL = IS_MAC
  ? "Reveal in Finder"
  : IS_WIN
    ? "Reveal in File Explorer"
    : "Open containing folder";

/** What the Machine item shows for a remote project: the machine and its connection, as plain text. */
type MachineMenuStatus = {
  description: string;
  /** Only machines with SSH settings have an editor in Connections settings. */
  canEdit: boolean;
};

export function machineMenuStatus(
  machineName: string | undefined,
  indicator: ReturnType<typeof connectionIndicator>,
  canEdit: boolean,
): MachineMenuStatus {
  const status =
    indicator.tone === "connected"
      ? t("Connected")
      : indicator.label === "Reconnecting"
        ? t("Reconnecting")
        : indicator.tone === "connecting"
          ? t("Connecting")
          : t("Not connected");
  return {
    description: [machineName, status].filter(Boolean).join(" · "),
    canEdit,
  };
}

export function projectMenuExtraItems(
  pinned: boolean | null,
  canRemove: boolean,
  canConfigureNotifications: boolean,
  notificationReady: boolean,
  externalEditors: ExternalEditor[] | null,
  projectGroups: ProjectGroup[],
  canAddDirs: boolean,
  machine: MachineMenuStatus | null,
  currentProjectGroupId?: string,
  canRenameFolder = false,
): TabGroupMenuExtraItem[] {
  // A locked group is not offered as a destination.
  const lockedGroups = getGroupLockView().lock.lockedGroupIds;
  projectGroups = projectGroups.filter((group) => !lockedGroups.has(group.id));
  const currentGroup = projectGroups.find((group) => group.id === currentProjectGroupId);
  const groupSubmenu: ContextMenuItem[] = [
    {
      kind: "item",
      id: "project-group:new",
      get label() {
        return t("New group…");
      },
      icon: <FolderPlus className="icon-sm" strokeWidth={1.5} />,
    },
    ...(projectGroups.length > 0 ? [{ kind: "sep" } as const] : []),
    ...projectGroupTree(projectGroups, loadProjectGroupAssignments()).map(({ group, label }) => ({
      kind: "item" as const,
      id: `project-group:${group.id}`,
      label,
      icon: <Folder className="icon-sm" strokeWidth={1.5} />,
      checked: group.id === currentProjectGroupId,
    })),
  ];
  const items: TabGroupMenuExtraItem[] = [
    {
      id: "project-group",
      get label() {
        return t("Move to group");
      },
      value: currentGroup?.name,
      icon: FolderTree,
      submenu: groupSubmenu,
    },
    ...(canRenameFolder ? [{ id: "rename-folder", label: t("Rename folder…"), icon: Pencil }] : []),
    ...(canAddDirs
      ? [{ id: "additional-dirs", label: t("Additional folders…"), icon: FolderPlus }]
      : []),
    ...(machine
      ? [
          {
            id: "machine",
            get label() {
              return t("Machine");
            },
            icon: Server,
            submenu: [
              {
                kind: "item" as const,
                id: "reconnect-machine",
                label: t("Reconnect machine"),
                icon: <RefreshCw className="icon-sm" strokeWidth={1.5} />,
              },
              ...(machine.canEdit
                ? [
                    {
                      kind: "item" as const,
                      id: "edit-machine",
                      label: t("Edit machine…"),
                      icon: <Pencil className="icon-sm" strokeWidth={1.5} />,
                    },
                  ]
                : []),
            ],
          },
        ]
      : []),
    ...(pinned == null
      ? []
      : [
          {
            id: pinned ? "unpin" : "pin",
            get label() {
              return pinned ? t("Unpin project") : t("Pin project");
            },
            icon: pinned ? PinOff : Pin,
          },
        ]),
    { id: "reveal", label: REVEAL_LABEL, icon: FolderOpen },
    ...(externalEditors === null
      ? []
      : [
          {
            id: "external-editor",
            get label() {
              return t("Open in editor");
            },
            icon: AppWindow,
            submenu:
              externalEditors.length > 0
                ? externalEditors.map((editor) => ({
                    kind: "item" as const,
                    id: `external-editor:${editor.id}`,
                    label: editor.name,
                    icon: <AppWindow className="icon-sm" strokeWidth={1.5} />,
                  }))
                : [
                    {
                      kind: "item" as const,
                      id: "external-editor:none",
                      get label() {
                        return t("No supported editors found");
                      },
                      icon: <CircleAlert className="icon-sm" strokeWidth={1.5} />,
                      disabled: true,
                    },
                  ],
          },
        ]),
    {
      id: "notifications-mute",
      get label() {
        return t("Mute notifications");
      },
      icon: BellOff,
      sepBefore: true,
      disabled: !notificationReady,
      submenu: notificationMuteActions().map((entry) => ({
        ...entry,
        icon:
          entry.id === "mute:custom" ? (
            <Calendar className="icon-sm" strokeWidth={1.5} />
          ) : entry.id === "mute:indefinite" ? (
            <BellOff className="icon-sm" strokeWidth={1.5} />
          ) : (
            <Clock className="icon-sm" strokeWidth={1.5} />
          ),
      })),
    },
  ];
  if (canConfigureNotifications) {
    items.push({
      id: "notifications-settings",
      get label() {
        return t("Notification settings…");
      },
      icon: Settings,
    });
  }
  if (canRemove) {
    items.push(
      {
        id: "archive",
        get label() {
          return t("Archive");
        },
        icon: Archive,
        sepBefore: true,
      },
      {
        id: "delete",
        get label() {
          return t("Delete");
        },
        icon: Trash2,
        danger: true,
      },
    );
  }
  return items;
}
