import { useT } from "../../../../../shared/i18n";
import { CodeFontGroup } from "../controls/CodeFontGroup";
import { InterfaceFontGroup } from "../controls/InterfaceFontGroup";
import { TerminalFontGroup } from "../controls/TerminalFontGroup";
import { TypographySpecimenDock } from "../controls/TypographyPreview";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { AppearancePreviewLayout } from "./AppearancePreviewLayout";
import { AppearanceSection } from "./AppearanceSection";

/** All three typography groups share one sticky specimen dock as the pane widens or stacks. */
export function TypographySection({ appearance }: { appearance: AppearanceSettings }) {
  const t = useT();
  return (
    <AppearanceSection id="typography" title={t("Typography")}>
      <AppearancePreviewLayout
        previewWidth="balanced"
        preview={<TypographySpecimenDock appearance={appearance} />}
      >
        <div className="settings-topics">
          <InterfaceFontGroup appearance={appearance} />
          <CodeFontGroup appearance={appearance} />
          <TerminalFontGroup appearance={appearance} />
        </div>
      </AppearancePreviewLayout>
    </AppearanceSection>
  );
}
