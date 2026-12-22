import { useState, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Row, SettingsFeedback } from "../../../shared/ui/settings";
import { Text } from "../../../shared/ui/Text";
import { activitySharing, type SharingMode } from "../model/transfers";

/** Off, Ask or Automatic: the one control for every kind of sharing. */
export function SharingModeControl({
  label,
  value,
  change,
  showLabel,
}: {
  label: string;
  value: SharingMode;
  change: (mode: SharingMode) => void;
  /** Shows the label above the choice; a settings Row already shows it. */
  showLabel?: boolean;
}) {
  useLocale();
  const control = (
    <SegmentedControl
      size="sm"
      label={label}
      value={value}
      onValueChange={(mode) => {
        if (mode === "off" || mode === "ask" || mode === "auto") change(mode);
      }}
      options={[
        { value: "off", label: t("Off") },
        { value: "ask", label: t("Ask") },
        { value: "auto", label: t("Automatic") },
      ]}
    />
  );
  if (!showLabel) return control;
  return (
    <div className="grid justify-items-start gap-2">
      <Text size="secondary" weight="medium">
        {label}
      </Text>
      {control}
    </div>
  );
}

export function ActivitySharingSetting() {
  useLocale();
  const mode = useSyncExternalStore(activitySharing.subscribe, activitySharing.load);
  const [saveFailed, setSaveFailed] = useState(false);
  const label = t("Share active time");
  return (
    <Row
      id="activity-sharing"
      label={label}
      description={t("Sync daily active minutes to your Bycoda account.")}
      feedback={
        saveFailed ? (
          <SettingsFeedback state="error">{t("Could not save changes")}</SettingsFeedback>
        ) : undefined
      }
    >
      <SharingModeControl
        label={label}
        value={mode}
        change={(next) => setSaveFailed(!activitySharing.save(next))}
      />
    </Row>
  );
}
