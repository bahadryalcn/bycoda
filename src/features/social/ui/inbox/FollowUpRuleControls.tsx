import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { Switch } from "../../../../shared/ui/Switch";
import type { HostProject } from "../../../connections/public/protocol";
import type { BoostRule, BoostSetEnabledInput } from "../../model/publishingKit";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { RecordActions } from "../common/RecordControls";
import { FollowUpRuleDialog } from "./FollowUpRule";
import { followUpTriggerText } from "./followUpRuleModel";

/** The switch and the edit and delete actions of one follow-up rule, with their dialogs. */
export function FollowUpRuleControls({
  client,
  accounts,
  projects,
  rule,
  onChanged,
  onDeleted,
  onProblem,
}: {
  client: SocialClient;
  accounts: readonly SocialAccount[];
  projects: readonly HostProject[];
  rule: BoostRule;
  onChanged: (rule: BoostRule) => void;
  onDeleted: (id: string) => void;
  /** Turning the rule off failed; undefined clears the last failure. */
  onProblem: (reason: unknown) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirmation = useConfirm();
  const accountName =
    accounts.find((account) => account.id === rule.accountId)?.name ?? t("Unknown account");

  const setEnabled = async (input: BoostSetEnabledInput) =>
    onChanged(await client.request<BoostRule>("boosts.setEnabled", input));
  const turnOn = () =>
    void confirmation
      .confirm({
        title: t("Turn on {p1}?", { p1: rule.name }),
        message: t("This rule sends automatically, without another approval from you."),
        consequences: [
          followUpTriggerText(rule),
          rule.action.kind === "comment"
            ? t("{p0} comments: {p1}", { p0: accountName, p1: rule.action.text })
            : t("{p0} reposts the post.", { p0: accountName }),
        ],
        confirmLabel: t("Turn on rule"),
        danger: false,
        onConfirm: () =>
          setEnabled({
            id: rule.id,
            enabled: true,
            confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS",
            expectedUpdatedAt: rule.updatedAt,
          }),
      })
      .catch(() => undefined);
  const turnOff = async () => {
    setBusy(true);
    onProblem(undefined);
    try {
      await setEnabled({ id: rule.id, enabled: false });
    } catch (reason) {
      onProblem(reason);
    } finally {
      setBusy(false);
    }
  };
  const remove = () =>
    void confirmation
      .confirm({
        title: t("Delete {p0}?", { p0: rule.name }),
        message: t("The rule stops. Comments and reposts it already sent stay."),
        confirmLabel: t("Delete"),
        onConfirm: async () => {
          await client.request("boosts.delete", { id: rule.id });
          onDeleted(rule.id);
        },
      })
      .catch(() => undefined);

  return (
    <span className="inline-flex items-center gap-(--space-1)">
      <Switch
        aria-label={rule.name}
        compact
        checked={rule.enabled}
        disabled={busy}
        onCheckedChange={(next) => {
          if (next) turnOn();
          else void turnOff().catch(() => undefined);
        }}
      />
      <RecordActions
        name={rule.name}
        disabledReason={busy ? t("Wait for the current change to finish.") : undefined}
        onEdit={() => setEditing(true)}
        onDelete={remove}
      />
      {editing ? (
        <FollowUpRuleDialog
          client={client}
          accounts={accounts}
          projects={projects}
          rule={rule}
          onSaved={onChanged}
          onClose={() => setEditing(false)}
        />
      ) : null}
      {confirmation.dialog}
    </span>
  );
}
