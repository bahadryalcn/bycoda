import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import type { PopoverAlign, PopoverSide } from "../lib/popover";
import { observeResize } from "../lib/observeResize";
import { actionContentAttributes } from "./ActionHost";
import { Check, ChevronDown, ChevronRight, ChevronUp } from "./icons";
import { LiveText } from "./LiveText";
import { motionAttributes } from "./Motion";
import { textAttributes, type TextRoles, type TextLeading } from "./Text";
import { useTooltip } from "./Tooltip";
import {
  Button as ArcButton,
  type ButtonSize,
  type ButtonVariant as ArcButtonVariant,
} from "./arc/button/button";
import arcStyles from "./arc/button/button.module.css";
import styles from "./Button.module.css";

export type { ButtonSize } from "./arc/button/button";
export type ButtonVariant =
  | Exclude<ArcButtonVariant, "danger">
  | "link"
  | "item"
  | "tab"
  | "chip"
  | "caption"
  /** Secondary states without the resting fill: a hairline-bordered action on a busy chrome surface. */
  | "outline";
export type ButtonShape = "default" | "pill";
export type ButtonTone = "neutral" | "accent" | "info" | "success" | "warning" | "danger";

/** Token spacing for control-owned padding: none 0, xxs 2, xs 4, sm 6, md 8, lg 10, xl 12px. */
export type ControlSpace = "none" | "xxs" | "xs" | "sm" | "md" | "lg" | "xl";
export type ControlPadding = Partial<
  Record<"inline" | "block" | "start" | "end" | "top" | "bottom", ControlSpace>
>;
const CONTROL_SPACE = {
  none: "0px",
  xxs: "calc(var(--space-1) / 2)",
  xs: "var(--space-1)",
  sm: "var(--space-2)",
  md: "calc(var(--space-1) * 2)",
  lg: "var(--space-3)",
  xl: "calc(var(--space-1) * 3)",
} as const;
/** @internal Shared by Button, ActionHost and labeled selection controls; callers supply roles, never arbitrary CSS. */
export function controlPaddingStyle(padding?: ControlPadding): import("react").CSSProperties {
  return {
    ...(padding?.inline
      ? { paddingInline: `var(--control-padding-inline, ${CONTROL_SPACE[padding.inline]})` }
      : {}),
    ...(padding?.block ? { paddingBlock: CONTROL_SPACE[padding.block] } : {}),
    ...(padding?.start
      ? { paddingInlineStart: `var(--control-padding-start, ${CONTROL_SPACE[padding.start]})` }
      : {}),
    ...(padding?.end
      ? { paddingInlineEnd: `var(--control-padding-end, ${CONTROL_SPACE[padding.end]})` }
      : {}),
    ...(padding?.top ? { paddingTop: CONTROL_SPACE[padding.top] } : {}),
    ...(padding?.bottom ? { paddingBottom: CONTROL_SPACE[padding.bottom] } : {}),
  };
}

type CommonButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: ButtonVariant;
  /** Semantic intent, independent of hierarchy. A destructive action is `tone="danger"`. */
  tone?: ButtonTone;
  size?: ButtonSize;
  /** Opt-in padding roles; logical inline variables may be set by an ancestor container layout. */
  padding?: ControlPadding;
  /** Space for an overlaid end action: inline 20px action plus 8px gap; control uses compact control height. */
  reserveEndAction?: "inline" | "control" | "interaction";
  /** Compact icon target (28px, --ui-control-height-compact); independent from glyph size and typography. */
  iconTarget?: "compact";
  /** Coarse-pointer controls may opt into the density-aware full control hit target. */
  touchTarget?: "control";
  /** Preserve ghost feedback while underlining a file/title action on hover. */
  hoverUnderline?: boolean;
  /** Recovery actions can remain underlined until pointer hover, retaining their hierarchy and hit area. */
  textDecoration?: "rest-underline";
  /** File/image chooser edge (populated data-has-image stays solid); immediate native-drop wrapper may expose data-over.
   * Preview keeps a pane hairline and preview-card radius; normal hover/selection feedback stays in control. */
  frame?: "dropzone" | "preview";
  /** Auto height retains the size minimum; content removes it; fill occupies a bounded row. */
  controlHeight?: "auto" | "content" | "fill";
  /** Density-aware minimum height for a multi-line row; never fixes its content height. */
  controlMinHeight?: "compact" | "control" | "large";

  shape?: ButtonShape;
  /** Fill the parent row height, including a disclosure rail beside multiple input rows. */
  stretch?: boolean;
  /** Visual selection only. The owning interaction supplies its appropriate ARIA state. */
  selected?: boolean;
  /** Interactive previews use accent/focus outer rings or an accent inset. `dot` keeps a selected toolbar toggle
   * transparent; `border-ring` keeps the existing fill; `subtle-ring` pairs that 2px accent-border ring with accent-subtle fill. */
  selectionIndicator?:
    | "accent-ring"
    | "focus-ring"
    | "accent-inset"
    | "dot"
    | "subtle-ring"
    | "border-ring";
  loading?: boolean;
  /** Translated pending text ("Updating…"). A text action shows it beside the spinner, in place
   *  of the label, so the progress never needs a sibling badge; its width is reserved up front. */
  loadingLabel?: string;
  /** Confirmed by the operation owner; clear when the draft or target changes. Pending wins. */
  success?: boolean;
  /** Translated completion label, shown and announced inside the action instead of a sibling notice. */
  successLabel?: string;
  /** Retain the widest measured text label across async state changes. Defaults on with loading. */
  stableWidth?: boolean;
  /** Other text labels this button will show (pending, retry, done). Their widths are reserved
   *  up front by invisible ghosts that add no DOM text, so the control never grows when its
   *  label changes. The current label stays the only text content and accessible name. */
  reserveLabels?: readonly string[];
  /** Translated hint shown in the shared Tooltip on hover and keyboard focus (never a native
   *  `title`). An explicit `title` takes precedence; `title=""` means no tooltip at all, for a
   *  Button that an outer `Tooltip` already describes. An icon-only `label` is the accessible
   *  name only; it appears in a hint just with `shortcut`, `tooltipDetails` or `revealLabel`. */
  tooltip?: string;
  /** Show repeated text only when clipped/hidden. Extra details and missing shortcuts stay available. */
  tooltipWhen?: "always" | "overflow";
  /** Muted lines under the tooltip title (path, counts, state). */
  tooltipDetails?: readonly ReactNode[];
  /** Use the row-detail frame for structured object metadata. */
  tooltipVariant?: "detail";
  /** Tooltip placement. Default `bottom`. */
  tooltipSide?: PopoverSide;
  tooltipAlign?: PopoverAlign;
  /** Wider tooltip cap (`max-w-80`) for paths and long detail lines. */
  tooltipWide?: boolean;
  /** When the tooltip opens. `always` (default): pointer hover and keyboard focus. `focus`:
   *  keyboard focus only, for controls whose pointer users already see the same detail (a rail
   *  row showing its full text on hover elsewhere). Replaces a wrapping `<Tooltip>` that
   *  toggled itself off for pointers. */
  tooltipOn?: "always" | "focus";
  /** Display only, shown as key caps in the tooltip: the owner resolves the current binding
   *  (`useKeybindingShortcut`) and handles the keys. Accepts `Mod+K`, `Ctrl+Shift+P`, `⌘⇧P`,
   *  `Esc Esc` and `A / B` alternatives. */
  shortcut?: string | null;
  /** With `disabled`: keep the control focusable (`aria-disabled`, presses swallowed) and show
   *  this reason in its tooltip, so pointer and keyboard users both learn why it is off. */
  disabledReason?: string;
  startIcon?: ReactNode;
  endIcon?: ReactNode;
  /** Override the glyph size while keeping the control and badge aligned. */
  iconSize?: "sm" | "md";
  /** Visual badge anchored to the control. Include meaningful counts in the accessible label. */
  badge?: ReactNode;
  /** Non-interactive content after the label and end icon. Item buttons align it to the end. */
  trailing?: ReactNode;
  /** Hide the visible label in a narrow pane header. Supply a leading icon and a text label. */
  collapseLabel?: "container";
  /** Icon-only box with a precise pointer, label shown in the tooltip (hover and focus) so the
   *  control never resizes or displaces neighbours; on touch the label is always visible.
   *  Needs `label`. Use with motion="none" in a bounded toolbar. */
  revealLabel?: boolean;
  fullWidth?: boolean;
  /** Disable label/press motion for controls that require a stable, direct DOM layout. */
  motion?: "auto" | "none";
  /** Content alignment inside a wide control. Default `center`; use `start`/`end` instead of `text-left` or `justify-*` overrides. */
  align?: "center" | "start" | "end";
  /** Structural item/tab content may form a record row instead of an inline action. */
  layout?: "inline" | "stacked" | "text" | "media";
  /** Compact icon action inside a row, tab or card that owns the highlight
   *  (`ActionHost`): about 20px, transparent overlay hover/press, secondary ink.
   *  Use `bare` for an icon that changes ink only, with no state fill.
   *  Prefer `InlineAction`, which also handles reveal and event isolation. */
  inset?: boolean | "icon" | "text" | "bare";
  /** Toggle state: sets `aria-pressed` and the selected look. Use for on/off tools;
   *  `selected` stays visual only. An explicit `aria-pressed` still wins. */
  pressed?: boolean;
  /** Menu, popover or section trigger state: sets `aria-expanded` and draws the trailing chevron
   *  (turned while open) unless `endIcon` is given. An explicit `aria-expanded` still wins,
   *  even `undefined` (the chevron still draws).
   *  An icon-only button without children draws the turning start chevron as its icon.
   *  `undefined` draws nothing and sets no attribute (a trigger whose surface owns the state). */
  expanded?: boolean;
  /** With `expanded`: `start` draws the chevron before the label (right, turning down while open)
   *  for a row or section toggle instead of the trailing one. Default `end`. */
  chevron?: "start" | "end";
  /** With `expanded`: `up` for a trigger whose popup opens above it (a bottom bar, a composer
   *  control). The trailing chevron points up at rest and turns down while open. Default `down`. */
  opens?: "down" | "up";
  /** With a start chevron: an identity icon (folder, mascot) shown at rest and swapped for the
   *  chevron while the owning `ActionHost` row is hovered or focused. Pass `undefined` to keep
   *  the chevron always visible (for example while open). */
  restingIcon?: ReactNode;
  /** Fires once when the primary pointer stays down for `longPressDelay` ms (touch and
   *  mouse). The click that follows that press is suppressed. Keyboard and the plain
   *  click are unchanged, so the long-press action needs an equivalent menu or shortcut. */
  onLongPress?: (event: PointerEvent<HTMLButtonElement>) => void;
  /** Hold time for `onLongPress` in milliseconds. Default 500. */
  longPressDelay?: number;
  /** One-line label: text that does not fit ends in an ellipsis and the control may shrink
   *  (`min-width: 0`) inside a flex row. The clip sits on the control itself, so
   *  `tooltipWhen="overflow"` measures the same element. Replaces `className="truncate"`. */
  truncate?: boolean;
  /** Label line height; unset keeps the control's own. `none` 1, `tight` 1.25, `snug` 1.375,
   *  `normal` 1.5, `relaxed` 1.625, `inherit` the surrounding line height. Replaces
   *  `leading-*` classes. */
  leading?: TextLeading;
  /** Label size; unset keeps the control size. Use for text actions, not hit geometry. */
  textSize?: TextRoles["size"];
  /** Label ink; unset keeps the intent and interaction ink. */
  textTone?: TextRoles["tone"];
  /** Label weight; unset keeps the control weight. */
  weight?: TextRoles["weight"];
  /** Maximum visible label lines; unset leaves wrapping unchanged. Full text stays accessible. */
  lines?: number;
};

