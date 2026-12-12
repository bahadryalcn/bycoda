import { useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";
import { DropdownMenu, type DropdownMenuItem } from "../../shared/ui/DropdownMenu";
import { Text } from "../../shared/ui/Text";
import { useT } from "../../shared/i18n";
import { AudioLines, Maximize2, Minimize2, MoreHorizontal, RefreshCw } from "../../shared/ui/icons";
import { FullscreenButton, useFullscreenToggle } from "./FullscreenButton";
import { SoundsButton, useSoundsToggle } from "../../features/notifications/ui/SoundsButton";
import { useTitleBarOverflowMenu } from "./TitleBarActionsSlot";

export const WORKSPACE_REFRESH_EVENT = "bycoda:refresh-workspace-view";

/** The Usage glyph lives with the shared icons; this re-export keeps existing imports working. */
export { UsageIcon } from "../../shared/ui/icons";

const refreshView = () => window.dispatchEvent(new Event(WORKSPACE_REFRESH_EVENT));
const TITLEBAR_EXTRA_PREFIX = "titlebar-extra:";

function prefixOverflowItems(items: readonly DropdownMenuItem[]): DropdownMenuItem[] {
  return items.map((item) => {
    if (item.kind === "sep") return item;
    if (item.kind === "item") {
      return {
        ...item,
        id: `${TITLEBAR_EXTRA_PREFIX}${item.id}`,
        ...(item.submenu ? { submenu: prefixOverflowItems(item.submenu) } : {}),
      };
    }
    if (item.kind === "group") {
      return {
        ...item,
        id: `${TITLEBAR_EXTRA_PREFIX}${item.id}`,
        items: item.items.map((entry) => ({
          ...entry,
          id: `${TITLEBAR_EXTRA_PREFIX}${entry.id}`,
        })),
      };
    }
    return item;
  });
}

/**
 * Window-wide controls. In the title bar they are one More menu, so the tabs keep the room.
 * In a workspace footer (a window whose title bar hosts no controls) they sit inline when it
 * has room and fold into the same menu when it is narrow. Both forms stay mounted; the
 * `footer` container query shows one, so a resize never re-renders.
 */
export function WorkspaceControls({
  canRefresh = true,
  mergeTitleBarOverflow = false,
  menuSide = "top",
}: {
  canRefresh?: boolean;
  /** Merges the active single chat's overflow actions into the title bar's single `...` menu. */
  mergeTitleBarOverflow?: boolean;
  menuSide?: "top" | "bottom";
}) {
  const t = useT();
  return (
    <Text
      as="nav"
      size="inherit"
      tone="secondary"
      aria-label={t("Workspace controls")}
      className="ml-auto flex shrink-0 items-center justify-end gap-1"
    >
      <div className="hidden items-center gap-1 @min-[40rem]/footer:flex">
        <Button
          iconOnly
          label={t("Refresh current view")}
          variant="ghost"
          motion="none"
          type="button"
          data-workspace-control="refresh"
          data-tauri-drag-region="false"
          disabled={!canRefresh}
          disabledReason={canRefresh ? undefined : t("This view updates on its own.")}
          onClick={refreshView}
        >
          <RefreshCw className="icon-md" strokeWidth={1.5} />
        </Button>
        <SoundsButton />
        <FullscreenButton />
      </div>
      <div className="flex items-center @min-[40rem]/footer:hidden">
        <WorkspaceControlsMenu
          canRefresh={canRefresh}
          mergeTitleBarOverflow={mergeTitleBarOverflow}
          menuSide={menuSide}
        />
      </div>
    </Text>
  );
}

function WorkspaceControlsMenu({
  canRefresh,
  mergeTitleBarOverflow,
  menuSide,
}: {
  canRefresh: boolean;
  mergeTitleBarOverflow: boolean;
  menuSide: "top" | "bottom";
}) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const sounds = useSoundsToggle();
  const fullscreen = useFullscreenToggle();
  const readExtra = useTitleBarOverflowMenu();
  const extra = mergeTitleBarOverflow && open && readExtra ? readExtra() : null;
  const extraItems = extra?.items.length ? prefixOverflowItems(extra.items) : [];
  const items: DropdownMenuItem[] = [
    ...extraItems,
    ...(extraItems.length ? [{ kind: "sep" as const }] : []),
    {
      kind: "item",
      id: "refresh",
      label: t("Refresh current view"),
      icon: <RefreshCw className="icon-sm" />,
      disabled: !canRefresh,
    },
    {
      kind: "item",
      id: "sounds",
      label: t("Sounds"),
      icon: <AudioLines className="icon-sm" />,
      selectionRole: "checkbox",
      checked: sounds.enabled,
    },
    {
      kind: "item",
      id: "fullscreen",
      label: fullscreen.label,
      icon: fullscreen.fullscreen ? (
        <Minimize2 className="icon-sm" strokeWidth={1.5} />
      ) : (
        <Maximize2 className="icon-sm" strokeWidth={1.5} />
      ),
      shortcut: fullscreen.shortcut ?? undefined,
    },
  ];
  return (
    <>
      <Button
        ref={anchor}
        iconOnly
        label={t("More")}
        variant="ghost"
        size="sm"
        motion="none"
        type="button"
        aria-haspopup="menu"
        // The state only: an overflow trigger draws no disclosure chevron beside its icon.
        aria-expanded={open}
        data-workspace-control="more"
        data-tauri-drag-region="false"
        onClick={() => setOpen(!open)}
      >
        <MoreHorizontal className="icon-md" strokeWidth={1.5} />
      </Button>
      {open ? (
        <DropdownMenu
          anchor={anchor}
          label={t("Workspace controls")}
          side={menuSide}
          align="end"
          items={items}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            if (id.startsWith(TITLEBAR_EXTRA_PREFIX)) {
              extra?.onPick(id.slice(TITLEBAR_EXTRA_PREFIX.length), anchor.current);
              return;
            }
            if (id === "refresh") refreshView();
            else if (id === "sounds") sounds.toggle();
            else if (id === "fullscreen") fullscreen.toggle();
          }}
        />
      ) : null}
      {sounds.notice}
      {fullscreen.notice}
    </>
  );
}
