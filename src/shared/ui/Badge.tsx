import type { CSSProperties, ReactNode } from "react";
import { useT } from "../i18n";
import {
  Badge as ArcBadge,
  type BadgeProps as ArcBadgeProps,
  type BadgeTone,
  BADGE_COUNT_MAX,
} from "./arc/badge/badge";
import { Check, CircleAlert, CircleX, Clock, RotateCcw, X } from "./icons";
import { InlineAction } from "./ActionHost";
import { Spinner } from "./Spinner";
import { textAttributes, type TextLeading } from "./Text";
import styles from "./Badge.module.css";

export type { BadgeTone, BadgeVariant, BadgeAppearance } from "./arc/badge/badge";

/** `xs` is the inline metadata size for triggers, rows and tab labels; `sm`/`md` are the Arc sizes. */
export type BadgeSize = "xs" | "sm" | "md";

export type BadgeProps = Omit<ArcBadgeProps, "size" | "tone"> & {
  size?: BadgeSize;
  tone?: BadgeTone | "skill";
  /** Tint from an account's identity palette. Text retains the theme foreground. */
  identityColor?: string;
  /** Round 28px icon container for a decorative activity glyph. */
  shape?: "icon";
  /** A count drawn as a solid accent pill, for a count overlaid on an icon (a collapsed rail). */
  solid?: boolean;
  /** A count pinned to an icon corner: micro type so a capped `99+` stays inside the trigger. */
  overlay?: boolean;
  minWidth?: CSSProperties["minInlineSize"];
  /** One-line text label: text that does not fit ends in an ellipsis and the badge shrinks
   *  inside its row (it needs a bounded width: a flex or grid item, or `max-w-*`). Applies to
   *  string and number children of a label or dot badge; a capped count never truncates.
   *  Replaces `className="truncate"`. */
  truncate?: boolean;
  /** Line height of the badge; unset keeps its own. `none` 1, `tight` 1.25, `snug` 1.375,
   *  `normal` 1.5, `relaxed` 1.625, `inherit` the surrounding line height. Replaces
   *  `leading-*` classes. */
  leading?: TextLeading;
  /** Makes the badge the removable chip (secondary type, xs height, remove action); needs `removeLabel`. */
  onRemove?: () => void;
  /** Accessible name of the remove action, for example "Remove main". */
  removeLabel?: string;
};

/** Default cap of a `count`: larger numbers render as `99+` and keep the real number as the accessible name. */
export { BADGE_COUNT_MAX };

/**
 * Small pill for a short label, status or count with tone, appearance and optional icon. Sizes `xs` (inline metadata in triggers, rows, tabs), `sm`, `md`. `variant="count"` caps at 99+ and keeps the real number as the accessible name.
 * `shape="icon"` is a 28px circular well for an icon, with the same semantic tones; name it
 * for assistive technology or hide it when adjacent text already carries the meaning.
 * `onRemove` + `removeLabel` render the one removable chip (also the TagInput chip).
 * Domain-to-tone mapping stays with the caller.
 * @group feedback
 * @use Tags, counts and short labels beside content.
 * @avoid Run/job/check status: StatusBadge. A bare coloured dot: StatusDot. A list of names or tags: BadgeList. Clickable chip: Button.
 * @arc badge
 */
