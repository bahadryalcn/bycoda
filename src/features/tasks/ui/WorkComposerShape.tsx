import { t, useLocale } from "../../../shared/i18n";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import type { ComposerPlan, ComposerShape } from "../model/workComposerDraft";
import { GoalConcurrencyOption } from "./GoalFormParts";
import { TaskFormRow, TaskFormSwitch } from "./TaskFormFields";

/** How the work runs: done directly, or planned first into an epic with its own options (K1). */
export function WorkComposerShape({
  shape,
  plan,
  planOffered,
  repeat,
  disabled,
  onShapeChange,
  onPlanChange,
  onPlanValidityChange,
}: {
  shape: ComposerShape;
  plan: ComposerPlan;
  /** The Host can plan work; otherwise only Do it directly is offered. */
  planOffered: boolean;
  /** A repeat plans each run with the Host defaults, so plan options do not apply. */
  repeat: boolean;
  disabled?: boolean;
  onShapeChange: (shape: ComposerShape) => void;
  onPlanChange: (plan: ComposerPlan) => void;
  onPlanValidityChange: (valid: boolean) => void;
}) {
  useLocale();
  return (
    <>
      <TaskFormRow label={t("How")}>
        <SegmentedControl
          label={t("How")}
          value={shape}
          options={[
            { value: "task", label: t("Do it directly"), disabled },
            { value: "plan", label: t("Plan first"), disabled: disabled || !planOffered },
          ]}
          onValueChange={(next) => onShapeChange(next === "plan" ? "plan" : "task")}
        />
      </TaskFormRow>
      {shape === "plan" && !repeat ? (
        <>
          <TaskFormSwitch
            label={t("Review the plan before starting")}
            checked={plan.approvePlan}
            disabled={disabled}
            onChange={(approvePlan) => onPlanChange({ ...plan, approvePlan })}
          />
          <GoalConcurrencyOption
            value={plan.maxRunningTasks ?? 0}
            onChange={(value) => onPlanChange({ ...plan, maxRunningTasks: value || undefined })}
            onValidityChange={onPlanValidityChange}
          />
        </>
      ) : null}
    </>
  );
}
