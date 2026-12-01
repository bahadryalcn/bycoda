import { t, useLocale } from "../../../../../shared/i18n";
import { AppearanceSaveFeedback } from "../../useAppearanceSettings";
import { CrewStageCard } from "../controls/CrewStageCard";
import { WorkingIndicatorGroup } from "../controls/WorkingIndicatorGroup";

import { AppearanceSection } from "./AppearanceSection";
import { DesignStudioButton } from "../controls/DesignStudioButton";
export function MotionSection() {
  useLocale();
  return (
    <AppearanceSection id="motion" title={t("Motion and crew")}>
      <div className="flex justify-end">
        <DesignStudioButton kind="motion" label={t("Create motion preset")} />
      </div>
      <CrewStageCard />
      <WorkingIndicatorGroup />
      <AppearanceSaveFeedback settingIds={["working-indicator"]} />
    </AppearanceSection>
  );
}