export function Badge({
  className,
  minWidth,
  style,
  size = "md",
  shape,
  solid = false,
  overlay = false,
  max,
  variant,
  tone,
  identityColor,
  truncate = false,
  leading,
  onRemove,
  removeLabel,
  children,
  ...props
}: BadgeProps) {
  const badgeTone =
    variant === "count" && tone !== "warning" && tone !== "danger"
      ? "accent"
      : tone === "skill"
        ? "neutral"
        : (tone ?? "neutral");
  const body =
    truncate &&
    variant !== "count" &&
    (typeof children === "string" || typeof children === "number") ? (
      // The clip sits on the text, a flex item inside the badge, so the ellipsis can render.
      <span {...textAttributes({ truncate: true })}>{children}</span>
    ) : (
      children
    );
  return (
    <ArcBadge
      {...props}
      variant={variant}
      tone={badgeTone}
      size={size === "xs" ? "sm" : size}
      max={max ?? (variant === "count" ? BADGE_COUNT_MAX : undefined)}
      data-size={size}
      data-shape={shape}
      data-tone={badgeTone}
      data-variant={variant ?? "label"}
      data-leading={leading}
      style={{
        ...style,
        minInlineSize: minWidth ?? style?.minInlineSize,
        ...(identityColor ? ({ "--badge-identity": identityColor } as CSSProperties) : {}),
      }}
      className={[
        "bycoda-arc",
        styles.ink,
        tone === "skill" && variant !== "count" && styles.skill,
        size === "xs" && styles.xs,
        shape === "icon" && styles.iconShape,
        solid && variant === "count" && styles.solid,
        overlay && variant === "count" && styles.overlay,
        leading && styles.leading,
        identityColor && styles.identity,
        onRemove && styles.chip,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {onRemove ? (
        <>
          {body}
          <InlineAction reveal="always" label={removeLabel ?? ""} onClick={onRemove}>
            <X aria-hidden="true" />
          </InlineAction>
        </>
      ) : (
        body
      )}
    </ArcBadge>
  );
}

/** The one run/job/check status vocabulary. */
export type BadgeStatus = "failed" | "running" | "retrying" | "done" | "queued" | "warning";

const STATUS_TONE: Record<BadgeStatus, BadgeTone> = {
  failed: "danger",
  running: "accent",
  retrying: "warning",
  done: "success",
  queued: "neutral",
  warning: "warning",
};

/** Tone of a status, for status dots and rows that do not render a StatusBadge. */
export function statusBadgeTone(status: BadgeStatus): BadgeTone {
  return STATUS_TONE[status];
}

/**
 * Glyph for workflow states, shared with StatusBadge.
 * @group feedback
 * @use Add a status icon beside a workflow label that already provides the accessible status.
 * @avoid Standalone status indicators: StatusBadge supplies an accessible label and tone.
 */
export function StatusGlyph({ status, size = "xs" }: { status: BadgeStatus; size?: "xs" | "sm" }) {
  switch (status) {
    case "failed":
      return <CircleX strokeWidth={1.75} />;
    case "running":
      return <Spinner size={size} />;
    case "retrying":
      return <RotateCcw strokeWidth={1.75} />;
    case "done":
      return <Check strokeWidth={1.75} />;
    case "queued":
      return <Clock strokeWidth={1.75} />;
    case "warning":
      return <CircleAlert strokeWidth={1.75} />;
  }
}

/** Localized default label of a status. */
export function useStatusBadgeLabel(): (status: BadgeStatus) => string {
  const t = useT();
  return (status) => {
    switch (status) {
      case "failed":
        return t("Failed");
      case "running":
        return t("Running");
      case "retrying":
        return t("Retrying");
      case "done":
        return t("Done");
      case "queued":
        return t("Queued");
      case "warning":
        return t("Warning");
    }
  };
}

export type StatusBadgeProps = Omit<
  BadgeProps,
  "tone" | "icon" | "variant" | "children" | "label"
> & {
  status: BadgeStatus;
  /** Replaces the standard label (e.g. "Failed · 3"); tone and icon stay fixed by the status. */
  children?: ReactNode;
  /** Icon only (dense rows): the label becomes the accessible name. */
  iconOnly?: boolean;
};

/**
 * One fixed tone, icon and label per status (failed, running, retrying, done, queued, warning), so "Failed" reads the same in every list, row and header. Running uses the shared Spinner. `children` replaces the label; `iconOnly` keeps the label as the accessible name.
 * @group feedback
 * @use Run, job or check status in lists, rows and headers.
 * @avoid Any other tag or count: Badge. Dot-only indicator: StatusDot.
 */
export function StatusBadge({
  status,
  children,
  iconOnly = false,
  size = "sm",
  appearance = "subtle",
  className,
  ...props
}: StatusBadgeProps) {
  const label = useStatusBadgeLabel()(status);
  return (
    <Badge
      {...props}
      size={size}
      appearance={appearance}
      tone={statusBadgeTone(status)}
      icon={<StatusGlyph status={status} />}
      label={iconOnly ? label : undefined}
      role={iconOnly ? "img" : props.role}
      data-status={status}
      className={[styles.status, className].filter(Boolean).join(" ")}
    >
      {iconOnly ? null : (children ?? label)}
    </Badge>
  );
}
