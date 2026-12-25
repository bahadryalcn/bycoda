import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { DisabledReason, gateProps, type ActionGate } from "../common/DisabledReason";
import { PlatformIcon } from "../common/PlatformIcon";
import { adaptForChannels, type AdaptResult } from "./contentAi";
import { hasWrittenText, type ContentDraft } from "./contentDraft";
import { accountLabel } from "./contentRules";
import { kitErrorText } from "./useContentKit";

export type ContentAdaptProps = {
  client: SocialClient;
  projectId?: string;
  /** Selected accounts whose post has a text. */
  accounts: SocialAccount[];
  /** The open channel; only its suggestion is shown. Undefined shows all of them. */
  channel?: string;
  draft: ContentDraft;
  aiStopped: boolean;
  /** Why the post cannot be changed right now. */
  locked?: string;
  /** Suggestions the owner accepted. */
  onUse: (texts: { accountId: string; text: string }[]) => void;
};

const closed = (reason: string): ActionGate => ({ disabled: true, disabledReason: reason });

/** Asks AI to rewrite the shared text for each channel. Every suggestion waits for the owner. */
export function ContentAdapt({
  client,
  projectId,
  accounts,
  channel,
  draft,
  aiStopped,
  locked,
  onUse,
}: ContentAdaptProps) {
  const pending = useSocialPending();
  const [result, setResult] = useState<AdaptResult & { source: string }>();
  const [problem, setProblem] = useState<string>();
  const text = draft.text.trim();
  const link = draft.link.trim();
  const accountIds = accounts.map((account) => account.id);
  // A result belongs to the exact input it was asked for; any later edit or project switch drops it.
  const source = JSON.stringify([projectId, text, link, accountIds]);
  const current = result?.source === source ? result : undefined;
  const label = (accountId: string) => {
    const account = accounts.find((item) => item.id === accountId);
    return account ? accountLabel(account) : accountId;
  };
  const disabled = !!locked;
  const gate: ActionGate = locked
    ? closed(locked)
    : aiStopped
      ? closed(t("AI is stopped. Resume it from the top bar."))
      : !projectId
        ? closed(t("Choose a project first."))
        : !accounts.length
          ? closed(t("Choose an account first."))
          : !hasWrittenText(draft)
            ? closed(t("Write the post first."))
            : { disabled: false };
  const ask = () =>
    void pending
      .run("content.adapt", async () => {
        setProblem(undefined);
        setResult(undefined);
        try {
          const answer = await adaptForChannels(client, {
            projectId: projectId!,
            accountIds,
            text,
            link,
          });
          setResult({ ...answer, source });
        } catch (caught) {
          setProblem(kitErrorText(caught));
        }
      })
      .catch((caught: unknown) => setProblem(kitErrorText(caught)));
  const drop = (ids: string[]) =>
    setResult(
      (value) =>
        value && {
          ...value,
          variants: value.variants.filter((variant) => !ids.includes(variant.accountId)),
        },
    );
  const use = (variants: AdaptResult["variants"]) => {
    onUse(variants);
    drop(variants.map((variant) => variant.accountId));
  };
  const visible = <T extends { accountId: string }>(items: T[] | undefined) =>
    (items ?? []).filter((item) => !channel || item.accountId === channel);
  const suggestions = visible(current?.variants);
  const failed = visible(current?.failed);
  if (channel && !suggestions.length && !failed.length) return null;
  return (
    <div className="content-ai">
      {channel ? null : (
        <DisabledReason
          variant="secondary"
          size="sm"
          loading={pending.is("content.adapt")}
          onClick={ask}
          {...gateProps(gate)}
        >
          {t("Adapt for each channel")}
        </DisabledReason>
      )}
      {problem && !channel ? (
        <InlineError details={problem}>{t("AI could not adapt the post.")}</InlineError>
      ) : null}
      {result && !current && !channel ? (
        <InlineMessage tone="neutral">
          {t("The post changed, so the suggestions were dropped.")}
        </InlineMessage>
      ) : null}
      {failed.map((failure) => (
        <InlineError
          key={failure.accountId}
          details={failure.reason ? redactDiagnosticText(failure.reason) : undefined}
        >
          {t("{p0}: AI could not adapt the text.", { p0: label(failure.accountId) })}
        </InlineError>
      ))}
      {suggestions.map((suggestion) => {
        const account = accounts.find((item) => item.id === suggestion.accountId);
        return (
          <Surface
            as="section"
            key={suggestion.accountId}
            aria-label={t("Suggestion for {p0}", { p0: label(suggestion.accountId) })}
            variant="card"
            padding="sm"
            className="content-ai-suggestion"
          >
            <span className="content-platform-heading">
              {account ? <PlatformIcon platform={account.platform} className="icon-sm" /> : null}
              <Text weight="medium">{account?.name ?? suggestion.accountId}</Text>
            </span>
            <Text
              as="p"
              size="body"
              tone="inherit"
              leading="inherit"
              className="content-preview-text"
            >
              {suggestion.text}
            </Text>
            {draft.overrides[suggestion.accountId] ? (
              <Text size="caption" tone="muted">
                {t("Replaces the text written for this channel.")}
              </Text>
            ) : null}
            <span className="content-suggestion-actions">
              <Button
                variant="secondary"
                size="sm"
                disabled={disabled}
                disabledReason={locked}
                onClick={() => use([suggestion])}
              >
                {t("Use this text")}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => drop([suggestion.accountId])}>
                {t("Discard")}
              </Button>
            </span>
          </Surface>
        );
      })}
      {suggestions.length > 1 ? (
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          disabledReason={locked}
          onClick={() => use(current!.variants)}
        >
          {t("Use all suggestions")}
        </Button>
      ) : null}
    </div>
  );
}
