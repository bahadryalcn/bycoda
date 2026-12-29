import { useEffect, useState, useSyncExternalStore } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Row, SettingsFeedback } from "../../../shared/ui/settings";
import { Text } from "../../../shared/ui/Text";
import { activitySharing, dataTransfers, type SharingMode } from "../model/transfers";

function msUntilNextMidnight(now = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(1, next.getTime() - now.getTime());
}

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
  const rawPreference = useSyncExternalStore(activitySharing.subscribe, activitySharing.loadRaw);
  const accountId = useSyncExternalStore(dataTransfers.subscribeAccount, dataTransfers.accountId);
  const [dayKey, setDayKey] = useState(() => new Date().toDateString());
  const [saveFailed, setSaveFailed] = useState(false);
  const mode = rawPreference === "auto" || rawPreference === "off" ? rawPreference : "ask";
  const dailyStatus = mode === "ask" ? activitySharing.dailyStatus(accountId) : "none";

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- re-evaluates today's active-time exception when local midnight arrives or the window resumes
  useEffect(() => {
    if (dailyStatus === "none") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const syncDay = () => {
      const current = new Date().toDateString();
      setDayKey((previous) => (previous === current ? previous : current));
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        syncDay();
        schedule();
      }, msUntilNextMidnight());
    };
    schedule();
    const onVisible = () => {
      if (!document.hidden) {
        syncDay();
        schedule();
      }
    };
    window.addEventListener("focus", syncDay);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", syncDay);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [dailyStatus, dayKey]);

  const label = t("Share active time");
  const dailyNotice =
    dailyStatus === "allowed-today"
      ? t("Allowed until midnight for this account.")
      : dailyStatus === "paused-today"
        ? t("Paused until midnight for this account.")
        : null;
  const feedback =
    saveFailed || dailyNotice ? (
      <div className="grid gap-1.5">
        {saveFailed ? (
          <SettingsFeedback state="error">{t("Could not save changes")}</SettingsFeedback>
        ) : null}
        {dailyNotice ? (
          <SettingsFeedback
            state="info"
            action={{
              label: t("Reset today’s choice"),
              onClick: () => setSaveFailed(!activitySharing.save("ask")),
            }}
          >
            {dailyNotice}
          </SettingsFeedback>
        ) : null}
      </div>
    ) : undefined;

  return (
    <Row
      id="activity-sharing"
      label={label}
      description={t("Sync daily active minutes to your Bycoda account.")}
      feedback={feedback}
    >
      <SharingModeControl
        label={label}
        value={mode}
        change={(next) => setSaveFailed(!activitySharing.save(next))}
      />
    </Row>
  );
}
