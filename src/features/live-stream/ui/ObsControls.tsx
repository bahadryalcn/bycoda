import type { Ref } from "react";
import { useT } from "../../../shared/i18n";
import type { LiveStreamStatus } from "../../../shared/model/host-contracts/live-stream";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { InlineError } from "../../../shared/ui/InlineError";
import { StatusText } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { MonitorSmartphone } from "../../../shared/ui/icons";
import type { LiveStreamFeedback, LiveStreamLiveQuery } from "../hooks/useLiveStream";
import { liveStreamRequest } from "../model/liveStreamClient";
import { LiveSection } from "./LiveSection";

/** Connect local OBS over authenticated loopback WebSocket and inspect the active scene. */
export function ObsControls({
  status,
  feedback,
  live,
  sectionRef,
}: {
  status: LiveStreamStatus;
  feedback: LiveStreamFeedback;
  live: LiveStreamLiveQuery;
  sectionRef?: Ref<HTMLElement>;
}) {
  const t = useT();
  const operationError = feedback.error("obs-setup", "obs-start", "obs-stop");
  const setupPending = feedback.pending("obs-setup");
  const managed =
    live.data?.canStop || live.data?.state === "starting" || live.data?.state === "stopping";
  const sceneName = status.obs.scene?.trim();
  const probeUnknown = status.obs.configured && status.obs.streaming === undefined && !managed;

  return (
    <LiveSection
      sectionRef={sectionRef}
      title={t("Scene")}
      status={
        <StatusText
          tone={
            status.obs.streaming && !managed ? "done" : status.obs.configured ? "idle" : "needs-you"
          }
        >
          {status.obs.streaming && !managed
            ? t("OBS streaming")
            : status.obs.configured
              ? t("OBS configured")
              : t("OBS not configured")}
        </StatusText>
      }
    >
      {sceneName || probeUnknown ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {sceneName ? (
            <div className="flex min-w-0 items-center gap-1">
              <Text size="caption" tone="secondary" truncate>
                {sceneName}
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
      ) : null}
      <div>
        <Button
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
          {t("Set up OBS")}
        </Button>
      </div>
      {operationError ? (
        <InlineError details={operationError}>{t("Could not control OBS")}</InlineError>
      ) : null}
    </LiveSection>
  );
}
