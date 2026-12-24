import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Footprints, Rocket, RotateCcw, Turtle, Zap } from "../../../shared/ui/icons";
import { Select } from "../../../shared/ui/Select";
import { Slider } from "../../../shared/ui/Slider";
import { SegmentedControl } from "../../../shared/ui/SegmentedControl";
import { Text } from "../../../shared/ui/Text";
import { catalogText } from "../model/catalogText";
import type { ModelSetting } from "../model/models";
import {
  autoCompactWindowRange,
  isSpeedSetting,
  runSetting,
  runSettingValue,
  speedTier,
  type SpeedTier,
} from "../model/runSettingChoices";

const SPEED_ICONS = { slow: Turtle, standard: Footprints, fast: Zap, ultrafast: Rocket } as const;

/** Each speed tier's icon, so Standard, Fast and Ultrafast read apart at a glance. */
export function speedTierIcon(
  setting: ModelSetting,
  value: string,
  size: "icon-xs" | "icon-sm" = "icon-sm",
) {
  const tier: SpeedTier | undefined = speedTier(setting, value);
  if (!tier) return undefined;
  const Icon = SPEED_ICONS[tier];
  return <Icon className={size} data-speed-tier={tier} aria-hidden />;
}

/**
 * What a speed choice trades, in one line. The exact multiplier differs per model and changes with
 * the provider, so it is not named.
 */
export function speedDetail(
  t: ReturnType<typeof useT>,
  setting: ModelSetting,
  value: string,
): string | undefined {
  switch (speedTier(setting, value)) {
    case "slow":
      return t("Slower replies, lower usage");
    case "standard":
      return t("Normal speed and usage");
    case "fast":
      return t("Faster replies, higher usage");
    case "ultrafast":
      return t("The fastest replies, for work that cannot wait");
    default:
      return undefined;
  }
}

/**
 * Auto-compact ("On (Default)" or "Off") as a choice list and every speed tier ("Standard",
 * "Fast", "Ultrafast"…, each with its icon) as segments, or as the same choice list past three
 * tiers, the same wherever they are edited. Use it where `isRunChoiceSetting` holds.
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
  const choices = runSetting(setting).options;
  if (isSpeedSetting(setting) && choices.length <= 3)
    return (
      // ui-drift-ignore: segmented-options -- at most three tiers; a longer list uses the Select below
      <SegmentedControl
        size="sm"
        label={label}
        value={value}
        disabled={disabled}
        options={choices.map((option) => ({
          value: option.value,
          label: catalogText(t, option.label),
          icon: speedTierIcon(setting, option.value),
        }))}
        onValueChange={onChange}
      />
    );
  return (
    <Select
      hideLabel
      label={label}
      value={runSettingValue(setting, value)}
      options={choices.map((option) => ({
        value: option.value,
        label: catalogText(t, option.label),
        icon: speedTierIcon(setting, option.value),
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
  const stackedReset = resettable && !inline;
  const slider = (
    <Slider
      className={resettable && inline ? "min-w-0 flex-1" : undefined}
      label={label}
      hideLabel={inline || stackedReset}
      showValue={!stackedReset}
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
  const resetButton =
    range.tokens !== undefined && !disabled ? (
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Use default")}
        onClick={() => onChange(undefined)}
      >
        <RotateCcw className="icon-sm" />
      </Button>
    ) : null;
  if (stackedReset) {
    return (
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <Text as="span" size="caption" weight="medium" tone="inherit" data-setting-label truncate>
            {label}
          </Text>
          <span className="inline-flex shrink-0 items-center gap-1">
            <Text as="span" size="caption" weight="medium" tone="secondary">
              {format(range.value)}
            </Text>
            {resetButton}
          </span>
        </div>
        {slider}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1">
      {slider}
      {resetButton}
    </div>
  );
}
