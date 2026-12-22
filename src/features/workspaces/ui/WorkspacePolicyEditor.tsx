import type { ReactNode } from "react";
import { Text } from "../../../shared/ui/Text";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { NumberField } from "../../../shared/ui/NumberField";
import { Select } from "../../../shared/ui/Select";
import { Group, Row, SettingsFeedback, SettingsSaveBar, Toggle } from "../../../shared/ui/settings";
import { workspacePolicyChanges } from "./workspacePolicyChanges";
import type {
  WorkspacePolicy,
  WorkspacePolicyOverride,
  WorkspaceRpcResponse,
} from "../model/contracts";
import { lifecycleLabel, type PolicyDiskErrors } from "../model/workspacePresentation";
import styles from "./WorkspacePolicySettings.module.css";

const GIB = 1_073_741_824;
const DAY = 86_400_000;
const retentionStates = ["idle", "finished", "merged", "abandoned"] as const;
const retentionChoices = [0, DAY, 7 * DAY, 14 * DAY, 30 * DAY, "never"] as const;
const fieldValue = (value: number) => (Number.isFinite(value) ? value : "");

/** One policy control under a muted caption; selects and number fields share the same tier. */
function PolicyField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.policyField}>
      <Text size="caption" tone="muted" leading="inherit">
        {label}
      </Text>
      {children}
    </div>
  );
}

