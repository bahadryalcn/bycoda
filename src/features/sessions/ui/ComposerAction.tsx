import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ArrowUp, ListEnd, Play, Square } from "../../../shared/ui/icons";

export function ComposerAction({
  busy,
  submitting = null,
  finishing = false,
  sendingLabel,
  disabled = false,
  hasValue,
  allowBusySubmit = true,
  label: labelProp,
  followUpAction,
  blockedReason,
  refusedReason,
  onSend,
  onResume,
  onQueue,
  queueShortcut,
  sendShortcut = "Enter",
  stopShortcut = "Esc",
  stopping = false,
  onStop,
}: {
  busy: boolean;
  /** Submission can wait for attachments independently of the running turn. */
  submitting?: "send" | "queue" | null;
  /** The submission still waits for the last dictated words. */
  finishing?: boolean;
  /** The last message is on its way to the Host: Send shows progress under this name. */
  sendingLabel?: string;
  disabled?: boolean;
  hasValue: boolean;
  allowBusySubmit?: boolean;
  label?: string;
  /** Describes the existing follow-up route without changing send behavior. */
  followUpAction?: "queue" | "steer";
  /** Shown instead of the label while Send cannot reach its destination. */
  blockedReason?: string;
  /** Send and Queue cannot be accepted at all: both are disabled with this reason. */
  refusedReason?: string;
  onSend: () => void;
  /** Replaces the idle Send action while an empty composer can resume a stopped turn. */
  onResume?: () => void;
  /** Queue the message behind the running turn; only offered while one runs. */
  onQueue?: () => void;
  queueShortcut?: string | null;
  sendShortcut?: string;
  stopShortcut?: string | null;
  /** Stop was requested and the provider has not confirmed yet. */
  stopping?: boolean;
  onStop: () => void;
}) {
  const t = useT();
  const label = labelProp ?? t("Send");
  const submittingLabel = finishing ? t("Finishing…") : t("Sending…");
  const busyLabel =
    followUpAction && (followUpAction === "steer" ? t("Steer") : t("Queue message"));
  const sending = !!sendingLabel && !submitting;
  const idleLabel = onResume ? t("Resume") : label;
  const idleIcon = onResume ? (
    <Play className="icon-sm fill-current" strokeWidth={1.5} aria-hidden />
  ) : (
    <ArrowUp className="icon-sm" strokeWidth={1.5} />
  );
  const refused = !!refusedReason;
  if ((disabled || refused) && !busy && !submitting && !sending) {
    return (
      <Button
        variant="primary"
        tone="accent"
        motion="none"
        iconOnly
        label={idleLabel}
        shortcut={blockedReason ? null : sendShortcut}
        disabled
        disabledReason={blockedReason}
      >
        {idleIcon}
      </Button>
    );
  }
  if (busy) {
    const queueIsPrimary = followUpAction === "queue";
    const showFollowUp = (hasValue && allowBusySubmit && !disabled) || !!submitting;
    // Keep the action text and icon slot stable while the submission status changes.
    const followUpLoading = queueIsPrimary ? !!submitting : submitting === "send" || sending;
    const pendingLabel = sending ? sendingLabel : submittingLabel;
    return (
      <>
        {showFollowUp ? (
          <>
            {onQueue && !queueIsPrimary ? (
              <Button
                variant="ghost"
                motion="none"
                iconOnly
                label={t("Queue message")}
                tooltip={t("Queue message for when this turn finishes")}
                shortcut={queueShortcut}
                data-usage-guide="queue-button"
                loading={submitting === "queue"}
                loadingLabel={submittingLabel}
                disabled={refused || submitting === "send"}
                disabledReason={refusedReason ?? t("Wait for the current action to finish.")}
                onClick={onQueue}
              >
                <ListEnd className="icon-sm" strokeWidth={1.5} />
              </Button>
            ) : null}
            <Button
              variant="primary"
              tone="accent"
              motion="none"
              iconOnly={!busyLabel}
              // The name is the visible text: "Steer" never announces itself as "Send".
              label={busyLabel ?? label}
              shortcut={
                queueIsPrimary && onQueue && queueShortcut
                  ? `${sendShortcut} / ${queueShortcut}`
                  : sendShortcut
              }
              data-usage-guide={queueIsPrimary ? "queue-button" : undefined}
              // A typed message can still be queued while the previous one is sent.
              loading={followUpLoading}
              loadingLabel={busyLabel ? undefined : pendingLabel}
              aria-label={followUpLoading ? pendingLabel : undefined}
              tooltip={followUpLoading && busyLabel ? pendingLabel : undefined}
              disabled={refused || (!queueIsPrimary && submitting === "queue")}
              disabledReason={refusedReason ?? t("Wait for the current action to finish.")}
              startIcon={
                followUpAction === "steer" ? (
                  <span className="composer-steer-icon icon-sm" aria-hidden="true" />
                ) : busyLabel ? (
                  <ListEnd className="icon-sm" strokeWidth={1.5} />
                ) : undefined
              }
              onClick={onSend}
            >
              {busyLabel ? (
                <span className="composer-action-label">{busyLabel}</span>
              ) : (
                <ArrowUp className="icon-sm" strokeWidth={1.5} />
              )}
            </Button>
          </>
        ) : sending ? (
          <Button
            variant="primary"
            tone="accent"
            motion="none"
            iconOnly
            label={label}
            loading
            loadingLabel={sendingLabel}
          >
            <ArrowUp className="icon-sm" strokeWidth={1.5} />
          </Button>
        ) : null}
        <Button
          variant="secondary"
          tone="danger"
          motion="none"
          iconOnly
          label={t("Stop")}
          shortcut={stopShortcut}
          data-usage-guide="stop-button"
          loading={stopping}
          loadingLabel={t("Stopping…")}
          onClick={onStop}
        >
          <Square className="icon-sm fill-current" strokeWidth={1.5} />
        </Button>
      </>
    );
  }

  const idleDisabled = onResume
    ? !!blockedReason
    : refused || (!hasValue && !submitting) || submitting === "queue";
  return (
    <>
      {/* After the turn, delegated subagents may still run: Queue waits for them. */}
      {onQueue && hasValue ? (
        <Button
          variant="ghost"
          motion="none"
          iconOnly
          label={t("Queue message")}
          tooltip={t("Queue message for when the subagents finish")}
          shortcut={queueShortcut}
          data-usage-guide="queue-button"
          loading={submitting === "queue"}
          loadingLabel={submittingLabel}
          disabled={refused || submitting === "send"}
          disabledReason={refusedReason ?? t("Wait for the current action to finish.")}
          onClick={onQueue}
        >
          <ListEnd className="icon-sm" strokeWidth={1.5} />
        </Button>
      ) : null}
      <Button
        variant="primary"
        tone="accent"
        motion="none"
        iconOnly
        label={idleLabel}
        tooltip={idleDisabled ? undefined : blockedReason}
        shortcut={blockedReason ? null : sendShortcut}
        disabled={idleDisabled}
        disabledReason={idleDisabled ? blockedReason : undefined}
        loading={submitting === "send" || sending}
        loadingLabel={sending ? sendingLabel : submittingLabel}
        onClick={onResume ?? onSend}
        aria-description={idleDisabled ? undefined : blockedReason}
      >
        {idleIcon}
      </Button>
    </>
  );
}
