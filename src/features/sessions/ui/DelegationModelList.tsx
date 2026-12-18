import { useEffect, useRef } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { Plus, X } from "../../../shared/ui/icons";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { LimitAlertIcon, ModelAccountLabel } from "./ModelAccountIdentity";
import type { DelegationOption } from "../model/crossDelegation";
import type { ModelSetting } from "../model/models";
import {
  delegationOptionLimitReason,
  delegationPickerOption,
  delegationPickerOptions,
} from "./DelegationSettings";
import type { AccountLimitReason } from "./ModelAccountSwitcher";

/**
 * The models of a custom delegation list, all visible: a header with the count and an Add model
 * picker, then one row each in a recessed well with the provider icon, the model, its account and
 * a remove action. With no model yet the header asks for one and Add model is the filled main
 * action. `selected` holds option values in their saved order.
 */
export function DelegationModelList({
  setting,
  label,
  selected,
  limit,
  disabled = false,
  disabledReason,
  limitReason,
  openOnMount = false,
  onChange,
}: {
  setting: ModelSetting;
  /** Accessible name of the list. */
  label: string;
  selected: readonly string[];
  /** Most models the list may hold; further choices are disabled in the picker. */
  limit?: number;
  disabled?: boolean;
  /** Translated reason the list is locked. */
  disabledReason?: string;
  limitReason?: AccountLimitReason;
  /** Open the picker as soon as the list appears: choosing Custom is followed by picking models. */
  openOnMount?: boolean;
  onChange: (selected: string[]) => void;
}) {
  const t = useT();
  const options: DelegationOption[] = setting.options;
  const full = limit !== undefined && selected.length >= limit;
  // Entries without a clear account have their own row (HelperAccountFix) and are not pickable.
  const unclear = new Set(options.flatMap((item) => (item.accountFix ? [item.value] : [])));
  const shown = selected
    .filter((value) => !unclear.has(value))
    .sort((a, b) => {
      const optA = options.find((item) => item.value === a);
      const optB = options.find((item) => item.value === b);
      return (
        Number(Boolean(optB && delegationOptionLimitReason(optB, limitReason))) -
        Number(Boolean(optA && delegationOptionLimitReason(optA, limitReason)))
      );
    });
  const trigger = useRef<HTMLButtonElement | null>(null);
  const openNow = useRef(openOnMount && !disabled);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- imperatively opens the mounted SearchableSelect trigger once when openOnMount is set
  useEffect(() => {
    if (!openNow.current) return;
    openNow.current = false;
    trigger.current?.click();
  }, []);
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 @min-[28rem]/settings-row:contents">
      {/* Add leads the list, so a long list never pushes it out of view. With no model yet the
          prompt sits right beside it. */}
      <div
        className={`flex min-w-0 items-center gap-3 @min-[28rem]/settings-row:ms-auto ${shown.length ? "justify-between" : "justify-end"}`}
      >
        <Text size="caption" tone="muted" truncate className="min-w-0">
          {shown.length === 0
            ? t("Choose a model")
            : limit !== undefined
              ? t("{p0} of {p1} selected", { p0: shown.length, p1: limit })
              : null}
        </Text>
        <SearchableSelect
          multiple
          hideLabel
          label={t("Add model")}
          searchPlaceholder={t("Search models")}
          value={shown}
          disabled={disabled}
          disabledReason={disabledReason}
          align="end"
          menuMinWidth={380}
          menuMaxHeight={360}
          options={delegationPickerOptions(setting, t, limitReason).map((option) => ({
            ...option,
            disabled: option.disabled || (full && !selected.includes(option.value)),
          }))}
          onChange={(next) =>
            onChange([...selected.filter((value) => unclear.has(value)), ...next])
          }
          renderTrigger={({ props: { ref, ...props } }) => (
            <Button
              {...props}
              ref={(node: HTMLButtonElement | null) => {
                trigger.current = node;
                if (typeof ref === "function") ref(node);
                else if (ref) ref.current = node;
              }}
              variant={shown.length ? "secondary" : "primary"}
              size="sm"
              startIcon={<Plus className="icon-sm" aria-hidden />}
            >
              {t("Add model")}
            </Button>
          )}
        />
      </div>
      {shown.length ? (
        <Surface
          as="ul"
          variant="inset"
          padding="none"
          dividers="card"
          aria-label={label}
          className="max-h-[clamp(9rem,24dvh,15rem)] w-full min-w-0 overflow-y-auto"
        >
          {shown.map((value) => {
            const option = options.find((item) => item.value === value);
            const row = option
              ? delegationPickerOption(setting, option, t, limitReason)
              : undefined;
            const limitText = option ? delegationOptionLimitReason(option, limitReason) : undefined;
            const name = row?.label ?? t("Unavailable model");
            return (
              <li
                key={value}
                data-delegation-model
                data-delegation-limited={limitText ? "true" : undefined}
                className="flex min-h-9 min-w-0 items-center gap-2 ps-3 pe-1"
              >
                <span
                  className={`grid size-4 shrink-0 place-items-center${limitText ? " opacity-55" : ""}`}
                  aria-hidden
                >
                  {row?.icon}
                </span>
                <Text
                  size="secondary"
                  truncate
                  className={`min-w-0 shrink${limitText ? " opacity-55" : ""}`}
                >
                  {name}
                </Text>
                <Text
                  size="caption"
                  tone="muted"
                  className="flex min-w-0 flex-1 items-center gap-1"
                >
                  {limitText ? (
                    <>
                      <LimitAlertIcon size="xs" />
                      <Text as="span" size="inherit" tone="inherit" truncate>
                        {limitText}
                      </Text>
                    </>
                  ) : (
                    <>
                      {/* The provider names the copy: Claude Code's Sonnet and OpenCode's are different runs. */}
                      {row?.group && (option?.unavailable || row.group !== option?.accountLabel) ? (
                        <span className="shrink-0">{row.group}</span>
                      ) : null}
                      {option?.unavailable ? (
                        t("Unavailable")
                      ) : option?.accountLabel ? (
                        <ModelAccountLabel
                          account={{ ...option, accountLabel: option.accountLabel }}
                        />
                      ) : (
                        option?.detail
                      )}
                    </>
                  )}
                </Text>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  type="button"
                  label={t("Remove {p0}", { p0: name })}
                  disabled={disabled}
                  disabledReason={disabledReason}
                  onClick={() => onChange(selected.filter((item) => item !== value))}
                >
                  <X className="icon-sm" aria-hidden />
                </Button>
              </li>
            );
          })}
        </Surface>
      ) : null}
    </div>
  );
}

