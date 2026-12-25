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
  /** Turning the rule on or off failed; undefined clears the last failure. */
  onProblem: (reason: unknown) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirmation = useConfirm();

  /** The switch is the permission to send; the Host still checks that the rule did not change. */
  const setEnabled = async (enabled: boolean) => {
    setBusy(true);
    onProblem(undefined);
    const input: BoostSetEnabledInput = enabled
      ? {
          id: rule.id,
          enabled: true,
          confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS",
          expectedUpdatedAt: rule.updatedAt,
        }
      : { id: rule.id, enabled: false };
    try {
      onChanged(await client.request<BoostRule>("boosts.setEnabled", input));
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
        onCheckedChange={(next) => void setEnabled(next).catch(() => undefined)}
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
