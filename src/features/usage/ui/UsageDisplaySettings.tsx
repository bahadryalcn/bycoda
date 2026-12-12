import { Switch } from "../../../shared/ui/Switch";
import { t, useLocale } from "../../../shared/i18n";
import { saveShowRemainingUsage, useShowRemainingUsage } from "../../settings/model/displayPrefs";
import { settingDomId } from "../../../shared/ui/settings";

/** Compact toolbar switch; keeps the settings-search anchor of the former row. */
export function UsageDisplaySettings() {
  useLocale();
  const showRemainingUsage = useShowRemainingUsage();
  return (
    <div id={settingDomId("show-remaining-usage")} data-setting-id="show-remaining-usage">
      <Switch
        label={t("Show remaining usage")}
        labelPosition="start"
        labelText={{ size: "secondary", tone: "secondary" }}
        checked={showRemainingUsage}
        onCheckedChange={saveShowRemainingUsage}
      />
    </div>
  );
}
