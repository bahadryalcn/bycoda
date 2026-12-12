import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useLocale, useT } from "../../../shared/i18n";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { ArrowLeft } from "../../../shared/ui/icons";
import type { ReactNode } from "react";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { settingsSectionLabel, type SettingsSectionId } from "../model/settings";
import { SettingsShellSkeleton } from "./SettingsSkeleton";
import "./SettingsLoadingSurface.css";

export function SettingsPageHeader({
  besideRail,
  onClose,
  windowControls,
}: {
  besideRail?: boolean;
  onClose: () => void;
  windowControls?: ReactNode;
}) {
  const t = useT();
  return (
    <PaneHeader
      className="bycoda-settings-titlebar shrink-0 select-none"
      dragRegion
      chromeInset={!besideRail}
      leading={
        <Button
          variant="ghost"
          size="sm"
          type="button"
          onClick={onClose}
          aria-label={t("Back to workspace")}
          tooltip={t("Back to workspace")}
          tooltipWhen="overflow"
        >
          <ArrowLeft aria-hidden="true" strokeWidth={1.5} />
          <Text size="inherit" tone="inherit" truncate>
            {t("Back to workspace")}
          </Text>
        </Button>
      }
      trailing={windowControls}
    />
  );
}

/**
 * Suspense fallback while the dialog loads Settings: a shapes-only copy of the Settings workbench
 * (category rail, title row, framed topic rows) so the loaded view replaces it in place. The one
 * busy status names the destination section; the dialog header owns the page identity, the close
 * action and Escape. The shared Skeleton keeps it invisible for the loading delay.
 */
export function SettingsLoadingSurface({ section }: { section: SettingsSectionId }) {
  useLocale();
  return (
    <div {...surfaceAttributes({ variant: "canvas" }, "settings-loading")} data-settings-loading>
      <Skeleton label={settingsSectionLabel(section)} placeholder={<SettingsShellSkeleton />} />
    </div>
  );
}
