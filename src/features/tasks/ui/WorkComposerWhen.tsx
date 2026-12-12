import { t, useLocale } from "../../../shared/i18n";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import {
  GRACE_OPTIONS,
  runsPerDayOptions,
  type AutomationDraft,
} from "../../automations/public/repeatDraft";
import type { ComposerWhen } from "../model/workComposerDraft";
import { TaskFormRow } from "./TaskFormFields";

/** Choose when a new item runs. Saved items keep their kind. */
export function WorkComposerWhen({
  when,
  repeatOffered,
  disabled,
  onWhenChange,
}: {
  when: ComposerWhen;
  repeatOffered: boolean;
  disabled?: boolean;
  onWhenChange: (when: ComposerWhen) => void;
}) {
  useLocale();
  return (
    <SegmentedControl
      label={t("When")}
      value={when}
      disabled={disabled}
      options={[
        { value: "now", label: t("Now") },
        { value: "later", label: t("Later") },
        { value: "repeat", label: t("Repeat"), disabled: !repeatOffered },
      ]}
      onValueChange={(next) => onWhenChange(next as ComposerWhen)}
    />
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
