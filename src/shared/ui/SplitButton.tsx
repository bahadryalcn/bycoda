import { useEffect, useLayoutEffect, useRef, useState, type Ref, type ReactNode } from "react";
import { Button, type ButtonProps } from "./Button";
import { DropdownMenu } from "./DropdownMenu";
import { ChevronDown } from "./icons";
import styles from "./SplitButton.module.css";
import { popupNativeActionMenu } from "./nativeActionMenu";

export interface SplitButtonAction {
  id: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
  checked?: boolean;
  selectionRole?: "radio" | "checkbox";
  danger?: boolean;
  /** Draws a hairline divider above this action in the popover menu. */
  separatorBefore?: boolean;
  /** The popup opened by this action when it is shown as a direct button. */
  popup?: "dialog";
  onSelect: () => void;
}
export type SplitButtonProps = Omit<ButtonProps, "children" | "iconOnly" | "label"> & {
  label: string;
  /** Fixed-size content after the label (counts, badges). The label truncates first. */
  trailing?: ReactNode;
  menuLabel?: string;
  actions: readonly SplitButtonAction[];
  groupRef?: Ref<HTMLDivElement>;
  menuOpen?: boolean;
  /** Independent menu gate: `disabled` gates the primary part, `menuDisabled` the menu part. Unset, the menu follows `disabled`; `menuDisabled={false}` keeps the alternatives reachable while the primary is off. Loading and aria-disabled always block both. */
  menuDisabled?: boolean;
  onMenuOpenChange?: (open: boolean) => void;
  /** Native menus can escape a small native webview. Popover remains the default. */
  menuSurface?: "popover" | "native";
  /** A native popup failure is not a choice; the owning surface supplies recovery. */
  onMenuError?: (cause: unknown) => void;
  /** Draw a hairline divider between the primary and menu halves on ghost variants. */
  divided?: boolean;
};

/**
 * A primary action Button joined to explicit alternatives (`actions`, with checked/danger/description).
 * A lone alternative marked as opening a dialog runs directly. Other alternatives open a menu.
 * `menuDisabled` keeps the menu reachable while the primary is disabled; loading blocks both. `menuSurface="native"` for small native windows.
 * Choosing a menu item runs its `onSelect`; it never changes the primary action.
 * @group actions
 * @use One default action plus related variants (Commit / Amend, Merge methods). A lone dialog action opens it directly.
 * @avoid Commands with no default: DropdownMenu on a Button. Joined independent buttons: ButtonGroup.
 */
