"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, FocusEvent, KeyboardEvent, ReactNode, Ref } from "react";
import {
  AnimatePresence,
  animate,
  motion,
  useIsPresent,
  useMotionValue,
  useReducedMotion,
} from "motion/react";
import type { TargetAndTransition } from "motion/react";
import { motionTokens } from "../lib/motion-tokens";
import { Button, type ButtonTone, type ButtonProps } from "../../Button";
import styles from "./floating-button-group.module.css";

export type FloatingButtonGroupVariant = "muted" | "floating";
/** `xs` is the smallest row, for actions tucked into a dense panel header such as tool output. */
export type FloatingButtonGroupSize = "xs" | "sm" | "md";
export type FloatingButtonGroupOrientation = "horizontal" | "vertical";

/** A composite that owns a menu or popup can own its trigger state while the group owns the button presentation. */
export interface FloatingButtonGroupTriggerProps {
  ref?: Ref<HTMLButtonElement>;
  onSelect?: () => void;
  disabled?: boolean;
  /** Replaces the item label as the accessible name, such as a label that carries live detail. */
  ariaLabel?: string;
  "aria-haspopup"?: "menu" | "dialog";
  "aria-expanded"?: boolean;
}

export interface FloatingButtonGroupAction {
  type?: "action";
  /** Stable key, also passed to onAction. */
  id: string;
  /** Visible label, and the accessible name when the item shows only its icon. */
  label: string;
  icon?: ReactNode;
  /** Shows only the icon. The label moves into a tooltip and the accessible name. Overrides the group's iconOnly. */
  iconOnly?: boolean;
  /** Tooltip text when it differs from the label. A shortcut hint is still appended. */
  tooltip?: string;
  /** Semantic intent of the item, such as success for a confirmed result or danger for a failed one. */
  tone?: ButtonTone;
  /** Shared selected appearance; pressed state and toolbar activation stay independent. */
  selectionIndicator?: ButtonProps["selectionIndicator"];
  onSelect?: () => void;
  disabled?: boolean;
  /** Pending state stays owned by the consumer. */
  loading?: boolean;
  /** Marks an action that switches a mode on, such as Present. Sets aria-pressed and keeps a quiet tint while on. */
  pressed?: boolean;
  /** A shortcut hint shown in the tooltip, such as "⌘Z". The component does not bind the key. */
  shortcut?: string;
  /** Other labels this item can switch to, such as ["Copied"] for Share. The button keeps the width of the widest, so a label change never moves anything. */
  reserveLabels?: readonly string[];
  /**
   * Hands the button to a composite that owns a popup. Call renderTrigger with the composite's trigger state; the group draws
   * the button, keeps it in the roving order and keeps the shared highlight, tooltip and keyboard behavior.
   */
  render?: (renderTrigger: (props: FloatingButtonGroupTriggerProps) => ReactNode) => ReactNode;
}

export interface FloatingButtonGroupSeparator {
  type: "separator";
  id?: string;
}

export type FloatingButtonGroupItem = FloatingButtonGroupAction | FloatingButtonGroupSeparator;

export interface FloatingButtonGroupProps {
  items: readonly FloatingButtonGroupItem[];
  /** Accessible name of the toolbar, such as "Board actions". */
  label: string;
  /** muted sits quietly on a page; floating raises the tray with the floating shadow for overlays such as a selection toolbar. */
  variant?: FloatingButtonGroupVariant;
  size?: FloatingButtonGroupSize;
  /** `none` drops the tray inset so bare icons sit flush in a row that owns its spacing (message actions). */
  padding?: "default" | "none";
  orientation?: FloatingButtonGroupOrientation;
  /** Shows every item as an icon only, with its label in a tooltip. Items with their own iconOnly win. */
  iconOnly?: boolean;
  /** Keep DOM text selections when pointer activation reaches the toolbar. */
  preserveSelection?: boolean;
  /** Called with the item id after the item's own onSelect. */
  onAction?: (id: string) => void;
  className?: string;
  style?: CSSProperties;
}

const isAction = (item: FloatingButtonGroupItem): item is FloatingButtonGroupAction =>
  item.type !== "separator";
const standard = [...motionTokens.ease.standard] as [number, number, number, number];
const enter = [...motionTokens.ease.enter] as [number, number, number, number];

