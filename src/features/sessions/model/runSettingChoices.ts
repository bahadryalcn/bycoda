import type { ModelSetting } from "./models";

/** Choices that fit one segmented row; longer speed tier lists use the surface's own list. */
const SEGMENTED_MAX = 3;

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
function isSpeed(setting: ModelSetting): boolean {
  return (
    (setting.id === "fast" && setting.kind === "toggle") ||
    ((setting.id === "fast" || setting.id === "serviceTier") &&
      setting.options.some((option) => isStandard(option.value)))
  );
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
  if (!isSpeed(setting)) return setting;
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

/** Whether the setting is edited with the shared segmented control. */
export function isSegmentedRunSetting(setting: ModelSetting): boolean {
  return (
    isAutoCompact(setting) ||
    (isSpeed(setting) && runSetting(setting).options.length <= SEGMENTED_MAX)
  );
}

const WINDOW_STEP = 50_000;

export type AutoCompactWindowRange = {
  min: number;
  max: number;
  step: number;
  /** Where the slider sits with nothing saved: the inherited window, else the model's own. */
  fallback: number;
  value: number;
};

/**
 * Slider bounds and position of the auto-compact window. The bounds are the offered windows, so
 * a provider's limit (Codex: the model's context window) still applies. A saved "default" is the
 * model's own window even where a number is inherited.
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
  const own = clamp(defaultWindow ?? max);
  const read = (value: string | undefined) => (Number(value) > 0 ? clamp(Number(value)) : own);
  const fallback = read(inherited);
  return { min, max, step: WINDOW_STEP, fallback, value: saved ? read(saved) : fallback };
}