/** A short fixed list (image models) as checkboxes, every choice visible at once. */
export function DelegationChecklist({
  setting,
  label,
  selected,
  disabled = false,
  disabledReason,
  onChange,
}: {
  setting: ModelSetting;
  label: string;
  selected: readonly string[];
  disabled?: boolean;
  disabledReason?: string;
  onChange: (selected: string[]) => void;
}) {
  const t = useT();
  const options = delegationPickerOptions(setting, t);
  return (
    <Surface
      as="ul"
      variant="inset"
      padding="none"
      dividers="card"
      aria-label={label}
      className="w-full min-w-0"
    >
      {options.map((option) => (
        <li key={option.value} className="flex min-h-9 min-w-0 items-center ps-3 pe-2">
          {/* Icon, name and end control line up with the model rows above. */}
          <Checkbox
            className="w-full min-w-0 flex-row-reverse items-center justify-between"
            label={
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
                  {option.icon}
                </span>
                <Text size="secondary" tone="inherit" truncate className="min-w-0">
                  {option.label}
                </Text>
              </span>
            }
            checked={selected.includes(option.value)}
            disabled={disabled || option.disabled}
            disabledReason={disabled ? disabledReason : option.disabledReason}
            onChange={(event) =>
              onChange(
                event.currentTarget.checked
                  ? [...selected, option.value]
                  : selected.filter((item) => item !== option.value),
              )
            }
          />
        </li>
      ))}
    </Surface>
  );
}
