import { MenuRow } from "../../MenuRow";
import { PopoverSearchHeader } from "../../PopoverSearchHeader";
import { ComboboxStatus } from "../combobox/combobox";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useT } from "../../../i18n";
import { LAYER } from "../../../lib/layers";
import { Check, ChevronRight } from "../../icons";
import { Popover } from "../../Popover";
import { contextMenuSlotClassName as slot } from "./context-menu";

type MenuAction = {
  icon?: ReactNode;
  kind: "item";
  id: string;
  label: string;
  description?: string;
  shortcut?: string;
  /** Optional tooltip description for an action. Not treated as a disabled reason on its own. */
  title?: string;
  disabled?: boolean;
  /** Why the row is unavailable while `disabled`: allows inspection on focus/hover without activation. */
  disabledReason?: string;
  danger?: boolean;
  checked?: boolean;
};

type MenuSeparator = { kind: "sep" };

export type ContextMenuItem =
  | MenuSeparator
  | (MenuAction & {
      submenu?: (MenuAction | MenuSeparator)[];
      submenuSearch?: { placeholder: string; emptyLabel: string };
    });

export type ContextMenuProps = (
  | { x: number; y: number; anchor?: never }
  | { anchor: HTMLElement; x?: never; y?: never }
) & {
  ownerId?: string;
  onBack?: () => void;
  items: ContextMenuItem[];
  ariaLabel?: string;
  header?: ReactNode;
  /** Minimum width; the menu grows with its longest row up to 800px. */
  width?: number;
  /** Placement and styling overrides for compact tool menus. */
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  className?: string;
  rowClassName?: string;
  onPick: (id: string) => void;
  onClose: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
};

const MENU_WIDTH = 228;

function isExplainedDisabled(item: Pick<MenuAction, "disabled" | "disabledReason">): boolean {
  return Boolean(item.disabled && item.disabledReason?.trim());
}

function isNavigableAction(item: MenuAction | MenuSeparator | undefined): item is MenuAction {
  return Boolean(item?.kind === "item" && (!item.disabled || isExplainedDisabled(item)));
}

/** First enabled action at or after `start`; falls back to explained disabled actions if none are enabled. */
function itemIndexAt(items: (MenuAction | MenuSeparator)[], start: number, dir: 1 | -1): number {
  let i = start;
  while (i >= 0 && i < items.length) {
    const item = items[i];
    if (item?.kind === "item" && !item.disabled) return i;
    i += dir;
  }
  const firstNavigable = items.findIndex((item) => isNavigableAction(item));
  if (firstNavigable >= 0) return firstNavigable;
  const first = items.findIndex((item) => item.kind === "item");
  return first < 0 ? 0 : first;
}

