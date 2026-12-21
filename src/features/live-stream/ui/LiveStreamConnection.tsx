import { useState, type Ref } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import type { LiveStreamStatus } from "../../../shared/model/host-contracts/live-stream";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { StatusText, type StatusTextTone } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { CircleDot, Play } from "../../../shared/ui/icons";
import type { LiveStreamFeedback } from "../hooks/useLiveStream";
import { normalizeChannel } from "../model/liveEvents";
import { liveStreamRequest } from "../model/liveStreamClient";
import { LiveSection } from "./LiveSection";

const connectionTone: Record<LiveStreamStatus["connection"]["status"], StatusTextTone> = {
  idle: "idle",
  connecting: "running",
  connected: "done",
  reconnecting: "running",
  offline: "needs-you",
  error: "failed",
};

/** Connect a public TikTok channel for live event intake or run the local demo. */
export function LiveStreamConnection({
  status,
  feedback,
  sectionRef,
}: {
  status: LiveStreamStatus;
  feedback: LiveStreamFeedback;
  sectionRef?: Ref<HTMLElement>;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const [channelDraft, setChannelDraft] = useState<string>();
  const { connection, snapshot } = status;
  const channel = channelDraft ?? (connection.platform === "tiktok" ? connection.channel : "");
  const publicChannel =
    connection.platform === "tiktok" ? normalizeChannel(connection.channel) : "";
  const connected = ["connecting", "connected", "reconnecting"].includes(connection.status);
  const detail = feedback.error("connect", "disconnect", "demo");
  const connectionLabel = {
    idle: t("Disconnected"),
    connecting: t("Connecting"),
    connected: t("Connected"),
    reconnecting: t("Reconnecting"),
    offline: t("Offline"),
    error: t("Connection failed"),
  };
  // The host sends these notes as English text; each one maps to its own translation.
  const connectionNotes: Record<string, string> = {
    "This channel is offline. Waiting for its live stream.": t(
      "This channel is offline. Waiting for its live stream.",
    ),
    "The TikTok signing service is rate-limiting requests. Retrying shortly.": t(
      "The TikTok signing service is rate-limiting requests. Retrying shortly.",
    ),
    "Could not read TikTok LIVE. Check the channel name and connection. Retrying shortly.": t(
      "Could not read TikTok LIVE. Check the channel name and connection. Retrying shortly.",
    ),
    "TikTok LIVE disconnected. Reconnecting shortly.": t(
      "TikTok LIVE disconnected. Reconnecting shortly.",
    ),
    "Live streaming could not save its state.": t("Live streaming could not save its state."),
  };

  return (
    <LiveSection
      sectionRef={sectionRef}
      title={t("Live source")}
      status={
        connection.status === "idle" ||
        (connection.status === "connected" && connection.platform !== "demo") ? null : (
          <StatusText tone={connectionTone[connection.status]}>
            {connection.platform === "demo" && connected
              ? t("Demo running")
              : connectionLabel[connection.status]}
          </StatusText>
        )
      }
    >
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (connected || feedback.busy || !channel.trim()) return;
          feedback.run({
            action: "connect",
            request: () => liveStreamRequest("liveStream.start", { channel }),
            applied: () => setChannelDraft(undefined),
          });
        }}
      >
        <div className="min-w-48 flex-1">
          <TextField
            label={t("TikTok channel")}
            placeholder="@channel"
            value={channel}
            disabled={connected || feedback.busy}
            onChange={(event) => {
              feedback.clear();
              setChannelDraft(event.target.value);
            }}
            maxLength={2048}
            autoComplete="off"
          />
        </div>
        {connected ? (
          <Button
            variant="secondary"
            disabled={feedback.busy}
            loading={feedback.pending("disconnect")}
            onClick={() =>
              feedback.run({
                action: "disconnect",
                request: () => liveStreamRequest("liveStream.stop", {}),
              })
            }
          >
            {t("Disconnect")}
          </Button>
        ) : (
          <Button
            type="submit"
            variant="primary"
            startIcon={<CircleDot className="icon-sm" strokeWidth={1.5} />}
            disabled={feedback.busy || !channel.trim()}
            loading={feedback.pending("connect")}
          >
            {t("Connect")}
          </Button>
        )}
        <Button
          variant="ghost"
          startIcon={<Play className="icon-sm" strokeWidth={1.5} />}
          disabled={connected || feedback.busy}
          disabledReason={
            connected
              ? t("The live source is already connected.")
              : t("Wait for the current live stream action to finish.")
          }
          loading={feedback.pending("demo")}
          onClick={() =>
            feedback.run({
              action: "demo",
              request: () => liveStreamRequest("liveStream.demo", {}),
            })
          }
        >
          {t("Run demo")}
        </Button>
      </form>
      {publicChannel || connected ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {publicChannel ? (
            <div className="flex min-w-0 items-center gap-1">
              <Text size="caption" tone="secondary" truncate>
                {`@${publicChannel}`}
              </Text>
              <CopyButton
                iconOnly
                size="xs"
                label={t("Copy channel handle")}
                text={`@${publicChannel}`}
                resetKeys={[publicChannel]}
              />
            </div>
          ) : null}
          {connected ? (
            <Text size="caption" tone="secondary">
              {t("{p0} watching", { p0: formatNumber(snapshot.viewers) })}
            </Text>
          ) : null}
        </div>
      ) : null}
      {detail ? (
        <InlineError details={detail}>{t("Could not update the live source")}</InlineError>
      ) : null}
      {connection.detail ? (
        <InlineMessage tone="neutral">
          {connectionNotes[connection.detail] ?? connection.detail}
        </InlineMessage>
      ) : null}
    </LiveSection>
  );
}
