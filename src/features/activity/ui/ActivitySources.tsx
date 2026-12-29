import { MetaLine } from "../../../shared/ui/MetaLine";
import { Text } from "../../../shared/ui/Text";
import { t, useLocale } from "../../../shared/i18n";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Select } from "../../../shared/ui/Select";
import type { ActivityOverview } from "../hooks/useActivityOverview";
import { formatActiveMinutes } from "../model/activityTotals";

function figures(totals: { today: number; week: number }) {
  return (
    <MetaLine
      items={[
        t("Today {p0}", { p0: formatActiveMinutes(totals.today) }),
        t("This week {p0}", { p0: formatActiveMinutes(totals.week) }),
      ]}
    />
  );
}

/** The source note: which machines or devices the figures cover. */
export function activitySourceNote(overview: ActivityOverview): string {
  if (overview.source === "cloud") {
    return overview.devices.length > 1
      ? t("All my devices ({p0})", { p0: overview.devices.length })
      : t("All my devices");
  }
  const connected = overview.machines.filter((machine) => !machine.local).length;
  if (connected === 0) return t("This machine only");
  return connected === 1
    ? t("This machine + 1 connected machine")
    : t("This machine + {p0} connected machines", { p0: connected });
}

/** Quiet status note when active time fell back to local machines or retained stale totals. */
export function activityStatusNote(overview: ActivityOverview): string | null {
  if (overview.fallback) {
    return t("Account unavailable: {p0}", { p0: activitySourceNote(overview) });
  }
  if (overview.stale) {
    return t("Could not refresh active time. Showing last loaded totals.");
  }
  return null;
}

/**
 * Scope switch (signed in only; it replaces the note for the cloud scope) and the per-machine or per-device breakdown
 * for `useActivityOverview`. Unreachable machines show as unavailable and never hide the rest.
 */
export function ActivitySources({ overview }: { overview: ActivityOverview }) {
  useLocale();
  const statusNote = activityStatusNote(overview);
  const rows =
    overview.source === "cloud"
      ? overview.devices.map((device) => ({
          key: device.id,
          name: device.name ?? t("Unknown device"),
          value: figures(device.totals),
        }))
      : overview.machines.map((machine) => ({
          key: machine.id,
          name: machine.local ? t("This machine") : machine.name,
          value: machine.totals ? figures(machine.totals) : t("Unavailable"),
        }));
  return (
    <div className="grid min-w-0 gap-2">
      {overview.canChooseScope ? (
        <Select
          hideLabel
          label={t("Active time source")}
          value={overview.scope}
          onValueChange={(value) => overview.setScope(value as "all" | "machines")}
          options={[
            { value: "all", label: t("All my devices") },
            { value: "machines", label: t("Machines") },
          ]}
        />
      ) : null}
      {statusNote ? (
        <Text as="p" size="caption" tone="muted">
          {statusNote}
        </Text>
      ) : overview.canChooseScope || (overview.failed && !overview.summary) ? null : (
        <Text as="p" size="caption" tone="muted">
          {activitySourceNote(overview)}
        </Text>
      )}
      {rows.length > 1 ? (
        <DescriptionList size="sm">
          {rows.map((row) => (
            <DescriptionItem key={row.key} term={row.name}>
              {row.value}
            </DescriptionItem>
          ))}
        </DescriptionList>
      ) : null}
    </div>
  );
}
