import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { RotateCcw, Zap } from "../../../shared/ui/icons";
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
 * The auto-compact window in tokens. It reads "Default" while the provider decides, because that
 * window is not known here, and "Default: …" on an inherited one. Choosing the inherited window
 * reports `undefined`; any other choice is saved, the model's own window included.
 */
export function AutoCompactWindowSlider({
  setting,
  value,
  inherited,
  defaultWindow,
  label,
  inline = false,
  resettable = false,
  disabled = false,
  onChange,
}: {
  setting: ModelSetting;
  /** The value saved here, if any. */
  value: string | undefined;
  /** The value saved in the scope above, if any. */
  inherited?: string;
  /** The model's own window, where the thumb rests while the provider decides. */
  defaultWindow: number | undefined;
  label: string;
  /** The row already shows the label: hide it and put the value beside the track. */
  inline?: boolean;
  /** Offer a reset beside the slider, where the row has none; it reports `undefined`. */
  resettable?: boolean;
  disabled?: boolean;
  onChange: (value: string | undefined) => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const range = autoCompactWindowRange(setting, value, defaultWindow, inherited);
  if (!range) return null;
  const format = (position: number) => {
    const tokens = position === range.value ? range.tokens : position;
    if (tokens === undefined) return t("Default");
    const name =
      setting.options.find((option) => Number(option.value) === tokens)?.label ??
      formatNumber(tokens);
    return !value && position === range.value ? t("Default: {p0}", { p0: name }) : name;
  };
  const slider = (
    <Slider
      className={resettable ? "min-w-0 flex-1" : undefined}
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
      onValueChange={(next) => onChange(next === range.inherited ? undefined : String(next))}
    />
  );
  if (!resettable) return slider;
  return (
    <div className="flex min-w-0 items-center gap-1">
      {slider}
      {range.tokens !== undefined && !disabled ? (
        <Button
          variant="ghost"
          iconOnly
          label={t("Use default")}
          onClick={() => onChange(undefined)}
        >
          <RotateCcw className="icon-sm" />
        </Button>
      ) : null}
    </div>
  );
}