export function SplitButton({
  label,
  trailing,
  menuLabel,
  actions,
  groupRef,
  menuOpen,
  menuDisabled,
  onMenuOpenChange,
  menuSurface = "popover",
  onMenuError,
  divided = false,
  disabled,
  loading,
  ...buttonProps
}: SplitButtonProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [retiredOpen, setRetiredOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const singleAction = actions.length === 1 && actions[0].popup ? actions[0] : undefined;
  const hasMenu = actions.length > 0 && !singleAction;
  if (!hasMenu && internalOpen) setInternalOpen(false);
  // A controlled open request expires when its menu disappears.
  if (!hasMenu && menuOpen && !retiredOpen) setRetiredOpen(true);
  if (!menuOpen && retiredOpen) setRetiredOpen(false);
  const open = (menuOpen ?? internalOpen) && !retiredOpen;
  const triggerLabel = singleAction?.label ?? menuLabel ?? label;
  const blocked = Boolean(
    (menuDisabled ?? disabled) ||
    loading ||
    buttonProps["aria-disabled"] === true ||
    buttonProps["aria-disabled"] === "true",
  );
  const changeOpen = (next: boolean) => {
    if (next && retiredOpen) setRetiredOpen(false);
    if (menuOpen === undefined) setInternalOpen(next);
    onMenuOpenChange?.(next);
  };
  const latestMenu = useRef({ actions, blocked, changeOpen, onMenuError });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the callbacks and action availability read by the native popup in step with committed props.
  useLayoutEffect(() => {
    latestMenu.current = { actions, blocked, changeOpen, onMenuError };
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- opens the OS-owned popup when its DOM anchor is ready and retires the display request on close.
  useEffect(() => {
    const anchor = trigger.current;
    if (!open || !hasMenu || blocked || menuSurface !== "native" || !anchor) return;
    let retired = false;
    void popupNativeActionMenu(anchor, actions, (id) => {
      const current = latestMenu.current;
      const action = current.actions.find((entry) => entry.id === id);
      if (
        !anchor.isConnected ||
        (current.actions.length === 1 && action?.popup) ||
        current.blocked ||
        !action ||
        action.disabled
      )
        return;
      action.onSelect();
    })
      .catch((cause) => {
        if (!retired && anchor.isConnected) latestMenu.current.onMenuError?.(cause);
      })
      .finally(() => {
        // Native popup acceptance is not selection or dismissal. The native menu
        // owns its lifetime; this only retires our one display request.
        if (!retired) latestMenu.current.changeOpen(false);
      });
    return () => {
      retired = true;
    };
  }, [open, hasMenu, blocked, menuSurface]);
  // Solid actions separate with a gap, outlined ones share a border, ghost ones stay quiet unless divided.
  const hierarchy = buttonProps.variant ?? "secondary";
  const seam =
    hierarchy === "primary"
      ? "gap"
      : hierarchy === "secondary" || hierarchy === "outline"
        ? "shared"
        : hierarchy === "ghost" && divided
          ? "divider"
          : "none";
  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={label}
      data-split-seam={seam}
      className={[styles.group, buttonProps.fullWidth ? styles.fullWidth : ""]
        .filter(Boolean)
        .join(" ")}
    >
      <Button
        {...buttonProps}
        data-split-part="primary"
        disabled={disabled}
        loading={loading}
        trailing={trailing}
      >
        {trailing != null ? <span className="min-w-0 truncate">{label}</span> : label}
      </Button>
      {/* A disabled solid primary must not leave a bright solid chevron beside it. */}
      <Button
        variant={disabled && hierarchy === "primary" ? "secondary" : buttonProps.variant}
        tone={singleAction?.danger ? "neutral" : buttonProps.tone}
        size={buttonProps.size}
        shape={buttonProps.shape}
        type="button"
        data-split-part="menu"
        ref={trigger}
        iconOnly
        label={triggerLabel}
        tooltip={singleAction?.description}
        disabled={blocked || !actions.length || singleAction?.disabled}
        pressed={singleAction?.checked}
        aria-haspopup={hasMenu ? "menu" : singleAction?.popup}
        aria-expanded={hasMenu && menuSurface === "popover" ? open : undefined}
        onClick={singleAction ? () => singleAction.onSelect() : () => changeOpen(!open)}
      >
        {singleAction?.icon ?? <ChevronDown className="size-3.5" />}
      </Button>
      {open && hasMenu && !blocked && menuSurface === "popover" ? (
        <DropdownMenu
          anchor={trigger}
          label={triggerLabel}
          width={actions.some((action) => action.description) ? 316 : undefined}
          onClose={() => changeOpen(false)}
          items={actions.flatMap((action, index) => {
            const item = {
              kind: "item" as const,
              id: action.id,
              label: action.label,
              description: action.description,
              icon: action.icon,
              disabled: action.disabled,
              checked: action.checked,
              selectionRole: action.selectionRole,
              danger: action.danger,
            };
            return action.separatorBefore && index > 0 ? [{ kind: "sep" as const }, item] : [item];
          })}
          onPick={(id) => {
            const action = actions.find((item) => item.id === id);
            if (!blocked && action && !action.disabled) action.onSelect();
          }}
        />
      ) : null}
    </div>
  );
}
