import { Text } from "../../../shared/ui/Text";
import { activityStatusNote, formatActiveMinutes, useActivityOverview } from "../../activity";
import { t, useLocale } from "../../../shared/i18n";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { SectionLabel } from "../../../shared/ui/SectionLabel";

/** Active time (today, week, month, year) over this computer and its connected machines (all devices when signed in). */
export function UsageActiveTime() {
  useLocale();
  const overview = useActivityOverview();
  const summary = overview.summary;
  const statusNote = activityStatusNote(overview);
  const value = (minutes: number | undefined) =>
    minutes == null ? "—" : formatActiveMinutes(minutes);
  const renderValue = (minutes: number | undefined) => (
    <Text as="span" size="secondary" tone="primary" weight="medium" leading="tight">
      {value(minutes)}
    </Text>
  );
  return (
    <section className="usage-active-time" aria-label={t("Active time")}>
      <SectionLabel as="h2" tone="muted" className="usage-active-label">
        {t("Active time")}
      </SectionLabel>
      <DescriptionList columns="auto" size="sm" className="usage-active-metrics">
        <DescriptionItem term={t("Today")}>{renderValue(summary?.today)}</DescriptionItem>
        <DescriptionItem term={t("This week")}>{renderValue(summary?.week)}</DescriptionItem>
        <DescriptionItem term={t("This month")}>{renderValue(summary?.month)}</DescriptionItem>
        <DescriptionItem term={t("This year")}>{renderValue(summary?.year)}</DescriptionItem>
      </DescriptionList>
      {overview.failed && !summary ? (
        <Text as="p" size="caption" tone="muted" className="usage-active-error">
          {t("Active time is unavailable right now.")}
        </Text>
      ) : statusNote ? (
        <Text as="p" size="caption" tone="muted" className="usage-active-error">
          {statusNote}
        </Text>
      ) : null}
    </section>
  );
}
