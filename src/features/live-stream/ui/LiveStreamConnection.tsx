import { useRef, useState, type Ref } from "react";
import { useFormat, useT } from "../../../shared/i18n";
import type { LiveStreamStatus } from "../../../shared/model/host-contracts/live-stream";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { CircleDot, Play } from "../../../shared/ui/icons";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { PasswordField } from "../../../shared/ui/PasswordField";
import { StatusText, type StatusTextTone } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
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

/** Connect a public TikTok channel for live event intake, run the local demo, or save an optional Euler API key. */
export function LiveStreamConnection({
  status,
  feedback,
  sectionRef,
  bare = false,
}: {
  status: LiveStreamStatus;
  feedback: LiveStreamFeedback;
  sectionRef?: Ref<HTMLElement>;
  /** Omit the outer card wrapper when embedded inside the setup disclosure. */
  bare?: boolean;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const [channelDraft, setChannelDraft] = useState<string>();
  const euler = useRef<HTMLInputElement>(null);
  const { connection, snapshot } = status;
  const channel = channelDraft ?? (connection.platform === "tiktok" ? connection.channel : "");
  const publicChannel =
    connection.platform === "tiktok" ? normalizeChannel(connection.channel) : "";
  const connected = ["connecting", "connected", "reconnecting"].includes(connection.status);
  const detail = feedback.error("connect", "disconnect", "demo");
  const eulerPending = feedback.pending("euler-key");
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

  const saveEuler = (value: string) => {
    feedback.run({
      action: "euler-key",
      request: () => liveStreamRequest("liveStream.eulerKey", { key: value }),
      applied: () => {
        if (euler.current) euler.current.value = "";
      },
    });
  };

  const content = (
    <>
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
            variant="secondary"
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
      <Disclosure summary={t("Euler API key")} variant="row">
        <form
          className="flex flex-col gap-2 py-2"
          onSubmit={(event) => {
            event.preventDefault();
            const value = euler.current?.value.trim();
            if (value && !feedback.busy) saveEuler(value);
          }}
        >
          <PasswordField
            label={t("Euler API key")}
            ref={euler}
            maxLength={512}
            required
            disabled={eulerPending}
            autoComplete="off"
            description={t("Optional key for TikTok LIVE connections.")}
            placeholder={status.eulerKeyConfigured ? t("Configured") : undefined}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              type="submit"
              disabled={feedback.busy}
              loading={eulerPending}
              success={feedback.succeeded("euler-key")}
              successLabel={t("Saved")}
            >
              {t("Save Euler key")}
            </Button>
            {status.eulerKeyConfigured ? (
              <Button
                variant="ghost"
                tone="danger"
                size="sm"
                disabled={feedback.busy}
                onClick={() => saveEuler("")}
              >
                {t("Remove Euler key")}
              </Button>
            ) : null}
          </div>
          {feedback.error("euler-key") ? (
            <InlineError>{t("Could not update the Euler key")}</InlineError>
          ) : null}
        </form>
      </Disclosure>
    </>
  );

  if (bare) {
    return <div className="flex min-w-0 flex-col gap-3">{content}</div>;
  }

  return (
    <LiveSection
      sectionRef={sectionRef}
      title={t("TikTok LIVE monitor")}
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
      {content}
    </LiveSection>
  );
}