export type ButtonProps = CommonButtonProps &
  ({ iconOnly: true; label: string } | { iconOnly?: false; label?: string });

/** Shared native presentation for DOM-owned composites such as CodeMirror panels. */
export function nativeButtonPresentation({
  variant = "ghost",
  size = "sm",
  iconOnly = false,
}: {
  variant?: "ghost" | "secondary";
  size?: ButtonSize;
  iconOnly?: boolean;
} = {}) {
  return {
    className: [
      arcStyles.button,
      arcStyles[variant],
      arcStyles[size],
      "bycoda-arc",
      styles.control,
      styles[variant],
      iconOnly ? styles.iconOnly : "",
    ]
      .filter(Boolean)
      .join(" "),
    "data-button-variant": variant,
    "data-button-hierarchy": variant,
    "data-button-tone": "neutral",
    "data-button-size": size,
  };
}

const isTrue = (value: unknown) => value === true || value === "true";

/**
 * The one action control: variants `primary`, `secondary` (default), `ghost`, `link`, `item`, `tab` and `chip` (quiet compact icon plus readable value for machine, project, checkout, branch and model pickers: no border or fill until hover), with tone, size, icons, `loading` and `pressed` toggle state. It owns focus ring, hit area, tooltip (`tooltip`, `shortcut`, `disabledReason`), stable width across label changes and long-press.
 * Icon-only buttons need `iconOnly` and a `label` (accessible name; no tooltip unless `tooltip`, `shortcut` or `tooltipDetails` is passed).
 * While `loading`, a text action shows a start spinner beside its label, or beside `loadingLabel` ("Saving…") when given; its width is reserved at rest. The pending action is the progress indicator: show no separate saving notice, badge or card for it.
 * For confirmed async results, set `success` and translated `successLabel`; the action owns its check, label and announcement. At rest the button shows only its label (no reserved icon slot); the confirmed width, check included, is reserved inside the label. Clear success when its draft or target changes.
 * @group actions
 * @use Any click that runs an action, opens something or navigates. Use variant="chip" for a compact icon and readable value. Give icon-only actions an accessible name and reserve tooltips for shortcuts, reasons or details. Use padding roles and reserveEndAction for row geometry; controlHeight and controlMinHeight preserve content and density.
 * Default is variant="secondary" size="sm"; toolbar and icon-only actions pass variant="ghost", a destructive action is tone="danger". Size md has one caller and lg none: use sm or xs.
 * @avoid Choosing between modes: SegmentedControl or RadioGroup. Navigation to an external page: Button variant="link" with openExternal. Icon action inside a row/tab host: InlineAction. Joined related actions: ButtonGroup.
 */
