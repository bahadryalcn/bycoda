import { Tooltip } from "../../../shared/ui/Tooltip";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Switch } from "../../../shared/ui/Switch";
import { Button } from "../../../shared/ui/Button";

import { NativeSelect } from "../../../shared/ui/Select";
import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useT } from "../../../shared/i18n";
import { SlidersHorizontal } from "../../../shared/ui/icons";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Popover } from "../../../shared/ui/Popover";
import {
  defaultModelSettings,
  getModelSnapshot,
  mergeModelSettings,
  subscribeModels,
} from "../model/models";
import {
  groupSettings,
  menuSettings,
  SETTING_GROUP_TITLE,
  settingLabel,
  settingValueLabel,
  settingValue,
  type SettingGroupId,
} from "../model/modelPickerData";
import { catalogText } from "../model/catalogText";
import { defaultAutoCompactWindow } from "../model/autoCompact";
import { settingControlKind } from "../model/modelPanelData";
import {
  isRunChoiceSetting,
  isSpeedSetting,
  runSetting,
  runSettingValue,
} from "../model/runSettingChoices";
import { AutoCompactWindowSlider, RunChoiceControl } from "./RunSettingControls";
import { isDelegationSetting, isMultiSetting } from "../model/crossDelegation";
import { isReservedDelegationKey } from "../../../shared/model/host-contracts/delegation";
import { isPickerProviderVisible, type AgentModel, type ModelSetting } from "../model/models";
import { HARNESSES, HARNESS_TITLE, type HarnessId } from "../model/session";
import { useModelSource, type ModelSource } from "./modelSource";
import { AdvisorControl } from "./AdvisorControl";
import { DelegationSelectionControl } from "./DelegationSelectionControl";
import { EffortLevels } from "./EffortLevels";
import { usePickerAccountUsage } from "./ModelAccountSwitcher";
import { subscribeProviderAccounts } from "../../providers/public/providerAccounts";
import { getAllRateLimits, subscribeRateLimits } from "../../providers/public/rateLimitsCache";
import { accountChoicesSnapshot, signedOutAccountKeys } from "../model/accountModelChoices";

/** Rows indented under the setting they depend on. */
const DEPENDENT = new Set(["autoCompactWindow"]);

function subscribeExtrasSources(onChange: () => void): () => void {
  const offModels = subscribeModels(onChange);
  const offAccounts = subscribeProviderAccounts(onChange);
  return () => {
    offModels();
    offAccounts();
  };
}

function extraSettingsJson(
  current: AgentModel,
  source: ModelSource,
  usage: ReturnType<typeof getAllRateLimits>,
  t: ReturnType<typeof useT>,
  merged: Record<string, string>,
  accountId?: string,
): string {
  return JSON.stringify(
    menuSettings({
      current,
      // This computer's providers turned off in Settings are never offered as helpers.
      harnesses: HARNESSES.filter(
        (id) => source.available(id) && (source.id !== undefined || isPickerProviderVisible(id)),
      ),
      source,
      accountChoices: true,
      currentAccountId: accountId,
      signedOutAccounts:
        source.accounts === undefined || source.local === true
          ? signedOutAccountKeys(usage)
          : undefined,
      signedOutLabel: t("Not signed in"),
      savedAccountLabel: t("Saved account"),
      values: merged,
      unavailable: (name) => t("Unavailable: {p0}", { p0: name }),
    }),
  );
}

