import { surfaceAttributes, type SurfaceAppearance } from "./Surface";
import { Badge } from "./Badge";
import {
  type ComponentPropsWithRef,
  type MouseEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ChevronRight } from "./icons";
import { optionalTextAttributes, type TextSize, type TextTone, type TextRoles } from "./Text";
import styles from "./Disclosure.module.css";

const NATIVE_ACTIVATABLE = 'a[href],button,input,label,select,textarea,[role="button"]';

export type DisclosureProps = Omit<ComponentPropsWithRef<"details">, "children" | "onToggle"> & {
  /** Use accent ink on hover and press for an annotation disclosure. */
  interactionTone?: "accent";
  /** The always-visible row label. */
  summary: ReactNode;
  /**
   * Trailing actions in the summary row: buttons and links only (no inputs, labels or plain text).
   * Clicks inside never toggle the disclosure.
   */
  summaryActions?: ReactNode;
  /** Quiet count after the label (items inside). */
  count?: number | null;
  /** Accessible context for the count, such as "4 conversations". */
  countLabel?: string;
  /** Largest count shown as a number; above it the badge reads `max+`. Defaults to 99; the accessible name keeps the real number. */
  countMax?: number;
  /** Controlled open state; pair with `onOpenChange`. */
  open?: boolean;
  /** Initial open state when uncontrolled. */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /**
   * `plain` inline text-level, `compact` for quiet form detail, `row` list-row height,
   * `card` framed like `Surface variant="card"`,
   * `step` one transcript line (24px, follows density): the whole row toggles (icon, label, gaps,
   * chevron), the chevron is always visible in the chrome ink and turns when open, hover washes the
   * row but an open row keeps no wash, the body opens below. Hover and focus stay within the row.
   * Put at most two icon
   * buttons in `summaryActions` (open in panel, stop); they act alone and never toggle. Use
   * `chevron="end"` and `collapsible={false}` for a row with nothing to open. Mount the body only
   * while `open` to keep long lists cheap.
   */
  variant?: "plain" | "compact" | "row" | "card" | "step";
  /** Accessible name for the summary row when the visible label is truncated or an icon. */
  summaryLabel?: string;
  size?: "sm" | "md";
  /** Summary text size; independent of row size. */
  textSize?: TextSize;
  /** Summary ink and weight; unset preserves existing styling. */
  tone?: TextTone;
  weight?: TextRoles["weight"];
  /** Line height role; `inherit` keeps the surrounding line height. */
  leading?: TextRoles["leading"];
  /** Side of the summary row that carries the chevron (`inline` sits right after the label). */
  chevron?: "start" | "end" | "inline";
  /**
   * `false` renders the same row geometry as a static `div`: no chevron, no toggle, no body.
   * For a row with nothing to open (a tool step without a result, a live status line); `role` and
   * `aria-live` pass through. `open`, `name`, `ref` and `bodyDividers` are ignored.
   */
  collapsible?: boolean;
  /** Shared `name` makes sibling disclosures exclusive (native accordion). */
  name?: string;
  children?: ReactNode;
  /** Hairlines between the existing body children; no wrapper or mount change. */
  bodyDividers?: SurfaceAppearance["dividers"];
  /** The summary text changes while work runs and is announced politely (a status row, an activity fold). A static row (`collapsible={false}`) becomes a status region; an openable one sets `aria-live="polite"`. Never hand-write `role`/`aria-live` on a Disclosure. */
  live?: boolean;
};

/**
 * Native details/summary disclosure: chevron, label, optional count and trailing actions,
 * and a body that stays mounted while closed (drafts survive, find-in-page works).
 * Owns summary row height, body spacing, focus ring and the card frame.
 * @group layout
 * @use Show or hide supporting detail inside a page or dialog.
 * @avoid Switching views: Tabs. Group heading over a list: SectionLabel collapsible. One hint: Popover or InfoPopover. Static grouped content: Surface.
 * @replaces details summary
 *
 * @example
 * <Disclosure summary={t("Details")} count={items.length}>{body}</Disclosure>
 */
