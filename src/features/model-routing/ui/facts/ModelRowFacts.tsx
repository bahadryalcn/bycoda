import { useSyncExternalStore } from "react";
import { useFormat, useT } from "../../../../shared/i18n";
import { Meter } from "../../../../shared/ui/Meter";
import { Text } from "../../../../shared/ui/Text";
import { liveCatalogFacts } from "../../model/liveCatalogFacts";
import { catalogModelFacts } from "../../model/modelCatalogFacts";
import { modelProfile } from "../../model/modelProfile";

/** Column widths shared by the rows and their heading. */
const STRENGTH = "w-9 shrink-0";
const PRICE = "w-20 shrink-0 text-end tabular-nums";

/** Heading of the strength and price columns of a model list. */
export function ModelFactsHeading() {
  const t = useT();
  return (
    <span className="me-3 flex items-center gap-2" data-model-facts-heading>
      <Text as="span" size="caption" tone="secondary" className={STRENGTH}>
        {t("Power")}
      </Text>
      <Text as="span" size="caption" tone="secondary" className={PRICE}>
        {t("1M tokens")}
      </Text>
    </span>
  );
}

/**
 * Strength and list price (input / output) of one model row, from the same researched table smart
 * setup ranks by. A model neither the table nor the live list knows shows neither.
 */
export function ModelRowFacts({ harness, model }: { harness: string; model: string }) {
  const t = useT();
  const { formatNumber } = useFormat();
  // Live prices arrive after startup.
  const live = useSyncExternalStore(liveCatalogFacts.subscribe, liveCatalogFacts.snapshot);
  const facts = live && catalogModelFacts(model);
  if (!facts) return null;
  const { intelligence } = modelProfile(harness, model);
  const usd = (value: number) =>
    formatNumber(value, {
      style: "currency",
      currency: "USD",
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    });
  return (
    <span className="flex items-center gap-2" data-model-facts>
      <Meter
        className={STRENGTH}
        color="var(--ui-text-muted)"
        value={intelligence}
        max={5}
        // A row's description reads the label only, so the value is part of it.
        label={`${t("Power")}: ${t("{p0} of 5", { p0: intelligence })}`}
        valueText={t("{p0} of 5", { p0: intelligence })}
      />
      <Text as="span" size="caption" tone="secondary" className={PRICE}>
        {`${usd(facts.inputUsd)} / ${usd(facts.outputUsd)}`}
      </Text>
    </span>
  );
}
