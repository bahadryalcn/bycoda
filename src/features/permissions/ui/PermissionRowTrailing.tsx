import type { ReactNode } from "react";
import styles from "./PermissionRow.module.css";

/**
 * Shared trailing layout for permission and file-access settings rows: status badge(s) in the
 * leading slot and an optional action button in a uniform right-hand track on the Permissions page.
 */
export function PermissionRowTrailing({
  status,
  action,
}: {
  status: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={styles.trailing}>
      {status != null && <span className={styles.badges}>{status}</span>}
      {action ? <span className={styles.actions}>{action}</span> : null}
    </div>
  );
}
