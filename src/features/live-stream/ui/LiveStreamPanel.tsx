import { useT } from "../../../shared/i18n";
import type { LiveStreamStatus } from "../../../shared/model/host-contracts/live-stream";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { FailureState } from "../../../shared/ui/FailureState";
import { Heading } from "../../../shared/ui/Heading";
import { MonitorSmartphone } from "../../../shared/ui/icons";
import { InlineError } from "../../../shared/ui/InlineError";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { StatusText } from "../../../shared/ui/StatusText";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import {
  useLiveStream,
  type LiveStreamFeedback,
  type LiveStreamLiveQuery,
} from "../hooks/useLiveStream";
import { hasSnapshotActivity } from "../model/liveActivity";
import { liveStreamRequest } from "../model/liveStreamClient";
import { LiveGoLive } from "./LiveGoLive";
import { LiveStreamActivity } from "./LiveStreamActivity";
import { LiveStreamConnection } from "./LiveStreamConnection";

export type LiveStreamPanelProps = {
  /** Pause background polling while the Live tab is hidden; running sessions stay intact. */
  active?: boolean;
  /** Opens Social Accounts so the user can connect a LIVE destination. */
  onOpenAccounts?: () => void;
};

function ObsStatusBar({
  status,
  feedback,
  live,
}: {
  status: LiveStreamStatus;
  feedback: LiveStreamFeedback;
  live: LiveStreamLiveQuery;
}) {
  const t = useT();
  const operationError = feedback.error("obs-setup", "obs-start", "obs-stop");
  const setupPending = feedback.pending("obs-setup");
  const managed =
    live.data?.canStop || live.data?.state === "starting" || live.data?.state === "stopping";
  const sceneName = status.obs.scene?.trim();
  const probeUnknown = status.obs.configured && status.obs.streaming === undefined && !managed;
  const streaming = Boolean(status.obs.streaming || live.data?.state === "streaming");

  return (
    <Surface variant="card" padding="md" className="col-span-full flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <StatusText tone={streaming ? "done" : status.obs.configured ? "idle" : "needs-you"}>
            {streaming
              ? t("OBS streaming")
              : status.obs.configured
                ? t("OBS ready")
                : t("OBS not configured")}
          </StatusText>
          {sceneName ? (
            <div className="flex min-w-0 items-center gap-1">
              <Text size="caption" tone="secondary" truncate>
                {t("Scene: {p0}", { p0: sceneName })}
              </Text>
              <CopyButton
                iconOnly
                size="xs"
                label={t("Copy scene name")}
                text={sceneName}
                resetKeys={[sceneName]}
              />
            </div>
          ) : null}
          {probeUnknown ? (
            <Text size="caption" tone="muted">
              {t("Status unknown")}
            </Text>
          ) : null}
        </div>
        <Button
          size="sm"
          variant={status.obs.configured ? "secondary" : "primary"}
          startIcon={<MonitorSmartphone className="icon-sm" strokeWidth={1.5} />}
          disabled={feedback.busy || managed}
          disabledReason={
            managed
              ? t("Stop the current stream before changing the OBS setup.")
              : t("Wait for the current live stream action to finish.")
          }
          loading={setupPending}
          success={feedback.succeeded("obs-setup")}
          successLabel={t("OBS configured")}
          onClick={() =>
            feedback.run({
              action: "obs-setup",
              request: () => liveStreamRequest("liveStream.obsSetup", {}),
            })
          }
        >
          {status.obs.configured ? t("OBS setup") : t("Set up OBS")}
        </Button>
      </div>
      {operationError ? (
        <InlineError details={operationError}>{t("Could not control OBS")}</InlineError>
      ) : null}
    </Surface>
  );
}