const rest: TargetAndTransition = { opacity: 1, y: 0, filter: "blur(0px)" };
const textIn: TargetAndTransition = {
  opacity: 0,
  y: 4,
  filter: `blur(${motionTokens.blur.soft}px)`,
};
const textOut: TargetAndTransition = {
  opacity: 0,
  y: -3,
  filter: `blur(${motionTokens.blur.soft}px)`,
  transition: { duration: motionTokens.duration.fast, ease: standard },
};
const fadeIn: TargetAndTransition = { opacity: 0 };
const fadeOut: TargetAndTransition = {
  opacity: 0,
  transition: { duration: motionTokens.duration.instant },
};

function Phase({ children, reduced }: { children: ReactNode; reduced: boolean }) {
  const present = useIsPresent();
  return (
    <motion.span
      className={styles.phase}
      aria-hidden={present ? undefined : true}
      initial={reduced ? fadeIn : textIn}
      animate={rest}
      exit={reduced ? fadeOut : textOut}
      transition={{
        duration: reduced ? motionTokens.duration.instant : motionTokens.duration.standard,
        ease: enter,
      }}
    >
      {children}
    </motion.span>
  );
}

/**
 * Icon and label. Every label the item can show is laid out invisibly in the same grid cell, so the button always has the width
 * of the widest one: a label change crossfades in place and never resizes the button, its neighbours or the tray.
 */
function ItemBody({
  label,
  icon,
  iconOnly,
  reserve,
  reduced,
}: {
  label: string;
  icon?: ReactNode;
  iconOnly: boolean;
  reserve: readonly string[];
  reduced: boolean;
}) {
  const ghosts = iconOnly ? [] : Array.from(new Set([label, ...reserve]));
  return (
    <span className={styles.slot}>
      {ghosts.map((text) => (
        <span key={text} className={styles.ghost} aria-hidden="true">
          {icon ? <span className={styles.iconSpace} /> : null}
          <span className={styles.text}>{text}</span>
        </span>
      ))}
      <AnimatePresence initial={false}>
        <Phase key={label} reduced={reduced}>
          {icon ? (
            <span className={styles.icon} aria-hidden="true">
              {icon}
            </span>
          ) : null}
          {iconOnly ? null : <span className={styles.text}>{label}</span>}
        </Phase>
      </AnimatePresence>
    </span>
  );
}

/**
 * Separate soft buttons in a quiet tray. One shared highlight morphs, in position and size, to whichever button the pointer
 * or keyboard focus is on, fades when the pointer leaves the tray, and settles darker in place while a button is pressed.
 * The shared Button retains its keyboard focus outline. Arrow keys move focus, Home and End jump to the ends, Enter and Space act.
 */
