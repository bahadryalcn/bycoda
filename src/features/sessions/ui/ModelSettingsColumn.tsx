import { EffortLevels } from "./EffortLevels";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import {
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useFormat, useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { ClampText } from "../../../shared/ui/ClampText";
import { InfoPopover, InfoTooltip } from "../../../shared/ui/InfoPopover";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { Select } from "../../../shared/ui/Select";
import { Switch } from "../../../shared/ui/Switch";
import { Tab, TabList, Tabs } from "../../../shared/ui/Tabs";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Pencil, Plus, X } from "../../../shared/ui/icons";
import {
  delegationOptionSelected,
  delegationShortLabel,
  isDelegationSetting,
  isMultiSetting,
  isSubagentSetting,
  type DelegationOption,
} from "../model/crossDelegation";
import {
  settingControlKind,
  settingGridColumns,
  splitPanelSettings,
} from "../model/modelPanelData";
import { catalogText } from "../model/catalogText";
import { settingLabel, settingValue } from "../model/modelPickerData";
import type { AgentModel, ModelSetting } from "../model/models";
import { defaultAutoCompactWindow } from "../model/autoCompact";
import {
  isRunChoiceSetting,
  isSpeedSetting,
  runSetting,
  speedTier,
} from "../model/runSettingChoices";
import { AutoCompactWindowSlider, RunChoiceControl, speedDetail } from "./RunSettingControls";
import { HARNESS_TITLE } from "../model/session";
import { DelegationOptionIcon } from "./DelegationSettings";
import { SubagentModeControl } from "./SubagentModeControl";
import { subagentMode } from "../model/crossDelegation";
import { ModelSettingPicker } from "./ModelSettingPicker";
import type { AccountLimitReason } from "./ModelAccountSwitcher";
import { LimitAlertIcon } from "./ModelAccountIdentity";
import {
  CROSS_ADVISOR_KEY,
  CROSS_SUBAGENT_MAX_EFFORT_KEY,
  decodeAdvisor,
  subagentEffortCeiling,
} from "../../../shared/model/host-contracts/delegation";

type PanelTab = "settings" | "agents";

/** Help shown for settings whose catalog entry carries no description. */
const FALLBACK_HELP: Record<string, string> = {
  effort:
    "How long the model thinks before it answers. Higher levels are slower and use more of the account limit.",
  fast: "Same model, faster output at a higher cost.",
};

function helpText(setting: ModelSetting): string | undefined {
  if (setting.description) return setting.description;
  if (settingControlKind(setting) === "effort") return FALLBACK_HELP.effort;
  return setting.id === "fast" ? FALLBACK_HELP.fast : undefined;
}

/** The panel-wide strip under both columns that explains the pointed-at setting. */
export function ModelSettingHelp({
  setting,
  settings = [],
  leading,
  statusNotice,
  trailing,
}: {
  setting: ModelSetting | null;
  /** All descriptions remain available without hovering another control. */
  settings?: ModelSetting[];
  /** Leading status, e.g. the remote host supplying the model list. */
  leading?: ReactNode;
  /** Quiet one-line send-guard guidance shown when no setting help is hovered. */
  statusNotice?: ReactNode;
  /** Trailing action, e.g. a link to the provider settings. */
  trailing?: ReactNode;
}) {
  const t = useT();
  const help = setting ? helpText(setting) : undefined;
  const descriptions = (settings.length ? settings : setting ? [setting] : []).filter((item) =>
    helpText(item),
  );
  return (
    <div
      data-model-setting-help
      {...surfaceAttributes(
        { frame: "pane", edge: "top" },
        "flex min-h-9 shrink-0 items-center gap-2 px-3 py-1 ui-caption-text",
      )}
    >
      {setting && help ? (
        <>
          {leading}
          <ClampText as="p" lines={1} expandable={false} className="min-w-0 flex-1">
            <Text size="inherit" tone="neutral" weight="medium">
              {`${catalogText(t, settingLabel(setting))}:`}
            </Text>{" "}
            {catalogText(t, help)}
          </ClampText>
        </>
      ) : statusNotice ? (
        <div className="flex min-w-0 flex-1 items-center gap-1.5" data-model-send-guidance>
          {statusNotice}
        </div>
      ) : (
        <>
          {leading}
          <ClampText as="p" lines={1} expandable={false} className="min-w-0 flex-1">
            {null}
          </ClampText>
        </>
      )}
      {descriptions.length ? (
        <InfoPopover label={t("Model settings")}>
          {descriptions.map((item) => (
            <Text as="p" key={item.id} size="secondary" leading="relaxed">
              <Text size="inherit" weight="medium">
                {`${catalogText(t, settingLabel(item))}:`}
              </Text>{" "}
              {catalogText(t, helpText(item)!)}
            </Text>
          ))}
        </InfoPopover>
      ) : null}
      {trailing ? <span className="ms-auto flex min-w-0">{trailing}</span> : null}
    </div>
  );
}