/** Live streaming controls for this computer, mounted in Posts > Live. */
export function LiveStreamPanel({ active = true, onOpenAccounts }: LiveStreamPanelProps) {
  const t = useT();
  const { status, report, live, accounts, feedback } = useLiveStream(active);

  if (!status.data)
    return status.isError ? (
      <FailureState
        context="page"
        illustration="load-failed"
        title={t("Could not load live streaming")}
        error={status.error}
        onRetry={async () => {
          await status.refetch();
        }}
      />
    ) : (
      <div className="@container min-h-0 flex-1">
        <Skeleton
          label={t("Loading…")}
          placeholder={
            <div className="grid gap-4 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <SkeletonList groups={2} rows={5} heading framed trailing="control" />
              <SkeletonList groups={1} rows={3} heading framed lines={1} trailing="text" seed={1} />
            </div>
          }
        />
      </div>
    );

  const data = status.data;
  const intakeActive = data.connection.status !== "idle";
  const hasEventsOrReport =
    data.events.length > 0 ||
    Boolean(report.data) ||
    Boolean(report.error) ||
    hasSnapshotActivity(data.snapshot);
  const hasBroadcastActivity = Boolean(
    live.data &&
    (live.data.canStop ||
      live.data.destinations.length > 0 ||
      live.data.state !== "idle" ||
      data.obs.streaming),
  );
  const showSetupOnly =
    !data.obs.configured && !intakeActive && !hasEventsOrReport && !hasBroadcastActivity;

  if (showSetupOnly) {
    const setupError = feedback.error("obs-setup", "obs-start", "obs-stop");
    return (
      <div className="@container min-h-0 flex-1">
        <div className="flex max-w-3xl flex-col gap-4">
          {status.isError ? (
            <InlineError details={status.error.message}>
              {t("Could not refresh live streaming")}
            </InlineError>
          ) : null}
          <Surface as="section" variant="card" padding="lg" className="flex min-w-0 flex-col gap-4">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <Heading size="section">{t("Set up live streaming")}</Heading>
              <StatusText tone="needs-you">{t("OBS not configured")}</StatusText>
            </div>
            <ol className="m-0 flex list-decimal flex-col gap-1.5 ps-5">
              <li>
                <Text size="secondary" tone="secondary">
                  {t("Set up OBS on this computer to stream from your current scene.")}
                </Text>
              </li>
              <li>
                <Text size="secondary" tone="secondary">
                  {t(
                    "Connect a YouTube, TikTok, Instagram, Facebook, LinkedIn or X account to stream to up to 6 destinations at once.",
                  )}
                </Text>
              </li>
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                startIcon={<MonitorSmartphone className="icon-sm" strokeWidth={1.5} />}
                disabled={feedback.busy}
                loading={feedback.pending("obs-setup")}
                success={feedback.succeeded("obs-setup")}
                successLabel={t("OBS configured")}
                onClick={() =>
                  feedback.run({
                    action: "obs-setup",
                    request: () => liveStreamRequest("liveStream.obsSetup", {}),
                  })
                }
              >
                {t("Set up OBS")}
              </Button>
              {onOpenAccounts ? (
                <Button variant="secondary" onClick={onOpenAccounts}>
                  {t("Connect accounts")}
                </Button>
              ) : null}
            </div>
            {setupError ? (
              <InlineError details={setupError}>{t("Could not control OBS")}</InlineError>
            ) : null}
            <Disclosure summary={t("Watch TikTok LIVE or run a demo")} variant="row">
              <div className="pt-2">
                <LiveStreamConnection status={data} feedback={feedback} bare />
              </div>
            </Disclosure>
          </Surface>
        </div>
      </div>
    );
  }

  return (
    <div className="@container min-h-0 flex-1">
      <div className="grid gap-4 @4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {status.isError ? (
          <InlineError className="col-span-full" details={status.error.message}>
            {t("Could not refresh live streaming")}
          </InlineError>
        ) : null}
        <ObsStatusBar status={data} feedback={feedback} live={live} />
        <div className="flex min-w-0 flex-col gap-4">
          <LiveGoLive
            status={data}
            feedback={feedback}
            live={live}
            accounts={accounts}
            onOpenAccounts={onOpenAccounts}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <LiveStreamConnection status={data} feedback={feedback} />
          <LiveStreamActivity status={data} report={report} />
        </div>
      </div>
    </div>
  );
}
