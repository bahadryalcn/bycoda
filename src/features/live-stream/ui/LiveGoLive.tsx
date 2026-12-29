import { useRef, type Ref } from "react";
import { useT } from "../../../shared/i18n";
import type { LiveStreamStatus } from "../../../shared/model/host-contracts/live-stream";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { InlineError } from "../../../shared/ui/InlineError";
import { PasswordField } from "../../../shared/ui/PasswordField";
import { StatusText, type StatusTextTone } from "../../../shared/ui/StatusText";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import type {
  LiveStreamAccountsQuery,
  LiveStreamFeedback,
  LiveStreamLiveQuery,
} from "../hooks/useLiveStream";
import { liveStreamRequest } from "../model/liveStreamClient";
import { LiveSection } from "./LiveSection";
import { LiveStreamControls } from "./LiveStreamControls";

/** Pick destinations, start or stop the broadcast, and manage optional OBS stream credentials. */
export function LiveGoLive({
  status,
  feedback,
  live,
  accounts,
  sectionRef,
  onOpenAccounts,
}: {
  status: LiveStreamStatus;
  feedback: LiveStreamFeedback;
  live: LiveStreamLiveQuery;
  accounts: LiveStreamAccountsQuery;
  sectionRef?: Ref<HTMLElement>;
  onOpenAccounts?: () => void;
}) {
  const t = useT();
  const activity = live.data;

  let sectionStatus: { label: string; tone: StatusTextTone } | undefined;
  if (activity?.needsPlatformConfirmation || activity?.state === "uncertain") {
    sectionStatus = { label: t("Needs confirmation"), tone: "failed" };
  } else if (activity?.state === "owner_step") {
    sectionStatus = { label: t("Needs confirmation"), tone: "needs-you" };
  } else if (activity?.state === "failed") {
    sectionStatus = { label: t("Failed"), tone: "failed" };
  } else if (activity?.state === "streaming") {
    sectionStatus = { label: t("Streaming"), tone: "done" };
  } else if (activity?.state === "starting") {
    sectionStatus = { label: t("Starting…"), tone: "running" };
  } else if (activity?.state === "stopping") {
    sectionStatus = { label: t("Stopping…"), tone: "running" };
  }

  return (
    <LiveSection
      sectionRef={sectionRef}
      title={t("Go live")}
      status={
        sectionStatus ? (
          <StatusText tone={sectionStatus.tone}>{sectionStatus.label}</StatusText>
        ) : null
      }
    >
      <LiveStreamControls
        obs={status.obs}
        live={live}
        accounts={accounts}
        feedback={feedback}
        onOpenAccounts={onOpenAccounts}
      />
    </LiveSection>
  );
}

/** Optional manual OBS RTMP destination + server/key credentials, tucked behind one Disclosure. */
export function ManualObsDisclosure({
  obsConfigured,
  feedback,
  streamLocked,
  manualSelected,
  selectionDisabled,
  selectionDisabledReason,
  showManualChoice,
  onToggleManual,
}: {
  obsConfigured: boolean;
  feedback: LiveStreamFeedback;
  streamLocked: boolean;
  manualSelected: boolean;
  selectionDisabled: boolean;
  selectionDisabledReason?: string;
  showManualChoice: boolean;
  onToggleManual: () => void;
}) {
  const t = useT();
  const server = useRef<HTMLInputElement>(null);
  const key = useRef<HTMLInputElement>(null);
  const streamPending = feedback.pending("obs-credentials");

  return (
    <Disclosure summary={t("Manual OBS server & stream credentials")} variant="row">
      <div className="flex flex-col gap-3 py-2">
        {showManualChoice ? (
          <div className="flex flex-col gap-1">
            <Checkbox
              size="body"
              label={t("Configured OBS server")}
              checked={manualSelected}
              disabled={selectionDisabled}
              disabledReason={selectionDisabledReason}
              onChange={onToggleManual}
            />
            <Text size="caption" tone="secondary">
              {t("Uses the server and key already set in OBS. Cannot be combined with accounts.")}
            </Text>
          </div>
        ) : null}
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const address = server.current?.value.trim();
            const secret = key.current?.value.trim();
            if (feedback.busy || streamLocked || !address || !secret) return;
            feedback.run({
              action: "obs-credentials",
              request: () =>
                liveStreamRequest("liveStream.obsCredentials", { server: address, key: secret }),
              applied: () => {
                if (key.current) key.current.value = "";
              },
            });
          }}
        >
          <TextField
            label={t("Stream server")}
            ref={server}
            required
            placeholder="rtmps://"
            maxLength={2048}
            disabled={streamPending || streamLocked}
            autoComplete="off"
          />
          <PasswordField
            label={t("Stream key")}
            ref={key}
            required
            maxLength={2048}
            disabled={streamPending || streamLocked}
            autoComplete="off"
          />
          <div>
            <Button
              variant="secondary"
              size="sm"
              type="submit"
              disabled={feedback.busy || streamLocked || !obsConfigured}
              disabledReason={
                !obsConfigured
                  ? t("Set up OBS before starting a broadcast.")
                  : streamLocked
                    ? t("Stop the current stream before changing its credentials.")
                    : t("Wait for the current live stream action to finish.")
              }
              loading={streamPending}
              success={feedback.succeeded("obs-credentials")}
              successLabel={t("Saved")}
            >
              {t("Save stream credentials")}
            </Button>
          </div>
          {feedback.error("obs-credentials") ? (
            <InlineError>{t("Could not save stream credentials")}</InlineError>
          ) : null}
        </form>
      </div>
    </Disclosure>
  );
}
