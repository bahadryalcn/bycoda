import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { useStableCallback } from "../hooks/useStableCallback";
import { useT } from "../i18n";
import { observeResize } from "../lib/observeResize";
import { elapsedSince, monotonicNow } from "../lib/time/timestamps";
import { ToastStackCard, useToastStackItem } from "./arc/toast-stack/toast-stack";
import { Button } from "./Button";
import { ErrorDetails } from "./ErrorDetails";
import { resolveErrorPresentation, sameErrorText } from "./errorPresentation";
import { X } from "./icons";
import { NoticeButton, type NoticeAction } from "./Notice";
import { Progress } from "./Progress";

export type ToastTone = "neutral" | "info" | "success" | "warning" | "danger";

/** The longest finite toast time: ten seconds of focused window time for an error without an action. */
export const TOAST_VISIBLE_MS = 10_000;

/**
 * Default visible time by tone: confirmations are short, a warning needs a longer read, an error
 * stays long enough to act on, any notice with an action keeps the full time, and an error that
 * offers an action never expires on its own.
 */
export function toastDurationMs(tone: ToastTone, hasAction: boolean): number | null {
  if (tone === "danger") return hasAction ? null : TOAST_VISIBLE_MS;
  // A notice that offers an action keeps the full read-and-act time whatever its tone.
  if (hasAction) return TOAST_VISIBLE_MS;
  if (tone === "warning") return 8_000;
  return 5_000;
}

/**
 * Expires after `durationMs` of visible, unattended time: hover, focus inside, `paused` and a
 * hidden document or unfocused window hold the timer and resume only the remaining time.
 * `null` never expires.
 */
export function useAutoDismiss(
  surface: { current: HTMLElement | null },
  {
    durationMs,
    paused,
    onExpire,
    resetKey,
  }: {
    durationMs: number | null;
    /** An operation that cannot be interrupted, or an open stack; the notice waits. */
    paused?: boolean;
    onExpire: () => void;
    /** A new message restarts the timer; parent rerenders do not. */
    resetKey?: unknown;
  },
) {
  const expire = useStableCallback(onExpire);
  const budget = useRef<{
    key: unknown;
    durationMs: number;
    left: number;
    hovered: boolean;
  } | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- runs the expiry timer and its hover, focus and window listeners
  useEffect(() => {
    const node = surface.current;
    if (!node || durationMs === null) {
      budget.current = null;
      return;
    }
    // A new message or duration restarts the countdown; a pause keeps what is left of it.
    const kept = budget.current;
    const current =
      kept && kept.key === resetKey && kept.durationMs === durationMs
        ? kept
        : { key: resetKey, durationMs, left: durationMs, hovered: kept?.hovered ?? false };
    budget.current = current;
    let started = 0;
    let timer: number | undefined;
    // The pointer state outlives a pause, which restarts this effect without a pointer event.
    if (!current.hovered) current.hovered = node.matches(":hover");
    let focused = node.contains(document.activeElement);
    let windowFocused = document.hasFocus();
    const pause = () => {
      if (timer === undefined) return;
      window.clearTimeout(timer);
      timer = undefined;
      current.left = Math.max(0, current.left - elapsedSince(started));
    };
    const resume = () => {
      if (timer !== undefined || paused || current.hovered || focused) return;
      if (document.hidden || !windowFocused) return;
      started = monotonicNow();
      timer = window.setTimeout(() => {
        timer = undefined;
        expire();
      }, current.left);
    };
    const enter = () => {
      current.hovered = true;
      pause();
    };
    const leave = () => {
      current.hovered = false;
      resume();
    };
    const focus = () => {
      focused = true;
      pause();
    };
    const blur = (event: FocusEvent) => {
      if (event.relatedTarget instanceof Node && node.contains(event.relatedTarget)) return;
      focused = false;
      resume();
    };
    const visibility = () => {
      windowFocused = document.hasFocus();
      if (document.hidden) pause();
      else resume();
    };
    const windowFocus = () => {
      windowFocused = true;
      resume();
    };
    const windowBlur = () => {
      windowFocused = false;
      pause();
    };
    node.addEventListener("pointerenter", enter);
    node.addEventListener("pointerleave", leave);
    node.addEventListener("focusin", focus);
    node.addEventListener("focusout", blur);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("focus", windowFocus);
    window.addEventListener("blur", windowBlur);
    resume();
    return () => {
      pause();
      node.removeEventListener("pointerenter", enter);
      node.removeEventListener("pointerleave", leave);
      node.removeEventListener("focusin", focus);
      node.removeEventListener("focusout", blur);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("focus", windowFocus);
      window.removeEventListener("blur", windowBlur);
    };
  }, [surface, durationMs, paused, resetKey, expire]);
}

export type ToastAction = NoticeAction;

