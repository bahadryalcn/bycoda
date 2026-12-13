import type { ModelSetting } from "./models";

/** The provider's own setting counts as on, so an explicit "on" needs no choice of its own. */
function isAutoCompact(setting: ModelSetting): boolean {
  const values = setting.options.map((option) => option.value);
  return (
    setting.id === "autoCompact" &&
    values.includes("default") &&
    values.includes("off") &&
    values.every((value) => value === "default" || value === "on" || value === "off")
  );
}

const isStandard = (value: string) => value === "false" || value === "default";

/** Speed settings: the Fast toggle and provider service tiers. */
export function isSpeedSetting(setting: ModelSetting): boolean {
  return (
    (setting.id === "fast" && setting.kind === "toggle") ||
    ((setting.id === "fast" || setting.id === "serviceTier") &&
      setting.options.some((option) => isStandard(option.value)))
  );
}

export type SpeedTier = "slow" | "standard" | "fast" | "ultrafast";

/** The speed a choice of a speed setting stands for, so every tier can show its own icon. */
export function speedTier(setting: ModelSetting, value: string): SpeedTier | undefined {
  if (!isSpeedSetting(setting)) return undefined;
  if (isStandard(value)) return "standard";
  if (value === "true" || value === "fast" || value === "priority") return "fast";
  if (value === "ultrafast") return "ultrafast";
  if (value === "flex") return "slow";
  return undefined;
}

/** Speed reads Standard / Fast whatever the catalog calls it. */
function speedLabel(value: string, label: string): string {
  if (value === "true" || value === "fast") return "Fast";
  return isStandard(value) ? "Standard" : label;
}

/**
 * The choices every surface shows for a run setting, with English labels: auto-compact is
 * "On (Default)" or "Off", speed is "Standard" first and then the faster tiers. Other settings
 * are returned unchanged. Stored values keep the catalog's own meaning.
 */
export function runSetting(setting: ModelSetting): ModelSetting {
  if (isAutoCompact(setting))
    return {
      ...setting,
      options: [
        { value: "default", label: "On (Default)" },
        { value: "off", label: "Off" },
      ],
    };
  if (!isSpeedSetting(setting)) return setting;
  return {
    ...setting,
    kind: "select",
    options: setting.options
      .filter((option) => option.value !== "")
      .sort((a, b) => Number(isStandard(b.value)) - Number(isStandard(a.value)))
      .map((option) => ({ ...option, label: speedLabel(option.value, option.label) })),
  };
}

/** The shown choice a stored value belongs to: a saved auto-compact "on" reads as On (Default). */
export function runSettingValue(setting: ModelSetting, value: string): string {
  return isAutoCompact(setting) ? (value === "off" ? "off" : "default") : value;
}

/** Whether every surface edits the setting with the shared run choice (`RunChoiceControl`). */
export function isRunChoiceSetting(setting: ModelSetting): boolean {
  return isAutoCompact(setting) || isSpeedSetting(setting);
}

const WINDOW_STEP = 50_000;

export type AutoCompactWindowRange = {
  min: number;
  max: number;
  step: number;
  value: number;
  /** The saved or inherited window; unset while the provider decides, so it must not be named. */
  tokens?: number;
  /** The inherited window when the slider can sit on it; choosing it needs no saved value. */
  inherited?: number;
};

/**
 * Slider bounds and position of the auto-compact window. The bounds are the offered windows, so
 * a provider's limit (Codex: the model's context window) still applies. With no number saved or
 * inherited, and with a saved "default", the thumb only rests on the model's window: the
 * provider's own settings (Claude Code's `/autocompact`) can use another one.
 */
export function autoCompactWindowRange(
  setting: ModelSetting,
  saved: string | undefined,
  defaultWindow: number | undefined,
  inherited?: string,
): AutoCompactWindowRange | undefined {
  const windows = setting.options
    .map((option) => Number(option.value))
    .filter((tokens) => tokens > 0);
  if (!windows.length) return undefined;
  const min = Math.min(...windows);
  const max = Math.max(...windows);
  const clamp = (tokens: number) =>
    Math.min(max, Math.max(min, Math.round(tokens / WINDOW_STEP) * WINDOW_STEP));
  const number = (value: string | undefined) => (Number(value) > 0 ? Number(value) : undefined);
  const above = number(inherited);
  const tokens = saved ? number(saved) : above;
  return {
    min,
    max,
    step: WINDOW_STEP,
    value: clamp(tokens ?? defaultWindow ?? max),
    tokens: tokens === undefined ? undefined : Math.min(tokens, max),
    inherited: above !== undefined && clamp(above) === above ? above : undefined,
  };
}
