import { t, useLocale } from "../../../shared/i18n";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import {
  GRACE_OPTIONS,
  runsPerDayOptions,
  type AutomationDraft,
} from "../../automations/public/repeatDraft";
import { AutomationTriggerField } from "../../automations/public/RepeatTriggerField";
import type { RemoteMachine } from "../../connections/public/protocol";
import type { ComposerWhen } from "../model/workComposerDraft";
import { TaskFormRow } from "./TaskFormFields";

/**
 * When the work runs: now, later from To do, or on a repeat. A repeat edits its one trigger with
 * the automation trigger control, without leaving the form.
 */
export function WorkComposerWhen({
  when,
  repeat,
  machine,
  offered,
  locked,
  disabled,
  onWhenChange,
  onRepeatChange,
}: {
  when: ComposerWhen;
  repeat: AutomationDraft | undefined;
  /** The machine whose Host would run a repeat. */
  machine: RemoteMachine | undefined;
  /** What the Host can do; `later` false names why in the form's reason line. */
  offered: { later: boolean; repeat: boolean };
  /** An edit keeps its kind: only a repeat's trigger stays editable. */
  locked?: boolean;
  disabled?: boolean;
  onWhenChange: (when: ComposerWhen) => void;
  onRepeatChange: (repeat: AutomationDraft) => void;
}) {
  useLocale();
  return (
    <>
      {!locked ? (
        <TaskFormRow label={t("When")}>
          <SegmentedControl
            label={t("When")}
            value={when}
            options={[
              { value: "now", label: t("Now"), disabled },
              { value: "later", label: t("Later"), disabled: disabled || !offered.later },
              { value: "repeat", label: t("Repeat"), disabled: disabled || !offered.repeat },
            ]}
            onValueChange={(next) => onWhenChange(next as ComposerWhen)}
          />
        </TaskFormRow>
      ) : null}
      {when === "repeat" && repeat ? (
        <div className="task-form-repeat">
          <AutomationTriggerField draft={repeat} machine={machine} onChange={onRepeatChange} />
        </div>
      ) : null}
    </>
  );
}

/** A repeat's daily run limit and how late a missed run may still start; in More options. */
export function WorkComposerRepeatLimits({
  repeat,
  newPlan,
  onChange,
}: {
  repeat: AutomationDraft;
  /** A new repeat that plans an epic; the Host limits it to one run a day by default. */
  newPlan?: boolean;
  onChange: (repeat: AutomationDraft) => void;
}) {
  useLocale();
  const select = (
    label: string,
    value: number,
    options: readonly { value: string; label: string }[],
    key: "maxRunsPerDay" | "missedRunGraceMinutes",
  ) => (
    <TaskFormRow label={label}>
      <SearchableSelect
        label={label}
        hideLabel
        variant="pill"
        align="end"
        searchable={false}
        value={String(value)}
        options={
          options.some((option) => option.value === String(value))
            ? options
            : [...options, { value: String(value), label: String(value) }]
        }
        onChange={(next) => onChange({ ...repeat, [key]: Number(next) })}
      />
    </TaskFormRow>
  );
  return (
    <>
      {select(
        t("Runs per day"),
        repeat.maxRunsPerDay,
        runsPerDayOptions(repeat, newPlan),
        "maxRunsPerDay",
      )}
      {select(
        t("Missed-run grace"),
        repeat.missedRunGraceMinutes,
        GRACE_OPTIONS,
        "missedRunGraceMinutes",
      )}
    </>
  );
}
