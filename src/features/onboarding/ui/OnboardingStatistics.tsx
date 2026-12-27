import { useId, useState, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { OnboardingHeading } from "./OnboardingHeading";
import { InlineError } from "../../../shared/ui/InlineError";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import {
  getStatisticsMode,
  setStatisticsMode,
  statsDisclosure,
  subscribeStatisticsMode,
} from "../../account";
import { SharingModeControl, type SharingMode } from "../../data-sharing";
import {
  getDiagnosticsMode,
  setDiagnosticsMode,
  subscribeDiagnosticsConsent,
} from "../../diagnostics";

/** The same device-level sharing preferences shown in Settings → Privacy and security. */
export function OnboardingStatistics() {
  useLocale();
  const statistics = useSyncExternalStore(subscribeStatisticsMode, getStatisticsMode);
  const diagnostics = useSyncExternalStore(subscribeDiagnosticsConsent, getDiagnosticsMode);
  const [saveFailed, setSaveFailed] = useState(false);
  const disclosureTitle = useId();
  const save = (setter: (mode: SharingMode) => boolean) => (mode: SharingMode) => {
    setSaveFailed(!setter(mode));
  };
  return (
    <>
      <OnboardingHeading title={t("Privacy & data")} />
      <div className="onboarding-scroll">
        <div className="grid gap-3">
          <Surface
            as="section"
            variant="card"
            padding="md"
            className="grid gap-3"
            aria-labelledby={disclosureTitle}
            data-stats-disclosure
          >
            <SectionLabel as="h3" labelId={disclosureTitle}>
              {t("What is sent")}
            </SectionLabel>
            <Text as="p" size="secondary" tone="secondary" leading="normal">
              {statsDisclosure()}
            </Text>
            <SharingModeControl
              label={t("Share anonymous usage statistics")}
              value={statistics}
              showLabel
              change={save(setStatisticsMode)}
            />
          </Surface>
          <Surface as="section" variant="card" padding="md" className="grid gap-3">
            <Text as="p" size="secondary" tone="secondary" leading="normal">
              {t(
                "We use error logs only to understand problems and improve Bycoda. You can inspect the report before sending it.",
              )}
            </Text>
            <SharingModeControl
              label={t("Share diagnostic logs")}
              value={diagnostics}
              showLabel
              change={save(setDiagnosticsMode)}
            />
          </Surface>
          {saveFailed && <InlineError>{t("Could not save changes")}</InlineError>}
        </div>
      </div>
    </>
  );
}
