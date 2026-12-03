import { BADGE_COUNT_MAX } from "./Badge";
import { Motion } from "./Motion";
import styles from "./CountBadge.module.css";

type Props = {
  count: number;
  tone?: "accent" | "warning" | "danger";
  max?: number;
  [attribute: `data-${string}`]: string | boolean | undefined;
};

/**
 * Solid numeric pill with a theme-colored ring. Hides empty counts and caps at 99+ by default.
 * @group feedback
 * @use Pass to an icon-only Button's badge slot. Include the exact count in the button's accessible name or description.
 * @avoid Count beside text: Badge. Status mark without a number: StatusDot.
 */
export function CountBadge({
  count,
  tone = "accent",
  max = BADGE_COUNT_MAX,
  ...attributes
}: Props) {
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
      data-count-badge-tone={tone}
      data-single-digit={text.length === 1 || undefined}
    >
      {text}
    </Motion>
  );
}
