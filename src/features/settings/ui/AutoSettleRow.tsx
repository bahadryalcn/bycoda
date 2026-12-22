import { t, useLocale } from "../../../shared/i18n";
import { Row, Select, useConfirmedPreferences } from "../../../shared/ui/settings";
import {
  AUTO_SETTLE_DAY_OPTIONS,
  useAutoSettleSetting,
} from "../../sessions/public/sessionLifecycle";

/** Saved by this computer's Host, so the phone follows it too. Read-only until the Host answers. */
export function AutoSettleRow() {
  useLocale();
  const autoSettle = useAutoSettleSetting();
  const { commit, pending, feedback } = useConfirmedPreferences();
  const afterDays = autoSettle?.afterDays ?? null;
  const save = (next: number | null) => {
    if (autoSettle) commit("auto-settle", { write: () => autoSettle.change({ afterDays: next }) });
  };
  // A saved window outside the offered ones still shows as the current choice.
  const days = [
    ...new Set([...AUTO_SETTLE_DAY_OPTIONS, ...(afterDays === null ? [] : [afterDays])]),
  ];
  return (
    <Row
      id="auto-settle"
      feedback={feedback("auto-settle")}
      label={t("Auto-settle after")}
      description={t(
        "Idle sessions move to the Settled group. Pinned, archived and running sessions stay. A new message makes a session active again.",
      )}
      modified={afterDays !== null && !pending("auto-settle")}
      onReset={() => save(null)}
    >
      <Select
        hideLabel
        label={t("Auto-settle after")}
        value={!autoSettle ? "unknown" : afterDays === null ? "off" : String(afterDays)}
        options={[
          ...(autoSettle ? [] : [{ value: "unknown", label: t("Unavailable") }]),
          { value: "off", label: t("Off") },
          ...days
            .sort((a, b) => a - b)
            .map((count) => ({
              value: String(count),
              label: count === 1 ? t("1 day") : t("{p0} days", { p0: count }),
            })),
        ]}
        onChange={(next) => save(next === "off" ? null : Number(next))}
        disabled={!autoSettle || pending("auto-settle")}
      />
    </Row>
  );
}