export type ToastContentProps = {
  /** Primary text. With `title`, it is the body under the heading. */
  message?: ReactNode;
  /** Optional custom leading icon replacing the default tone glyph (e.g. a brand badge); `null` drops it. */
  icon?: ReactNode;
  /** Optional source/origin eyebrow shown above the title (e.g. platform name and severity badge). */
  source?: ReactNode;
  title?: string;
  /** Tone drives the glyph, role and default duration (danger announces assertively); never colour alone. Required: choose it from the event, an error path is `danger`. */
  tone: ToastTone;
  /** How many times the same toast was shown while this one was visible; shown as "×N" from 2. */
  count?: number;
  /** Extra body, such as a list of rows. Rendered below the message. */
  children?: ReactNode;
  /** A list that spans the card edge to edge under the heading line; each row owns its padding. */
  rows?: ReactNode;
  /** One secondary action (Undo, Retry, Open), at the end of the row. */
  action?: ToastAction;
  /**
   * A click anywhere on the card also runs `action` (Open). Controls inside the card and text
   * selection keep their own behavior. The action button stays the keyboard and screen reader way
   * in, so never use this for an action that changes or deletes anything.
   */
  actionOnCardClick?: boolean;
  /** Additional structured actions under the message, such as "Update all" or Yes / Later / No. */
  actions?: NoticeAction[];
  /**
   * Raw text behind the failure. A plain reason within the prose budget shows in the card (up to
   * three lines); technical, longer or clipped text goes behind "Details" at the bottom end.
   * Hidden when empty or a repeat of the title or message.
   */
  detail?: string;
  /** Escape for one non-button control beside `actions`. */
  extra?: ReactNode;
  /**
   * Where `actions` sit. `"header"` (default) for actions about a list below, such as
   * "Update all"; `"footer"` for answers to a question the message asks (Yes / Later / No).
   */
  actionsPlacement?: "header" | "footer";
  /**
   * Progress from 0 to 1 with a visible label. Without a `value` the amount is unknown: a thin line
   * moves on the card's bottom edge, the label is its accessible name, and the card keeps its height.
   */
  progress?: { value?: number; label: string };
  /** Omit for a toast the owner removes itself (no dismiss control, no expiry). */
  onDismiss?: () => void;
  /** Disables the dismiss control (and pauses expiry) while an operation cannot be interrupted. */
  dismissDisabled?: boolean;
  /**
   * Auto-dismiss delay; defaults by tone (info and success 5 s, warning 8 s, error 10 s, an
   * error with an action never expires). `null` explicitly keeps the toast until dismissed.
   */
  durationMs?: number | null;
  /** Width of a self-positioned card. A corner stack has one width for every toast. */
  width?: "md" | "lg";
  "aria-label"?: string;
};

const WIDTH = {
  md: "w-[min(340px,calc(100vw-24px))]",
  lg: "w-[min(360px,calc(100vw-24px))]",
} as const;

/** The technical text worth showing: none when empty or when it repeats the title or message. */
export function toastDetail(
  detail: string | undefined,
  title: string | undefined,
  message: ReactNode,
): string | null {
  const text = detail?.trim();
  if (!text) return null;
  if (sameErrorText(text, title)) return null;
  if (typeof message === "string" && sameErrorText(text, message)) return null;
  return text;
}

/**
 * Whether the shown detail belongs behind Details: technical, longer than the prose budget or past
 * its lines. The heading (title, else message) is the one line above it, so a plain reason stays
 * readable in the card; a clamp overflow measured in the card moves it behind Details as well.
 */
function detailNeedsDisclosure(detail: string, heading: ReactNode): boolean {
  return (
    resolveErrorPresentation({ title: heading, detail, surface: "toast" }).disclosure !== undefined
  );
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (typeof ref === "function") ref(value);
  else if (ref) ref.current = value;
}

/**
 * The toast card without placement: floating surface, tone glyph, title, message, structured
 * actions, progress and dismiss, with auto-dismiss that pauses on hover, focus and an open stack.
 * `Toast` places it in a corner stack. Not public API: use Toast.
 * @group feedback
 * @use Card content inside the Toast stack and caller-positioned container notices (internal).
 * @avoid Queue placement: Toast. Inline feedback: InlineMessage. Use directly only in a caller-positioned ToastSlot.
 * @status internal
 * @arc toast-stack
 */
