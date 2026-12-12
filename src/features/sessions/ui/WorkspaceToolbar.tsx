import { useState, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { MoreHorizontal } from "../../../shared/ui/icons";
import styles from "./WorkspaceToolbar.module.css";

/** Keeps workspace actions inline until the pane needs its compact menu. */
export function WorkspaceToolbar({
  children,
  active,
  menu,
}: {
  children: ReactNode;
  active: boolean;
  /** The compact panel behind More actions; null hides the overflow button. */
  menu: ((anchor: HTMLButtonElement, close: () => void) => ReactNode) | null;
}) {
  const t = useT();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  return (
    <div className={styles.toolbar} data-session-selection-keep data-tauri-drag-region="false">
      <div className={styles.inline}>{children}</div>
      {menu ? (
        <div className={styles.overflow}>
          <Button
            iconOnly
            label={t("More actions")}
            variant="ghost"
            motion="none"
            selected={anchor !== null || active}
            aria-haspopup="dialog"
            aria-expanded={anchor !== null}
            data-session-view-trigger=""
            onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
          >
            <MoreHorizontal className="icon-sm" />
          </Button>
          {anchor ? menu(anchor, () => setAnchor(null)) : null}
        </div>
      ) : null}
    </div>
  );
}
