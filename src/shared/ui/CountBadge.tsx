import { BADGE_COUNT_MAX } from "./Badge";
import { Motion } from "./Motion";
import styles from "./CountBadge.module.css";

type Props = {
  count: number;
  /** Unset is a plain number in the secondary tone; a tone makes it the solid attention pill. */
  tone?: "accent" | "warning" | "danger";
  max?: number;
  [attribute: `data-${string}`]: string | boolean | undefined;
};

/**
 * Numeric count on an icon: a plain tabular number by default, a solid pill only with an attention `tone` (unread, needs input, error). Hides empty counts and caps at 99+ by default.
 * Rule: count = number, status = dot + text (StatusText), badge = attention.
 * @group feedback
 * @use Pass to an icon-only Button's badge slot. Include the exact count in the button's accessible name or description. Set `tone` only for a state that needs the user.
 * @avoid Count beside text: Badge variant="count". Status mark without a number: StatusDot.
 */
export function CountBadge({ count, tone, max = BADGE_COUNT_MAX, ...attributes }: Props) {
  if (!(count > 0)) return null;
  const text = count > max ? `${max}+` : String(count);
  return (
    <Motion
      {...attributes}
      as="span"
      key={text}
      enter="rise"
      duration="standard"
      aria-hidden="true"
      className={styles.badge}
      data-count-badge=""
      data-count-badge-tone={tone ?? "neutral"}
      data-single-digit={text.length === 1 || undefined}
    >
      {text}
    </Motion>
  );
}
