import sectionStyles from "./accountSections.module.css";
import { Text } from "../../../shared/ui/Text";
import {
  DELETION_GRACE_DAYS,
  type DataSummary,
  type RetentionKey,
} from "@bycoda/account-contracts";
import { useState } from "react";
import { dateTimeFormat, getLocale, t, useLocale, useT } from "../../../shared/i18n";
import { formatDays, formatDuration } from "../../../shared/i18n/format";
import { errorText } from "../../../shared/lib/errors";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Group, Row } from "../../../shared/ui/settings";
import { openSettingsSection } from "../../settings/public/settingsLink";
import { useDataExport, useDataSummary } from "../hooks/useAccountData";

export function retentionLabel(key: RetentionKey): string {
  switch (key) {
    case "account_lifetime":
      return t("Kept while your account exists");
    case "deleted_14_days_after_request":
      return t("Deleted {p0} days after you ask", { p0: DELETION_GRACE_DAYS });
    case "backups_30_days":
      return t("Backups kept 30 days");
    case "expires_7_days_after_request":
      return t("Expires 7 days after the request");
  }
}

const day = (value: string) =>
  dateTimeFormat(getLocale(), { dateStyle: "medium" }).format(new Date(value));

/** One row per stored category: what it holds now and how long it is kept. */
function StoredData({ summary }: { summary: DataSummary }) {
  // The first key is the category's own rule; backups and grace periods apply to all of them.
  const categories = ["profile", "devices", "activity", "notifications", "support"] as const;
  const firstRule = summary.retention.profile[0];
  const commonRule = categories.every((category) => summary.retention[category][0] === firstRule)
    ? firstRule
    : undefined;
  const kept = (keys: readonly RetentionKey[]) =>
    keys[0] && keys[0] !== commonRule ? retentionLabel(keys[0]) : undefined;
  const activity = summary.activity;
  return (
    <>
      <Row label={t("Profile")} description={kept(summary.retention.profile)}>
        {t("Name, e-mail, since {p0}", { p0: day(summary.profile.createdAt) })}
      </Row>
      <Row label={t("Devices")} description={kept(summary.retention.devices)}>
        {t("{p0} active, {p1} signed out", {
          p0: summary.devices.active,
          p1: summary.devices.revoked,
        })}
      </Row>
      <Row label={t("Active time")} description={kept(summary.retention.activity)}>
        {activity.days
          ? t("{p0}, {p1} in total", {
              p0: formatDays(activity.days),
              p1: formatDuration(activity.totalMinutes * 60_000),
            })
          : t("Nothing yet")}
      </Row>
      <Row label={t("Notifications")} description={kept(summary.retention.notifications)}>
        {t("{p0} in your feed", { p0: summary.notifications.feedItems })}
      </Row>
      <Row label={t("Support requests")} description={kept(summary.retention.support)}>
        {summary.support.tickets}
      </Row>
      {commonRule ? (
        <div className={sectionStyles.retention}>
          <Text as="p" size="caption" tone="secondary">
            {retentionLabel(commonRule)}
          </Text>
        </div>
      ) : null}
    </>
  );
}

/** Request a JSON copy of the account, follow it until ready and save it, without leaving the app. */
function DataExportRow() {
  const t = useT();
  const { current, follow, request, save } = useDataExport();
  const [error, setError] = useState("");
  const run = (action: () => Promise<unknown>) => {
    setError("");
    action().catch((failure) => setError(errorText(failure)));
  };
  const status = current?.status;
  const pendingExport = status === "pending";
  const followFailed = pendingExport && follow.isError;
  const followError = followFailed && follow.error ? errorText(follow.error) : "";
  const feedbackDetails = error || followError || undefined;
  return (
    <Row
      label={t("Export your data")}
      descriptionVisible
      description={
        status === "ready"
          ? t("Ready. The file holds your profile, devices, active time and settings.")
          : status === "failed"
            ? t("The export failed. Try again.")
            : status === "expired"
              ? t("The export expired. Request a new one.")
              : undefined
      }
      info={status ? undefined : t("A JSON file with everything bycoda stores about your account.")}
      feedback={
        error || followFailed ? (
          <InlineError
            details={feedbackDetails}
            retry={
              !error && followFailed
                ? {
                    onRetry: () => {
                      void Promise.resolve(follow.refetch()).catch(() => undefined);
                    },
                    pending: follow.isFetching,
                  }
                : undefined
            }
          >
            {error ? t("Could not complete the export request.") : t("Could not check the export.")}
          </InlineError>
        ) : undefined
      }
    >
      {status === "ready" && current ? (
        <Button
          variant="primary"
          size="sm"
          loading={save.isPending}
          onClick={() => run(() => save.mutateAsync(current))}
        >
          {t("Save file")}
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          loading={request.isPending || (pendingExport && !followFailed)}
          loadingLabel={t("Preparing your export…")}
          // ui-drift-ignore: disabled-without-reason -- the row error explains that the pending export could not be checked and offers Try again
          disabled={followFailed}
          onClick={() => {
            if (pendingExport) return;
            run(() => request.mutateAsync());
          }}
        >
          {t("Request export")}
        </Button>
      )}
    </Row>
  );
}

/**
 * What bycoda stores about the account and the export. The sharing choices belong to this
 * computer and live under Privacy and security; one row links there.
 */
export function AccountData() {
  useLocale();
  const query = useDataSummary();
  const summary = query.data;
  return (
    <Group
      title={t("Your data")}
      description={t(
        "bycoda never stores your sessions, prompts, code, file names or project names.",
      )}
      feedback={
        query.isError ? (
          <InlineError retry={{ onRetry: () => query.refetch(), pending: query.isFetching }}>
            {t("Could not load your data summary.")}
          </InlineError>
        ) : undefined
      }
    >
      {query.isPending ? (
        <SkeletonList
          rows={5}
          lines={1}
          trailing="text"
          density="comfortable"
          label={t("Loading your data summary…")}
          className="px-2"
        />
      ) : null}
      {summary ? <StoredData summary={summary} /> : null}
      <DataExportRow />
      <Row label={t("Data sharing")}>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => openSettingsSection("groupLock", "anonymous-token-totals")}
        >
          {t("Manage data sharing")}
        </Button>
      </Row>
    </Group>
  );
}