/**
 * The selected model's options beside the model list. Every control is inline, so nothing opens
 * over the panel; hovering a setting names it to the panel's help strip instead of a tooltip.
 */
export function ModelSettingsColumn({
  conversationSettings,
  current,
  settings,
  values,
  locked,
  lockReason,
  onChoose,
  onExplain,
  hideAgentSettings = false,
  onEditSubagents,
  editingSubagents = false,
  limitReason,
  activeTab,
  onTabChange,
  agentsAlert,
}: {
  conversationSettings?: ReactNode;
  /**
   * Leaves out the Agents tab and its settings (advisor, subagents, subagent effort, image
   * models), for callers whose changes would be discarded.
   */
  hideAgentSettings?: boolean;
  onEditSubagents?: () => void;
  editingSubagents?: boolean;
  limitReason?: AccountLimitReason;
  activeTab?: PanelTab;
  onTabChange?: (tab: PanelTab) => void;
  /** Exclamation indicator on the Agents tab when Advisor or Subagents hit limit. */
  agentsAlert?: boolean;
  current: AgentModel;
  settings: ModelSetting[];
  values: Record<string, string>;
  locked: (setting: ModelSetting) => boolean;
  /** English reason a locked row cannot change, shown on hover; absent when none is known. */
  lockReason?: (setting: ModelSetting) => string | undefined;
  /** Applies one picked value; subagent choices toggle in place. */
  onChoose: (setting: ModelSetting, value: string) => void;
  /** The setting under the pointer or focus, for the panel's help strip. */
  onExplain: (setting: ModelSetting | null) => void;
}) {
  const t = useT();
  const split = splitPanelSettings(settings);
  const model = split.model;
  const hasSettings = model.length > 0 || !!conversationSettings;
  const agents = hideAgentSettings ? [] : split.agents;
  const [uncontrolledTab, setUncontrolledTab] = useState<PanelTab>("settings");
  const tab = activeTab ?? uncontrolledTab;
  const setTab = (next: PanelTab) => {
    setUncontrolledTab(next);
    onTabChange?.(next);
  };
  const [explainedId, setExplainedId] = useState<string | null>(null);
  const [pickingId, setPickingId] = useState<string | null>(null);
  const column = useRef<HTMLDivElement>(null);
  const returnSetting = useRef<string | null>(null);
  const focusedSetting = useRef<ModelSetting | null>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Sync DOM focus with the remounted setting after its column picker closes.
  useLayoutEffect(() => {
    if (pickingId || !returnSetting.current) return;
    const row = column.current?.querySelector<HTMLElement>(
      `[data-setting-id="${returnSetting.current}"]`,
    );
    returnSetting.current = null;
    (
      row?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      row?.querySelector<HTMLElement>("[data-model-setting-field]:not([disabled])") ??
      row?.querySelector<HTMLElement>("button:not([disabled]), input:not([disabled])")
    )?.focus({ preventScroll: true });
  }, [pickingId]);
  const shownTab: PanelTab = agents.length === 0 ? "settings" : !hasSettings ? "agents" : tab;
  const shown = shownTab === "settings" ? model : agents;
  const setExplained = (next: ModelSetting | null) => {
    setExplainedId(next?.id ?? null);
    onExplain(next);
  };
  const picking = shown.find((setting) => setting.id === pickingId);
  // Says so plainly instead of leaving out a row the owner looks for.
  const fixedReasoning =
    shownTab === "settings" &&
    shown.length > 0 &&
    !current.settings?.some(
      (setting) => settingControlKind(setting) === "effort" || setting.id === "thinking",
    );
  // The reason hint wraps every row, so a row that unlocks keeps its mounted state.
  const renderSetting = (setting: ModelSetting, index: number) => {
    const lockedSetting = locked(setting);
    const disabled = lockedSetting || (editingSubagents && isSubagentSetting(setting));
    const reason = lockedSetting ? lockReason?.(setting) : undefined;
    return (
      <Tooltip key={setting.id} label={reason ? catalogText(t, reason) : undefined}>
        <SettingRow
          setting={setting}
          values={values}
          defaultWindow={defaultAutoCompactWindow(current, values)}
          disabled={disabled}
          divided={shownTab === "agents" && index > 0}
          limitReason={limitReason}
          onChoose={(value) => onChoose(setting, value)}
          onPick={() => {
            if (onEditSubagents && isSubagentSetting(setting)) {
              onEditSubagents();
              return;
            }
            returnSetting.current = setting.id;
            setPickingId(setting.id);
          }}
        />
      </Tooltip>
    );
  };
  // Hover or focus names the setting whose help the strip shows.
  const explain = (event: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>) => {
    const id = (event.target as HTMLElement).closest<HTMLElement>("[data-setting-id]")?.dataset
      .settingId;
    const next = shown.find((setting) => setting.id === (id ?? pickingId)) ?? null;
    if (event.type === "focus") focusedSetting.current = next;
    const explained = focusedSetting.current ?? next;
    if ((explained?.id ?? null) !== explainedId) setExplained(explained);
  };

  return (
    <div
      ref={column}
      data-model-settings
      onFocus={explain}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          focusedSetting.current = null;
          setExplained(null);
        }
      }}
      {...surfaceAttributes(
        { frame: "pane", edge: "responsive-start" },
        "flex min-h-0 min-w-0 flex-1 flex-col @max-[32rem]/model-panel:min-h-60 @max-[32rem]/model-panel:w-full @max-[32rem]/model-panel:shrink-0 @max-[32rem]/model-panel:[--surface-frame-stacked:1]",
      )}
    >
      {agents.length > 0 && hasSettings ? (
        <Tabs
          value={shownTab}
          onValueChange={(next) => {
            setTab(next as PanelTab);
            setPickingId(null);
          }}
          size="sm"
          fill
          panels="none"
        >
          <TabList label={t("Model options")} className="shrink-0" inset="sm">
            <Tab value="settings">{t("Settings")}</Tab>
            <Tab value="agents">
              <span className="inline-flex items-center gap-1.5">
                {t("Agents")}
                {agentsAlert ? (
                  <LimitAlertIcon size="sm" data-agents-limit-alert="warning" />
                ) : null}
              </span>
            </Tab>
          </TabList>
        </Tabs>
      ) : null}
      {picking ? (
        <ModelSettingPicker
          setting={picking}
          values={values}
          disabled={locked(picking)}
          limitReason={limitReason}
          onChoose={(value) => onChoose(picking, value)}
          onClose={() => setPickingId(null)}
        />
      ) : (
        <div
          className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto overscroll-none px-2 py-1.5"
          onMouseOver={explain}
          onMouseLeave={() => setExplained(focusedSetting.current)}
        >
          {shownTab === "settings" ? (
            // The rail names the provider, so this line holds only the model.
            <div className="flex min-h-8 items-center gap-2 ps-1.5" data-model-summary>
              <Text as="span" weight="semibold" truncate className="min-w-0 flex-1">
                {current.name}
              </Text>
            </div>
          ) : null}
          {fixedReasoning ? (
            <div className="flex min-h-8 items-center justify-between gap-2 px-1.5 py-1">
              <Text as="span" size="caption" weight="medium" tone="inherit">
                {t("Reasoning")}
              </Text>
              <Text as="span" size="caption" tone="secondary">
                {t("Not adjustable")}
              </Text>
            </div>
          ) : null}
          {shown.length === 0 && !(shownTab === "settings" && conversationSettings) ? (
            <p className="px-1.5 py-2 ui-caption-text">
              {t("{p0} has no extra options.", {
                p0: HARNESS_TITLE[current.harness],
              })}
            </p>
          ) : (
            shown.map(renderSetting)
          )}
          {shownTab === "settings" && conversationSettings ? (
            <div className="px-1.5 pt-2">{conversationSettings}</div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function SettingRow({
  setting: catalogSetting,
  values,
  defaultWindow,
  disabled,
  divided = false,
  limitReason,
  onChoose,
  onPick,
}: {
  setting: ModelSetting;
  values: Record<string, string>;
  /** Where the auto-compact slider sits while the window is left at Default. */
  defaultWindow?: number;
  disabled: boolean;
  /** A hairline above the setting; sections share the panel's ground instead of painting cards. */
  divided?: boolean;
  limitReason?: AccountLimitReason;
  onChoose: (value: string) => void;
  /** Opens the column-wide picker for a long choice. */
  onPick: () => void;
}) {
  const t = useT();
  const { formatNumber } = useFormat();
  const [open, setOpen] = useState(false);
  const [allPicked, setAllPicked] = useState(false);
  const setting = runSetting(catalogSetting);
  const labels = setting.options.map((option) => catalogText(t, option.label));
  const kind = settingControlKind(setting, labels);
  const label = catalogText(t, settingLabel(setting));
  const isCeiling = setting.id === CROSS_SUBAGENT_MAX_EFFORT_KEY;
  const rawValue = settingValue(setting, values);
  const value = isCeiling ? subagentEffortCeiling(rawValue) : rawValue;
  const valueLabel = labels[setting.options.findIndex((option) => option.value === value)] ?? value;
  const help = helpText(setting);
  const describedBy = help ? `model-setting-help-${setting.id}` : undefined;
  const hiddenHelp = help ? (
    <span id={describedBy} hidden>
      {catalogText(t, help)}
    </span>
  ) : null;
  const row = "flex min-h-8 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-1.5 py-1";
  const name = (
    <Text as="span" size="caption" tone="inherit" weight="medium" truncate className="min-w-0">
      {label}
    </Text>
  );
  const section = (className: string) =>
    surfaceAttributes(divided ? { frame: "pane", edge: "top" } : {}, className);
  const heading = (trailing: ReactNode) => (
    <div className="flex min-h-8 items-center justify-between gap-2 px-1.5 py-1">
      <Text
        as="span"
        size="caption"
        weight="medium"
        tone="inherit"
        className="min-w-0"
        data-setting-label
      >
        <span className="inline-flex items-center gap-1">
          {label}
          {help ? <InfoTooltip label={label}>{catalogText(t, help)}</InfoTooltip> : null}
        </span>
      </Text>
      {trailing}
    </div>
  );

  if (kind === "slider") {
    return (
      // A flat row like its neighbours; only the pinned group above keeps a frame.
      <div data-setting-id={setting.id} className="px-1.5 py-1">
        <AutoCompactWindowSlider
          resettable
          setting={setting}
          label={label}
          value={value}
          defaultWindow={defaultWindow}
          disabled={disabled}
          onChange={(next) => onChoose(next ?? "default")}
        />
        {hiddenHelp}
      </div>
    );
  }

  if (isRunChoiceSetting(setting)) {
    if (isSpeedSetting(setting)) {
      const detail = speedDetail(t, setting, value);
      return (
        <div data-setting-id={setting.id} className="flex flex-col px-1.5 py-1">
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
            {name}
            <RunChoiceControl
              setting={setting}
              label={label}
              value={value}
              disabled={disabled}
              onChange={onChoose}
            />
          </div>
          {detail && speedTier(setting, value) !== "standard" ? (
            <Text as="span" size="caption" tone="secondary" wrap="anywhere">
              {detail}
            </Text>
          ) : null}
          {hiddenHelp}
        </div>
      );
    }
    return (
      <div data-setting-id={setting.id} className={row}>
        {name}
        <RunChoiceControl
          setting={setting}
          label={label}
          value={value}
          disabled={disabled}
          onChange={onChoose}
        />
        {hiddenHelp}
      </div>
    );
  }

  if (kind === "toggle") {
    return (
      <div data-setting-id={setting.id} className={row}>
        {name}
        <Switch
          aria-label={label}
          aria-describedby={describedBy}
          checked={value === "true"}
          disabled={disabled}
          onCheckedChange={(next) => onChoose(String(next))}
        />
        {hiddenHelp}
      </div>
    );
  }

  if (kind === "effort") {
    return (
      <div data-setting-id={setting.id} {...section(divided ? "pt-1.5 pb-1" : "pb-1")}>
        {heading(null)}
        <div className="px-1.5">
          <EffortLevels
            setting={setting}
            labels={labels}
            value={value}
            label={label}
            describedBy={describedBy}
            disabled={disabled}
            onChoose={onChoose}
          />
        </div>
        {hiddenHelp}
      </div>
    );
  }

  // A short delegation choice fits a segmented switch too.
  const shortChoice =
    kind === "choices" &&
    !isMultiSetting(setting) &&
    settingControlKind({ ...setting, id: "" }, labels) === "segmented";
  if (kind === "segmented" || shortChoice) {
    const control = (
      <Select
        hideLabel
        label={label}
        value={value}
        onValueChange={onChoose}
        options={setting.options.map((option, index) => ({
          value: option.value,
          label: labels[index],
          disabled,
        }))}
      />
    );
    return (
      <div data-setting-id={setting.id} className={row}>
        {name}
        {control}
        {hiddenHelp}
      </div>
    );
  }

  if (kind === "choices") {
    const advisor = setting.id === CROSS_ADVISOR_KEY;
    const optionLimit = (option: DelegationOption) => {
      const ref = decodeAdvisor(option.value);
      const account = option.followsChat ? option.chatAccountId : ref?.providerAccountId;
      return ref && (account || !option.followsChat)
        ? limitReason?.(ref.harness, account)
        : undefined;
    };
    const rawPicked = (setting.options as DelegationOption[]).filter(
      (option) =>
        option.value &&
        option.value !== "auto" &&
        delegationOptionSelected(setting, values, option.value),
    );
    // Exhausted subagents float to the top of the list so they are visible without scrolling.
    const picked = isSubagentSetting(setting)
      ? [...rawPicked].sort(
          (a, b) => Number(Boolean(optionLimit(b))) - Number(Boolean(optionLimit(a))),
        )
      : rawPicked;
    if (advisor || isMultiSetting(setting)) {
      // Subagents pick a mode first: Automatic, a custom list or Off. Custom opens the picker.
      const subagents = isSubagentSetting(setting);
      const addLabel = t("Add");
      const emptyStatus = advisor ? labels[0] : subagents ? undefined : t("Automatic");
      const status = picked.length
        ? advisor
          ? undefined
          : formatNumber(picked.length)
        : emptyStatus;
      const addButton = (
        <Button
          size="sm"
          variant="ghost"
          type="button"
          disabled={disabled}
          aria-label={advisor ? `${addLabel}, ${label}` : undefined}
          aria-describedby={describedBy}
          aria-haspopup={advisor ? "dialog" : undefined}
          data-model-setting-field={advisor || undefined}
          data-model-setting-add
          onMouseDown={(event) => event.preventDefault()}
          onClick={onPick}
        >
          <Plus className="icon-xs" />
          {advisor ? addLabel : t("Add model")}
        </Button>
      );
      // A model list's Add sits in its heading, so a long list never scrolls it out of sight.
      const headingAdd = advisor
        ? picked.length === 0
        : !subagents || subagentMode(value) === "custom";
      // The column is the only scroller: a long list folds instead of trapping the wheel.
      const folds = picked.length > PICKED_ROWS_MAX + 1;
      const rows = folds && !allPicked ? picked.slice(0, PICKED_ROWS_MAX) : picked;
      // Picked models share rows so identities and removal actions remain comparable.
      return (
        <div
          data-setting-id={setting.id}
          role="group"
          aria-label={label}
          {...section(`flex shrink-0 flex-col ${divided ? "pt-1.5" : ""}`)}
        >
          {heading(
            status || headingAdd ? (
              <span className="flex shrink-0 items-center gap-2">
                {status ? (
                  <Text size="caption" tone="secondary">
                    {status}
                  </Text>
                ) : null}
                {headingAdd ? addButton : null}
              </span>
            ) : null,
          )}
          {subagents ? (
            <div className="px-1.5 pb-1.5">
              <SubagentModeControl
                label={label}
                value={value}
                disabled={disabled}
                onCustom={onPick}
                onChange={(next) => onChoose(next === "[]" ? "" : next)}
              />
            </div>
          ) : null}
          <div className="flex flex-col px-1.5">
            {rows.map((option) => {
              const limit = optionLimit(option);
              return (
                <Text
                  as="span"
                  key={option.value}
                  size="caption"
                  tone="neutral"
                  data-picked-model
                  data-delegation-limited={limit ? "true" : undefined}
                  className="flex min-h-8 min-w-0 items-center gap-2"
                >
                  <span className={`inline-flex shrink-0 ${limit ? "opacity-55" : ""}`}>
                    <DelegationOptionIcon setting={setting} value={option.value} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <ClampText
                      as="span"
                      lines={2}
                      expandable={false}
                      className={limit ? "min-w-0 opacity-55" : "min-w-0"}
                    >
                      {delegationShortLabel(setting, option.value, catalogText(t, option.label))}
                    </ClampText>
                    {limit ? (
                      <Text
                        as="span"
                        size="caption"
                        tone="secondary"
                        className="inline-flex min-w-0 items-center gap-1"
                      >
                        <LimitAlertIcon size="xs" />
                        <Text as="span" size="inherit" tone="inherit" truncate>
                          {limit}
                        </Text>
                      </Text>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-0.5">
                    {advisor && limit ? (
                      <Button
                        iconOnly
                        size="sm"
                        variant="ghost"
                        shape="pill"
                        type="button"
                        disabled={disabled}
                        aria-describedby={describedBy}
                        label={t("Turn off {p0}", { p0: label })}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => onChoose("")}
                      >
                        <X className="icon-xs" aria-hidden />
                      </Button>
                    ) : null}
                    <Button
                      iconOnly
                      size="sm"
                      variant="ghost"
                      shape="pill"
                      type="button"
                      disabled={disabled}
                      label={
                        advisor
                          ? t("Edit {p0}", { p0: label })
                          : t("Remove {p0}", {
                              p0: delegationShortLabel(
                                setting,
                                option.value,
                                catalogText(t, option.label),
                              ),
                            })
                      }
                      aria-label={
                        advisor ? undefined : t("Remove {p0}", { p0: catalogText(t, option.label) })
                      }
                      aria-describedby={advisor ? describedBy : undefined}
                      aria-haspopup={advisor ? "dialog" : undefined}
                      data-model-setting-field={advisor || undefined}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={advisor ? onPick : () => onChoose(option.value)}
                    >
                      {advisor ? (
                        <Pencil className="icon-xs" aria-hidden />
                      ) : (
                        <X className="icon-xs" />
                      )}
                    </Button>
                  </span>
                </Text>
              );
            })}
            {folds ? (
              // oxlint-disable-next-line bycoda/transcript-row-trigger -- folds a list in the model panel, not a transcript row
              <Button
                size="sm"
                variant="ghost"
                type="button"
                className="-ms-2 self-start"
                expanded={allPicked}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setAllPicked((shown) => !shown)}
              >
                {allPicked
                  ? t("Show less")
                  : t("Show all ({p0})", { p0: formatNumber(picked.length) })}
              </Button>
            ) : null}
          </div>
          {hiddenHelp}
        </div>
      );
    }
    if (!isDelegationSetting(setting) && setting.options.length <= SHORT_LIST_MAX) {
      // Too long for a segmented switch: each choice stays readable on its own full-width row.
      return (
        <div data-setting-id={setting.id} className="pb-1">
          {heading(null)}
          <OptionGrid
            setting={setting}
            labels={labels}
            value={value}
            label={label}
            columns="grid-cols-1"
            disabled={disabled}
            onChoose={onChoose}
          />
          {hiddenHelp}
        </div>
      );
    }
    return (
      <div data-setting-id={setting.id} className={row}>
        {name}
        <PickButton
          label={label}
          disabled={disabled}
          describedBy={describedBy}
          popup="dialog"
          tooltip={picked[0] ? catalogText(t, picked[0].label) : undefined}
          onClick={onPick}
        >
          {picked[0] ? <DelegationOptionIcon setting={setting} value={picked[0].value} /> : null}
          <Text size="inherit" tone="inherit" truncate className="min-w-0">
            {picked[0]
              ? delegationShortLabel(setting, picked[0].value, catalogText(t, picked[0].label))
              : labels[0]}
          </Text>
        </PickButton>
        {hiddenHelp}
      </div>
    );
  }

  if (kind === "grid") {
    // A handful of choices stay visible under the setting's name, like Reasoning: nothing to open.
    return (
      <div data-setting-id={setting.id} className="pb-1">
        {heading(null)}
        <OptionGrid
          setting={setting}
          labels={labels}
          value={value}
          label={label}
          columns={GRID_COLUMNS[settingGridColumns(labels)]}
          disabled={disabled}
          onChoose={onChoose}
        />
        {hiddenHelp}
      </div>
    );
  }

  // A long list collapses to its value and opens in place under the row.
  return (
    <div data-setting-id={setting.id}>
      <div className={row}>
        {name}
        <PickButton
          label={label}
          disabled={disabled}
          describedBy={describedBy}
          expanded={open}
          onClick={() => setOpen((next) => !next)}
        >
          <Text size="inherit" tone="inherit" truncate className="min-w-0">
            {valueLabel}
          </Text>
        </PickButton>
      </div>
      {open ? (
        <OptionGrid
          setting={setting}
          labels={labels}
          value={value}
          label={label}
          columns="grid-cols-1"
          disabled={disabled}
          onChoose={(next) => {
            onChoose(next);
            setOpen(false);
          }}
        />
      ) : null}
      {hiddenHelp}
    </div>
  );
}

/** Choices few enough to list inline instead of opening the column-wide picker. */
const SHORT_LIST_MAX = 3;
/** Picked models shown before a longer list folds. */
const PICKED_ROWS_MAX = 5;

/** Content-sized columns: a long label takes the room it needs and the row still fills the column. */
const GRID_COLUMNS = {
  2: "grid-cols-[repeat(2,minmax(0,auto))]",
  3: "grid-cols-[repeat(3,minmax(0,auto))]",
  4: "grid-cols-[repeat(4,minmax(0,auto))]",
} as const;

function OptionGrid({
  setting,
  labels,
  value,
  label,
  columns,
  disabled,
  onChoose,
}: {
  setting: ModelSetting;
  labels: string[];
  value: string;
  label: string;
  columns: "grid-cols-1" | (typeof GRID_COLUMNS)[keyof typeof GRID_COLUMNS];
  disabled: boolean;
  onChoose: (value: string) => void;
}) {
  return (
    <RadioGroup
      variant="tiles"
      label={label}
      value={value}
      keepFocus
      className={`grid gap-1 ${columns}`}
      tileClassName={`min-w-0 ${columns === "grid-cols-1" ? "justify-start" : "justify-center"}`}
      tile={{ variant: "ghost" }}
      options={setting.options.map((option, index) => ({
        value: option.value,
        tooltip: labels[index],
        content: (
          <Text size="inherit" tone="inherit" truncate className="min-w-0">
            {labels[index]}
          </Text>
        ),
      }))}
      disabled={disabled}
      onValueChange={onChoose}
    />
  );
}

function PickButton({
  label,
  disabled,
  describedBy,
  expanded,
  popup,
  tooltip,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  describedBy?: string;
  expanded?: boolean;
  popup?: "dialog";
  /** Full identity of the choice; the visible text leaves the provider to its logo. */
  tooltip?: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="sm"
      variant="secondary"
      type="button"
      className="max-w-[60%] min-w-0"
      disabled={disabled}
      aria-label={label}
      aria-describedby={describedBy}
      expanded={expanded}
      aria-haspopup={popup}
      tooltip={tooltip}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
