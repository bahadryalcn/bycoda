import { useT } from "../../../shared/i18n";
import { decodeAdvisor } from "../../../shared/model/host-contracts/delegation";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Switch } from "../../../shared/ui/Switch";
import { Text } from "../../../shared/ui/Text";
import { catalogText } from "../model/catalogText";
import { advisorPick, advisorStart } from "../model/crossDelegation";
import { helperAccountProblems } from "../model/helperAccountFix";
import type { ModelSetting } from "../model/models";
import { delegationPickerOptions } from "./DelegationSettings";
import { HelperAccountFix } from "./HelperAccountFix";
import type { AccountLimitReason } from "./ModelAccountSwitcher";

/**
 * The advisor as a switch, with its model picker beside it while it is on. The switch keeps its
 * place; the picker appears before it. Turning it on uses `advisorStart`. When that is unclear
 * the switch waits and the picker asks for a model, which turns the advisor on.
 * `onChange("")` turns the advisor off.
 */
export function AdvisorControl({
  setting,
  value,
  fallback,
  label,
  disabled = false,
  limitReason,
  onChange,
}: {
  setting: ModelSetting;
  /** The effective advisor: an encoded model, or empty / `null` for Off. */
  value: string | undefined;
  /** Model to start on when the switch turns on, such as the inherited advisor. */
  fallback?: string;
  label?: string;
  disabled?: boolean;
  limitReason?: AccountLimitReason;
  onChange: (value: string) => void;
}) {
  const t = useT();
  const name = label ?? catalogText(t, setting.label);
  const options = delegationPickerOptions(setting, t, limitReason);
  const selected = decodeAdvisor(value);
  const on = !!value && !!selected;
  const warnCredits = selected?.harness === "claude" && /\bfable\b/i.test(selected.model);
  const start = advisorStart(setting, fallback);
  const mustPick = !on && !start && options.length > 0;
  const unclear = on && helperAccountProblems(setting, { [setting.id]: value }).length > 0;
  const control = (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
      {on || mustPick ? (
        <div className="min-w-0 max-w-80">
          <SearchableSelect
            hideLabel
            label={t("{p0} model", { p0: name })}
            searchPlaceholder={t("Search models")}
            placeholder={t("Choose a model")}
            value={on && !unclear ? value : ""}
            disabled={disabled}
            align="end"
            menuMinWidth={320}
            menuMaxHeight={360}
            options={options}
            onChange={(next) => onChange(advisorPick(setting, next))}
          />
        </div>
      ) : null}
      <Switch
        aria-label={name}
        checked={on}
        compact
        disabled={disabled || (!on && !start)}
        onCheckedChange={(next) => onChange(next ? (start ?? "") : "")}
      />
    </div>
  );
  return unclear || warnCredits ? (
    <div className="flex w-160 max-w-full min-w-0 flex-col items-end gap-1">
      {control}
      {unclear ? (
        <HelperAccountFix setting={setting} value={value} disabled={disabled} onChange={onChange} />
      ) : (
        <Text size="caption" tone="secondary">
          {t("Using Fable as an advisor may cost extra credits.")}
        </Text>
      )}
    </div>
  ) : (
    control
  );
}