/** The current model's extras, their effective values and which differ from the defaults. */
function useModelExtras(
  harness: HarnessId,
  model: string,
  values: Record<string, string>,
  accountId?: string,
) {
  useSyncExternalStore(subscribeModels, getModelSnapshot, getModelSnapshot);
  const source = useModelSource();
  const usage = useSyncExternalStore(subscribeRateLimits, getAllRateLimits, getAllRateLimits);
  const t = useT();
  const current = source.resolve(harness, model);
  // The merge reads the model catalog, so React reads it through the catalog's store.
  const merged: Record<string, string> = JSON.parse(
    useSyncExternalStore(
      subscribeModels,
      () => JSON.stringify(mergeModelSettings(current, values)),
      () => JSON.stringify(mergeModelSettings(current, values)),
    ),
  );
  // The delegation rows read the model catalog and local accounts, so React reads them through their stores.
  const settings: ModelSetting[] = JSON.parse(
    useSyncExternalStore(
      subscribeExtrasSources,
      () => extraSettingsJson(current, source, usage, t, merged, accountId),
      () => extraSettingsJson(current, source, usage, t, merged, accountId),
    ),
  );
  const effective = Object.fromEntries(
    [...(current.settings ?? []), ...settings.filter(isDelegationSetting)].map((setting) => [
      setting.id,
      merged[setting.id] ?? setting.value,
    ]),
  );
  const isInactive = (id: string) => id === "autoCompactWindow" && effective.autoCompact === "off";
  const active = settings.filter(
    (s) =>
      runSettingValue(s, effective[s.id]) !== (isDelegationSetting(s) ? "" : s.value) &&
      !isInactive(s.id),
  );
  const changed = active.length;
  // The model's own effort and speed lead, as in the model panel; helpers and context follow.
  const grouped = groupSettings(settings).sort(
    (a, b) => Number(b.id === "model") - Number(a.id === "model"),
  );
  const groups: Array<{ id: SettingGroupId; title?: string; settings: ModelSetting[] }> =
    grouped.length > 1 || (grouped[0] && grouped[0].id !== "model")
      ? grouped.map((group) => ({ ...group, title: SETTING_GROUP_TITLE[group.id] }))
      : [{ id: "model", settings }];
  return { current, settings, effective, isInactive, active, changed, groups };
}

/**
 * The extras form for the current model selection: shared by the toolbar
 * chip's popover and the model picker's Extras view.
 */