export function Disclosure({
  interactionTone,
  summary,
  summaryActions,
  count,
  countLabel,
  countMax,
  open,
  defaultOpen,
  onOpenChange,
  variant = "plain",
  summaryLabel,
  size: sizeProp,
  textSize: textSizeProp,
  tone: toneProp,
  weight,
  leading,
  chevron = "start",
  collapsible = true,
  name,
  className,
  children,
  bodyDividers,
  live,
  ref,
  ...props
}: DisclosureProps) {
  const compact = variant === "compact";
  const size = sizeProp ?? (compact ? "sm" : "md");
  const textSize = textSizeProp ?? (compact ? "caption" : undefined);
  const tone = toneProp ?? (compact ? "muted" : undefined);
  const innerRef = useRef<HTMLDetailsElement | null>(null);
  const controlled = open !== undefined;
  const [tick, reassert] = useState(0);

  // Controlled: the DOM follows `open` after every render, so a native toggle the parent ignores
  // (it never changes the prop) snaps back instead of leaving the element out of sync. It runs on
  // a prop change or an ignored toggle only: an unrelated render between a click and its async
  // toggle event must not close a row the owner just opened.
  useLayoutEffect(() => {
    const el = innerRef.current;
    if (el && controlled && el.open !== open) el.open = open;
  }, [controlled, open, tick]);

  const setRef = (el: HTMLDetailsElement | null) => {
    innerRef.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };
  const bodyId = useId();
  const hasCount = count !== null && count !== undefined;
  // A click on the summary toggles the details. Buttons and links inside the actions slot have
  // their own activation behavior, so the toggle is skipped for them; anything else (the slot's
  // gaps) is cancelled so it never toggles.
  const guardActions = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("[data-disclosure-actions]")) return;
    event.stopPropagation();
    if (!target.closest(NATIVE_ACTIVATABLE)) event.preventDefault();
  };
  const mark = (
    <span className={styles.chevron} aria-hidden="true">
      <ChevronRight />
    </span>
  );

  const labelNode = (
    <span
      {...optionalTextAttributes(
        { size: textSize ?? (weight ? "inherit" : undefined), tone, weight, leading },
        styles.label,
      )}
    >
      {summary}
    </span>
  );
  const countNode = hasCount ? (
    <Badge variant="count" size="xs" label={countLabel} max={countMax} className={styles.count}>
      {count}
    </Badge>
  ) : null;
  const actionsNode =
    summaryActions != null ? (
      <span className={styles.actions} data-no-drag="" data-disclosure-actions="">
        {summaryActions}
      </span>
    ) : null;

  if (!collapsible) {
    return (
      <div
        {...(props as ComponentPropsWithRef<"div">)}
        role={live ? "status" : props.role}
        aria-label={summaryLabel}
        data-variant={variant}
        data-size={size}
        className={[styles.static, className].filter(Boolean).join(" ")}
      >
        {labelNode}
        {countNode}
        {actionsNode}
      </div>
    );
  }

  return (
    <details
      {...props}
      aria-live={live ? "polite" : props["aria-live"]}
      ref={setRef}
      name={name}
      open={controlled ? open : defaultOpen}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (!controlled) {
          onOpenChange?.(next);
          return;
        }
        if (next === open) return;
        onOpenChange?.(next);
        reassert((count) => count + 1);
      }}
      data-variant={variant}
      data-interaction-tone={interactionTone}
      data-size={size}
      data-chevron={chevron}
      className={[styles.root, className].filter(Boolean).join(" ")}
    >
      <summary
        className={styles.summary}
        onClick={guardActions}
        aria-label={summaryLabel}
        aria-expanded={controlled ? open : undefined}
        aria-controls={controlled ? bodyId : undefined}
      >
        {chevron === "start" ? mark : null}
        {labelNode}
        {countNode}
        {actionsNode}
        {chevron !== "start" ? mark : null}
      </summary>
      <div id={bodyId} {...surfaceAttributes({ dividers: bodyDividers }, styles.body)}>
        {children}
      </div>
    </details>
  );
}
