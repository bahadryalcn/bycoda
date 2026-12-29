import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { Plus, Trash2 } from "../../../../shared/ui/icons";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { NumberField } from "../../../../shared/ui/NumberField";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { TagInput } from "../../../../shared/ui/TagInput";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { TextField } from "../../../../shared/ui/TextField";
import {
  missingAccess,
  movedFact,
  REPLY_DAILY_LIMIT,
  replyPermissions,
  saveReplyRule,
  type LeftBehind,
  type ReplyAnswer,
  type ReplyRuleForm as ReplyForm,
} from "../../model/ruleForms";
import type { SocialProjectProfile, SocialRule } from "../../model/social";
import { effectiveSocialPolicy } from "../../model/socialPolicy";
import { uniqueTags } from "../audience/audienceModel";
import {
  AccessNote,
  defaultProject,
  FieldPair,
  firstAccount,
  MoreOptions,
  outdatedHost,
  RuleAccountField,
  RuleDialog,
  ruleDraftKey,
  ruleName,
  RuleNameField,
  RuleProjectField,
  type RuleFormProps,
} from "./RuleDialog";
import { RuleModelField } from "./RuleModelField";
import { useRuleDraft } from "./useRuleDraft";

const DEFAULT_LIMIT = { all: "100", exact: "10" } as const;
const MAX_ANSWERS = 20;
/** One exact answer; `key` keeps a row's field focused while rows are removed. */
type AnswerRow = ReplyAnswer & { key: string };

type Fields = {
  accountId: string;
  /** Follows the account until the person picks one. */
  picked?: string;
  trigger: SocialRule["trigger"];
  answer: ReplyForm["answer"];
  instructions: string;
  answers: AnswerRow[];
  mode: ReplyForm["mode"];
  limit?: string;
  stopWords: string[];
  typedName?: string;
};

const newAnswer = (): AnswerRow => ({ key: crypto.randomUUID(), keyword: "", text: "" });

function savedAnswers(rule: SocialRule, profile: SocialProjectProfile | undefined): AnswerRow[] {
  return rule.answers.map(({ keyword, factId }) => {
    const text = profile?.facts.find((fact) => fact.id === factId)?.text ?? "";
    return {
      key: crypto.randomUUID(),
      keyword,
      text,
      fact: { id: factId, text, projectId: rule.projectId },
    };
  });
}

/** The project's knowledge has another text for this answer, or none any more. */
function MovedAnswer({
  answer,
  moved,
  disabled,
  onChange,
}: {
  answer: AnswerRow;
  moved: ReturnType<typeof movedFact>;
  disabled: boolean;
  onChange: (patch: Partial<AnswerRow>) => void;
}) {
  if (!moved) return null;
  const { current } = moved;
  const { fact, text } = answer;
  const asNew = text.trim()
    ? { label: t("Save this one as new"), disabled, onClick: () => onChange({ fact: undefined }) }
    : undefined;
  if (current === undefined)
    return (
      <InlineMessage tone="warning" action={asNew}>
        {t("This answer was deleted from the project's knowledge.")}
      </InlineMessage>
    );
  return (
    <InlineMessage
      tone="warning"
      action={{
        label: t("Use the current text"),
        disabled,
        onClick: () => onChange({ text: current, fact: { ...fact!, text: current } }),
      }}
      secondaryAction={asNew}
    >
      {t("The project's knowledge now says: “{p0}”", { p0: current })}
    </InlineMessage>
  );
}

