import { useState, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Row, SettingsFeedback } from "../../../shared/ui/settings";
import { SharingModeControl } from "../../data-sharing";
import { getTokensMode, setTokensMode, subscribeTokensMode } from "../model/anonymousUsage";

export function AnonymousUsageSetting() {
  useLocale();
  const mode = useSyncExternalStore(subscribeTokensMode, getTokensMode);
  const [saveFailed, setSaveFailed] = useState(false);
  const label = t("Share anonymous token totals");
  return (
    <Row
      id="anonymous-token-totals"
      label={label}
      description={t(
        "Send daily desktop token totals and estimated API cost with a random installation ID.",
      )}
      feedback={
        saveFailed ? (
          <SettingsFeedback state="error">{t("Could not save changes")}</SettingsFeedback>
        ) : undefined
      }
    >
      <SharingModeControl
        label={label}
        value={mode}
        change={(next) => setSaveFailed(!setTokensMode(next))}
      />
    </Row>
  );
}
