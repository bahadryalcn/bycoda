import { CROSS_SUBAGENT_MAX_EFFORT_KEY } from "../../../shared/model/host-contracts/delegation";
import { EffortScale } from "../../../shared/ui/EffortScale";
import type { ModelSetting } from "../model/models";
import { ascendingEffortOptions } from "../model/modelPanelData";

/**
 * A model's reasoning setting, or the subagent ceiling, as the shared effort capsule. The ceiling
 * leads with an Automatic switch that sets no limit (an empty value).
 */
export function EffortLevels({
  setting,
  labels,
  value,
  label,
  showLabel = false,
  describedBy,
  disabled,
  onChoose,
}: {
  setting: ModelSetting;
  /** Translated option labels, in the setting's order. */
  labels: readonly string[];
  value: string;
  label: string;
  /** Show the label above the capsule where no heading already names it. */
  showLabel?: boolean;
  describedBy?: string;
  disabled: boolean;
  onChoose: (value: string) => void;
}) {
  const ceiling = setting.id === CROSS_SUBAGENT_MAX_EFFORT_KEY;
  const levels = ascendingEffortOptions(
    setting.options
      .map((option, index) => ({ value: option.value, label: labels[index] ?? option.label }))
      .filter((option) => !ceiling || Boolean(option.value)),
  );
  return (
    <EffortScale
      options={levels}
      value={value}
      label={label}
      describedBy={describedBy}
      disabled={disabled}
      keepFocus
      showLabel={showLabel}
      defaultValue={ceiling ? undefined : setting.value}
      automatic={
        ceiling
          ? {
              on: !value,
              onChange: (on) => {
                if (on) onChoose("");
              },
            }
          : undefined
      }
      onValueChange={onChoose}
    />
  );
}
