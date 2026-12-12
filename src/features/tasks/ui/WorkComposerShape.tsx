import { t, useLocale } from "../../../shared/i18n";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import type { ComposerPlan, ComposerShape } from "../model/workComposerDraft";
import { EpicConcurrencyOption } from "./EpicFormParts";
import { TaskFormSwitch } from "./TaskFormFields";

export function WorkComposerShape({
  shape,
  planOffered,
  disabled,
  onShapeChange,
}: {
  shape: ComposerShape;
  planOffered: boolean;
  disabled?: boolean;
  onShapeChange: (shape: ComposerShape) => void;
}) {
  useLocale();
  return (
    <SegmentedControl
      label={t("How")}
      value={shape}
      disabled={disabled}
      options={[
        { value: "task", label: t("Task") },
        { value: "plan", label: t("Plan first"), disabled: !planOffered },
      ]}
      onValueChange={(next) => onShapeChange(next === "plan" ? "plan" : "task")}
    />
  );
}

/** A repeat plans each run with Host defaults. Only one-off plans configure these. */
export function WorkPlanOptions({
  plan,
  disabled,
  onPlanChange,
  onPlanValidityChange,
}: {
  plan: ComposerPlan;
  disabled?: boolean;
  onPlanChange: (plan: ComposerPlan) => void;
  onPlanValidityChange: (valid: boolean) => void;
}) {
  useLocale();
  return (
    <>
      <TaskFormSwitch
        label={t("Review the plan before starting")}
        checked={plan.approvePlan}
        disabled={disabled}
        onChange={(approvePlan) => onPlanChange({ ...plan, approvePlan })}
      />
      <EpicConcurrencyOption
        value={plan.maxRunningTasks ?? 0}
        onChange={(value) => onPlanChange({ ...plan, maxRunningTasks: value || undefined })}
        onValidityChange={onPlanValidityChange}
      />
    </>
  );
}