export function FloatingButtonGroup({
  items,
  label,
  variant = "muted",
  size = "md",
  padding = "default",
  orientation = "horizontal",
  iconOnly: groupIconOnly = false,
  preserveSelection = false,
  onAction,
  className,
  style,
}: FloatingButtonGroupProps) {
  const reduced = useReducedMotion() ?? false;
  const tray = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLButtonElement>());
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [pressing, setPressing] = useState(false);
  const [tabStop, setTabStop] = useState<string | null>(null);

  const actions = items.filter(isAction);
  const byId = new Map(actions.map((action) => [action.id, action]));
  const enabled = (id: string | null) =>
    !!id && !!byId.get(id) && !byId.get(id)?.disabled && !byId.get(id)?.loading;
  // Pointer wins over keyboard focus while it is in the tray; a disabled item under the pointer hands back to focus.
  const activeId = enabled(hoverId) ? hoverId : focusId && byId.has(focusId) ? focusId : null;
  const stop = enabled(tabStop)
    ? tabStop
    : (actions.find((action) => !action.disabled && !action.loading)?.id ?? null);
  const vertical = orientation === "vertical";
  const idsKey = actions.map((action) => action.id).join("\u0000");

  // The highlight lives in motion values so moving it never re-renders the buttons.
  const x = useMotionValue(0),
    y = useMotionValue(0),
    width = useMotionValue(0),
    height = useMotionValue(0);
  const opacity = useMotionValue(0),
    scale = useMotionValue(1);
  const traveling = useRef(false);
  const activeRef = useRef(activeId);
  const pressingRef = useRef(pressing);

  /** The button's box in tray coordinates, exact to the device pixel (offsetLeft rounds to whole pixels) and free of ancestor transforms. */
  const measure = useCallback((node: HTMLElement) => {
    const root = tray.current;
    if (!root) return null;
    const outer = root.getBoundingClientRect(),
      box = node.getBoundingClientRect();
    const unscale = outer.width ? root.offsetWidth / outer.width : 1;
    const dpr = window.devicePixelRatio || 1;
    const snap = (value: number) => Math.round(value * unscale * dpr) / dpr;
    return {
      x: snap(box.left - outer.left) - root.clientLeft,
      y: snap(box.top - outer.top) - root.clientTop,
      width: snap(box.width),
      height: snap(box.height),
    };
  }, []);

  const place = useCallback(
    (id: string | null, mode: "move" | "follow") => {
      const node = id ? nodes.current.get(id) : undefined;
      if (!node) {
        animate(opacity, 0, {
          duration: reduced ? motionTokens.duration.instant : motionTokens.duration.standard,
          ease: standard,
        });
        return;
      }
      const rect = measure(node);
      if (!rect) return;
      const visible = opacity.get() > 0.15;
      // Travel between buttons on the morph spring. Appearing from nothing, and every move with reduced motion, lands in place.
      const travel = !reduced && visible && (mode === "move" || traveling.current);
      if (travel) {
        traveling.current = true;
        animate(x, rect.x, motionTokens.spring.morph);
        animate(y, rect.y, motionTokens.spring.morph);
        animate(width, rect.width, motionTokens.spring.morph);
        animate(height, rect.height, {
          ...motionTokens.spring.morph,
          onComplete: () => {
            traveling.current = false;
          },
        });
      } else {
        traveling.current = false;
        x.jump(rect.x);
        y.jump(rect.y);
        width.jump(rect.width);
        height.jump(rect.height);
        if (!visible && !reduced) {
          scale.jump(0.94);
          animate(scale, pressingRef.current ? 0.965 : 1, motionTokens.spring.snappy);
        }
      }
      if (opacity.get() !== 1)
        animate(opacity, 1, {
          duration: reduced ? motionTokens.duration.instant : motionTokens.duration.fast,
          ease: standard,
        });
    },
    [height, measure, opacity, reduced, scale, width, x, y],
  );

  useLayoutEffect(() => {
    activeRef.current = activeId;
    place(activeId, "move");
  }, [activeId, place]);

  useEffect(() => {
    pressingRef.current = pressing;
    animate(
      scale,
      pressing && activeId ? 0.965 : 1,
      reduced ? { duration: 0 } : motionTokens.spring.snappy,
    );
  }, [activeId, pressing, reduced, scale]);

  // A font that loads or a container that reflows moves the buttons; the highlight follows without travel.
  useEffect(() => {
    const root = tray.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (activeRef.current) place(activeRef.current, "follow");
    });
    observer.observe(root);
    nodes.current.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [idsKey, place]);

  // Clear the moving highlight when the pointer leaves the tray.
  useEffect(() => {
    const root = tray.current;
    if (!root) return;
    const leave = () => {
      setHoverId(null);
      setPressing(false);
    };
    root.addEventListener("pointerleave", leave);
    return () => root.removeEventListener("pointerleave", leave);
  }, []);

  const buttons = () =>
    Array.from(tray.current?.querySelectorAll<HTMLButtonElement>("[data-fbg-item]") ?? []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = buttons();
    const index = all.findIndex((node) => node === document.activeElement);
    if (index < 0) return;
    const next = vertical ? "ArrowDown" : "ArrowRight";
    const previous = vertical ? "ArrowUp" : "ArrowLeft";
    const usable = (node: HTMLButtonElement) => node.getAttribute("aria-disabled") !== "true";
    let target: HTMLButtonElement | undefined;
    if (event.key === "Home") target = all.find(usable);
    else if (event.key === "End") target = [...all].reverse().find(usable);
    else if (event.key === next || event.key === previous) {
      const step = event.key === next ? 1 : -1;
      for (let offset = 1; offset <= all.length; offset += 1) {
        const candidate = all[(index + step * offset + all.length * offset) % all.length]!;
        if (usable(candidate)) {
          target = candidate;
          break;
        }
      }
    } else return;
    event.preventDefault();
    if (!target) return;
    // The keyboard takes the highlight back until the pointer moves again.
    setHoverId(null);
    target.focus();
  };

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (tray.current?.contains(event.relatedTarget as Node | null)) return;
    setFocusId(null);
    setPressing(false);
  };

  const classes = [
    styles.group,
    styles[variant],
    styles[size],
    vertical ? styles.vertical : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  const setNode = (id: string, node: HTMLButtonElement | null, outer?: Ref<HTMLButtonElement>) => {
    if (node) nodes.current.set(id, node);
    else nodes.current.delete(id);
    if (typeof outer === "function") outer(node);
    else if (outer) outer.current = node;
  };

  const renderAction = (
    item: FloatingButtonGroupAction,
    trigger?: FloatingButtonGroupTriggerProps,
  ) => {
    const {
      id,
      label: itemLabel,
      icon,
      onSelect,
      tooltip,
      tone,
      loading = false,
      pressed,
      selectionIndicator,
      shortcut,
      reserveLabels = [],
    } = item;
    const disabled = !!item.disabled || !!trigger?.disabled;
    const iconOnly = !!icon && (item.iconOnly ?? groupIconOnly);
    const name = trigger?.ariaLabel ?? itemLabel;
    return (
      <Button
        key={id}
        variant="ghost"
        size={size}
        motion="none"
        tone={tone}
        loading={loading}
        pressed={pressed}
        selectionIndicator={selectionIndicator}
        iconOnly={iconOnly}
        label={name}
        // An icon-only item has no visible name, so its label is the hover hint (Button would keep it accessible-only).
        tooltip={tooltip ?? (iconOnly ? name : undefined)}
        shortcut={shortcut}
        onMouseDown={preserveSelection ? (event) => event.preventDefault() : undefined}
        ref={(node) => setNode(id, node, trigger?.ref)}
        type="button"
        className={styles.item}
        data-fbg-item=""
        data-active={activeId === id ? "" : undefined}
        data-icon={icon ? "" : undefined}
        data-icon-only={iconOnly ? "" : undefined}
        aria-label={name}
        aria-haspopup={trigger?.["aria-haspopup"]}
        aria-expanded={trigger?.["aria-expanded"]}
        aria-disabled={disabled || loading || undefined}
        tabIndex={stop === id ? 0 : -1}
        onPointerMove={(event) => {
          if (event.pointerType === "mouse" || event.pointerType === "pen") setHoverId(id);
        }}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return;
          setHoverId(id);
          setPressing(true);
        }}
        onPointerUp={() => setPressing(false)}
        onPointerCancel={() => setPressing(false)}
        onPointerLeave={() => setPressing(false)}
        onKeyDown={(event) => {
          if ((event.key === "Enter" || event.key === " ") && !event.repeat && !disabled)
            setPressing(true);
        }}
        onKeyUp={(event) => {
          if (event.key === "Enter" || event.key === " ") setPressing(false);
        }}
        onFocus={(event) => {
          setTabStop(id);
          let keyboard = false;
          try {
            keyboard = event.currentTarget.matches(":focus-visible");
          } catch {
            keyboard = false;
          }
          setFocusId(keyboard ? id : null);
        }}
        onClick={() => {
          if (disabled) return;
          trigger?.onSelect?.();
          onSelect?.();
          onAction?.(id);
        }}
      >
        <ItemBody
          label={itemLabel}
          icon={icon}
          iconOnly={iconOnly}
          reserve={reserveLabels}
          reduced={reduced}
        />
      </Button>
    );
  };

  const group = (
    <div
      ref={tray}
      className={classes}
      style={style}
      role="toolbar"
      aria-label={label}
      aria-orientation={orientation}
      data-variant={variant}
      data-padding={padding === "none" ? "none" : undefined}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
    >
      <motion.span
        className={styles.highlight}
        data-pressing={pressing && activeId ? "" : undefined}
        style={{ x, y, width, height, opacity, scale }}
        aria-hidden="true"
      />
      {items.map((item, position) => {
        if (!isAction(item))
          return (
            <span
              key={item.id ?? `separator-${position}`}
              className={styles.separator}
              role="separator"
              aria-orientation={vertical ? "horizontal" : "vertical"}
            />
          );
        if (!item.render) return renderAction(item);
        return (
          <Fragment key={item.id}>{item.render((trigger) => renderAction(item, trigger))}</Fragment>
        );
      })}
    </div>
  );

  return group;
}

export default FloatingButtonGroup;
