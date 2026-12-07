import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { StatusGlyph, statusBadgeTone, type BadgeStatus } from "./Badge";
import { StatusDot } from "./StatusDot";
import { textAttributes } from "./Text";
import styles from "./StatusText.module.css";

/** The five status roles: running, needs you (warning), failed (danger), done (success), idle (neutral). */
export type StatusTextTone = "running" | "needs-you" | "failed" | "done" | "idle";

export type StatusTextProps = Omit<ComponentPropsWithoutRef<"span">, "children"> & {
  tone: StatusTextTone;
  /** The one word (already translated). */
  children: ReactNode;
  /** Replaces the tone's standard 14px icon, for example a domain glyph. */
  icon?: ReactNode;
  /** Let longer labels wrap in narrow rows. */
  wrap?: boolean;
};

const STATUS: Record<StatusTextTone, BadgeStatus> = {
  running: "running",
  "needs-you": "warning",
  failed: "failed",
  done: "done",
  idle: "queued",
};

/**
 * Status as a small dot and one word, caption size, no pill: running (spinner, accent text), needs you (warning),
 * failed (danger), done (success dot, secondary text), idle (muted dot, secondary text). The caller maps its domain
 * status to a tone and a label; the tone fixes colour so "Failed" reads the same everywhere.
 * Rule: count = number, status = dot + text, badge = attention.
 * @group feedback
 * @use The state of a run, job, epic, delivery or permission in a row, card or header.
 * @avoid A status already apparent from the adjacent action: show the action alone. A count, tag or filled label: Badge. Run/job/check status that needs a pill: StatusBadge. A bare dot: StatusDot.
 * @example
 * <StatusText tone="needs-you">{t("Plan ready")}</StatusText>
 */
export function StatusText({ tone, icon, wrap, className, children, ...props }: StatusTextProps) {
  const status = STATUS[tone];
  return (
    <span
      {...props}
      {...textAttributes(
        {
          size: "caption",
          // Resting states (done, idle) read as secondary text; the dot alone carries their colour.
          tone: tone === "idle" || tone === "done" ? "secondary" : statusBadgeTone(status),
          wrap: wrap ? "anywhere" : undefined,
        },
        [styles.status, className].filter(Boolean).join(" "),
      )}
      data-status={tone}
    >
      <span className={styles.icon} aria-hidden="true">
        {icon ??
          (tone === "running" ? (
            <StatusGlyph status={status} size="sm" />
          ) : (
            <StatusDot tone={tone === "idle" ? "muted" : statusBadgeTone(status)} />
          ))}
      </span>
      {children}
    </span>
  );
}
