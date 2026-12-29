import { useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { Popover } from "./Popover";
import { useTooltip } from "./Tooltip";
import styles from "./arc/context-menu/context-menu.module.css";
export const menuRowClassName = styles.item;
export type MenuRowProps = ComponentProps<"button"> & {
  destructive?: boolean;
  branchWidth?: number;
  /** Visible explanation shown on focus, highlight or hover for an `aria-disabled` menu row. */
  disabledReason?: string;
};
/**
 * Menu row presentation only (icon, label, shortcut, chevron, active state); owns no open state, focus or keyboard handling.
 * `menuRowClassName` gives the same look to rows you render yourself.
 * @group overlay
 * @use Rows of an existing domain-owned or native nested menu controller that cannot use DropdownMenu.
 * @avoid New menus: DropdownMenu (trigger) or ContextMenu (right-click); they own focus, typeahead and submenus.
 * @arc context-menu
 */
export function MenuRow({
  destructive,
  className,
  ref,
  branchWidth = 228,
  title,
  disabledReason,
  onFocus,
  onBlur,
  onPointerEnter,
  onPointerMove,
  onPointerLeave,
  onPointerDown,
  onMouseEnter,
  onMouseLeave,
  onKeyDown,
  "aria-describedby": ariaDescribedBy,
  ...props
}: MenuRowProps) {
  const row = useRef<HTMLButtonElement>(null);
  const [branchSide, setBranchSide] = useState<"left" | "right">("right");
  const [reasonAnchor, setReasonAnchor] = useState<HTMLButtonElement | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const reasonId = useId();
  const hasBranch = props["aria-haspopup"] === "menu";
  const reason = disabledReason?.trim() || undefined;
  const highlighted =
    (props as Record<string, unknown>)["data-highlighted"] === "true" ||
    (props as Record<string, unknown>)["data-highlighted"] === true;
  const showReason = Boolean(reason) && (inspecting || highlighted);
  const hint = useTooltip({ label: reason ? undefined : title, describe: false });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps submenu direction in step with popup DOM placement and viewport resize listeners
  useLayoutEffect(() => {
    if ((!hasBranch && !showReason) || !row.current) return;
    const update = () => {
      const bounds = row.current?.getBoundingClientRect();
      if (!bounds) return;
      const right = window.innerWidth - bounds.right - 12;
      const left = bounds.left - 12;
      setBranchSide(right >= branchWidth || right >= left ? "right" : "left");
    };
    update();
    if (!hasBranch) return;
    const frame = row.current.closest("[data-popover-side]")?.parentElement;
    const observer = new MutationObserver(update);
    if (frame) observer.observe(frame, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", update);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [hasBranch, showReason, branchWidth]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- binds the rendered row element as tooltip anchor once a disabled reason opens
  useLayoutEffect(() => {
    if (showReason && row.current && reasonAnchor !== row.current) setReasonAnchor(row.current);
  }, [showReason, reasonAnchor]);

  const describedByIds: string[] = [];
  if (ariaDescribedBy) describedByIds.push(ariaDescribedBy);
  if (showReason) describedByIds.push(reasonId);
  if (!reason && hint.open) describedByIds.push(hint.id);
  const describedBy = describedByIds.length > 0 ? describedByIds.join(" ") : undefined;

  return (
    <>
      <button
        {...props}
        data-tooltip-owner={hint.trigger["data-tooltip-owner"]}
        aria-describedby={describedBy}
        onFocus={(event) => {
          if (reason) setInspecting(true);
          onFocus?.(event);
          if (!reason) hint.trigger.onFocus(event);
        }}
        onBlur={(event) => {
          if (inspecting) setInspecting(false);
          onBlur?.(event);
          hint.trigger.onBlur();
        }}
        onPointerEnter={(event) => {
          if (reason && event.pointerType !== "touch") setInspecting(true);
          onPointerEnter?.(event);
          if (!reason) hint.trigger.onPointerEnter(event);
        }}
        onPointerMove={(event) => {
          if (reason && !inspecting && event.pointerType !== "touch") setInspecting(true);
          onPointerMove?.(event);
        }}
        onPointerLeave={(event) => {
          if (inspecting) setInspecting(false);
          onPointerLeave?.(event);
          hint.trigger.onPointerLeave();
        }}
        onPointerDown={(event) => {
          onPointerDown?.(event);
          hint.trigger.onPointerDown();
        }}
        onMouseEnter={(event) => {
          if (reason) setInspecting(true);
          onMouseEnter?.(event);
        }}
        onMouseLeave={(event) => {
          if (inspecting) setInspecting(false);
          onMouseLeave?.(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          hint.trigger.onKeyDown(event);
        }}
        ref={(element) => {
          row.current = element;
          if (typeof ref === "function") return ref(element);
          if (ref) ref.current = element;
        }}
        data-branch-side={hasBranch ? branchSide : undefined}
        className={`bycoda-arc ${styles.item} ${destructive ? styles.destructive : ""} ${className ?? ""}`}
      />
      {showReason && reasonAnchor ? (
        <Popover
          anchor={reasonAnchor}
          role="tooltip"
          id={reasonId}
          side={branchSide}
          align="center"
          gap={6}
          passive
          variant="compact"
          restoreFocus={false}
          motion="none"
          className="pointer-events-none max-w-60 break-words text-(length:--ui-font-caption) text-content"
        >
          {reason}
        </Popover>
      ) : null}
      {!reason ? hint.tooltip : null}
    </>
  );
}