export function NativeContextMenu({
  x,
  y,
  anchor,
  ownerId,
  onBack,
  items,
  ariaLabel,
  header,
  width = MENU_WIDTH,
  side,
  align,
  className,
  rowClassName,
  onPick,
  onClose,
  onMouseEnter,
  onMouseLeave,
}: ContextMenuProps) {
  const t = useT();
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [active, setActive] = useState(() => itemIndexAt(items, 0, 1));
  // One leading icon slot per menu level, so rows without an icon keep the label column.
  const mainHasIcons = items.some((item) => item.kind === "item" && item.icon != null);
  const [submenu, setSubmenu] = useState<{
    index: number;
    anchor: HTMLButtonElement;
  } | null>(null);
  const [submenuActive, setSubmenuActive] = useState(-1);
  const [submenuQuery, setSubmenuQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const submenuItem = submenu ? items[submenu.index] : undefined;
  const submenuSearch = submenuItem?.kind === "item" ? submenuItem.submenuSearch : undefined;
  // The submenu query belongs to the submenu (and search field) it was typed in; adjusted during render.
  const submenuQueryKey = `${submenu?.index ?? ""}:${submenuSearch?.placeholder ?? ""}`;
  const [queryOwner, setQueryOwner] = useState(submenuQueryKey);
  if (queryOwner !== submenuQueryKey) {
    setQueryOwner(submenuQueryKey);
    setSubmenuQuery("");
  }
  const submenuItems =
    submenuItem?.kind === "item"
      ? submenuItem.submenu?.filter(
          (item) =>
            !submenuSearch ||
            !submenuQuery.trim() ||
            (item.kind === "item" &&
              item.label.toLocaleLowerCase().includes(submenuQuery.trim().toLocaleLowerCase())),
        )
      : undefined;

  const submenuHasIcons = !!submenuItems?.some((item) => item.kind === "item" && item.icon != null);

  useEffect(() => {
    if (submenuSearch) searchRef.current?.focus({ preventScroll: true });
  }, [submenu?.index, submenuSearch?.placeholder]);

  useEffect(() => {
    if (submenuActive >= 0) {
      submenuRef.current
        ?.querySelector(`[data-menu-index="${submenuActive}"]`)
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [submenuActive]);

  const cancelClose = () => {
    if (closeTimer.current != null) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };

  const closeSubmenu = () => {
    cancelClose();
    if (submenuRef.current?.contains(document.activeElement)) {
      menuRef.current?.focus({ preventScroll: true });
    }
    setSubmenu(null);
    setSubmenuActive(-1);
  };

  const scheduleClose = () => {
    cancelClose();
    closeTimer.current = setTimeout(closeSubmenu, 180);
  };

  useEffect(() => cancelClose, []);

  const ids = useMemo(
    () =>
      items.flatMap((item, index) =>
        item.kind === "item" ? [{ index, id: item.id, navigable: isNavigableAction(item) }] : [],
      ),
    [items],
  );

  // Only keyboard moves scroll the highlighted row into view; hovering never shifts the list.
  const keyboardMove = useRef(false);
  useEffect(() => {
    if (!keyboardMove.current) return;
    keyboardMove.current = false;
    menuRef.current
      ?.querySelector(`[data-menu-index="${active}"]`)
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const move = (dir: 1 | -1) => {
    keyboardMove.current = true;
    const navigable = ids.filter((item) => item.navigable);
    if (!navigable.length) return;
    const from = navigable.findIndex((item) => item.index === active);
    const next =
      from < 0
        ? navigable[dir === 1 ? 0 : navigable.length - 1]
        : navigable[(from + dir + navigable.length) % navigable.length];
    if (next) setActive(next.index);
  };
  const edge = (end: boolean) => {
    keyboardMove.current = true;
    const navigable = ids.filter((item) => item.navigable);
    const next = navigable[end ? navigable.length - 1 : 0];
    if (next) setActive(next.index);
  };

  const onMenuKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Text editing retains spaces and caret navigation; up/down selects results.
    if (e.target === searchRef.current && !["ArrowDown", "ArrowUp", "Enter"].includes(e.key))
      return;
    if (e.key === "ArrowLeft" && !submenuItems && onBack) {
      e.preventDefault();
      e.stopPropagation();
      onBack();
      return;
    }
    if (submenuItems) {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        closeSubmenu();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const direction = e.key === "ArrowDown" ? 1 : -1;
        setSubmenuActive((current) => {
          // Step over separators; the list always has at least one item.
          let next = current;
          for (let step = 0; step < submenuItems.length; step += 1) {
            next =
              next < 0
                ? direction === 1
                  ? 0
                  : submenuItems.length - 1
                : (next + direction + submenuItems.length) % submenuItems.length;
            const candidate = submenuItems[next];
            if (isNavigableAction(candidate)) return next;
          }
          return current;
        });
      } else if (e.key === "Home" || e.key === "End") {
        e.preventDefault();
        const navigable = submenuItems
          .map((item, index) => ({ item, index }))
          .filter(({ item }) => isNavigableAction(item));
        const target = navigable[e.key === "Home" ? 0 : navigable.length - 1];
        if (target) setSubmenuActive(target.index);
      } else if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        const item = submenuItems[submenuActive];
        if (item?.kind === "item" && !item.disabled) onPick(item.id);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      move(1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      move(-1);
      return;
    }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      edge(e.key === "End");
      return;
    }
    if (e.key === "Enter" || e.key === " " || e.key === "ArrowRight") {
      e.preventDefault();
      const item = items[active];
      if (item?.kind !== "item" || item.disabled) return;
      if (item.submenu?.length) {
        const anchor = menuRef.current?.querySelector<HTMLButtonElement>(
          `[data-menu-index="${active}"]`,
        );
        if (anchor) {
          cancelClose();
          setSubmenu({ index: active, anchor });
          setSubmenuActive(itemIndexAt(item.submenu, 0, 1));
        }
      } else if (e.key !== "ArrowRight") {
        onPick(item.id);
      }
    }
  };

  const renderItem = (
    item: MenuAction & {
      submenu?: unknown[];
      submenuSearch?: { placeholder: string; emptyLabel: string };
    },
    index: number,
    inSubmenu = false,
    reserveIcon = false,
  ) => {
    const highlighted = index === (inSubmenu ? submenuActive : active);
    const hasSubmenu = !!item.submenu?.length;
    const explained = isExplainedDisabled(item);
    return (
      <MenuRow
        key={item.id}
        id={`${menuId}-${inSubmenu ? "sub-" : ""}${index}`}
        data-menu-index={index}
        data-highlighted={highlighted || undefined}
        data-danger={item.danger || undefined}
        data-described={item.description ? "true" : undefined}
        type="button"
        role={item.checked == null ? "menuitem" : "menuitemcheckbox"}
        tabIndex={-1}
        aria-checked={item.checked}
        aria-label={item.description ? item.label : undefined}
        aria-description={explained ? item.disabledReason : item.description}
        aria-disabled={explained ? "true" : undefined}
        aria-haspopup={hasSubmenu ? "menu" : undefined}
        aria-expanded={hasSubmenu ? submenu?.index === index : undefined}
        aria-controls={hasSubmenu && submenu?.index === index ? `${menuId}-submenu` : undefined}
        disabled={item.disabled && !explained}
        disabledReason={explained ? item.disabledReason : undefined}
        title={explained ? undefined : item.title}
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={(e) => {
          if (item.disabled && !explained) return;
          cancelClose();
          keyboardMove.current = false;
          if (inSubmenu) {
            setSubmenuActive(index);
            if (!submenuSearch) submenuRef.current?.focus({ preventScroll: true });
            return;
          }
          setActive(index);
          if (hasSubmenu && !item.disabled) {
            if (submenu?.index !== index) setSubmenuQuery("");
            setSubmenu({ index, anchor: e.currentTarget });
            setSubmenuActive(-1);
          } else {
            closeSubmenu();
          }
        }}
        onClick={(e) => {
          if (item.disabled) {
            e.preventDefault();
            return;
          }
          if (hasSubmenu) {
            cancelClose();
            setSubmenu({ index, anchor: e.currentTarget });
            setSubmenuActive(itemIndexAt(item.submenu as (MenuAction | MenuSeparator)[], 0, 1));
            if (item.submenuSearch) searchRef.current?.focus({ preventScroll: true });
            else submenuRef.current?.focus({ preventScroll: true });
          } else {
            onPick(item.id);
          }
        }}
        destructive={item.danger}
        className={["bycoda-arc", rowClassName ?? ""].filter(Boolean).join(" ")}
      >
        {item.icon || reserveIcon ? (
          <span className={slot.icon} aria-hidden="true">
            {item.icon}
          </span>
        ) : null}
        <span className={slot.copy}>
          <span className={slot.label}>{item.label}</span>
          {item.description ? <span className={slot.description}>{item.description}</span> : null}
        </span>
        {hasSubmenu ? (
          <span className={slot.trailing} aria-hidden="true">
            <ChevronRight data-branch-indicator strokeWidth={1.5} />
          </span>
        ) : item.checked ? (
          <span className={slot.trailing} aria-hidden="true">
            <Check />
          </span>
        ) : item.shortcut ? (
          <span className={`${slot.trailing} ${slot.shortcut}`} aria-hidden="true">
            {item.shortcut}
          </span>
        ) : null}
      </MenuRow>
    );
  };

  return (
    <>
      <Popover
        ref={menuRef}
        anchor={anchor ?? { x: x ?? 0, y: y ?? 0 }}
        side={side ?? (anchor ? "right" : undefined)}
        align={align}
        gap={anchor ? 4 : 0}
        layer={anchor ? LAYER.submenu : undefined}
        data-menu-owner={ownerId}
        minWidth={width}
        autoFocus
        onDismiss={(reason) => {
          if (reason === "escape" && submenu) closeSubmenu();
          else onClose();
        }}
        ignore={`[data-explorer-menu="${menuId}"]`}
        data-explorer-menu={menuId}
        role="menu"
        tabIndex={-1}
        aria-label={ariaLabel ?? t("Actions")}
        aria-activedescendant={`${menuId}-${active}`}
        onKeyDown={onMenuKey}
        onContextMenu={(e) => e.preventDefault()}
        onMouseEnter={() => {
          cancelClose();
          onMouseEnter?.();
        }}
        onMouseLeave={() => {
          if (submenu) scheduleClose();
          onMouseLeave?.();
        }}
        className={`${slot.list} overflow-y-auto overscroll-none ${className ?? ""}`}
      >
        {header ? (
          <>
            <div className={slot.header}>{header}</div>
            <div role="separator" className={slot.separator} />
          </>
        ) : null}
        {items.map((item, index) => {
          if (item.kind === "sep") {
            return <div key={`sep-${index}`} role="separator" className={slot.separator} />;
          }
          return renderItem(item, index, false, mainHasIcons);
        })}
      </Popover>
      {submenu && submenuItems && submenuItem?.kind === "item" ? (
        <Popover
          ref={submenuRef}
          id={`${menuId}-submenu`}
          anchor={submenu.anchor}
          side="right"
          gap={4}
          minWidth={MENU_WIDTH}
          layer={LAYER.submenu}
          autoFocus
          onFocus={(event) => {
            if (submenuSearch && event.target === event.currentTarget)
              searchRef.current?.focus({ preventScroll: true });
          }}
          role="menu"
          tabIndex={-1}
          aria-label={submenuItem.label}
          aria-activedescendant={submenuActive >= 0 ? `${menuId}-sub-${submenuActive}` : undefined}
          data-explorer-menu={menuId}
          data-menu-owner={ownerId}
          onDismiss={(reason) => {
            if (reason === "escape") closeSubmenu();
            else onClose();
          }}
          onKeyDown={onMenuKey}
          onContextMenu={(e) => e.preventDefault()}
          onMouseEnter={() => {
            cancelClose();
            onMouseEnter?.();
          }}
          onMouseLeave={() => {
            scheduleClose();
            onMouseLeave?.();
          }}
          className={`overflow-y-auto overscroll-none ${submenuSearch ? "" : slot.list}`}
        >
          {submenuSearch ? (
            <div className="sticky top-0 z-10 bg-(--ui-surface-floating) pb-1">
              <PopoverSearchHeader
                ref={searchRef}
                label={submenuSearch.placeholder}
                value={submenuQuery}
                placeholder={submenuSearch.placeholder}
                listId={`${menuId}-submenu-list`}
                activeOptionId={submenuActive >= 0 ? `${menuId}-sub-${submenuActive}` : undefined}
                onValueChange={(value) => {
                  setSubmenuQuery(value);
                  setSubmenuActive(-1);
                }}
              />
            </div>
          ) : null}
          <div
            id={submenuSearch ? `${menuId}-submenu-list` : undefined}
            className={submenuSearch ? slot.list : undefined}
          >
            {submenuItems.length === 0 && submenuSearch ? (
              <ComboboxStatus empty>{submenuSearch.emptyLabel}</ComboboxStatus>
            ) : null}
            {submenuItems.map((item, index) =>
              item.kind === "sep" ? (
                <div key={`sep-${index}`} role="separator" className={slot.separator} />
              ) : (
                renderItem(item, index, true, submenuHasIcons)
              ),
            )}
          </div>
        </Popover>
      ) : null}
    </>
  );
}
