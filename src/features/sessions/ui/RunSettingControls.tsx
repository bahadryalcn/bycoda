import { useFormat, useT } from "../../../shared/i18n";
import { Zap } from "../../../shared/ui/icons";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Slider } from "../../../shared/ui/Slider";
import { catalogText } from "../model/catalogText";
import type { ModelSetting } from "../model/models";
import { autoCompactWindowRange, runSetting, runSettingValue } from "../model/runSettingChoices";

const FAST_VALUES = ["true", "fast", "priority"];

/**
 * Auto-compact ("On (Default)" or "Off") and speed ("Standard", "Fast") as one segmented choice,
 * the same wherever they are edited. Use it where `isSegmentedRunSetting` holds.
 */
export function RunChoiceControl({
  setting,
  value,
  label,
  disabled = false,
  onChange,
}: {
  setting: ModelSetting;
  /** The effective stored value. */
  value: string;
  label: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const t = useT();
  return (
    <SegmentedControl
      label={label}
      value={runSettingValue(setting, value)}
      options={runSetting(setting).options.map((option) => ({
        value: option.value,
        label: catalogText(t, option.label),
        icon: FAST_VALUES.includes(option.value) ? <Zap className="icon-sm" /> : undefined,
        disabled,
      }))}
      onValueChange={onChange}
    />
  );
}

/**
 * The auto-compact window in tokens. It always sits on a real window; the one used with nothing
 * saved reads "Default: …" and choosing it reports `undefined`.
 */
export function AutoCompactWindowSlider({
  setting,
  value,
  inherited,
  defaultWindow,
  label,
  inline = false,
  disabled = false,
  onChange,
}: {
  setting: ModelSetting;
  /** The value saved here, if any. */
  value: string | undefined;
  /** The value saved in the scope above, if any. */
  inherited?: string;
  /** The window the provider uses for this model by itself. */
  defaultWindow: number | undefined;
  label: string;
  /** The row already shows the label: hide it and put the value beside the track. */
  inline?: boolean;
  disabled?: boolean;
  onChange: (value: string | undefined) => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const range = autoCompactWindowRange(setting, value, defaultWindow, inherited);
  if (!range) return null;
  const format = (tokens: number) => {
    const name =
      setting.options.find((option) => Number(option.value) === tokens)?.label ??
      formatNumber(tokens);
    return tokens === range.fallback ? t("Default: {p0}", { p0: name }) : name;
  };
  return (
    <Slider
      label={label}
      hideLabel={inline}
      valuePlacement={inline ? "track" : undefined}
      value={range.value}
      min={range.min}
      max={range.max}
      step={range.step}
      largeStep={range.step}
      format={format}
      disabled={disabled}
      onValueChange={(next) => onChange(next === range.fallback ? undefined : String(next))}
    />
  );
}
