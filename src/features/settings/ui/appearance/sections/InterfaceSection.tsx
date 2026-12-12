import { t, useLocale } from "../../../../../shared/i18n";
import { InterfaceLayoutGroup } from "../controls/InterfaceLayoutGroup";
import { InterfaceReadabilityGroup } from "../controls/InterfaceReadabilityGroup";
import { InterfaceRowStripingGroup } from "../controls/InterfaceRowStripingGroup";
import { InterfaceSizeGroup } from "../controls/InterfaceSizeGroup";
import { ScrollbarGroup } from "../controls/ScrollbarGroup";
import "../controls/InterfaceSections.css";
import { AppearanceSaveFeedback, type AppearanceSettings } from "../../useAppearanceSettings";

import { AppearanceSection } from "./AppearanceSection";
export function InterfaceSection({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  return (
    <AppearanceSection id="reading" title={t("Interface")}>
      <InterfaceSizeGroup appearance={appearance} />
      <InterfaceReadabilityGroup appearance={appearance} />
      <InterfaceLayoutGroup appearance={appearance} />
      <InterfaceRowStripingGroup appearance={appearance} />
      <ScrollbarGroup />
      <AppearanceSaveFeedback
        settingIds={["ui-scale", "diff-palette", "scrollbar-style", "glass-blur", "glass-opacity"]}
      />
    </AppearanceSection>
  );
}
