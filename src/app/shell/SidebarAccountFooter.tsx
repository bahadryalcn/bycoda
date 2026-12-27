import type { ReactNode } from "react";
import { MachineUpdateProgress } from "../../features/connections/ui/MachineUpdateProgress";
import { surfaceAttributes } from "../../shared/ui/Surface";
import { useKeybindingShortcut } from "../../features/settings/model/useKeybindingShortcut";
import { VoiceLauncherSlot } from "../../features/voice/ui/companion/voiceLauncherSlot";
import { useT } from "../../shared/i18n";
import { Button } from "../../shared/ui/Button";
import { Settings } from "../../shared/ui/icons";
import { SidebarUpdateFooter } from "./SidebarUpdate";
import { SidebarUsageSlot } from "./SidebarUsageSlot";
import styles from "./SidebarAccountFooter.module.css";

/**
 * Voice first, repository/update actions next, then Settings at the edge.
 * `compact` preserves the same order vertically within the existing narrow rail.
 * `notificationTriggerRef` marks the footer that is on screen so only one copy hosts
 * provider usage (percentages where the row has room, one icon button in the compact rail).
 * Notifications live in the top-right title bar, and Account lives in Settings.
 */
export function SidebarAccountFooter({
  compact = false,
  recoveryControl,
  notificationTriggerRef,
  onOpenSettings,
}: {
  compact?: boolean;
  recoveryControl?: ReactNode;
  notificationTriggerRef?: (element: HTMLSpanElement | null) => void;
  onOpenSettings?: () => void;
  onOpenAccountSettings?: () => void;
}) {
  const t = useT();
  const settingsShortcut = useKeybindingShortcut("App: Settings");
  const settings = (
    <Button
      iconOnly
      size="sm"
      variant="ghost"
      motion="none"
      label={t("Settings")}
      data-usage-guide="rail-settings"
      shortcut={settingsShortcut}
      tooltipSide={compact ? "right" : "top"}
      onClick={onOpenSettings}
      disabled={!onOpenSettings}
      disabledReason={!onOpenSettings ? t("Not available yet.") : undefined}
    >
      <Settings className="icon-md" strokeWidth={1.5} aria-hidden />
    </Button>
  );
  return (
    <div data-sidebar-account-footer={compact ? "compact" : ""} className={styles.footer}>
      {notificationTriggerRef ? (
        <SidebarUsageSlot place={compact ? "rail" : "footer"} className={styles.usage} />
      ) : null}
      <div className={styles.actions}>
        <VoiceLauncherSlot compact={compact} />
        <div className={styles.status}>
          {recoveryControl}
          <div className={styles.updateAction}>
            <SidebarUpdateFooter icon compact={compact} />
          </div>
          <div className={styles.updateAction}>
            <MachineUpdateProgress compact={compact} />
          </div>
        </div>
        <div {...surfaceAttributes(compact ? { frame: "pane", edge: "top" } : {}, styles.personal)}>
          {settings}
        </div>
      </div>
    </div>
  );
}
