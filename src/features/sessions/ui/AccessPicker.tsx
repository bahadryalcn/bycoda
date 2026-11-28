import { useT } from "../../../shared/i18n";
import type { RuntimeMode } from "../model/session";
import { Button } from "../../../shared/ui/Button";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { runtimeModeCopy } from "./runtimeModeCopy";
import { runtimeModeOptions } from "./runtimeModeOptions";

type Props = {
  value: RuntimeMode;
  onChange: (mode: RuntimeMode) => void;
  onClose?: () => void;
  busy?: boolean;
  iconOnly?: boolean;
  /** Modes the harness cannot honour, with why. They show, but cannot be picked. */
  unavailable?: Partial<Record<RuntimeMode, string>>;
};

const MENU_WIDTH = 288;

export function AccessPicker({
  value,
  onChange,
  onClose,
  busy = false,
  iconOnly = false,
  unavailable,
}: Props) {
  const t = useT();
  const current = runtimeModeCopy(t, value);
  return (
    <div data-usage-guide="access-mode">
      <SearchableSelect
        label={t("Access")}
        hideLabel
        variant="pill"
        searchable={false}
        side="top"
        menuMinWidth={MENU_WIDTH}
        menuAttributes={{ "data-access-picker": "" }}
        value={value}
        options={runtimeModeOptions(unavailable, t).map((option) => ({
          value: option.value,
          label: String(option.title),
          icon: option.icon,
          disabled: option.disabled,
          description:
            option.disabled && option.disabledReason
              ? t("Unavailable: {p0}", { p0: option.disabledReason })
              : String(option.description ?? ""),
        }))}
        onChange={(mode) => onChange(mode as RuntimeMode)}
        onClose={(restoreFocus) => {
          if (restoreFocus) onClose?.();
        }}
        tooltip={current.hint}
        // The compact trigger is a plain toolbar icon, like the composer's other icon tools.
        renderTrigger={
          iconOnly
            ? ({ props, open, selected }) => (
                <Button
                  {...props}
                  variant="ghost"
                  size="sm"
                  iconOnly
                  label={current.label}
                  selected={open}
                  data-access-picker-trigger=""
                  data-access-picker-compact=""
                  onMouseDown={(event) => event.preventDefault()}
                >
                  {selected[0]?.icon}
                </Button>
              )
            : undefined
        }
        triggerProps={{
          "data-access-picker-trigger": "",
          "aria-label": current.label,
          onMouseDown: (event) => event.preventDefault(),
        }}
        footer={
          busy ? (
            <InfoTooltip>
              {t("Access changes apply to the next turn. Stop and resend to apply them now.")}
            </InfoTooltip>
          ) : undefined
        }
      />
    </div>
  );
}
