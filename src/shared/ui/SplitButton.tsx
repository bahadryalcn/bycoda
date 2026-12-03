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
  /** The popup opened by this action when it is shown as a direct button. */
  popup?: "dialog";
  onSelect: () => void;
}
export type SplitButtonProps = Omit<ButtonProps, "children" | "iconOnly" | "label"> & {
  label: string;
  /** Fixed-size content after the label (counts, badges). The label truncates first. */
  trailing?: ReactNode;
  menuLabel: string;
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
};

/**
 * A primary action Button joined to explicit alternatives (`actions`, with checked/danger/description).
 * One alternative runs directly from the secondary button. Multiple alternatives open a menu.
 * `menuDisabled` keeps the menu reachable while the primary is disabled; loading blocks both. `menuSurface="native"` for small native windows.
 * Choosing a menu item runs its `onSelect`; it never changes the primary action.
 * @group actions
 * @use One default action plus related variants (Commit / Amend, Merge methods). A lone variant is a direct action.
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
  disabled,
  loading,
  ...buttonProps
}: SplitButtonProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = menuOpen ?? internalOpen;
  const singleAction = actions.length === 1 ? actions[0] : undefined;
  const hasMenu = actions.length > 1;
  if (!hasMenu && internalOpen) setInternalOpen(false);
  const blocked = Boolean(
    (menuDisabled ?? disabled) ||
    loading ||
    buttonProps["aria-disabled"] === true ||
    buttonProps["aria-disabled"] === "true",
  );
  const changeOpen = (next: boolean) => {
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
        current.actions.length < 2 ||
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
  // Solid actions separate with a gap, outlined ones share a border, quiet ones need no seam.
  const hierarchy = buttonProps.variant ?? "secondary";
  const seam =
    hierarchy === "primary"
      ? "gap"
      : hierarchy === "secondary" || hierarchy === "outline"
        ? "shared"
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
        tone={singleAction?.danger ? "danger" : buttonProps.tone}
        size={buttonProps.size}
        shape={buttonProps.shape}
        type="button"
        data-split-part="menu"
        ref={trigger}
        iconOnly
        label={singleAction?.label ?? menuLabel}
        tooltip={singleAction?.description}
        disabled={blocked || !actions.length || singleAction?.disabled}
        pressed={singleAction?.checked}
        aria-haspopup={hasMenu ? "menu" : singleAction?.popup}
        aria-expanded={hasMenu && menuSurface === "popover" ? open : undefined}
        onClick={singleAction ? singleAction.onSelect : () => changeOpen(!open)}
      >
        {singleAction?.icon ?? <ChevronDown className="size-3.5" />}
      </Button>
      {open && hasMenu && !blocked && menuSurface === "popover" ? (
        <DropdownMenu
          anchor={trigger}
          label={menuLabel}
          onClose={() => changeOpen(false)}
          items={actions.map(
            ({ id, label, description, icon, disabled, checked, selectionRole, danger }) => ({
              kind: "item",
              id,
              label,
              description,
              icon,
              disabled,
              checked,
              selectionRole,
              danger,
            }),
          )}
          onPick={(id) => {
            const action = actions.find((item) => item.id === id);
            if (!blocked && action && !action.disabled) action.onSelect();
          }}
        />
      ) : null}
    </div>
  );
}
