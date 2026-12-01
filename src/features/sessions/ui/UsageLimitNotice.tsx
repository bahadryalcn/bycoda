import { useEffect, useState } from "react";
import { NoticeLink, type NoticeAction } from "../../../shared/ui/Notice";
import { useFormat, useT } from "../../../shared/i18n";
import { Gauge } from "../../../shared/ui/icons";
import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import type { ProviderAccountProvider } from "../../providers/model/providerAccounts";
import type { UsageLimit } from "../model/session";
import { formatUsageLimitResetWith, usageLimitResetDelay } from "../model/usageLimit";
import { ProviderAccountMenu } from "./ProviderAccountMenu";
import { NoticeActionButton, TranscriptNotice } from "./TranscriptNotice";

export function UsageLimitNotice({
  limit,
  provider,
  accountId,
  onResume,
  resumeDisabled,
  onResumeAtReset,
  onSwitchAccount,
  onSwitchModel,
  onDismiss,
  title,
  providerSummary,
}: {
  limit: UsageLimit;
  /** Set for claude/codex; with `accountId`, other accounts can take over. */
  provider?: ProviderAccountProvider;
  accountId?: string;
  onResume?: () => void;
  resumeDisabled?: boolean;
  onResumeAtReset?: (enabled: boolean) => void;
  onSwitchAccount?: (accountId: string) => void;
  /** Opens the composer's model picker to continue on another model. */
  onSwitchModel?: () => void;
  onDismiss?: () => void;
  /** Names the limit when the provider said which one (weekly). */
  title?: string;
  providerSummary?: string;
}) {
  const t = useT();
  const format = useFormat();
  const ready = limit.recoveryFrom !== undefined;
  const resetsAt = ready ? undefined : limit.resetsAt;
  // The minute clock drives the countdown label; it can trail the reset by up to a minute.
  const minuteNow = useMinuteNow(resetsAt != null);
  // Reason: the flip to "Resume" must land at resetsAt itself, so a one-shot deadline timer records it.
  const [deadlineNow, setDeadlineNow] = useState(0);
  useEffect(() => {
    if (resetsAt == null) return;
    const delay = usageLimitResetDelay(resetsAt, Date.now());
    if (delay === undefined) return;
    const timer = window.setTimeout(() => setDeadlineNow(Math.max(Date.now(), resetsAt)), delay);
    return () => window.clearTimeout(timer);
  }, [resetsAt]);
  const now = Math.max(minuteNow, deadlineNow);
  const waiting = resetsAt != null && resetsAt > now;

  // An unknown reset cannot be armed, so the only recovery is a direct retry. The app may still
  // find the time of a limit that was armed when it came.
  const unknownText = !limit.resumeAtReset
    ? (providerSummary ?? t("Reset time unknown"))
    : providerSummary
      ? // The provider's own text can name a time, so this does not call it unknown.
        `${providerSummary} ${t("If this chat does not resume by itself, try again when the limit has reset.")}`
      : t(
          "The reset time is unknown. If this chat does not resume by itself, try again when the limit has reset.",
        );
  const resetText = ready
    ? undefined
    : resetsAt == null
      ? unknownText
      : waiting
        ? t("Resets {p0}", { p0: formatUsageLimitResetWith(resetsAt, now, t, format) })
        : t("Limit has reset");

  // The toggle names the action it performs: "Cancel auto-resume" while armed, "Resume at reset" to arm.
  const resume: NoticeAction | undefined =
    !waiting && onResume
      ? {
          label: ready ? t("Continue") : resetsAt == null ? t("Try again") : t("Resume"),
          disabled: resumeDisabled,
          onClick: onResume,
        }
      : undefined;
  const switchModel: NoticeAction | undefined = onSwitchModel
    ? { label: t("Switch model"), onClick: onSwitchModel }
    : undefined;
  const canChangeAutoResume = waiting && onResumeAtReset;
  const primary = resume ?? (!ready ? switchModel : undefined);
  const secondary = resume && !ready ? switchModel : undefined;
  const description = [
    resetText,
    !waiting && !onResume ? t("Send a message to continue.") : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <TranscriptNotice
      data-usage-limit
      kind={ready ? "info" : "warning"}
      icon={ready ? undefined : <Gauge className="icon-md" aria-hidden />}
      title={ready ? t("Ready to continue") : (title ?? t("Usage limit reached"))}
      detail={description || undefined}
      onDismiss={onDismiss}
      dismissLabel={t("Dismiss usage limit notice")}
      extra={
        canChangeAutoResume ? (
          <NoticeLink
            action={{
              label: limit.resumeAtReset ? t("Cancel auto-resume") : t("Resume at reset"),
              onClick: () => canChangeAutoResume(!limit.resumeAtReset),
            }}
          />
        ) : undefined
      }
      actions={
        <>
          {primary ? <NoticeActionButton action={primary} /> : null}
          {secondary ? <NoticeActionButton quiet action={secondary} /> : null}
          {!ready && provider && onSwitchAccount ? (
            <ProviderAccountMenu
              variant="notice"
              provider={provider}
              accountId={accountId}
              onSelect={onSwitchAccount}
            />
          ) : null}
        </>
      }
    />
  );
}
