import { modelSettingText } from "../model/modelSettingText";
import { EffortScale } from "../../../shared/ui/EffortScale";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { t } from "../../../shared/i18n";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  CROSS_SUBAGENTS_KEY,
  SUBAGENT_EFFORT_LEVELS,
  AUTOMATIC_SUBAGENTS,
  decodeAdvisor,
  decodeSubagentSelection,
  subagentEffortCeiling,
} from "../../../shared/model/host-contracts/delegation";
import { IMAGE_MODELS_KEY } from "../../../shared/model/host-contracts/image-models";
import { HARNESS_TITLE, type HarnessId } from "../../../shared/model/harnessIdentity";
import type { ModelSetting } from "../../sessions/public/models";
import type { ProviderSessionDefaults } from "../../sessions/public/projectProviders";
import { mergeProviderExtras } from "../../sessions/public/providerSessionDefaults";
import {
  AutoCompactWindowSlider,
  isRunChoiceSetting,
  isSpeedSetting,
  runSettingValue,
  RunChoiceControl,
} from "../../sessions/public/RunSettingControls";
import { Row, SettingsFeedback } from "../../../shared/ui/settings";
import {
  AdvisorControl,
  DelegationSelectionControl,
} from "../../sessions/public/SubagentModeControl";

/** Label of the "follow the scope above" choice, naming the value it inherits. */
export function inheritedChoiceLabel(inherited: string | undefined, valid: boolean): string {
  return inherited
    ? `${t("Bycoda defaults")} (${inherited}${valid ? "" : ` · ${t("Unavailable")}`})`
    : t("Automatic");
}

type ExtrasProps = {
  extras: ModelSetting[];
  /** The auto-compact window the selected model uses by itself. */
  defaultWindow?: number;
  harness: HarnessId;
  inheritedDefaults?: ProviderSessionDefaults;
  scopeDefaults: ProviderSessionDefaults;
  onSessionDefaultsChange: (next: ProviderSessionDefaults) => void;
  resetLabel: string;
};

export function ProviderDefaultExtras(props: ExtrasProps) {
  const { extras } = props;
  // Auto-compact and its window share one row where both exist; the window alone keeps its own.
  const compact = extras.find((setting) => setting.id === "autoCompact");
  const compactWindow = extras.find((setting) => setting.id === "autoCompactWindow");
  return (
    <>
      {extras
        .filter((setting) => !(compact && setting === compactWindow))
        .map((setting) => (
          <ExtraRow
            key={setting.id}
            {...props}
            setting={setting}
            compactWindow={setting === compact ? compactWindow : undefined}
          />
        ))}
    </>
  );
}

