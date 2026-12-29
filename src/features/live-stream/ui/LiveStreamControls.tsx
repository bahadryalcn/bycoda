import { useId, useState } from "react";
import { useT } from "../../../shared/i18n";
import type { LiveStreamStatus } from "../../../shared/model/host-contracts/live-stream";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { Check, Play, Square } from "../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Text } from "../../../shared/ui/Text";
import type {
  LiveStreamAccountsQuery,
  LiveStreamFeedback,
  LiveStreamLiveQuery,
} from "../hooks/useLiveStream";
import {
  CONFIGURED_OBS,
  hasVerticalAccount,
  platformNames,
  selectedAccounts,
  toggleSelection,
} from "../model/liveDestinations";
import { liveStreamRequest } from "../model/liveStreamClient";
import { LiveDestinationPicker } from "./LiveDestinationPicker";
import { LiveDestinationStatus, streamReason } from "./LiveDestinationStatus";
import { ManualObsDisclosure } from "./LiveGoLive";

export function LiveStreamControls({
  obs,
  live,
  accounts,
  feedback,
  onOpenAccounts,
}: {
  obs: LiveStreamStatus["obs"];
  live: LiveStreamLiveQuery;
  accounts: LiveStreamAccountsQuery;
  feedback: LiveStreamFeedback;
  onOpenAccounts?: () => void;
}) {
  const t = useT();
  const blockerId = useId();
  const { confirm, dialog } = useConfirm();
  const [selected, setSelected] = useState<string[] | undefined>(undefined);
  const available = accounts.data?.accounts ?? [];
  const hasConnectedAccounts = available.length > 0;
  // When connected accounts exist, start unselected instead of pre-checking the manual OBS server.
  const effectiveSelected =
    selected ?? (hasConnectedAccounts ? [] : accounts.data ? [CONFIGURED_OBS] : []);
  const picked = selectedAccounts(effectiveSelected, available);
  const obsChosen = effectiveSelected.includes(CONFIGURED_OBS);
  const activity = live.data;
  const destinations = activity?.destinations ?? [];
  const managed = Boolean(
    activity?.canStop || activity?.state === "starting" || activity?.state === "stopping",
  );
  const stopping =
    activity?.state === "stopping" || feedback.pending("live-stop") || feedback.pending("obs-stop");
  const starting =
    activity?.state === "starting" ||
    feedback.pending("live-start") ||
    feedback.pending("obs-start");
  const liveDestinations = destinations
    .map((entry) => `${platformNames[entry.platform]}, ${entry.label}`)
    .join(", ");
  const shouldStop = Boolean(activity?.canStop || obs.streaming);
  const requiresManualCredentials =
    obsChosen && activity?.managedDestination && !managed && !obs.streaming;
  const reason =
    activity && (managed || destinations.length > 0) ? streamReason(activity.reason, t) : undefined;
  const needsUrgentAttention = Boolean(
    activity?.needsPlatformConfirmation ||
    activity?.state === "uncertain" ||
    activity?.state === "owner_step",
  );
  const prominentNotice = needsUrgentAttention
    ? (reason ??
      (activity?.needsPlatformConfirmation
        ? t("End any live or pending broadcast on the platform before confirming.")
        : undefined))
    : undefined;
  const operationError =
    feedback.error("live-stop") ||
    (activity?.state !== "streaming" ? feedback.error("live-start") : undefined);
  const hasSelection = picked.length > 0 || obsChosen;
  const firstBlocker =
    !shouldStop && !managed
      ? !obs.configured
        ? t("Set up OBS before starting a broadcast.")
        : live.isError
          ? undefined
          : requiresManualCredentials
            ? t(
                "Save a manual server and key under Manual OBS server & stream credentials to use the configured OBS server.",
              )
            : !hasSelection
              ? t("Choose where to stream first.")
              : undefined
      : undefined;

  const selectionDisabledReason = obs.streaming
    ? t("A live stream is already running.")
    : feedback.busy
      ? t("Wait for the current live stream action to finish.")
      : undefined;

  const handleToggle = (key: string) => {
    setSelected((current) => {
      const base = current ?? effectiveSelected;
      return toggleSelection(
        base.filter(
          (id) => id === CONFIGURED_OBS || available.some((entry) => entry.accountId === id),
        ),
        key,
      );
    });
    feedback.clear();
  };

  const start = () => {
    if (picked.length > 0) {
      void confirm({
        title: t("Start streaming"),
        message: t("OBS will broadcast {p0} to {p1}.", {
          p0: obs.scene ?? t("Scene"),
          p1: picked.map((entry) => `${platformNames[entry.platform]}, ${entry.label}`).join(", "),
        }),
        confirmLabel: t("Start streaming"),
        danger: false,
        onConfirm: () => {
          feedback.run({
            action: "live-start",
            requestLive: () =>
              liveStreamRequest("liveStream.live.start", {
                accountIds: picked.map((entry) => entry.accountId),
                scene: obs.scene,
              }),
          });
        },
      }).catch(() => undefined);
      return;
    }
    if (!obsChosen) return;
    void confirm({
      title: t("Start streaming"),
      message: t("OBS will go live on its configured streaming server."),
      confirmLabel: t("Start streaming"),
      danger: false,
      onConfirm: () => {
        feedback.run({
          action: "obs-start",
          request: () => liveStreamRequest("liveStream.obsStream", { action: "start" }),
        });
      },
    }).catch(() => undefined);
  };

  const stop = () => {
    if (activity?.needsPlatformConfirmation) {
      void confirm({
        title: t("Confirm broadcast ended"),
        message: t("End any live or pending broadcast on the platform before confirming."),
        context: liveDestinations,
        confirmLabel: t("Confirm broadcast ended"),
        danger: false,
        onConfirm: () =>
          feedback.run({
            action: "live-stop",
            requestLive: () => liveStreamRequest("liveStream.live.stop", { platformEnded: true }),
          }),
      }).catch(() => undefined);
    } else if (activity?.canStop) {
      feedback.run({
        action: "live-stop",
        requestLive: () => liveStreamRequest("liveStream.live.stop", {}),
      });
    } else {
      feedback.run({
        action: "obs-stop",
        request: () => liveStreamRequest("liveStream.obsStream", { action: "stop" }),
      });
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {managed ? null : accounts.isPending ? (
        <SkeletonList rows={3} lines={1} density="compact" label={t("Loading…")} />
      ) : (
        <LiveDestinationPicker
          accounts={available}
          selected={obs.streaming ? [CONFIGURED_OBS] : effectiveSelected}
          disabledReason={selectionDisabledReason}
          includeManual={!hasConnectedAccounts}
          onToggle={handleToggle}
        />
      )}
      {destinations.length > 0 ? (
        <LiveDestinationStatus destinations={destinations} overallReason={activity?.reason} />
      ) : null}
      {prominentNotice ? (
        <InlineMessage
          tone={
            activity?.needsPlatformConfirmation || activity?.state === "uncertain"
              ? "danger"
              : "warning"
          }
        >
          {prominentNotice}
        </InlineMessage>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {shouldStop ? (
          <Button
            variant="secondary"
            startIcon={
              activity?.needsPlatformConfirmation ? (
                <Check className="icon-sm" strokeWidth={1.5} />
              ) : (
                <Square className="icon-sm" strokeWidth={1.5} />
              )
            }
            disabled={feedback.busy || starting || stopping || !activity}
            disabledReason={t("Wait for the current live stream action to finish.")}
            loading={stopping}
            loadingLabel={t("Stopping…")}
            onClick={stop}
          >
            {activity?.needsPlatformConfirmation
              ? t("Confirm broadcast ended")
              : t("Stop streaming")}
          </Button>
        ) : (
          <Button
            variant={obs.configured ? "primary" : "secondary"}
            startIcon={<Play className="icon-sm" strokeWidth={1.5} />}
            aria-describedby={firstBlocker ? blockerId : undefined}
            disabled={
              feedback.busy ||
              !activity ||
              live.isError ||
              managed ||
              !obs.configured ||
              requiresManualCredentials ||
              !hasSelection
            }
            disabledReason={
              firstBlocker || live.isError
                ? undefined
                : managed
                  ? t("A live stream is already running.")
                  : t("Wait for the current live stream action to finish.")
            }
            loading={starting}
            loadingLabel={t("Starting…")}
            onClick={start}
          >
            {picked.length > 1
              ? t("Start streaming to {p0} destinations", { p0: String(picked.length) })
              : t("Start streaming")}
          </Button>
        )}
        {firstBlocker ? (
          <Text id={blockerId} size="caption" tone="muted">
            {firstBlocker}
          </Text>
        ) : null}
        {!managed && accounts.data && !hasConnectedAccounts && onOpenAccounts ? (
          <Button variant="ghost" size="sm" onClick={onOpenAccounts}>
            {t("Connect accounts")}
          </Button>
        ) : null}
      </div>
      {accounts.isError ? (
        <InlineError retry={{ onRetry: () => void accounts.refetch().catch(() => undefined) }}>
          {t("Could not load streaming accounts.")}
        </InlineError>
      ) : !managed && accounts.data && !hasConnectedAccounts ? (
        <InlineMessage>{t("Connect a LIVE account to stream directly from here.")}</InlineMessage>
      ) : null}
      {!managed && hasVerticalAccount(picked) ? (
        <InlineMessage>
          {t(
            "TikTok and Instagram stream from the Aitum Vertical canvas. Install Aitum Vertical in OBS and add one stream output in its settings.",
          )}
        </InlineMessage>
      ) : null}
      {live.isError ? (
        <InlineError retry={{ onRetry: () => void live.refetch().catch(() => undefined) }}>
          {t("Could not check broadcast status.")}
        </InlineError>
      ) : live.isPending ? (
        <Skeleton inline label={t("Loading…")} />
      ) : !prominentNotice && reason ? (
        <InlineMessage tone={activity?.state === "failed" ? "danger" : "warning"}>
          {reason}
        </InlineMessage>
      ) : null}
      {!reason && operationError ? (
        <InlineError>
          {t(
            "Could not confirm the broadcast action. Check OBS and the platform before trying again.",
          )}
        </InlineError>
      ) : null}
      <ManualObsDisclosure
        obsConfigured={obs.configured}
        feedback={feedback}
        streamLocked={managed}
        manualSelected={obs.streaming || obsChosen}
        selectionDisabled={Boolean(selectionDisabledReason)}
        selectionDisabledReason={selectionDisabledReason}
        showManualChoice={hasConnectedAccounts && !managed}
        onToggleManual={() => handleToggle(CONFIGURED_OBS)}
      />
      {dialog}
    </div>
  );
}
