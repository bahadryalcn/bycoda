import { MetaLine } from "../../../shared/ui/MetaLine";
import { useFormat, useT } from "../../../shared/i18n";
import type { LiveStreamStatus } from "../../../shared/model/host-contracts/live-stream";
import { StatRow, StatTile } from "../../../shared/ui/StatTile";
import { Text } from "../../../shared/ui/Text";
import type { LiveStreamAccountsQuery, LiveStreamLiveQuery } from "../hooks/useLiveStream";
import { buildLiveOverview, type LiveSectionTarget } from "../model/liveOverview";

/**
 * Full-width 4-tile Control Room KPI strip above the two-column workspace.
 * Clicking a tile scrolls and focuses its section; tiles never start or stop broadcasts.
 */
export function LiveStreamOverview({
  status,
  live,
  accounts,
  onFocusSection,
}: {
  status: LiveStreamStatus;
  live: LiveStreamLiveQuery;
  accounts: LiveStreamAccountsQuery;
  onFocusSection: (target: LiveSectionTarget) => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const overview = buildLiveOverview({
    status,
    live: live.data,
    accounts: accounts.data?.accounts,
    accountsPending: accounts.isPending,
    accountsError: accounts.isError,
  });

  const obsValue =
    overview.obs.state === "streaming"
      ? t("Streaming")
      : overview.obs.state === "idle"
        ? t("Ready")
        : overview.obs.state === "configured-unknown"
          ? t("Configured")
          : t("Not configured");

  const obsCaption =
    overview.obs.state === "configured-unknown"
      ? overview.obs.scene
        ? `${overview.obs.scene}, ${t("Status unknown")}`
        : t("Status unknown")
      : overview.obs.scene;

  let destinationsValue: string;
  let destinationsCaption: string | undefined;
  switch (overview.destinations.mode) {
    case "confirmation":
      destinationsValue = t("Needs confirmation");
      destinationsCaption =
        overview.destinations.counts.total > 0
          ? t("{p0} of {p1} streaming", {
              p0: formatNumber(overview.destinations.counts.streaming),
              p1: formatNumber(overview.destinations.counts.total),
            })
          : undefined;
      break;
    case "failed":
      destinationsValue = t("Failed");
      destinationsCaption =
        overview.destinations.counts.total > 0
          ? t("{p0} of {p1} streaming", {
              p0: formatNumber(overview.destinations.counts.streaming),
              p1: formatNumber(overview.destinations.counts.total),
            })
          : undefined;
      break;
    case "active":
      if (overview.destinations.counts.streaming > 0) {
        destinationsValue = `${formatNumber(overview.destinations.counts.streaming)} / ${formatNumber(overview.destinations.counts.total)}`;
        destinationsCaption = t("Streaming");
      } else if (overview.destinations.counts.starting > 0) {
        destinationsValue = t("Starting…");
        destinationsCaption =
          overview.destinations.counts.total === 1
            ? t("{p0} account", { p0: formatNumber(overview.destinations.counts.total) })
            : t("{p0} accounts", { p0: formatNumber(overview.destinations.counts.total) });
      } else {
        destinationsValue = t("Ended");
        destinationsCaption =
          overview.destinations.counts.total === 1
            ? t("{p0} account", { p0: formatNumber(overview.destinations.counts.total) })
            : t("{p0} accounts", { p0: formatNumber(overview.destinations.counts.total) });
      }
      break;
    case "manual-streaming":
      destinationsValue = t("Streaming");
      destinationsCaption = t("Configured OBS server");
      break;
    case "loading":
      destinationsValue = "—";
      destinationsCaption = t("Loading…");
      break;
    case "error":
      destinationsValue = "—";
      destinationsCaption = t("Unavailable");
      break;
    case "idle":
      destinationsValue = formatNumber(overview.destinations.availableCount);
      destinationsCaption =
        overview.destinations.availableCount === 0
          ? t("Configured OBS server")
          : overview.destinations.availableCount === 1
            ? t("{p0} account", { p0: formatNumber(overview.destinations.availableCount) })
            : t("{p0} accounts", { p0: formatNumber(overview.destinations.availableCount) });
      break;
  }

  let intakeValue: string;
  let intakeCaption: string | undefined;
  if (overview.intake.status === "connected") {
    intakeValue = t("{p0} watching", { p0: formatNumber(overview.intake.viewers) });
    intakeCaption =
      overview.intake.platform === "demo"
        ? t("Demo running")
        : overview.intake.channel
          ? `@${overview.intake.channel}`
          : undefined;
  } else {
    intakeValue =
      overview.intake.status === "connecting"
        ? t("Connecting")
        : overview.intake.status === "reconnecting"
          ? t("Reconnecting")
          : overview.intake.status === "offline"
            ? t("Offline")
            : overview.intake.status === "error"
              ? t("Connection failed")
              : t("Idle");
    intakeCaption =
      overview.intake.platform === "demo" && overview.intake.connected
        ? t("Demo running")
        : overview.intake.channel
          ? `@${overview.intake.channel}`
          : undefined;
  }

  const sessionValue = t("{p0} comments", { p0: formatNumber(overview.session.totals.comments) });
  const sessionCaption = (
    <MetaLine
      items={[
        t("{p0} gifts", { p0: formatNumber(overview.session.totals.gifts) }),
        t("{p0} diamonds", { p0: formatNumber(overview.session.totals.diamonds) }),
      ]}
    />
  );

  return (
    <div className="col-span-full">
      <StatRow label={t("Live overview")}>
        <StatTile label={t("OBS")} value={obsValue} onOpen={() => onFocusSection("obs")}>
          {obsCaption ? (
            <Text size="caption" tone="muted" truncate>
              {obsCaption}
            </Text>
          ) : null}
        </StatTile>
        <StatTile
          label={t("Destinations")}
          value={destinationsValue}
          onOpen={() => onFocusSection("go-live")}
        >
          {destinationsCaption ? (
            <Text size="caption" tone="muted" truncate>
              {destinationsCaption}
            </Text>
          ) : null}
        </StatTile>
        <StatTile
          label={t("Live intake")}
          value={intakeValue}
          onOpen={() => onFocusSection("source")}
        >
          {intakeCaption ? (
            <Text size="caption" tone="muted" truncate>
              {intakeCaption}
            </Text>
          ) : null}
        </StatTile>
        <StatTile label={t("Session")} value={sessionValue} onOpen={() => onFocusSection("report")}>
          <Text size="caption" tone="muted" truncate>
            {sessionCaption}
          </Text>
        </StatTile>
      </StatRow>
    </div>
  );
}
