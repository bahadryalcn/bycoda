import { accountPostMetrics } from "../../../../integrations/social/post-metrics";
import { t } from "../../../../shared/i18n";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { NumberField } from "../../../../shared/ui/NumberField";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { Select } from "../../../../shared/ui/Select";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { POST_METRICS, type BoostRule, type PostMetric } from "../../model/publishingKit";
import { missingAccess, turnOnShown, type LeftBehind } from "../../model/ruleForms";
import {
  emptyFollowUpForm,
  followUpAccountIssue,
  followUpActionIssue,
  followUpActionText,
  followUpFormOf,
  followUpInput,
  followUpTriggerText,
  MAX_COMMENT_LENGTH,
  MAX_THRESHOLD,
  MAX_WINDOW_DAYS,
  metricText,
  type FollowUpForm as Form,
} from "./followUpRuleModel";
import {
  AccessNote,
  defaultProject,
  FieldPair,
  firstAccount,
  MoreOptions,
  RuleAccountField,
  RuleDialog,
  ruleDraftKey,
  ruleName,
  RuleNameField,
  RuleProjectField,
  type RuleFormProps,
} from "./RuleDialog";
import { followUpActivation } from "./ruleActions";
import { FOLLOW_UP_NEEDS } from "./ruleRows";
import { useRuleDraft } from "./useRuleDraft";

/** Comments on or reposts a post once it reaches a number. */
export function FollowUpForm({
  client,
  data,
  projects,
  projectId: fixedProject,
  accountId: filteredAccount,
  rule,
  onBack,
  onSaved,
  onClose,
}: RuleFormProps<BoostRule>) {
  const { accounts } = data;
  const kept = useRuleDraft(
    client,
    ruleDraftKey("follow-up", fixedProject, rule),
    undefined,
    (): Form & { typedName?: string } => {
      if (rule) return { ...followUpFormOf(rule), typedName: rule.name };
      const accountId = firstAccount(accounts, filteredAccount, followUpAccountIssue);
      const account = accounts.find((item) => item.id === accountId);
      return {
        ...emptyFollowUpForm(account ? [account] : []),
        projectId: defaultProject(account, fixedProject, projects),
      };
    },
  );
  const { fields: form, change } = kept;
  const account = accounts.find((item) => item.id === form.accountId);
  const metrics = account ? accountPostMetrics(account) : POST_METRICS;
  const commentIssue = account && followUpActionIssue(account, "comment");
  const repostIssue = account && followUpActionIssue(account, "repost");
  const threshold = Number(form.threshold);
  const { name } = ruleName(
    form.typedName,
    form.threshold.trim() && Number.isFinite(threshold)
      ? `${followUpTriggerText({ metric: form.metric, threshold })}: ${followUpActionText({
          action: form.action === "repost" ? { kind: "repost" } : { kind: "comment", text: "" },
        })}`
      : t("Follow up a post"),
  );
  const built = followUpInput(name, form, accounts, rule?.id);

  const access = missingAccess(
    accounts,
    form.projectId,
    new Map([[form.accountId, FOLLOW_UP_NEEDS]]),
  );
  const save = async (turnOn: boolean, left: LeftBehind) => {
    if (!("input" in built)) throw new Error(built.blocker);
    const saved = await kept.request<BoostRule>("boosts.save", built.input);
    if (!turnOn) return { name: saved.name };
    try {
      await turnOnShown(client.request, followUpActivation(saved), { access, left });
      return { name: saved.name };
    } catch (error) {
      return { name: saved.name, error };
    }
  };

  return (
    <RuleDialog
      title={rule ? t("Edit rule") : t("Follow up a post")}
      on={rule?.enabled}
      blocked={"blocker" in built ? built.blocker : undefined}
      draft={kept.draft}
      save={save}
      data={data}
      onBack={onBack}
      onSaved={onSaved}
      onClose={onClose}
    >
      {(saving) => (
        <>
          <FieldPair>
            <RuleAccountField
              accounts={accounts}
              value={form.accountId}
              issue={followUpAccountIssue}
              disabled={saving}
              onChange={(accountId) => change({ accountId })}
            />
            <RuleProjectField
              projects={projects}
              value={form.projectId}
              fixed={!!fixedProject && !rule}
              disabled={saving}
              onChange={(projectId) => change({ projectId })}
            />
          </FieldPair>
          <FieldGroup legend={t("When a post reaches")} disabled={saving}>
            <FieldPair>
              <NumberField
                label={t("Number")}
                min={1}
                max={MAX_THRESHOLD}
                value={form.threshold}
                disabled={saving}
                onChange={(event) => change({ threshold: event.target.value })}
              />
              <Select
                label={t("Of")}
                value={form.metric}
                disabled={saving}
                options={POST_METRICS.map((metric) => ({
                  value: metric,
                  label: metricText(metric),
                  disabled: !metrics.includes(metric),
                  disabledReason: t("This platform does not report this number."),
                }))}
                onValueChange={(metric) => change({ metric: metric as PostMetric })}
              />
            </FieldPair>
          </FieldGroup>
          <RadioGroup
            label={t("Then")}
            variant="inline"
            disabled={saving}
            value={form.action}
            onValueChange={(action) => change({ action: action as Form["action"] })}
            options={[
              {
                value: "comment",
                label: t("Comment on the post"),
                disabled: !!commentIssue,
                disabledReason: commentIssue,
              },
              {
                value: "repost",
                label: t("Repost"),
                disabled: !!repostIssue,
                disabledReason: repostIssue,
              },
            ]}
          />
          {form.action === "comment" ? (
            <TextareaField
              label={t("Comment")}
              value={form.text}
              maxLength={MAX_COMMENT_LENGTH}
              minRows={2}
              disabled={saving}
              onChange={(event) => change({ text: event.target.value })}
            />
          ) : null}
          <AccessNote access={access} accounts={accounts} projects={projects} />
          <MoreOptions
            value={[name, t("Watches a post for {p0} days", { p0: form.windowDays })].join(" · ")}
          >
            <RuleNameField
              value={name}
              disabled={saving}
              onChange={(typedName) => change({ typedName })}
            />
            <NumberField
              label={t("Days to watch a post")}
              min={1}
              max={MAX_WINDOW_DAYS}
              value={form.windowDays}
              disabled={saving}
              onChange={(event) => change({ windowDays: event.target.value })}
            />
          </MoreOptions>
        </>
      )}
    </RuleDialog>
  );
}
