import { useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Sparkles } from "../../../../shared/ui/icons";
import { Text } from "../../../../shared/ui/Text";
import { replyActivation, reviewed, turnOnShown } from "../../model/ruleForms";
import type { SocialRule } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import type {
  RuleChange,
  RuleSimplifyProposal,
  RuleSimplifySuggestion,
} from "../../model/socialSuggestions";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { outdatedHost } from "./RuleDialog";
import { thenReload } from "./ruleActions";

function changeLabel(field: RuleChange["field"]): string {
  switch (field) {
    case "name":
      return t("Name");
    case "mode":
      return t("How it sends");
    case "topics":
      return t("Topics");
    case "dailyLimit":
      return t("Most answers a day");
    case "stopWords":
      return t("Stop words");
    case "answers":
      return t("Answers to");
  }
}

function changeValue(field: RuleChange["field"], value: unknown): string {
  if (field === "mode") return value === "automatic" ? t("By itself") : t("Asks me");
  if (typeof value === "number") return formatNumber(value);
  if (!Array.isArray(value)) return String(value);
  const items = value.map((item: unknown) =>
    item && typeof item === "object" && "keyword" in item ? String(item.keyword) : String(item),
  );
  return items.length ? items.join(", ") : t("None");
}

/** The Host reviews the rules of one account and project together. */
function reviewSets(rules: readonly SocialRule[]): SocialRule[][] {
  const sets = new Map<string, SocialRule[]>();
  for (const rule of rules) {
    const key = JSON.stringify([rule.accountId, rule.projectId]);
    sets.set(key, [...(sets.get(key) ?? []), rule]);
  }
  return [...sets.values()];
}

/** Asks AI which reply rules are wider than they need to be. Each change is applied by the person. */
export function RuleReview({
  client,
  rules,
  disabledReason,
  onChanged,
}: {
  client: SocialClient;
  rules: readonly SocialRule[];
  disabledReason?: string;
  onChanged: () => Promise<void>;
}) {
  const [found, setFound] = useState<{ proposals: RuleSimplifyProposal[]; notes: string[] }>();
  const { failureTitle, details, is, write } = useAccountWrite(
    t("AI could not check the rules. Try again."),
  );
  if (rules.length < 2 && !found) return null;
  const review = () => {
    setFound(undefined);
    void write("review", async () => {
      const results: RuleSimplifySuggestion[] = [];
      for (const [first, ...rest] of reviewSets(rules))
        results.push(
          await client.request<RuleSimplifySuggestion>("rules.simplify", {
            accountId: first.accountId,
            projectId: first.projectId,
            ruleIds: [first, ...rest].map((rule) => rule.id),
          }),
        );
      return {
        proposals: results.flatMap((result) => result.proposals),
        notes: results.flatMap((result) => result.notes),
      };
    })
      .then((result) => result && setFound(result))
      .catch(() => undefined);
  };
  const apply = (proposal: RuleSimplifyProposal) =>
    void write(proposal.ruleId, async () => {
      const rule = rules.find((item) => item.id === proposal.ruleId);
      await thenReload(async () => {
        const saved = await client.request<SocialRule>("automations.update", {
          id: proposal.ruleId,
          ...proposal.proposed,
          // A proposal does not carry these two, and without them the rule would answer less.
          ...(rule?.replyTo ? { replyTo: rule.replyTo } : {}),
          ...(rule?.instructions ? { instructions: rule.instructions } : {}),
          // The Host refuses it when the rule is no longer the one AI looked at.
          ...reviewed({ version: proposal.ruleVersion }),
        });
        // An edited rule is saved turned off; one that was on goes on with the narrower text.
        if (rule?.enabled) await turnOnShown(client.request, replyActivation(saved));
      }, onChanged);
      return true;
    })
      .then((done) => {
        if (!done) return;
        setFound(
          (current) =>
            current && {
              ...current,
              proposals: current.proposals.filter((item) => item.ruleId !== proposal.ruleId),
            },
        );
      })
      .catch(() => undefined);
  /** Why a suggestion can only be read. */
  const stale = (proposal: RuleSimplifyProposal) =>
    outdatedHost({ version: proposal.ruleVersion }) ??
    (rules.find((item) => item.id === proposal.ruleId)?.version === proposal.ruleVersion
      ? undefined
      : t("The rule changed since. Check again."));
  return (
    <div className="flex min-w-0 flex-col items-start gap-(--space-2)">
      <Button
        variant="ghost"
        size="sm"
        startIcon={<Sparkles className="icon-sm" aria-hidden />}
        loading={is("review")}
        disabled={!!disabledReason}
        disabledReason={disabledReason}
        onClick={review}
      >
        {t("Check these rules with AI")}
      </Button>
      {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
      {found && !found.proposals.length ? (
        <InlineMessage tone="success">{t("Nothing to change.")}</InlineMessage>
      ) : null}
      {found?.proposals.map((proposal) => {
        const reason = stale(proposal);
        return (
          <InlineMessage
            key={proposal.ruleId}
            tone="info"
            action={
              reason
                ? undefined
                : {
                    label: t("Apply"),
                    onClick: () => apply(proposal),
                    disabled: is(proposal.ruleId) || !!disabledReason,
                  }
            }
          >
            <strong>{proposal.ruleName}</strong>: {proposal.reason}
            {proposal.changes.map(({ field, before, after }) => (
              <span key={field} className="block">
                {t("{p0}: {p1} → {p2}", {
                  p0: changeLabel(field),
                  p1: changeValue(field, before),
                  p2: changeValue(field, after),
                })}
              </span>
            ))}
            {reason ? <span className="block">{reason}</span> : null}
          </InlineMessage>
        );
      })}
      {found?.notes.map((note) => (
        <Text key={note} as="p" size="secondary" tone="muted">
          {note}
        </Text>
      ))}
    </div>
  );
}
