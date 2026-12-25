import { useState } from "react";
import { accountPostMetrics } from "../../../../integrations/social/post-metrics";
import { t } from "../../../../shared/i18n";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal } from "../../../../shared/ui/Modal";
import { NumberField } from "../../../../shared/ui/NumberField";
import { Select } from "../../../../shared/ui/Select";
import { TextareaField } from "../../../../shared/ui/TextareaField";
import { TextField } from "../../../../shared/ui/TextField";
import type { HostProject } from "../../../connections/public/protocol";
import { POST_METRICS, type BoostRule, type PostMetric } from "../../model/publishingKit";
import { SOCIAL_PLATFORM_NAMES, type SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "../accounts/useAccountWrite";
import { PlatformIcon } from "../common/PlatformIcon";
import { ProjectField, RecordDialogActions } from "../common/RecordControls";
import {
  followUpAccountIssue,
  followUpActionIssue,
  followUpFormOf,
  followUpInput,
  MAX_COMMENT_LENGTH,
  MAX_THRESHOLD,
  MAX_WINDOW_DAYS,
  metricText,
  type FollowUpForm,
} from "./followUpRuleModel";

/** The settings of a "When a post reaches" rule, shared by the create and edit dialogs. */
export function FollowUpRuleFields({
  accounts,
  projects,
  form,
  disabled,
  onChange,
}: {
  accounts: readonly SocialAccount[];
  projects: readonly HostProject[];
  form: FollowUpForm;
  disabled: boolean;
  onChange: (form: FollowUpForm) => void;
}) {
  const account = accounts.find((item) => item.id === form.accountId);
  const metrics = account ? accountPostMetrics(account) : POST_METRICS;
  const commentIssue = account && followUpActionIssue(account, "comment");
  const repostIssue = account && followUpActionIssue(account, "repost");
  return (
    <>
      <FieldGroup legend={t("Posts")} disabled={disabled}>
        <div className="grid min-w-0 grid-cols-1 gap-(--space-2) @[36rem]:grid-cols-2">
          <Select
            label={t("Account")}
            value={form.accountId}
            disabled={disabled}
            options={[
              ...(account ? [] : [{ value: form.accountId, label: t("Choose an account") }]),
              ...accounts.map((item) => {
                const issue = followUpAccountIssue(item);
                return {
                  value: item.id,
                  label: t("{p0} ({p1})", {
                    p0: item.name,
                    p1: SOCIAL_PLATFORM_NAMES[item.platform],
                  }),
                  icon: <PlatformIcon platform={item.platform} />,
                  disabled: !!issue,
                  disabledReason: issue,
                };
              }),
            ]}
            onValueChange={(accountId) => onChange({ ...form, accountId })}
          />
          <ProjectField
            projects={projects}
            value={form.projectId}
            disabled={disabled}
            onChange={(projectId) => onChange({ ...form, projectId })}
          />
        </div>
      </FieldGroup>
      <FieldGroup legend={t("When a post reaches")} disabled={disabled}>
        <div className="grid min-w-0 grid-cols-1 gap-(--space-2) @[36rem]:grid-cols-3">
          <NumberField
            label={t("Number")}
            min={1}
            max={MAX_THRESHOLD}
            value={form.threshold}
            disabled={disabled}
            onChange={(event) => onChange({ ...form, threshold: event.target.value })}
          />
          <Select
            label={t("Metric")}
            value={form.metric}
            disabled={disabled}
            options={POST_METRICS.map((metric) => ({
              value: metric,
              label: metricText(metric),
              disabled: !metrics.includes(metric),
              disabledReason: t("This platform does not report this number."),
            }))}
            onValueChange={(metric) => onChange({ ...form, metric: metric as PostMetric })}
          />
          <NumberField
            label={t("Days after posting")}
            min={1}
            max={MAX_WINDOW_DAYS}
            value={form.windowDays}
            disabled={disabled}
            onChange={(event) => onChange({ ...form, windowDays: event.target.value })}
          />
        </div>
      </FieldGroup>
      <FieldGroup legend={t("Action")} disabled={disabled}>
        <Select
          label={t("Action")}
          hideLabel
          controlWidth="fill"
          value={form.action}
          disabled={disabled}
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
          onValueChange={(action) =>
            onChange({ ...form, action: action as FollowUpForm["action"] })
          }
        />
        {form.action === "comment" ? (
          <TextareaField
            label={t("Comment")}
            value={form.text}
            maxLength={MAX_COMMENT_LENGTH}
            rows={3}
            disabled={disabled}
            onChange={(event) => onChange({ ...form, text: event.target.value })}
          />
        ) : null}
      </FieldGroup>
    </>
  );
}

/** Edits one rule. The Host turns a changed rule off, so the owner confirms the new settings. */
export function FollowUpRuleDialog({
  client,
  accounts,
  projects,
  rule,
  onSaved,
  onClose,
}: {
  client: SocialClient;
  accounts: readonly SocialAccount[];
  projects: readonly HostProject[];
  rule: BoostRule;
  onSaved: (rule: BoostRule) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(rule.name);
  const [form, setForm] = useState(() => followUpFormOf(rule));
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The rule could not be saved. Try again."),
  );
  const saving = is("rule");
  const built = followUpInput(name, form, accounts, rule.id);
  const save = () => {
    if (!("input" in built)) return;
    void write("rule", () => client.request<BoostRule>("boosts.save", built.input))
      .then((saved) => {
        if (!saved) return;
        onSaved(saved);
        onClose();
      })
      .catch(() => undefined);
  };
  return (
    <Modal
      title={t("Edit follow-up rule")}
      size="lg"
      closeDisabled={saving}
      onClose={() => {
        if (!saving) onClose();
      }}
      footer={
        <RecordDialogActions
          failureTitle={failureTitle}
          details={details}
          blocked={"blocker" in built ? built.blocker : undefined}
          saving={saving}
          onCancel={onClose}
          onSave={save}
        />
      }
    >
      <div className="@container flex min-w-0 flex-col gap-(--space-3)">
        {rule.enabled ? (
          <InlineMessage tone="info">
            {t("Changing this rule turns it off until you turn it on again.")}
          </InlineMessage>
        ) : null}
        <TextField
          label={t("Rule name")}
          value={name}
          maxLength={100}
          disabled={saving}
          onChange={(event) => setName(event.target.value)}
        />
        <FollowUpRuleFields
          accounts={accounts}
          projects={projects}
          form={form}
          disabled={saving}
          onChange={setForm}
        />
      </div>
    </Modal>
  );
}
