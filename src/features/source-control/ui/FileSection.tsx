import type { ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n/git";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { ListTree, ListBullet } from "../../../shared/ui/icons";
import type { ChangesView } from "../../settings";
import styles from "./CheckoutHeader.module.css";

export function FileViewToggle({ view, onToggle }: { view: ChangesView; onToggle: () => void }) {
  useLocale();
  return (
    <Button
      size="xs"
      variant="ghost"
      motion="none"
      iconOnly
      label={view === "tree" ? t("View as List") : t("View as Tree")}
      onClick={onToggle}
    >
      {view === "tree" ? (
        <ListBullet className="icon-sm" strokeWidth={1.5} />
      ) : (
        <ListTree className="icon-sm" strokeWidth={1.5} />
      )}
    </Button>
  );
}

export function FileSection({
  title,
  count,
  countLabel,
  open,
  onToggle,
  view,
  onToggleView,
  headerActions,
  headerExtra,
  children,
}: {
  title: string;
  count: number;
  countLabel?: string;
  open: boolean;
  onToggle: () => void;
  /** Without these there is no list/tree toggle: the section is always a list. */
  view?: ChangesView;
  onToggleView?: () => void;
  headerActions: {
    title: string;
    icon?: ReactNode;
    /** Short text shown instead of an icon. */
    label?: string;
    onClick: () => void;
  }[];
  headerExtra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      {/* In a narrow pane the icon group wraps under the title instead of squeezing the title to
          nothing and overlapping the count (the title keeps a readable floor). */}
      <div className={styles.sectionHeader}>
        <div className="min-w-28 flex-1 basis-28">
          <Button
            size="sm"
            variant="item"
            motion="none"
            type="button"
            fullWidth
            align="start"
            expanded={open}
            chevron="start"
            tooltip={title}
            tooltipWhen="overflow"
            onClick={onToggle}
          >
            <Text
              data-file-section-title
              size="caption"
              tone="secondary"
              weight="medium"
              truncate
              className="min-w-0"
            >
              {title}
            </Text>
            <Text size="caption" tone="secondary" className="ms-1 shrink-0 tabular-nums">
              {countLabel ?? count}
            </Text>
          </Button>
        </div>
        <div className={styles.actionSlots}>
          {headerExtra}
          {view && onToggleView ? <FileViewToggle view={view} onToggle={onToggleView} /> : null}
          {headerActions.map((action) =>
            action.label ? (
              <Button
                size="sm"
                variant="ghost"
                motion="none"
                key={action.title}
                type="button"
                tooltip={action.title === action.label ? undefined : action.title}
                aria-label={action.title}
                onClick={action.onClick}
              >
                {action.label}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                motion="none"
                iconOnly
                key={action.title}
                label={action.title}
                onClick={action.onClick}
              >
                {action.icon}
              </Button>
            ),
          )}
        </div>
      </div>
      {open ? <ul>{children}</ul> : null}
    </div>
  );
}
