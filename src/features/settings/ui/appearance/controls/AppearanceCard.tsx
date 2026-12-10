import type { ReactNode } from "react";
import { cn } from "../../../../../shared/lib/utils";
import { actionHostAttributes } from "../../../../../shared/ui/ActionHost";
import { Button } from "../../../../../shared/ui/Button";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { OverflowTooltip } from "../../../../../shared/ui/Tooltip";
import styles from "./AppearanceCard.module.css";

export type AppearanceCardAspect = "16/10" | "2/1";

export type AppearanceCardProps = {
  /** Miniature art (swatches, image, scene). Decorative: the title names the card. */
  preview: ReactNode;
  title: string;
  /** Second line under the title, such as the author or a save count. */
  subtitle?: ReactNode;
  /** A small non-interactive kind mark in a preview corner ("Public", a video icon). Never a control. */
  badge?: ReactNode;
  badgePlacement?: "start" | "end";
  /** Preview proportion. Default `16/10`. */
  aspectRatio?: AppearanceCardAspect;
  /** The applied or current item: the card paints the shared selected fill. */
  selected?: boolean;
  /** Applies or selects the item; the preview and the title are one button. */
  onSelect: () => void;
  disabled?: boolean;
  disabledReason?: string;
  loading?: boolean;
  loadingLabel?: string;
  /** Accessible name of the primary button when the visible title alone is not enough. */
  label?: string;
  /** The card's one menu (or other trailing action) in the reserved slot after the title, a sibling
   *  of the primary button. */
  menu?: ReactNode;
  /** Extra actions below the title row, such as Apply and Save. */
  footer?: ReactNode;
  /** Element of the card; `li` inside a list. Default `div`. */
  as?: "div" | "li" | "article";
  className?: string;
};

/**
 * One miniature card for saved themes, the background library and community looks: the preview and
 * title form one primary button, the menu sits beside the title in its own slot, and optional
 * footer actions sit below. No control is nested in another or drawn over the name.
 */
export function AppearanceCard({
  preview,
  title,
  subtitle,
  badge,
  badgePlacement = "end",
  aspectRatio = "16/10",
  selected = false,
  onSelect,
  disabled,
  disabledReason,
  loading,
  loadingLabel,
  label,
  menu,
  footer,
  as = "div",
  className,
}: AppearanceCardProps) {
  // The element varies; the attributes are those of the div form.
  const Element = as as "div";
  const surface = surfaceAttributes(
    { frame: "pane", radius: "preview" },
    cn(styles.card, "grid min-inline-0 gap-(--space-1) p-(--space-1)", className),
  );
  return (
    <Element
      {...surface}
      {...actionHostAttributes({ selected }, surface.className)}
      data-aspect={aspectRatio}
      data-has-menu={menu ? "" : undefined}
    >
      <Button
        variant="item"
        layout="media"
        data-action-primary=""
        className="col-span-full row-[1/span_2] min-inline-0"
        aria-label={label}
        aria-current={selected ? "true" : undefined}
        disabled={disabled}
        disabledReason={disabledReason}
        loading={loading}
        loadingLabel={loadingLabel}
        onClick={onSelect}
      >
        <span className="grid min-inline-0 gap-(--space-1)">
          <span
            {...surfaceAttributes(
              { radius: "preview" },
              cn(styles.preview, "relative grid min-inline-0 overflow-hidden"),
            )}
          >
            <span
              className={cn(styles.art, "grid inline-full block-full min-inline-0")}
              aria-hidden="true"
            >
              {preview}
            </span>
            {badge ? (
              <span
                className={cn(styles.badge, "pointer-events-none absolute flex")}
                data-placement={badgePlacement}
              >
                {badge}
              </span>
            ) : null}
          </span>
          <span className={cn(styles.name, "grid min-inline-0 content-center")}>
            <OverflowTooltip label={title}>
              <Text
                as="span"
                size="secondary"
                tone="inherit"
                weight="medium"
                leading="inherit"
                truncate
              >
                {title}
              </Text>
            </OverflowTooltip>
            {subtitle ? (
              <Text as="span" size="caption" tone="muted" truncate>
                {subtitle}
              </Text>
            ) : null}
          </span>
        </span>
      </Button>
      {/* The menu paints above the primary button while sharing its title row. */}
      {menu ? (
        <span className="relative col-start-2 row-start-2 grid place-items-center">{menu}</span>
      ) : null}
      {footer ? (
        <div className="col-span-full row-start-3 flex min-inline-0 flex-wrap items-center gap-(--space-1)">
          {footer}
        </div>
      ) : null}
    </Element>
  );
}
