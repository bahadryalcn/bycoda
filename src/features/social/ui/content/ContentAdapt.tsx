import { redactDiagnosticText } from "@bycoda/account-contracts";
import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { Surface } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { useSocialPending } from "../../hooks/useSocialPending";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { adaptForChannels, type AdaptResult } from "./contentAi";
import { hasWrittenText, type ContentDraft } from "./contentDraft";
import { kitErrorText } from "./useContentKit";

export type ContentAdaptInput = {
  client: SocialClient;
  projectId?: string;
  /** Chosen accounts whose post has a text. */
  accounts: SocialAccount[];
  draft: ContentDraft;
  /** Why AI cannot work now, for example because it is stopped. */
  blocked?: string;
  /** Suggestions the owner accepted. */
  onUse: (texts: { accountId: string; text: string }[]) => void;
};

/**
 * Asks AI to rewrite the shared text for each account. Every suggestion waits for the owner on the
 * card of its account; the editor owns this state, so changing tabs keeps a running request.
 */
export function useContentAdapt({
  client,
  projectId,
  accounts,
  draft,
  blocked,
  onUse,
}: ContentAdaptInput) {
  const pending = useSocialPending();
  const [result, setResult] = useState<AdaptResult & { source: string }>();
  const [problem, setProblem] = useState<string>();
  const text = draft.text.trim();
  const link = draft.link.trim();
  const accountIds = accounts.map((account) => account.id);
  // A result belongs to the exact input it was asked for; any later edit or project switch drops it.
  const source = JSON.stringify([projectId, text, link, accountIds]);
  const current = result?.source === source ? result : undefined;
  const working = pending.is("content.adapt");
  const unavailable = working
    ? t("Working…")
    : (blocked ??
      (!projectId
        ? t("Choose a project first.")
        : !accounts.length
          ? t("Choose an account first.")
          : !hasWrittenText(draft)
            ? t("Write the post first.")
            : undefined));
  const ask = () => {
    if (unavailable) return;
    void pending
      .run("content.adapt", async () => {
        setProblem(undefined);
        setResult(undefined);
        const answer = await adaptForChannels(client, {
          projectId: projectId!,
          accountIds,
          text,
          link,
        });
        setResult({ ...answer, source });
      })
      .catch((caught: unknown) => setProblem(kitErrorText(caught)));
  };
  const drop = (ids: string[]) =>
    setResult(
      (value) =>
        value && {
          ...value,
          variants: value.variants.filter((variant) => !ids.includes(variant.accountId)),
        },
    );
  return {
    /** Why the command is closed. */
    unavailable,
    ask,
    working,
    problem,
    /** The post changed after the answer, so its suggestions no longer fit. */
    outdated: !!result?.variants.length && !current,
    suggestions: current?.variants ?? [],
    failed: current?.failed ?? [],
    blocked,
    use: (variants: AdaptResult["variants"]) => {
      onUse(variants);
      drop(variants.map((variant) => variant.accountId));
    },
    drop,
  };
}

export type ContentAdaptState = ReturnType<typeof useContentAdapt>;

/** What belongs to every account: progress, a failure and accepting all suggestions at once. */
export function AdaptSummary({ adapt, single }: { adapt: ContentAdaptState; single: boolean }) {
  if (adapt.working)
    return <LoadingText delay={false}>{t("AI is adapting the post…")}</LoadingText>;
  if (adapt.problem)
    return <InlineError details={adapt.problem}>{t("AI could not adapt the post.")}</InlineError>;
  if (adapt.outdated)
    return (
      <InlineMessage tone="neutral">
        {t("The post changed, so the suggestions were dropped.")}
      </InlineMessage>
    );
  // With one account on screen, accepting the hidden suggestions too would come as a surprise.
  if (single || adapt.suggestions.length < 2) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      className="content-action"
      disabled={!!adapt.blocked}
      disabledReason={adapt.blocked}
      onClick={() => adapt.use(adapt.suggestions)}
    >
      {t("Use all suggestions")}
    </Button>
  );
}

/** The suggestion for one account, or why there is none. */
export function AdaptSuggestion({
  adapt,
  account,
  replacesOwn,
}: {
  adapt: ContentAdaptState;
  account: SocialAccount;
  /** The account already has its own text. */
  replacesOwn: boolean;
}) {
  const failure = adapt.failed.find((item) => item.accountId === account.id);
  if (failure)
    return (
      <InlineError details={failure.reason ? redactDiagnosticText(failure.reason) : undefined}>
        {t("AI could not adapt the text.")}
      </InlineError>
    );
  const suggestion = adapt.suggestions.find((item) => item.accountId === account.id);
  if (!suggestion) return null;
  return (
    <Surface
      as="section"
      aria-label={t("Suggestion for {p0}", { p0: account.name })}
      variant="inset"
      padding="sm"
      className="content-suggestion"
    >
      <Text size="caption" tone="muted">
        {replacesOwn ? t("AI suggestion, replaces this account's own text") : t("AI suggestion")}
      </Text>
      <Text as="p" size="body" className="content-preview-text">
        {suggestion.text}
      </Text>
      <span className="content-suggestion-actions">
        <Button
          variant="secondary"
          size="sm"
          disabled={!!adapt.blocked}
          disabledReason={adapt.blocked}
          onClick={() => adapt.use([suggestion])}
        >
          {t("Use")}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => adapt.drop([account.id])}>
          {t("Discard")}
        </Button>
      </span>
    </Surface>
  );
}