export function Button({
  variant = "secondary",
  stretch = false,
  tone,
  size = "sm",
  shape = "default",
  padding,
  reserveEndAction,
  iconTarget,
  touchTarget,
  hoverUnderline,
  textDecoration,
  frame,
  controlHeight,
  controlMinHeight,
  type = "button",
  selected,
  selectionIndicator,
  loading: loadingProp,
  loadingLabel,
  success = false,
  successLabel,
  stableWidth,
  reserveLabels,
  iconOnly = false,
  label,
  tooltip,
  tooltipWhen = "always",
  tooltipDetails,
  tooltipVariant,
  tooltipSide = "bottom",
  tooltipAlign,
  tooltipWide,
  tooltipOn = "always",
  shortcut,
  disabledReason,
  startIcon,
  endIcon,
  iconSize,
  badge,
  trailing,
  collapseLabel,
  revealLabel = false,
  fullWidth = false,
  motion = "auto",
  layout,
  align,
  inset = false,
  pressed,
  expanded,
  chevron = "end",
  opens = "down",
  restingIcon,
  onLongPress,
  longPressDelay = 500,
  truncate = false,
  leading,
  textSize,
  textTone,
  weight,
  lines,
  className,
  children,
  disabled,
  onClick,
  onClickCapture,
  onPointerDown,
  onPointerDownCapture,
  onMouseDown,
  onKeyDown,
  onKeyDownCapture,
  onDrag,
  onDragStart,
  onDragEnd,
  onAnimationStart,
  ...props
}: ButtonProps) {
  const loading = loadingProp ?? false;
  const confirmed = success && !!successLabel && !loading;
  // A text action keeps saying what it does while pending (Arc ActionButton): the spinner takes
  // the start slot and the label, or the pending text ("Saving…") when given, stays readable.
  // Only icon-only, item, tab, media and composite-content actions fall back to a centered spinner.
  const canShowPending =
    loadingProp !== undefined &&
    !iconOnly &&
    variant !== "item" &&
    variant !== "tab" &&
    layout !== "media" &&
    (loadingLabel != null || typeof children === "string" || typeof children === "number");
  const pendingText = loading && canShowPending;
  const pendingLabel = loadingLabel ?? children;
  const contentLabel = pendingText ? pendingLabel : confirmed ? successLabel : children;
  // With a start icon the check replaces it in the same slot. Without one nothing is reserved
  // at rest: the check overlays the start of the label, inside the width the success ghost
  // reserves (icon included), so completion never shifts neighbouring actions.
  const overlayCheck = confirmed && startIcon == null;
  const overlaySpinner = pendingText && startIcon == null;
  const leadingIcon = confirmed && startIcon != null ? <Check className="icon-sm" /> : startIcon;
  const canCollapseLabel = collapseLabel === "container" && startIcon != null && !iconOnly;
  const [announcerMounted, setAnnouncerMounted] = useState(false);
  if (confirmed && !announcerMounted) setAnnouncerMounted(true);
  const stateLabels = [
    ...(successLabel ? [successLabel] : []),
    // Reserve the pending text with its spinner up front so pressing never widens the action.
    ...(canShowPending && startIcon == null ? [String(pendingLabel)] : []),
    ...(canShowPending && startIcon != null && loadingLabel ? [loadingLabel] : []),
  ];
  const reservedLabels = stateLabels.length
    ? [...(reserveLabels ?? []), ...stateLabels]
    : reserveLabels;
  const labelMeasure = useRef<HTMLSpanElement>(null);
  const [labelWidth, setLabelWidth] = useState(0);
  const reserveLabel = stableWidth ?? (loadingProp !== undefined || !!reservedLabels?.length);
  const labelMeasured = typeof contentLabel === "string" || typeof contentLabel === "number";
  // The current label is always the rendered (and accessible) text. Width stays stable by
  // retaining the widest measured label, so idle/pending/retry texts never shrink the control.
  // Keyed on whether the measured span exists, not on the label itself: the ResizeObserver
  // reports every text change, and JSX children no longer re-create the observer each render.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- observes the label node to reserve the widest measured width
  useLayoutEffect(() => {
    const node = labelMeasure.current;
    if (!reserveLabel || !node) return;
    const measure = () => {
      // Under CSS zoom the rect is in zoomed pixels while min-inline-size is in local ones, so
      // feeding it back unscaled doubles the reservation on every observer tick.
      const rect = node.getBoundingClientRect().width;
      const zoom = node.offsetWidth ? Math.round((rect / node.offsetWidth) * 20) / 20 : 1;
      const width = rect / (zoom || 1);
      setLabelWidth((previous) => Math.max(previous, width));
    };
    // No read here: the observer's first entry arrives after layout, and until then the label
    // already has its natural width. A read in this effect forces a layout per mounted button.
    return observeResize(node, measure);
  }, [labelMeasured, reserveLabel]);
  const longPress = useRef<{
    timer: number;
    x: number;
    y: number;
    fired: boolean;
  } | null>(null);
  const clearLongPress = () => {
    const current = longPress.current;
    if (current) window.clearTimeout(current.timer);
    return current;
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- clears the pending pointer timer when the button unmounts
  useEffect(() => () => void clearLongPress(), []);
  const insetText = inset === "text";
  // Chips and window caption controls use ghost interaction roles; outline keeps secondary's.
  const hierarchy =
    variant === "chip" || variant === "caption"
      ? "ghost"
      : variant === "outline"
        ? "secondary"
        : variant;
  const resolvedTone: ButtonTone = tone ?? "neutral";
  const structural = variant === "item" || variant === "tab";
  // A text action with a start icon swaps that icon for the spinner in the same slot.
  // Without an icon nothing is reserved at rest (no empty gap); while pending, the
  // label keeps its width and accessible name under a centered spinner instead.
  const inlineProgress =
    loadingProp !== undefined &&
    leadingIcon != null &&
    !iconOnly &&
    !structural &&
    layout !== "media";
  // Only an action that cannot show its pending text hides the label under a centered spinner.
  const centeredSpinner = loading && !inlineProgress && !pendingText;
  const native =
    structural ||
    variant === "caption" ||
    variant === "link" ||
    motion === "none" ||
    !!(
      props.draggable ||
      onDrag ||
      onDragStart ||
      onDragEnd ||
      onAnimationStart ||
      props.onDragEnter ||
      props.onDragLeave ||
      props.onDragOver ||
      props.onDrop
    );
  // A disabled control with a reason stays focusable so keyboard users reach the reason.
  const explained = !!disabled && !!disabledReason;
  const blocked = !!disabled || loading || isTrue(props["aria-disabled"]);
  const active =
    selected ??
    pressed ??
    (isTrue(props["aria-selected"]) ||
      isTrue(props["aria-pressed"]) ||
      isTrue(props["aria-checked"]) ||
      isTrue(props["aria-current"]) ||
      props["aria-current"] === "page");
  const arcVariant: ArcButtonVariant =
    hierarchy === "link" || hierarchy === "item" || hierarchy === "tab" ? "ghost" : hierarchy;
  const classes = [
    "bycoda-arc",
    styles.control,
    styles[hierarchy],
    iconOnly ? styles.iconOnly : "",
    stretch ? styles.stretch : "",
    inset ? styles.inset : "",
    insetText ? styles.insetText : "",
    inset === "bare" ? styles.insetBare : "",
    fullWidth ? styles.fullWidth : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  // Label roles only when a caller sets one: a plain Button keeps its attributes and classes.
  const { className: typedClasses, ...typeData } = textAttributes(
    { size: textSize, tone: textTone, weight, truncate, leading },
    classes,
  );
  const typed =
    truncate || leading !== undefined || !!textSize || !!textTone || !!weight || !!lines;
  const controlClasses = typed ? typedClasses : classes;
  // Handlers that touch `longPress` call `swallow` inline instead of going through `guard`:
  // the compiler treats a closure passed to a render-time call as render code, which made
  // its ref read look like a render-phase access and left the whole Button uncompiled.
  const swallow = (event: SyntheticEvent) => {
    if (!blocked) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };
  const guard =
    <E extends SyntheticEvent>(handler?: (event: E) => void) =>
    (event: E) => {
      if (swallow(event)) return;
      handler?.(event);
    };
  // Tooltip: one shared hint for `title`, `tooltip` and `shortcut`. The accessible name
  // (`label`) is separate: an icon-only button shows a hint only when the caller adds a
  // tooltip, shortcut or details (the shortcut hint then leads with the label), or reveals
  // its label. `title=""` is an explicit "no tooltip" (an outer Tooltip owns the hint).
  const suppressed = props.title === "";
  const tooltipText = suppressed
    ? undefined
    : props.title ||
      tooltip ||
      (revealLabel || (iconOnly && (shortcut || tooltipDetails?.length)) ? label : undefined);
  const reason = explained && !suppressed ? disabledReason : undefined;
  const hintLabel = tooltipText ?? reason;
  const hintDetails = suppressed
    ? undefined
    : reason && tooltipText
      ? [...(tooltipDetails ?? []), reason]
      : tooltipDetails;
  const hintShortcut = suppressed ? null : shortcut;
  const hint = useTooltip({
    when: reason ? "always" : tooltipWhen,
    label: hintLabel,
    details: hintDetails,
    shortcut: hintShortcut,
    side: tooltipSide,
    align: tooltipAlign,
    variant: tooltipVariant,
    wide: tooltipWide,
    describe: false,
  });
  const accessibleName =
    loading && loadingLabel
      ? loadingLabel
      : confirmed
        ? successLabel
        : (props["aria-label"] ?? label);
  // Do not describe a control with a hint that only repeats its accessible name.
  const describes =
    hint.open && !(hintLabel === accessibleName && !hintShortcut && !hintDetails?.length);
  const guardKey = (handler: typeof onKeyDown) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape") hint.hide();
    if (blocked && (event.key === "Enter" || event.key === " " || event.key === "Spacebar")) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    handler?.(event);
  };
  const attributes = {
    ...props,
    "data-tooltip-owner": hintLabel || hintShortcut || hintDetails?.length ? "" : undefined,
    type,
    // Pending is already guarded and aria-disabled. Keep the initiating control
    // focusable even when its owner also passes disabled={pending}; the same holds for a
    // disabled control that explains why (`disabledReason`).
    disabled: loading || explained ? undefined : disabled,
    // Never the native OS bubble: the shared Tooltip shows this text.
    title: undefined,
    "aria-describedby":
      [props["aria-describedby"], describes ? hint.id : undefined].filter(Boolean).join(" ") ||
      undefined,
    // The reason stays announced while the hint is closed.
    "aria-description": props["aria-description"] ?? (reason && !describes ? reason : undefined),
    "aria-label": accessibleName,
    "aria-busy": loading || props["aria-busy"] || undefined,
    "aria-pressed": props["aria-pressed"] ?? pressed,
    // An explicit aria-expanded wins, including undefined (a native menu owns that state).
    "aria-expanded": "aria-expanded" in props ? props["aria-expanded"] : expanded,
    "aria-disabled": blocked || props["aria-disabled"] || undefined,
    "data-disabled": explained || undefined,
    "data-button-variant": variant,
    "data-button-hierarchy": hierarchy,
    "data-button-tone": resolvedTone,
    "data-button-shape": shape,
    "data-button-selected": active || undefined,
    "data-selection-indicator": selectionIndicator,
    "data-button-loading": loading || undefined,
    "data-button-structural": structural || undefined,
    "data-button-layout":
      structural || variant === "link" || layout === "media" ? layout : undefined,
    "data-button-size": size,
    "data-reserve-end-action": reserveEndAction,
    "data-icon-target": iconTarget,
    "data-touch-target": touchTarget,
    "data-button-hover-underline": hoverUnderline || undefined,
    "data-button-text-decoration": textDecoration,
    "data-button-frame": frame,
    "data-control-height": controlHeight,
    "data-control-min-height": controlMinHeight,
    "data-button-reveal-label": revealLabel || undefined,
    "data-button-collapse-label": canCollapseLabel || undefined,
    "data-button-badged": badge != null || undefined,
    // Any explicit alignment is authoritative over structural (item/tab) defaults.
    "data-button-align": align,
    // Not `data-size`/`data-tone`: the control owns those roles through its own attributes.
    "data-size": textSize,
    "data-tone": textTone,
    "data-weight": weight,
    "data-lines": lines || undefined,
    style: {
      ...props.style,
      ...(iconSize ? { "--button-icon-size": `var(--ui-icon-${iconSize})` } : {}),
      ...controlPaddingStyle(padding),
      ...(reserveEndAction
        ? {
            paddingInlineEnd: `var(--control-padding-end, ${reserveEndAction === "inline" ? "calc(var(--space-1) * 7)" : reserveEndAction === "interaction" ? "var(--button-interaction-end, 0px)" : "var(--ui-control-height-compact)"})`,
          }
        : {}),
      ...(lines ? { "--clamp-lines": lines } : {}),
    } as import("react").CSSProperties,
    "data-truncate": typed ? typeData["data-truncate"] : undefined,
    "data-leading": typed ? leading : undefined,
    // Controls that do not scale on press (native renderer, popup anchors) step their tone instead.
    "data-button-press": native ? "tone" : undefined,
    onClick: guard((event: MouseEvent<HTMLButtonElement>) => {
      hint.hide();
      onClick?.(event);
    }),
    onClickCapture: (event: MouseEvent<HTMLButtonElement>) => {
      if (swallow(event)) return;
      // The press that already ran its long-press action must not also activate.
      if (longPress.current?.fired) {
        longPress.current = null;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      onClickCapture?.(event);
    },
    onPointerEnter: (event: PointerEvent<HTMLButtonElement>) => {
      props.onPointerEnter?.(event);
      if (tooltipOn !== "focus") hint.trigger.onPointerEnter(event);
    },
    onPointerLeave: (event: PointerEvent<HTMLButtonElement>) => {
      props.onPointerLeave?.(event);
      hint.trigger.onPointerLeave();
    },
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (swallow(event)) return;
      clearLongPress();
      longPress.current = null;
      if (onLongPress && event.isPrimary && event.button === 0) {
        const target = event;
        const state = {
          timer: 0,
          x: event.clientX,
          y: event.clientY,
          fired: false,
        };
        state.timer = window.setTimeout(() => {
          state.fired = true;
          onLongPress(target);
        }, longPressDelay);
        longPress.current = state;
      }
      onPointerDown?.(event);
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      const current = longPress.current;
      if (
        current &&
        !current.fired &&
        Math.hypot(event.clientX - current.x, event.clientY - current.y) > 8
      ) {
        window.clearTimeout(current.timer);
        longPress.current = null;
      }
      props.onPointerMove?.(event);
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      const current = longPress.current;
      if (current && !current.fired) {
        window.clearTimeout(current.timer);
        longPress.current = null;
      } else if (current) {
        // Keep the fired mark just long enough to swallow the click that follows.
        window.setTimeout(() => {
          if (longPress.current === current) longPress.current = null;
        }, 100);
      }
      props.onPointerUp?.(event);
    },
    onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => {
      clearLongPress();
      longPress.current = null;
      props.onPointerCancel?.(event);
    },
    onFocus: (event: FocusEvent<HTMLButtonElement>) => {
      props.onFocus?.(event);
      if (!event.defaultPrevented && event.target === event.currentTarget)
        hint.trigger.onFocus(event);
    },
    onBlur: (event: FocusEvent<HTMLButtonElement>) => {
      hint.hide();
      props.onBlur?.(event);
    },
    onPointerDownCapture: (event: PointerEvent<HTMLButtonElement>) => {
      // A press closes the hint even when the control is blocked and swallows the press.
      hint.hide();
      guard(onPointerDownCapture)(event);
    },
    onMouseDown: guard(onMouseDown),
    onKeyDown: guardKey(onKeyDown),
    onKeyDownCapture: guardKey(onKeyDownCapture),
    onKeyUp: guardKey(props.onKeyUp),
    onDoubleClick: guard(props.onDoubleClick),
    onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
      if (swallow(event)) return;
      // Touch long-press raises the context menu; the long-press action replaces it.
      if (longPress.current?.fired) {
        event.preventDefault();
        return;
      }
      props.onContextMenu?.(event);
    },
    onDragEnter: guard(props.onDragEnter),
    onDragLeave: props.onDragLeave,
    onDragOver: guard(props.onDragOver),
    onDrop: guard(props.onDrop),
  };
  const iconChevron = iconOnly && children == null && startIcon == null;
  const startChevron =
    expanded !== undefined &&
    endIcon == null &&
    (chevron === "start" || (iconChevron && opens === "down"));
  const EndChevron = opens === "up" ? ChevronUp : ChevronDown;
  const swapMotion = motionAttributes(
    { transition: "transform", duration: "standard", easing: "rise" },
    `icon-sm ${expanded ? "rotate-90" : ""}`,
  );
  const content = (
    <>
      {startChevron ? (
        restingIcon != null ? (
          <span className={`${styles.icon} ${styles.swapIcon}`} aria-hidden="true">
            <span
              data-button-resting-icon=""
              {...actionContentAttributes({ phase: "rest" }, "contents")}
            >
              {restingIcon}
            </span>
            <ChevronRight
              data-button-chevron=""
              {...swapMotion}
              {...actionContentAttributes({ phase: "interaction" }, swapMotion.className)}
            />
          </span>
        ) : (
          <span className={styles.icon} aria-hidden="true">
            <ChevronRight
              data-button-chevron=""
              {...motionAttributes(
                { transition: "transform", duration: "standard" },
                expanded ? "rotate-90" : "",
              )}
            />
          </span>
        )
      ) : null}
      {inlineProgress ? (
        <span
          className={styles.progressIcon}
          data-pending={loading || undefined}
          aria-hidden="true"
        >
          {leadingIcon != null ? <span className={styles.icon}>{leadingIcon}</span> : null}
          <span hidden={!loading} className={`${arcStyles.spinner} ${styles.progressSpinner}`} />
        </span>
      ) : leadingIcon != null ? (
        <span className={styles.icon} aria-hidden="true">
          {leadingIcon}
        </span>
      ) : null}
      {labelMeasured ? (
        <span
          className={styles.label}
          data-label-reserved={reserveLabel || undefined}
          data-label-ghosts={reservedLabels?.length ? "" : undefined}
          style={reserveLabel ? { minInlineSize: labelWidth } : undefined}
        >
          <span
            ref={labelMeasure}
            className={styles.stableLabel}
            data-confirm-icon={overlayCheck || overlaySpinner || undefined}
          >
            {overlayCheck ? (
              <span className={styles.confirmIcon} aria-hidden="true">
                <Check className="icon-sm" />
              </span>
            ) : overlaySpinner ? (
              <span className={styles.confirmIcon} aria-hidden="true">
                <span className={`${arcStyles.spinner} ${styles.pendingSpinner}`} />
              </span>
            ) : null}
            {contentLabel}
          </span>
          {reservedLabels?.map((text, index) => (
            <span
              key={index}
              className={styles.labelGhost}
              data-reserve={text}
              data-reserve-icon={startIcon == null && stateLabels.includes(text) ? "" : undefined}
              aria-hidden="true"
            />
          ))}
        </span>
      ) : canCollapseLabel ? (
        <span className={styles.label}>{contentLabel}</span>
      ) : (
        contentLabel
      )}
      {endIcon != null || (expanded !== undefined && !startChevron) ? (
        <span className={styles.icon} aria-hidden="true">
          {endIcon ?? (
            <EndChevron
              {...motionAttributes(
                { transition: "transform", duration: "standard" },
                expanded ? "rotate-180" : "",
              )}
            />
          )}
        </span>
      ) : null}
      {trailing != null ? <span className={styles.trailing}>{trailing}</span> : null}
    </>
  );
  const withHint = (control: ReactNode) => (
    <>
      {control}
      {hint.tooltip}
      {announcerMounted ? (
        <LiveText text={confirmed ? successLabel! : ""} className="sr-only" />
      ) : null}
    </>
  );
  const badgeSlot =
    badge == null ? null : (
      <span className={styles.badge} aria-hidden="true">
        {badge}
      </span>
    );
  if (native) {
    return withHint(
      <button
        {...attributes}
        className={[arcStyles.button, arcStyles[arcVariant], arcStyles[size], controlClasses].join(
          " ",
        )}
        onDrag={guard(onDrag)}
        onDragStart={guard(onDragStart)}
        onDragEnd={onDragEnd}
        onAnimationStart={onAnimationStart}
        draggable={blocked ? false : props.draggable}
      >
        {structural ? (
          content
        ) : (
          <span
            className={[
              arcStyles.labelSlot,
              styles.nativeContent,
              centeredSpinner ? arcStyles.loadingLabel : "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            {content}
          </span>
        )}
        {centeredSpinner ? (
          <span
            className={structural ? styles.structuralLoader : arcStyles.loader}
            aria-hidden="true"
          >
            <span className={arcStyles.spinner} />
          </span>
        ) : null}
        {badgeSlot}
      </button>,
    );
  }
  return withHint(
    <ArcButton
      {...attributes}
      variant={arcVariant}
      size={size}
      loading={centeredSpinner}
      overlay={badgeSlot}
      className={controlClasses}
    >
      {content}
    </ArcButton>,
  );
}