export function WorkspacePolicyEditor({
  draft,
  policy,
  saving,
  saved,
  saveError,
  dirty,
  loading,
  policyConflict,
  diskErrors,
  discardDraft,
  save,
  update,
  onKeepEdits,
}: {
  draft: WorkspacePolicy;
  policy: WorkspaceRpcResponse<"projects.workspacePolicy.get">;
  saving: boolean;
  saved: boolean;
  saveError?: string;
  dirty: boolean;
  loading: boolean;
  policyConflict: boolean;
  diskErrors: PolicyDiskErrors;
  discardDraft: () => void;
  save: (override?: WorkspacePolicyOverride) => Promise<boolean>;
  update: (next: WorkspacePolicy) => void;
  onKeepEdits: () => void;
}) {
  const { confirm, dialog } = useConfirm();
  const reset = async () => {
    const approved = await confirm({
      title: t("Reset to Host defaults"),
      message: t("Reset removes the whole override immediately."),
      confirmLabel: t("Reset"),
    });
    if (approved) await save({});
  };
  const hasProjectOverride = policy.resolved.appliedScopes.includes("project");
  const invalidDisk = Object.keys(diskErrors).length > 0;
  const listed = dirty ? workspacePolicyChanges(draft, policy.resolved.policy, update) : [];
  // Anything the list does not name still counts, so Save never hides behind a clean count.
  const changes = dirty && !listed.length ? [{ id: "other", label: t("Other changes") }] : listed;
  return (
    <>
      {dialog}
      <Group
        title={t("Defaults for new workspaces")}
        layout="full"
        id="workspace-policy"
        description={t("Saving stores every value as a project override.")}
        action={
          hasProjectOverride ? (
            <Button
              variant="link"
              // Reset replaces the draft, so unsaved edits are saved or discarded first.
              disabled={saving || loading || dirty}
              disabledReason={dirty ? t("Save or discard your edits first.") : undefined}
              aria-haspopup="dialog"
              onClick={reset}
            >
              {t("Reset to Host defaults")}
            </Button>
          ) : undefined
        }
      >
        {policyConflict ? (
          <SettingsFeedback
            state="warning"
            action={{ label: t("Reload Host policy"), disabled: saving, onClick: discardDraft }}
            secondaryAction={{ label: t("Keep my edits"), disabled: saving, onClick: onKeepEdits }}
          >
            {t(
              "The saved policy changed while you were editing. Reload it and lose your edits, or keep them and save over the new revision.",
            )}
          </SettingsFeedback>
        ) : null}
        <Row
          id="default-workspace-mode"
          label={t("Default workspace")}
          description={t("Worktree gives each session its own folder and branch.")}
        >
          <Select
            hideLabel
            label={t("Default workspace")}
            disabled={saving}
            value={draft.defaultMode}
            options={[
              { value: "worktree", label: t("Worktree") },
              { value: "current", label: t("Current checkout") },
            ]}
            onValueChange={(defaultMode) =>
              update({
                ...draft,
                defaultMode: defaultMode as WorkspacePolicy["defaultMode"],
              })
            }
          />
        </Row>
        <Row
          id="workspace-pinning"
          label={t("Pin workspaces")}
          info={t("Pinned workspaces are never cleaned up automatically.")}
        >
          <Toggle
            label={t("Pin workspaces")}
            on={draft.pinned}
            disabled={saving}
            onChange={(pinned) => update({ ...draft, pinned })}
          />
        </Row>
        <Row
          id="workspace-retention"
          label={t("Automatic cleanup")}
          info={t("Active and pinned workspaces are excluded")}
          stacked
        >
          <div className={styles.retentionGrid}>
            {retentionStates.map((state) => {
              const period = draft.retention[state];
              const label = lifecycleLabel(state);
              return (
                <PolicyField key={state} label={label}>
                  <Select
                    hideLabel
                    controlWidth="fill"
                    className="w-full"
                    label={t("{p0} retention", { p0: label })}
                    value={String(period)}
                    disabled={saving}
                    options={[
                      ...retentionChoices.map((value) => ({
                        value: String(value),
                        label:
                          value === "never"
                            ? t("Never")
                            : value === 0
                              ? t("Immediately")
                              : value === DAY
                                ? t("24 hours")
                                : t("{p0} days", { p0: value / DAY }),
                      })),
                      ...(!retentionChoices.includes(period as (typeof retentionChoices)[number])
                        ? [
                            {
                              value: String(period),
                              label: t("{p0} days", {
                                p0: Math.round((Number(period) / DAY) * 100) / 100,
                              }),
                            },
                          ]
                        : []),
                    ]}
                    onValueChange={(value) =>
                      update({
                        ...draft,
                        retention: {
                          ...draft.retention,
                          [state]: value === "never" ? "never" : Number(value),
                        },
                      })
                    }
                  />
                </PolicyField>
              );
            })}
          </div>
        </Row>
        <Row id="workspace-disk-policy" label={t("Limits")} stacked>
          <div className={styles.limitsGrid}>
            <PolicyField label={t("Directory budget (GiB)")}>
              <NumberField
                hideLabel
                className="w-full"
                label={t("Directory budget (GiB)")}
                min={1}
                step={1}
                disabled={saving}
                error={diskErrors.budget}
                value={fieldValue(draft.disk.budgetBytes / GIB)}
                onChange={(event) =>
                  update({
                    ...draft,
                    disk: {
                      ...draft.disk,
                      budgetBytes: event.target.valueAsNumber * GIB,
                    },
                  })
                }
              />
            </PolicyField>
            <PolicyField label={t("Warn at (%)")}>
              <NumberField
                hideLabel
                className="w-full"
                label={t("Warn at (%)")}
                min={1}
                max={100}
                step={1}
                disabled={saving}
                error={diskErrors.warning}
                value={fieldValue(draft.disk.warningRatio * 100)}
                onChange={(event) =>
                  update({
                    ...draft,
                    disk: {
                      ...draft.disk,
                      warningRatio: event.target.valueAsNumber / 100,
                    },
                  })
                }
              />
            </PolicyField>
            <PolicyField label={t("Minimum free space (GiB)")}>
              <NumberField
                hideLabel
                className="w-full"
                label={t("Minimum free space (GiB)")}
                min={1}
                step={1}
                disabled={saving}
                error={diskErrors.minimumFree}
                value={fieldValue(draft.disk.minimumFreeBytes / GIB)}
                onChange={(event) =>
                  update({
                    ...draft,
                    disk: {
                      ...draft.disk,
                      minimumFreeBytes: event.target.valueAsNumber * GIB,
                    },
                  })
                }
              />
            </PolicyField>
          </div>
        </Row>
      </Group>
      <SettingsSaveBar
        id="workspace-policy"
        title={t("Defaults for new workspaces")}
        changes={changes}
        pending={saving}
        saved={saved}
        canSave={!invalidDisk && !loading && !policyConflict}
        discardEnabled={dirty && !loading}
        onDiscard={discardDraft}
        onSave={() => save()}
      >
        {saveError ? (
          <SettingsFeedback state="error" details={saveError}>
            {t("Could not update workspace settings.")}
          </SettingsFeedback>
        ) : null}
      </SettingsSaveBar>
    </>
  );
}