export function ModelExtrasPanel({
  harness,
  model,
  accountId,
  values,
  onSettingsChange,
  disabled = false,
  disabledReason,
  title,
  leading,
  compact = false,
}: {
  harness: HarnessId;
  model: string;
  accountId?: string;
  values: Record<string, string>;
  /** `repicked` is set when the owner picked the value that setting already has. */
  onSettingsChange: (values: Record<string, string>, repicked?: string) => void;
  disabled?: boolean;
  /** Translated reason shown on the Reset button while the extras are locked. */
  disabledReason?: string;
  /** Replaces the "<harness> · Extras" heading. */
  title?: string;
  /** Rendered before the heading, e.g. a back button. */
  leading?: ReactNode;
  /** Inline pickers already provide their own title and saved-default reset. */
  compact?: boolean;
}) {
  const t = useT();
  const accountsSnapshot = useSyncExternalStore(
    subscribeProviderAccounts,
    accountChoicesSnapshot,
    accountChoicesSnapshot,
  );
  const accountUsage = usePickerAccountUsage(accountsSnapshot, true);
  const { current, effective, isInactive, changed, groups } = useModelExtras(
    harness,
    model,
    values,
    accountId,
  );
  const id = useId();
  const renderSetting = (setting: ModelSetting) => {
    const value = effective[setting.id] ?? setting.value;
    const dependent = DEPENDENT.has(setting.id);
    const inactive = isInactive(setting.id);
    const modified =
      runSettingValue(setting, value) !== (isDelegationSetting(setting) ? "" : setting.value) &&
      !inactive;
    const descriptionId = `${id}-${setting.id}-help`;
    const label = catalogText(t, settingLabel(setting));
    const update = (next: string) => {
      if (disabled) return;
      // Off is an absent delegation key, never a stored empty value.
      const settings = {
        ...effective,
        [setting.id]:
          next ||
          (setting.id === "crossSubagents" ? "[]" : setting.id === "crossAdvisor" ? "null" : next),
      };
      if (setting.id === "crossSubagents") delete settings.subagentModel;
      // `advisor` is Claude Code's own setting; Off there also turns its built-in advisor off.
      if (setting.id === "crossAdvisor") {
        if (next || harness !== "claude") delete settings.advisor;
        else settings.advisor = "off";
      }
      for (const [key, entry] of Object.entries(settings))
        if (!entry && isReservedDelegationKey(key)) delete settings[key];
      if (settings[setting.id] === values[setting.id]) onSettingsChange(settings, setting.id);
      else onSettingsChange(settings);
    };
    if (settingControlKind(setting) === "effort")
      return (
        <div key={setting.id} className="py-1">
          <EffortLevels
            showLabel
            setting={setting}
            labels={setting.options.map((option) => catalogText(t, option.label))}
            value={value}
            label={label}
            disabled={disabled || inactive}
            onChoose={update}
          />
        </div>
      );
    return (
      <div
        key={setting.id}
        {...surfaceAttributes(
          { frame: dependent ? "pane" : undefined, edge: dependent ? "left" : undefined },
          dependent ? "ms-2 ps-2.5" : undefined,
        )}
      >
        <Text as="div" size="caption" tone="inherit" className="flex min-h-8 items-center gap-2">
          <Text
            size="inherit"
            tone={inactive ? "secondary" : "inherit"}
            className="flex min-w-24 flex-1 items-center gap-1"
          >
            <Text as="span" size="caption" tone="inherit" className="min-w-0 break-words">
              {label}
            </Text>
            {setting.description ? (
              <>
                <InfoPopover>{catalogText(t, setting.description)}</InfoPopover>
                <span id={descriptionId} hidden>
                  {catalogText(t, setting.description)}
                </span>
              </>
            ) : null}
            {modified && (
              <Tooltip label={t("Changed from default")} asChild>
                <span
                  {...surfaceAttributes(
                    { radius: "pill", tone: "accent", toneFill: "solid" },
                    "size-1.5 shrink-0",
                  )}
                />
              </Tooltip>
            )}
          </Text>
          {isRunChoiceSetting(setting) ? (
            <RunChoiceControl
              setting={setting}
              label={label}
              value={value}
              disabled={disabled || inactive}
              onChange={update}
            />
          ) : settingControlKind(setting) === "slider" ? (
            <div className="w-[60%] min-w-0 shrink-0">
              <AutoCompactWindowSlider
                inline
                resettable
                setting={setting}
                label={label}
                value={value}
                defaultWindow={defaultAutoCompactWindow(current, effective)}
                disabled={disabled || inactive}
                onChange={(next) => update(next ?? "default")}
              />
            </div>
          ) : setting.kind === "toggle" ? (
            <Switch
              aria-label={label}
              aria-describedby={setting.description ? descriptionId : undefined}
              checked={value === "true"}
              disabled={disabled || inactive}
              onCheckedChange={(next) => update(String(next))}
            />
          ) : isMultiSetting(setting) ? null : setting.id === "crossAdvisor" ? (
            <AdvisorControl
              setting={setting}
              label={label}
              value={value === "null" ? "" : value}
              disabled={disabled || inactive}
              limitReason={accountUsage.limitReason}
              onChange={update}
            />
          ) : (
            <NativeSelect
              aria-label={label}
              aria-describedby={setting.description ? descriptionId : undefined}
              value={value}
              disabled={disabled || inactive}
              onChange={(e) => update(e.target.value)}
              className="w-[52%] max-w-46 min-w-0 shrink-0"
              truncate
            >
              {runSetting(setting).options.map((option) => (
                <option key={option.value} value={option.value}>
                  {catalogText(t, option.label)}
                </option>
              ))}
            </NativeSelect>
          )}
        </Text>
        {isMultiSetting(setting) ? (
          // Subagents and image models list their chosen models, so they take the full width.
          <DelegationSelectionControl
            setting={setting}
            label={label}
            value={value}
            disabled={disabled || inactive}
            disabledReason={disabledReason}
            limitReason={accountUsage.limitReason}
            onChange={update}
          />
        ) : null}
      </div>
    );
  };
  return (
    <>
      {!compact && (
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom", variant: "floating" },
            "sticky top-0 z-(--layer-pane-sheet) px-3 pt-2.5 pb-2",
          )}
        >
          <div className="flex items-center justify-between gap-2">
            {leading}
            <Text
              as="span"
              size="caption"
              tone="inherit"
              weight="medium"
              truncate
              className="min-w-0 flex-1"
            >
              {title ?? `${HARNESS_TITLE[harness]} · ${t("Extras")}`}
            </Text>
            {changed > 0 ? (
              <Button
                variant="ghost"
                type="button"
                disabled={disabled}
                disabledReason={disabledReason}
                onClick={() => {
                  if (!disabled) onSettingsChange(defaultModelSettings(current));
                }}
              >
                {t("Reset extras")}
              </Button>
            ) : null}
          </div>
        </div>
      )}
      <div className="space-y-3 px-3 pt-2 pb-3">
        {groups.map((group) => (
          <section key={group.id}>
            {/* The quick window names the model right above these settings. */}
            {group.title && !(compact && group.id === "model") && (
              <SectionLabel className="mb-1">{catalogText(t, group.title)}</SectionLabel>
            )}
            <div className="space-y-0.5">
              {group.settings.map((setting) => renderSetting(setting))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

/** Whether the model has any extras, and how many differ from the defaults. */
export function useModelExtrasSummary(
  harness: HarnessId,
  model: string,
  values: Record<string, string>,
  accountId?: string,
) {
  const { settings, changed } = useModelExtras(harness, model, values, accountId);
  return { available: settings.length > 0, changed };
}

export function ModelExtras({
  harness,
  model,
  values,
  onSettingsChange,
  disabled = false,
  disabledReason,
  onClose,
  showSummary = false,
}: {
  harness: HarnessId;
  model: string;
  values: Record<string, string>;
  onSettingsChange: (values: Record<string, string>, repicked?: string) => void;
  disabled?: boolean;
  /** Translated reason the extras are locked. */
  disabledReason?: string;
  onClose?: () => void;
  showSummary?: boolean;
}) {
  const t = useT();
  const { settings, effective, active, changed } = useModelExtras(harness, model, values);
  // The popover belongs to the model and enabled state it was opened for.
  const ownerKey = `${harness}\u0000${model}\u0000${disabled}`;
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = openFor === ownerKey;
  const setOpen = (next: boolean | ((current: boolean) => boolean)) =>
    setOpenFor((previous) => {
      const was = previous === ownerKey;
      return (typeof next === "function" ? next(was) : next) ? ownerKey : null;
    });
  const anchor = useRef<HTMLButtonElement>(null);
  if (!settings.length) return null;
  const dismiss = () => {
    setOpen(false);
    anchor.current?.focus();
    onClose?.();
  };
  return (
    <>
      <Button
        variant="ghost"
        ref={anchor}
        type="button"
        data-model-control
        iconOnly={changed === 0}
        label={t("Extras")}
        tooltip={
          showSummary && changed > 0
            ? active
                .map((setting) => catalogText(t, settingValueLabel(setting, effective)))
                .join(" · ")
            : undefined
        }
        aria-haspopup="dialog"
        expanded={open}
        disabled={disabled}
        disabledReason={disabledReason}
        onClick={() => setOpen((v) => !v)}
        data-extras-trigger
        className="shrink-0"
      >
        <SlidersHorizontal className="icon-xs shrink-0" strokeWidth={1.5} />
        {changed > 0 && (
          <Text
            as="span"
            tone="neutral"
            {...surfaceAttributes({ radius: "sm", tone: "neutral" }, "px-1")}
          >
            {changed}
          </Text>
        )}
      </Button>
      {open && (
        <Popover
          anchor={anchor}
          side="top"
          align="start"
          width={340}
          maxHeight={460}
          kind="dialog"
          data-model-settings
          aria-label={t("Provider extras")}
          onDismiss={dismiss}
          className="overflow-y-auto"
        >
          <ModelExtrasPanel
            harness={harness}
            model={model}
            values={values}
            onSettingsChange={onSettingsChange}
            disabled={disabled}
            disabledReason={disabledReason}
          />
        </Popover>
      )}
    </>
  );
}

export function TogglePill({
  setting,
  values,
  onSettingsChange,
}: {
  setting: ModelSetting;
  values: Record<string, string>;
  onSettingsChange: (settings: Record<string, string>) => void;
}) {
  const t = useT();
  const on = settingValue(setting, values) === "true";
  // One press turns the faster tier on, so the pill names that tier instead of the setting.
  const label = catalogText(t, isSpeedSetting(setting) ? "Fast" : settingLabel(setting));
  return (
    <Button
      variant="chip"
      type="button"
      aria-label={label}
      pressed={on}
      selected={on}
      data-model-control
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onSettingsChange({ ...values, [setting.id]: on ? "false" : "true" })}
      className="max-w-28"
    >
      <Text size="caption" tone={on ? "inherit" : "secondary"} truncate>
        {label}
      </Text>
    </Button>
  );
}

/**
 * The delegation rows (advisor, subagents, subagent max effort, image models) as offered for a
 * provider, for editors that are not tied to one model selection. Option labels follow the
 * catalog and signed-in accounts; `values` are the stored keys of the layer being edited.
 */
export function useDelegationSettings(
  harness: HarnessId,
  values: Record<string, string>,
): ModelSetting[] {
  return useModelExtras(harness, "", values).settings.filter(isDelegationSetting);
}