export function ToastCard({
  message,
  icon,
  source,
  title,
  tone,
  count,
  children,
  rows,
  action,
  actionOnCardClick = false,
  actions,
  detail,
  extra,
  actionsPlacement = "header",
  progress,
  onDismiss,
  dismissDisabled,
  durationMs: durationOption,
  width = "md",
  position = "relative",
  className,
  style,
  frameRef,
  "aria-label": ariaLabel,
}: ToastContentProps & {
  /** `relative` on its own; a self-positioned notice passes `fixed` or `absolute`. */
  position?: "relative" | "fixed" | "absolute";
  className?: string;
  style?: CSSProperties;
  frameRef?: Ref<HTMLDivElement>;
}) {
  const t = useT();
  const stack = useToastStackItem();
  const shownDetail = toastDetail(detail, title, message);
  // The text measured past three lines in this card; a new text is measured again.
  const [overflowed, setOverflowed] = useState<string | null>(null);
  const detailBehind =
    shownDetail !== null &&
    (detailNeedsDisclosure(shownDetail, title || message) || overflowed === shownDetail);
  const detailRef = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- measures the clamped inline text before paint and on resize; an overflow moves it behind Details
  useLayoutEffect(() => {
    const node = detailRef.current;
    if (!node || shownDetail === null) return;
    const check = () => {
      if (node.scrollHeight > node.clientHeight + 1) setOverflowed(shownDetail);
    };
    check();
    return observeResize(node, check);
  }, [shownDetail, detailBehind]);
  const detailTrigger =
    shownDetail !== null && detailBehind ? (
      <ErrorDetails
        title={title ?? (typeof message === "string" ? message : undefined)}
        detail={shownDetail}
      />
    ) : null;
  const hasActions = Boolean(actions?.length || extra);
  const durationMs =
    durationOption === undefined
      ? // A technical reason needs reading time, in the card or behind Details alike.
        toastDurationMs(tone, Boolean(action) || hasActions || shownDetail !== null)
      : durationOption;
  const surface = useRef<HTMLDivElement>(null);
  useAutoDismiss(surface, {
    durationMs: onDismiss ? durationMs : null,
    paused: dismissDisabled || stack?.paused,
    onExpire: () => onDismiss?.(),
    // A repeat of the same toast raises `count` and so restarts the countdown.
    resetKey: `${title ?? ""}\n${typeof message === "string" ? message : ""}\n${count ?? 1}`,
  });
  const actionButton = action ? <NoticeButton action={action} /> : null;
  const actionItems = (
    <>
      {actions?.map((item, index) => (
        // Labels can repeat (two "Retry" rows); position is the stable identity inside one card.
        <NoticeButton key={`${index}:${item.label}`} action={item} />
      ))}
      {extra}
    </>
  );
  const actionRow = (placement: "header" | "footer") =>
    hasActions && actionsPlacement === placement ? (
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {actionItems}
        {actionButton}
      </div>
    ) : null;
  // Details sits at the bottom end of the card, before the one action, below any footer answers.
  const detailRow = detailTrigger ? (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 text-ui-secondary">
      {hasActions && actionsPlacement === "footer" ? actionItems : null}
      {detailTrigger}
      {actionButton}
    </div>
  ) : null;
  const headerRow =
    detailTrigger && hasActions && actionsPlacement === "header" ? (
      <div className="flex min-w-0 flex-wrap items-center gap-2">{actionItems}</div>
    ) : detailTrigger ? null : (
      actionRow("header")
    );
  const cardAction = actionOnCardClick && !action?.pending && !action?.disabled ? action : null;
  const hasBody = Boolean(
    children || progress?.value !== undefined || (hasActions && actionsPlacement === "header"),
  );
  // The card is the announced region and the hover/focus timer surface in one element.
  return (
    <ToastStackCard
      ref={(node) => {
        surface.current = node;
        assignRef(frameRef, node);
      }}
      tone={tone}
      count={count}
      // The dismiss control stays visible on any notice that does not expire by itself.
      closeAlways={durationMs === null}
      icon={icon}
      source={source}
      title={title}
      description={
        progress && progress.value === undefined ? (
          <>
            {message}
            {/* Positioned by the card, so starting or ending the work never changes its height. */}
            <Progress
              compact
              aria-label={progress.label}
              className="absolute inset-x-0 bottom-0"
              style={{ "--progress-track-size": "2px" } as CSSProperties}
            />
          </>
        ) : (
          message
        )
      }
      detail={
        shownDetail !== null && !detailBehind ? (
          <span ref={detailRef} className="line-clamp-3 select-text">
            {shownDetail}
          </span>
        ) : null
      }
      action={hasActions || detailTrigger ? null : actionButton}
      footer={
        detailRow ?? actionRow("footer") ?? (rows ? <div data-toast-rows="">{rows}</div> : null)
      }
      close={
        onDismiss ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Dismiss notice")}
            disabled={dismissDisabled}
            onClick={onDismiss}
          >
            <X className="icon-md" aria-hidden />
          </Button>
        ) : null
      }
      aria-label={ariaLabel}
      onClick={
        cardAction
          ? (event) => {
              const target = event.target;
              // React also bubbles clicks from a popup the card opened, such as Details.
              if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
              if (target.closest("button, a") || window.getSelection()?.toString()) return;
              cardAction.onClick();
            }
          : undefined
      }
      style={style}
      className={[
        stack ? null : position,
        stack ? null : WIDTH[width],
        cardAction ? "cursor-pointer" : null,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {hasBody ? (
        <>
          {headerRow}
          {children}
          {progress?.value !== undefined ? (
            <Progress compact value={progress.value * 100} max={100} label={progress.label} />
          ) : null}
        </>
      ) : null}
    </ToastStackCard>
  );
}