/** Answers comments or messages: every one with AI, or a set text to a set message. */
export function ReplyRuleForm({
  client,
  data,
  projects,
  projectId: fixedProject,
  accountId: filteredAccount,
  rule,
  onBack,
  onSaved,
  onClose,
}: RuleFormProps<SocialRule>) {
  const { accounts, profiles } = data;
  const form = useRuleDraft(client, ruleDraftKey("reply", fixedProject, rule), rule, (): Fields => {
    const saved = rule
      ? savedAnswers(
          rule,
          profiles.find((item) => item.projectId === rule.projectId),
        )
      : [];
    return {
      accountId: rule?.accountId ?? firstAccount(accounts, filteredAccount),
      picked: rule?.projectId,
      trigger: rule?.trigger ?? "message",
      answer: rule && rule.replyTo !== "all" ? "exact" : "all",
      instructions: rule?.instructions ?? "",
      answers: saved.length ? saved : [newAnswer()],
      mode: rule?.mode === "automatic" ? "automatic" : "approval",
      limit: rule ? String(rule.dailyLimit) : undefined,
      stopWords: rule?.stopWords ?? [],
      typedName: rule?.name,
    };
  });
  const { change } = form;
  const { accountId, picked, trigger, answer, instructions, answers, mode, limit, stopWords } =
    form.fields;
  const account = accounts.find((item) => item.id === accountId);
  const projectId = picked ?? defaultProject(account, fixedProject, projects);
  const profile = profiles.find((item) => item.projectId === projectId);
  const dailyLimit = limit ?? DEFAULT_LIMIT[answer];
  const accountName = account?.name ?? "";
  const { name, problem } = ruleName(
    form.fields.typedName,
    answer === "exact" && answers[0]?.keyword.trim()
      ? t("Answer “{p0}”", { p0: answers[0].keyword.trim() })
      : trigger === "message"
        ? t("Answer messages on {p0}", { p0: accountName })
        : t("Answer comments on {p0}", { p0: accountName }),
  );
  const maximum = REPLY_DAILY_LIMIT[answer];
  const parsedLimit = Number(dailyLimit);
  const noModel =
    answer === "all" &&
    !!account &&
    !effectiveSocialPolicy(data.policies, account.platform, rule?.agent).agent;
  const keywords = answers.map((item) => item.keyword.trim().toLocaleLowerCase());
  const blocked =
    outdatedHost(rule) ??
    (!account
      ? t("Choose an account.")
      : !projectId
        ? t("Choose a project first.")
        : noModel
          ? t("Choose the AI model that writes the answers.")
          : answer === "exact" && answers.some((item) => !item.keyword.trim() || !item.text.trim())
            ? t("Write each message and its answer.")
            : answer === "exact" && new Set(keywords).size < keywords.length
              ? t("Each message can have one answer.")
              : answer === "exact" && answers.some((item) => movedFact(item, projectId, profile))
                ? t("Choose what to do with the changed answer.")
                : !Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > maximum
                  ? t("Enter a daily limit between {p0} and {p1}.", {
                      p0: formatNumber(1),
                      p1: formatNumber(maximum),
                    })
                  : problem);

  const needs = new Map([[accountId, replyPermissions(mode)]]);
  const save = async (turnOn: boolean, left: LeftBehind) => {
    const { saved, turnOnError } = await saveReplyRule(
      form.request,
      {
        name,
        account: account!,
        projectId,
        trigger,
        answer,
        instructions,
        answers,
        mode,
        dailyLimit: parsedLimit,
        stopWords: uniqueTags(stopWords),
      },
      {
        ruleId: rule?.id,
        version: form.version,
        profile,
        agent: rule?.agent,
        turnOn,
        left,
        idFor: form.idFor,
      },
    );
    return { name: saved.name, error: turnOnError };
  };
  const changeAnswer = (key: string, patch: Partial<AnswerRow>) =>
    change({ answers: answers.map((item) => (item.key === key ? { ...item, ...patch } : item)) });

  return (
    <RuleDialog
      title={rule ? t("Edit rule") : t("Answer people")}
      on={rule?.enabled}
      blocked={blocked}
      draft={form.draft}
      save={save}
      data={data}
      onBack={onBack}
      onSaved={onSaved}
      onClose={onClose}
    >
      {(saving) => (
        <>
          <RadioGroup
            label={t("What to answer")}
            variant="inline"
            disabled={saving}
            value={trigger}
            onValueChange={(next) => change({ trigger: next as SocialRule["trigger"] })}
            options={[
              { value: "message", label: t("Messages") },
              { value: "comment", label: t("Comments on my posts") },
            ]}
          />
          <FieldPair>
            <RuleAccountField
              accounts={accounts}
              value={accountId}
              disabled={saving}
              onChange={(next) => change({ accountId: next })}
            />
            <RuleProjectField
              projects={projects}
              value={projectId}
              fixed={!!fixedProject && !rule}
              disabled={saving}
              onChange={(next) => change({ picked: next })}
            />
          </FieldPair>
          <RadioGroup
            label={t("Which ones")}
            disabled={saving}
            value={answer}
            onValueChange={(next) => change({ answer: next as ReplyForm["answer"] })}
            options={[
              {
                value: "all",
                label: trigger === "message" ? t("Every message") : t("Every comment"),
                description: t("AI writes each answer."),
              },
              {
                value: "exact",
                label: t("Only when they write exactly…"),
                description: t(
                  "Your own text is sent. Anything else gets a draft for you to check.",
                ),
              },
            ]}
          />
          {answer === "all" ? (
            <>
              {noModel ? (
                <RuleModelField
                  client={client}
                  policies={data.policies}
                  onSaved={() => void data.reload()}
                />
              ) : null}
              <TextareaField
                label={t("Instructions for AI (optional)")}
                placeholder={t("Keep it short. Send price questions to the website.")}
                value={instructions}
                maxLength={4000}
                minRows={2}
                disabled={saving}
                onChange={(event) => change({ instructions: event.target.value })}
              />
            </>
          ) : (
            <FieldGroup legend={t("Answers")} disabled={saving}>
              {answers.map((item, index) => (
                <div key={item.key} className="flex min-w-0 flex-col gap-(--space-1)">
                  <div className="flex min-w-0 items-end gap-(--space-2)">
                    <div className="min-w-0 flex-1">
                      <TextField
                        label={
                          index
                            ? t("Message {p0} (step)", { p0: formatNumber(index + 1) })
                            : t("Message")
                        }
                        value={item.keyword}
                        maxLength={100}
                        disabled={saving}
                        onChange={(event) =>
                          changeAnswer(item.key, { keyword: event.target.value })
                        }
                      />
                    </div>
                    <div className="min-w-0 flex-2">
                      <TextField
                        label={
                          index
                            ? t("Answer {p0}", { p0: formatNumber(index + 1) })
                            : t("Answer (text)")
                        }
                        value={item.text}
                        maxLength={2000}
                        disabled={saving}
                        onChange={(event) => changeAnswer(item.key, { text: event.target.value })}
                      />
                    </div>
                    {answers.length > 1 ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        iconOnly
                        label={t("Remove answer {p0}", { p0: formatNumber(index + 1) })}
                        disabled={saving}
                        onClick={() =>
                          change({ answers: answers.filter((other) => other.key !== item.key) })
                        }
                      >
                        <Trash2 className="icon-sm" aria-hidden />
                      </Button>
                    ) : null}
                  </div>
                  <MovedAnswer
                    answer={item}
                    moved={movedFact(item, projectId, profile)}
                    disabled={saving}
                    onChange={(patch) => changeAnswer(item.key, patch)}
                  />
                </div>
              ))}
              <div>
                <Button
                  variant="ghost"
                  size="sm"
                  startIcon={<Plus className="icon-sm" aria-hidden />}
                  disabled={saving || answers.length >= MAX_ANSWERS}
                  disabledReason={
                    answers.length >= MAX_ANSWERS
                      ? t("A rule can have at most {p0} answers.", {
                          p0: formatNumber(MAX_ANSWERS),
                        })
                      : undefined
                  }
                  onClick={() => change({ answers: [...answers, newAnswer()] })}
                >
                  {t("Add answer")}
                </Button>
              </div>
            </FieldGroup>
          )}
          <RadioGroup
            label={t("How it sends")}
            disabled={saving}
            value={mode}
            onValueChange={(next) => change({ mode: next as ReplyForm["mode"] })}
            options={[
              {
                value: "approval",
                label: t("Asks me"),
                description: t("Each answer waits for your approval."),
              },
              {
                value: "automatic",
                label: t("By itself"),
                description: t("Answers are sent without asking you."),
              },
            ]}
          />
          <AccessNote
            access={account ? missingAccess([account], projectId, needs) : []}
            accounts={accounts}
            projects={projects}
          />
          <MoreOptions
            value={[
              name,
              t("{p0} a day", { p0: dailyLimit }),
              stopWords.length ? t("Stops at {p0}", { p0: stopWords.join(", ") }) : undefined,
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <RuleNameField
              value={name}
              disabled={saving}
              onChange={(typedName) => change({ typedName })}
            />
            <NumberField
              label={t("Most answers a day")}
              min={1}
              max={maximum}
              value={dailyLimit}
              disabled={saving}
              onChange={(event) => change({ limit: event.target.value })}
            />
            <TagInput
              label={t("Stop words")}
              description={t("The rule turns itself off when someone writes one of these.")}
              descriptionVisible
              value={stopWords}
              onValueChange={(next) => change({ stopWords: next })}
              placeholder={t("Add a word…")}
              inputProps={{ disabled: saving }}
            />
          </MoreOptions>
        </>
      )}
    </RuleDialog>
  );
}
