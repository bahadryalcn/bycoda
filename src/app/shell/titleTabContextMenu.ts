import { createElement } from "react";
import type { ExplorerMenuItem } from "../../features/files/ui/ExplorerMenu";
import type { useT } from "../../shared/i18n";
import {
  AppWindow,
  Archive,
  ArrowLeft,
  ArrowRight,
  Clock,
  Pin,
  Trash2,
  Undo2,
  X,
} from "../../shared/ui/icons";
import type { Tab } from "./TitleBar";

function menuIcon(Icon: typeof X) {
  return createElement(Icon, { className: "icon-sm", strokeWidth: 1.5 });
}

export function titleTabClosable(tab: Tab, tabCount: number): boolean {
  return tabCount > 1 || !tab.blank;
}

/** Busy tabs stay: their stream is handled by this window's listeners, and a
 * shell cannot change windows. */
/** Busy tabs may move too: the move is queued until their response finishes. */
export function titleTabCanMoveToNewWindow(tab: Tab): boolean {
  return !tab.hasTerminal && !tab.terminal && !tab.movingWindow;
}

export type TitleTabContextAction = "others" | "right" | "left";

/** Tab ids affected by a context-menu action relative to its clicked tab. */
export function titleTabContextCloseIds(
  tabs: readonly Tab[],
  targetId: string,
  action: TitleTabContextAction,
): string[] {
  const targetIndex = tabs.findIndex((tab) => tab.id === targetId);
  if (targetIndex < 0) return [];
  if (action === "left") {
    return tabs.slice(0, targetIndex).map((tab) => tab.id);
  }
  if (action === "right") {
    return tabs.slice(targetIndex + 1).map((tab) => tab.id);
  }
  return tabs.filter((tab) => tab.id !== targetId).map((tab) => tab.id);
}

export type TitleTabContextMenuOptions = {
  contextTab: Tab;
  tabs: readonly Tab[];
  t: ReturnType<typeof useT>;
  detached: boolean;
  closeShortcut?: string | null;
  countIdleTabs?: () => number;
  hasReturnTabToMain: boolean;
  hasMoveToNewWindow: boolean;
  hasCloseIdleTabs: boolean;
  hasArchiveTab: boolean;
  hasDeleteTab: boolean;
};

/** Ids each bulk-close action of the tab context menu would close. */
export function titleTabContextCloseIdSets(tabs: readonly Tab[], tabId: string) {
  return {
    others: titleTabContextCloseIds(tabs, tabId, "others"),
    right: titleTabContextCloseIds(tabs, tabId, "right"),
    left: titleTabContextCloseIds(tabs, tabId, "left"),
  };
}

/** Builds the title-bar tab context menu for one tab. Labels stay lazy so they follow the locale. */
export function buildTitleTabContextMenuItems({
  contextTab,
  tabs,
  t,
  detached,
  closeShortcut,
  countIdleTabs,
  hasReturnTabToMain,
  hasMoveToNewWindow,
  hasCloseIdleTabs,
  hasArchiveTab,
  hasDeleteTab,
}: TitleTabContextMenuOptions): ExplorerMenuItem[] {
  const contextCloseIds = titleTabContextCloseIdSets(tabs, contextTab.id);
  return [
    ...(contextTab.previewSessionId || contextTab.previewFileId
      ? [
          {
            kind: "item" as const,
            id: "keep-open",
            label: t("Keep open"),
            icon: menuIcon(Pin),
          },
        ]
      : []),
    ...(detached && hasReturnTabToMain
      ? [
          {
            kind: "item" as const,
            id: "return-main",
            label: t("Return to main window"),
            icon: menuIcon(Undo2),
            disabled: contextTab.hasTerminal || contextTab.dirty || contextTab.movingWindow,
          },
        ]
      : []),
    {
      kind: "item",
      id: "close",
      get label() {
        return t("Close Tab");
      },
      icon: menuIcon(X),
      shortcut: closeShortcut ?? undefined,
      disabled: !titleTabClosable(contextTab, tabs.length),
    },
    ...(hasMoveToNewWindow
      ? [
          contextTab.pendingWindowMove
            ? {
                kind: "item" as const,
                id: "cancel-new-window",
                get label() {
                  return t("Cancel move to new window");
                },
                icon: menuIcon(X),
                get description() {
                  return t("Waiting for the running response to finish");
                },
              }
            : {
                kind: "item" as const,
                id: "new-window",
                get label() {
                  return t("Move to new window");
                },
                icon: menuIcon(AppWindow),
                disabled: !titleTabCanMoveToNewWindow(contextTab),
                get description() {
                  return contextTab.movingWindow
                    ? t("Opening new window…")
                    : contextTab.hasTerminal || contextTab.terminal
                      ? t("Terminals cannot move between windows")
                      : contextTab.busyHarnesses.length > 0
                        ? t("Moves once the running response finishes")
                        : undefined;
                },
              },
        ]
      : []),
    { kind: "sep" },
    {
      kind: "item",
      id: "others",
      get label() {
        return t("Close Other Tabs");
      },
      icon: menuIcon(X),
      disabled: contextCloseIds.others.length === 0,
    },
    {
      kind: "item",
      id: "right",
      get label() {
        return t("Close tabs to the right");
      },
      icon: menuIcon(ArrowRight),
      disabled: contextCloseIds.right.length === 0,
    },
    {
      kind: "item",
      id: "left",
      get label() {
        return t("Close tabs to the left");
      },
      icon: menuIcon(ArrowLeft),
      disabled: contextCloseIds.left.length === 0,
    },
    ...(hasCloseIdleTabs
      ? [
          {
            kind: "item" as const,
            id: "close-idle",
            get label() {
              return t("Close Idle Tabs");
            },
            icon: menuIcon(Clock),
            // Counted when the menu renders its items, not when the tab strip renders.
            get disabled() {
              return !countIdleTabs?.();
            },
          },
        ]
      : []),
    ...(contextTab.sessionCount > 0 && !contextTab.blank && (hasArchiveTab || hasDeleteTab)
      ? [
          { kind: "sep" as const },
          ...(hasArchiveTab
            ? [
                {
                  kind: "item" as const,
                  id: "archive",
                  get label() {
                    return t("Archive");
                  },
                  icon: menuIcon(Archive),
                  get description() {
                    return contextTab.sessionCount > 1
                      ? t("All {p0} conversations in this tab", { p0: contextTab.sessionCount })
                      : undefined;
                  },
                },
              ]
            : []),
          ...(hasDeleteTab
            ? [
                {
                  kind: "item" as const,
                  id: "delete",
                  get label() {
                    return t("Delete");
                  },
                  icon: menuIcon(Trash2),
                  get description() {
                    return contextTab.sessionCount > 1
                      ? t("Permanently delete all {p0} conversations in this tab", {
                          p0: contextTab.sessionCount,
                        })
                      : undefined;
                  },
                  danger: true,
                },
              ]
            : []),
        ]
      : []),
  ];
}