function ExtraRow({
  setting,
  compactWindow,
  defaultWindow,
  harness,
  inheritedDefaults,
  scopeDefaults,
  onSessionDefaultsChange,
  resetLabel,
}: Omit<ExtrasProps, "extras"> & {
  setting: ModelSetting;
  /** Auto-compact's window, edited in the same row. */
  compactWindow?: ModelSetting;
}) {
  const saved = scopeDefaults.extras?.[setting.id];
  const inherited = inheritedDefaults?.extras?.[setting.id];
  const delegation = setting.id === CROSS_SUBAGENTS_KEY || setting.id === CROSS_ADVISOR_KEY;
  const legacyKey =
    harness === "claude" && delegation
      ? setting.id === CROSS_ADVISOR_KEY
        ? "advisor"
        : "subagentModel"
      : undefined;
  const legacy = legacyKey ? scopeDefaults.extras?.[legacyKey] : undefined;
  const effectiveValues = mergeProviderExtras(
    harness,
    inheritedDefaults?.extras,
    scopeDefaults.extras,
  );
  if (delegation && effectiveValues[setting.id] == null && setting.value) {
    effectiveValues[setting.id] = setting.value;
  }
  const inheritedOption = setting.options.find((option) => option.value === inherited);
  const inheritedLabel = inherited === "null" ? "Off" : (inheritedOption?.label ?? inherited);
  const savedIsUnavailable =
    Boolean(saved) &&
    saved !== "null" &&
    !delegation &&
    setting.id !== IMAGE_MODELS_KEY &&
    setting.id !== CROSS_SUBAGENT_MAX_EFFORT_KEY &&
    !setting.options.some((option) => option.value === saved);
  const effortCeiling = setting.id === CROSS_SUBAGENT_MAX_EFFORT_KEY;
  // Turning off subagents suspends the ceiling but must not lock a saved override.
  const subagentsOff =
    effortCeiling &&
    decodeSubagentSelection(effectiveValues[CROSS_SUBAGENTS_KEY] ?? AUTOMATIC_SUBAGENTS).length ===
      0;
  const label = modelSettingText(isSpeedSetting(setting) ? "Speed" : setting.label);
  const fieldLabel = t("{p0} default {p1}", { p0: HARNESS_TITLE[harness], p1: label });
  /** Store `next` for each key (`undefined` removes it), keeping the other saved extras. */
  const write = (changes: Record<string, string | undefined>) => {
    const nextExtras = { ...scopeDefaults.extras };
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined) delete nextExtras[key];
      else nextExtras[key] = value;
    }
    onSessionDefaultsChange({ ...scopeDefaults, extras: nextExtras });
  };
  const choose = (next: string) => write({ [setting.id]: next || undefined });
  // With nothing saved here: the scope above when the model offers its value, else the model's own.
  const baseline = inheritedOption ? inheritedOption.value : setting.value;
  // Choosing what already applies saves nothing; any other choice, such as Standard over an
  // inherited Fast, is saved.
  const chooseRun = (next: string) =>
    write({ [setting.id]: next === runSettingValue(setting, baseline) ? undefined : next });
  const windowSaved = compactWindow ? scopeDefaults.extras?.[compactWindow.id] : undefined;
  const windowSlider = (window: ModelSetting) => (
    <div className="w-52 max-w-full min-w-0">
      <AutoCompactWindowSlider
        inline
        setting={window}
        label={modelSettingText(window.label)}
        value={scopeDefaults.extras?.[window.id]}
        inherited={inheritedDefaults?.extras?.[window.id]}
        defaultWindow={defaultWindow}
        onChange={(next) => write({ [window.id]: next })}
      />
    </div>
  );

  let control;
  let feedback;
  if (isRunChoiceSetting(setting) && !savedIsUnavailable) {
    const value = saved || baseline;
    const choice = (
      <RunChoiceControl setting={setting} label={label} value={value} onChange={chooseRun} />
    );
    control = compactWindow ? (
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
        {value !== "off" ? windowSlider(compactWindow) : null}
        {choice}
      </div>
    ) : (
      choice
    );
  } else if (setting.id === "autoCompactWindow") {
    control = windowSlider(setting);
  } else if (setting.id === CROSS_SUBAGENT_MAX_EFFORT_KEY) {
    const ceiling = subagentEffortCeiling(effectiveValues[setting.id]);
    control = (
      <div className="provider-effort">
        <EffortScale
          label={label}
          showLabel={false}
          value={ceiling}
          automatic={{
            on: !ceiling,
            // Stored explicitly only over an inherited limit, so a project keeps no limit even
            // where its defaults set one; otherwise Automatic is simply nothing saved.
            onChange: (on) => {
              if (on) write({ [setting.id]: subagentEffortCeiling(inherited) ? "" : undefined });
            },
          }}
          options={setting.options
            .filter((option) => SUBAGENT_EFFORT_LEVELS.includes(option.value))
            .map((option) => ({ value: option.value, label: modelSettingText(option.label) }))}
          onValueChange={(next) => write({ [setting.id]: next || undefined })}
        />
      </div>
    );
  } else if (setting.id === CROSS_SUBAGENTS_KEY || setting.id === IMAGE_MODELS_KEY) {
    control = (
      <DelegationSelectionControl
        setting={setting}
        label={label}
        value={effectiveValues[setting.id]}
        onChange={(next) =>
          // Image models' Automatic is stored by inheriting; subagents replace the legacy model.
          write({
            [setting.id]: next || undefined,
            ...(legacyKey ? { [legacyKey]: undefined } : {}),
          })
        }
      />
    );
  } else if (setting.id === CROSS_ADVISOR_KEY) {
    const value =
      saved === "null"
        ? ""
        : (saved ?? (legacy != null ? setting.value : effectiveValues[setting.id]));
    // A truncated "Unavailable: …" in the field is easy to miss; say what it means and what to do.
    const chosen = setting.options.find((option) => option.value === value);
    if (chosen && "unavailable" in chosen && chosen.unavailable === true)
      feedback = (
        <SettingsFeedback state="warning">
          {t(
            "This advisor model is unavailable, so the advisor is not used. Choose another model or turn the advisor off.",
          )}
        </SettingsFeedback>
      );
    control = (
      <AdvisorControl
        setting={setting}
        label={label}
        value={value}
        fallback={inherited && decodeAdvisor(inherited) ? inherited : undefined}
        onChange={(next) =>
          write({ [setting.id]: next || "null", ...(legacyKey ? { [legacyKey]: undefined } : {}) })
        }
      />
    );
  } else {
    control = (
      <SearchableSelect
        hideLabel
        label={fieldLabel}
        value={saved ?? ""}
        options={[
          {
            value: "",
            label: inheritedChoiceLabel(
              inheritedLabel ? modelSettingText(inheritedLabel) : undefined,
              Boolean(inheritedOption),
            ),
          },
          ...(savedIsUnavailable
            ? [{ value: saved!, label: `${saved} (${t("Unavailable")})` }]
            : []),
          ...setting.options
            .filter((option) => option.value !== "")
            .map((option) => ({
              value: option.value,
              label: modelSettingText(option.label),
              disabled: "disabled" in option && option.disabled === true,
            })),
        ]}
        onChange={choose}
      />
    );
  }

  return (
    <Row
      label={label}
      description={setting.description ? modelSettingText(setting.description) : undefined}
      descriptionVisible={effortCeiling && !subagentsOff}
      scope={subagentsOff ? t("Subagents off") : undefined}
      modified={saved != null || legacy != null || windowSaved != null}
      onReset={() =>
        write({
          [setting.id]: undefined,
          ...(legacyKey ? { [legacyKey]: undefined } : {}),
          ...(compactWindow ? { [compactWindow.id]: undefined } : {}),
        })
      }
      resetLabel={resetLabel}
      feedback={feedback}
      controlWidth={
        // The effort rows need the wide column to keep a name and its description on one line.
        setting.id === CROSS_SUBAGENTS_KEY || setting.id === IMAGE_MODELS_KEY
          ? "fill"
          : delegation ||
              effortCeiling ||
              // The window slider alone keeps the default column, so its label stays on one line.
              setting.id === "autoCompact" ||
              setting.id === "fast" ||
              setting.id === "serviceTier"
            ? "wide"
            : undefined
      }
    >
      {control}
    </Row>
  );
}
