import { t } from "../../../shared/i18n";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Select } from "../../../shared/ui/Select";
import {
  USAGE_CHART_KINDS,
  type UsageChartKind,
  type UsageChartPanel,
} from "../model/usageChartKinds";

function kindLabel(kind: string) {
  switch (kind) {
    case "line":
      return t("Line");
    case "area":
      return t("Area");
    case "stacked-bar":
      return t("Stacked bar");
    case "cumulative":
      return t("Cumulative");
    case "donut":
      return t("Donut");
    case "bar":
      return t("Bar");
    default:
      return kind;
  }
}

/** The chart-type chooser every Usage panel carries as the last control of its header. */
export function UsageChartKindControl<P extends UsageChartPanel>({
  panel,
  kind,
  onChange,
}: {
  panel: P;
  kind: UsageChartKind<P>;
  onChange: (kind: UsageChartKind<P>) => void;
}) {
  const kinds: readonly string[] = USAGE_CHART_KINDS[panel];
  const choose = (next: string) => {
    if (kinds.includes(next)) onChange(next as UsageChartKind<P>);
  };
  // Two short choices are segments; a longer list is a dropdown.
  if (panel === "share")
    return (
      <SegmentedControl
        size="sm"
        label={t("Chart type")}
        value={kind}
        onValueChange={choose}
        options={[
          { value: "donut", label: t("Donut") },
          { value: "bar", label: t("Bar") },
        ]}
      />
    );
  if (panel === "hourly")
    return (
      <SegmentedControl
        size="sm"
        label={t("Chart type")}
        value={kind}
        onValueChange={choose}
        options={[
          { value: "bar", label: t("Bar") },
          { value: "line", label: t("Line") },
        ]}
      />
    );
  return (
    <Select
      hideLabel
      fieldSize="sm"
      label={t("Chart type")}
      value={kind}
      onValueChange={choose}
      options={kinds.map((value) => ({ value, label: kindLabel(value) }))}
    />
  );
}
