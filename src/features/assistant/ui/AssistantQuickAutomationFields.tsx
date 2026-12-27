import { ModelChoiceField } from "../../model-routing/public/choice";
import { openModelsSettings } from "../../settings/public/modelsSettingsLink";
import { useAutomationRoutingHost } from "../../automations/hooks/useAutomationRoutingHost";
import { useEffect, useState } from "react";
import type { AssistantQuickAutomationAction } from "../../../shared/model/assistantQuickAutomation";
import { t } from "../../../shared/i18n";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../shared/ui/FieldGroup";
import { TextField } from "../../../shared/ui/TextField";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { NumberField } from "../../../shared/ui/NumberField";
import { Select } from "../../../shared/ui/Select";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Switch } from "../../../shared/ui/Switch";
import { ModelPicker } from "../../sessions/public/ModelPicker";
import { defaultModelSettings, resolveModel } from "../../sessions/model/models";
import { RUNTIME_MODES } from "../../sessions/model/session";
import { runtimeModeLabel } from "../model/runtimeModeText";
import { REMOTE_PROVIDERS, isRemoteProvider } from "../../connections/model/protocol";
import { AutomationTriggerField } from "../../automations/public/RepeatTriggerField";
import {
  quickAutomationScheduleDraft,
  withQuickAutomationSchedule,
} from "../model/assistantQuickAutomationSchedule";
import { Text } from "../../../shared/ui/Text";
import styles from "./AssistantView.module.css";

/** One owner-reviewed repeat in the main automation schedule. No inheritance or Run now action. */
export function AssistantQuickAutomationFields({
  value,
  onChange,
  projects,
  disabled = false,
}: {
  value: AssistantQuickAutomationAction;
  onChange: (value: AssistantQuickAutomationAction) => void;
  projects: readonly { id: string; name: string; path: string }[];
  disabled?: boolean;
}) {
  const routingHost = useAutomationRoutingHost();
  const update = (patch: Partial<AssistantQuickAutomationAction>) => {
    if (!disabled) onChange({ ...value, ...patch });
  };
  return (
    <div className={styles.quickNoteFields}>
      <FieldGroup variant="bare" disabled={disabled}>
        <SearchableSelect
          label={t("Project")}
          value={projects.some((project) => project.id === value.projectId) ? value.projectId : ""}
          disabled={disabled}
          options={projects.map((project) => ({
            value: project.id,
            label: project.name,
            description: project.path,
          }))}
          onChange={(projectId) => update({ projectId })}
        />
        <TextField
          label={t("Automation name")}
          value={value.name}
          maxLength={200}
          onChange={(event) => update({ name: event.currentTarget.value })}
        />
        <TextareaField
          label={t("Automation prompt")}
          value={value.prompt}
          minRows={3}
          maxRows={10}
          onChange={(event) => update({ prompt: event.currentTarget.value })}
        />
        <div className={styles.fieldRow}>
          <FieldGroup legend={t("Execution model")} className={styles.modelField}>
            <ModelChoiceField
              routingRole="automation"
              value={value.modelChoice ?? (!value.model ? { kind: "default" } : undefined)}
              onChange={(modelChoice) => update({ modelChoice })}
              machineId={routingHost.machineId}
              supported={routingHost.supported}
              allowDefault
              disabled={disabled}
              onManage={() => openModelsSettings("roles")}
              fixed={
                <ModelPicker
                  accountChoices
                  accountId={value.providerAccountId}
                  harness={value.harness}
                  model={value.model}
                  values={value.modelSettings}
                  allowedHarnesses={REMOTE_PROVIDERS}
                  presentation="field"
                  showExtras
                  onChange={(harness, model, providerAccountId) => {
                    if (isRemoteProvider(harness))
                      update({
                        harness,
                        model,
                        providerAccountId,
                        modelSettings: defaultModelSettings(resolveModel(harness, model)),
                      });
                  }}
                  onSettingsChange={(modelSettings) => {
                    if (value.model) update({ modelSettings });
                  }}
                />
              }
            />
          </FieldGroup>
          <Select
            label={t("Execution permissions")}
            value={value.runtimeMode}
            disabled={disabled}
            options={RUNTIME_MODES.map((mode) => ({
              value: mode,
              label: runtimeModeLabel(mode),
            }))}
            onValueChange={(runtimeMode) =>
              update({ runtimeMode: runtimeMode as AssistantQuickAutomationAction["runtimeMode"] })
            }
          />
        </div>
        {/* The main automation trigger control: a quick job is an ordinary repeat, `once` included. */}
        <AutomationTriggerField
          draft={quickAutomationScheduleDraft(value)}
          onChange={(draft) => {
            if (!disabled) onChange(withQuickAutomationSchedule(value, draft));
          }}
        />
        {/* Limits default to zero (Models default, no daily cap); only an owner who set one sees it open. */}
        <Disclosure
          summary={t("Limits")}
          size="sm"
          tone="secondary"
          defaultOpen={value.maxRunMinutes > 0 || value.maxRunsPerDay > 0}
        >
          <div className={styles.fieldRow}>
            <Numeric
              label={t("Run time limit (minutes)")}
              value={value.maxRunMinutes}
              max={10080}
              onChange={(maxRunMinutes) => update({ maxRunMinutes })}
            />
            <Numeric
              label={t("Runs per day")}
              value={value.maxRunsPerDay}
              max={1000}
              onChange={(maxRunsPerDay) => update({ maxRunsPerDay })}
            />
          </div>
          <Text as="p" size="caption" tone="secondary" leading="inherit" className={styles.muted}>
            {t(
              "Zero uses the default run time limit in Settings → Accounts and defaults → Automatic models and no daily run limit. Automation limits are independent of the assistant token budget.",
            )}
          </Text>
        </Disclosure>
        <div className={styles.fieldRow}>
          <Switch
            label={t("Isolate each run in a worktree")}
            checked={value.isolate}
            disabled={disabled}
            onCheckedChange={(isolate) => update({ isolate })}
          />
          <Switch
            label={t("Enable this automation")}
            checked={value.enabled}
            disabled={disabled}
            onCheckedChange={(enabled) => update({ enabled })}
          />
        </div>
      </FieldGroup>
    </div>
  );
}
function Numeric({
  label,
  value,
  max,
  onChange,
}: {
  label: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState(() => (Number.isFinite(value) ? String(value) : ""));
  useEffect(() => {
    if (Number.isFinite(value) && Number(draft) !== value) setDraft(String(value));
  }, [value, draft]);
  return (
    <NumberField
      label={label}
      value={draft}
      min={0}
      max={max}
      step={1}
      required
      onChange={(event) => {
        setDraft(event.currentTarget.value);
        onChange(event.currentTarget.valueAsNumber);
      }}
    />
  );
}
