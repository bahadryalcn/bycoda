import { useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Text } from "../../../shared/ui/Text";
import { Row, Select, Toggle, useConfirmedPreferences } from "../../../shared/ui/settings";
import {
  AUTO_SETTLE_DAY_OPTIONS,
  useAutoSettleSetting,
} from "../../sessions/public/sessionLifecycle";

const DEFAULT_AUTO_SETTLE_DAYS = 7;

/** Saved by this computer's Host, so the phone follows it too. Read-only until the Host answers. */
export function AutoSettleRow() {
  useLocale();
  const autoSettle = useAutoSettleSetting();
  const { commit, pending, feedback } = useConfirmedPreferences();
  const [rememberedDays, setRememberedDays] = useState(DEFAULT_AUTO_SETTLE_DAYS);
  const afterDays = autoSettle?.afterDays ?? null;
  const on = afterDays !== null;
  const busy = pending("auto-settle");
  const save = (next: number | null) => {
    if (autoSettle) commit("auto-settle", { write: () => autoSettle.change({ afterDays: next }) });
  };
  const turnOff = () => {
    if (afterDays !== null) setRememberedDays(afterDays);
    save(null);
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
      modified={on && !busy}
      onReset={turnOff}
    >
      {!autoSettle ? (
        <Text as="span" size="caption" tone="muted">
          {t("Unavailable")}
        </Text>
      ) : on ? (
        <Select
          hideLabel
          label={t("Auto-settle after")}
          value={String(afterDays)}
          options={days
            .sort((a, b) => a - b)
            .map((count) => ({
              value: String(count),
              label: count === 1 ? t("1 day") : t("{p0} days", { p0: count }),
            }))}
          onChange={(next) => {
            const count = Number(next);
            setRememberedDays(count);
            save(count);
          }}
          disabled={busy}
        />
      ) : null}
      <Toggle
        label={t("Auto-settle after")}
        on={on}
        onChange={(next) => (next ? save(rememberedDays) : turnOff())}
        disabled={!autoSettle || busy}
      />
    </Row>
  );
}
