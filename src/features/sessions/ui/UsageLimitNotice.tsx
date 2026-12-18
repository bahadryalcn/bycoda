import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../../../shared/ui/Button";
import { NoticeLink, type NoticeAction } from "../../../shared/ui/Notice";
import { Text } from "../../../shared/ui/Text";
import { useFormat, useT } from "../../../shared/i18n";
import { Gauge } from "../../../shared/ui/icons";
import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import type { ProviderAccountProvider } from "../../providers/model/providerAccounts";
import type { HarnessId, UsageLimit } from "../model/session";
import {
  getModelSnapshot,
  loadFavoriteModels,
  loadRecentModelChoices,
  subscribeModels,
} from "../model/models";
import {
  formatUsageLimitResetWith,
  suggestUsageLimitModels,
  usageLimitResetDelay,
} from "../model/usageLimit";
import { HarnessIcon } from "./HarnessIcon";
import { ProviderAccountMenu } from "./ProviderAccountMenu";
import { NoticeActionButton, TranscriptNotice } from "./TranscriptNotice";
import { useModelSource } from "./modelSource";

export function UsageLimitNotice({
  limit,
  harness,
  provider,
  accountId,
  modelId,
  onResume,
  resumeDisabled,
  onResumeAtReset,
  onSwitchAccount,
  onSwitchModel,
  onContinueWithModel,
  onDismiss,
  title,
  providerSummary,
}: {
  limit: UsageLimit;
  /** The session's current harness, used to suggest other available models. */
  harness?: HarnessId;
  /** Set for claude/codex; with `accountId`, other accounts can take over. */
  provider?: ProviderAccountProvider;
  accountId?: string;
  modelId?: string;
  onResume?: () => void;
  resumeDisabled?: boolean;
  onResumeAtReset?: (enabled: boolean) => void;
  onSwitchAccount?: (accountId: string) => void;
  /** Opens the composer's model picker to continue on another model. */
  onSwitchModel?: () => void;
  /** Switches directly to a suggested model and continues the conversation. */
  onContinueWithModel?: (harness: HarnessId, modelId: string) => void;
  onDismiss?: () => void;
  /** Names the limit when the provider said which one (weekly). */
  title?: string;
  providerSummary?: string;
}) {
  const t = useT();
  const format = useFormat();
  const models = useModelSource();
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  const [recentChoices] = useState(loadRecentModelChoices);
  const modelCredits = limit.reason === "model-credits";
  const ready = limit.recoveryFrom !== undefined;
  const resetsAt = ready || modelCredits ? undefined : limit.resetsAt;
  const currentHarness = harness ?? provider;
  const suggestedModels =
    !ready && !resumeDisabled && onContinueWithModel
      ? suggestUsageLimitModels({
          currentHarness,
          currentModelId: modelId,
          modelCredits,
          recent: recentChoices,
          favorites: loadFavoriteModels(),
          source: models,
        })
      : [];
  const canSuggest =
    modelCredits && !ready && onSwitchModel && provider === "claude" && models.available("claude");
  const current = canSuggest && modelId ? models.resolve("claude", modelId) : undefined;
  const currentFamily = current?.name.match(/\b(?:opus|sonnet|haiku|fable)\b/i)?.[0].toLowerCase();
  const alternatives = canSuggest ? models.modelsFor("claude") : [];
  const alternative = ["opus", "sonnet", "haiku"]
    .filter((family) => family !== currentFamily)
    .map((family) =>
      alternatives.find((model) => model.name.toLowerCase().split(/\W+/).includes(family)),
    )
    .find(Boolean);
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
  const resetText =
    resetsAt == null
      ? unknownText
      : waiting
        ? t("Resets {p0}", { p0: formatUsageLimitResetWith(resetsAt, now, t, format) })
        : t("Limit has reset");
  const creditText =
    suggestedModels.length > 0
      ? (providerSummary ?? t("Switch to another model to continue."))
      : alternative
        ? t("Try {p0} or choose another model.", { p0: alternative.name })
        : t("Switch to another model to continue.");

  // The toggle names the action it performs: "Cancel auto-resume" while armed, "Resume at reset" to arm.
  const resume: NoticeAction | undefined =
    !waiting && (!modelCredits || ready) && onResume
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
    ready ? undefined : modelCredits ? creditText : resetText,
    !waiting && !onResume && !modelCredits ? t("Send a message to continue.") : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <TranscriptNotice
      data-usage-limit
      kind={ready ? "info" : "warning"}
      icon={ready ? undefined : <Gauge className="icon-md" aria-hidden />}
      title={
        ready
          ? t("Ready to continue")
          : (title ?? (modelCredits ? t("Usage credits required") : t("Usage limit reached")))
      }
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
    >
      {suggestedModels.length > 0 && onContinueWithModel ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5" data-usage-limit-suggestions>
          <Text as="span" size="caption" tone="secondary">
            {t("Continue with")}
          </Text>
          {suggestedModels.map((model) => (
            <Button
              key={`${model.harness}:${model.id}`}
              type="button"
              variant="chip"
              size="sm"
              onClick={() => onContinueWithModel(model.harness, model.id)}
            >
              <HarnessIcon harness={model.harness} className="icon-sm shrink-0" />
              <span>{model.name}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </TranscriptNotice>
  );
}
