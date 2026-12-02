import { t, useLocale } from "../../../../../shared/i18n";
import { CodeFontGroup } from "../controls/CodeFontGroup";
import { InterfaceFontGroup } from "../controls/InterfaceFontGroup";
import { TerminalFontGroup } from "../controls/TerminalFontGroup";
import { TypographyPairings } from "../controls/TypographyPairings";
import { TypographyPreview } from "../controls/TypographyPreview";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { AppearanceSection } from "./AppearanceSection";

/** Each live specimen stays next to its controls as the pane widens or stacks. */
export function TypographySection({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  return (
    <AppearanceSection id="typography" title={t("Typography")}>
      <TypographyPairings appearance={appearance} />
      <div className="typography-detail">
        <InterfaceFontGroup appearance={appearance} />
        <TypographyPreview kind="interface" preferences={appearance.preferences} />
      </div>
      <div className="typography-detail">
        <CodeFontGroup appearance={appearance} />
        <TypographyPreview kind="code" preferences={appearance.preferences} />
      </div>
      <div className="typography-detail">
        <TerminalFontGroup appearance={appearance} />
        <TypographyPreview kind="terminal" preferences={appearance.preferences} />
      </div>
    </AppearanceSection>
  );
}
