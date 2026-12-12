import type { MouseEvent } from "react";
import { useT } from "../../../shared/i18n";
import type { RuntimeMode } from "../model/session";
import { Button } from "../../../shared/ui/Button";
import { ChevronDown } from "../../../shared/ui/icons";
import { InfoTooltip } from "../../../shared/ui/InfoPopover";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { runtimeModeCopy } from "./runtimeModeCopy";
import { runtimeModeOptions } from "./runtimeModeOptions";

type Props = {
  value: RuntimeMode;
  onChange: (mode: RuntimeMode) => void;
  onClose?: () => void;
  busy?: boolean;
  /** The chat toolbar uses an icon. Workflows label access beside automatic model selection. */
  toolbar?: boolean | "labeled";
  /** Modes the harness cannot honour, with why. They show, but cannot be picked. */
  unavailable?: Partial<Record<RuntimeMode, string>>;
};

const MENU_WIDTH = 288;

export function AccessPicker({
  value,
  onChange,
  onClose,
  busy = false,
  toolbar = false,
  unavailable,
}: Props) {
  const t = useT();
  const current = runtimeModeCopy(t, value);
  const labeled = toolbar === "labeled";
  const label = labeled && value === "auto" ? `${t("Access")} · ${current.label}` : current.label;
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
        // The toolbar trigger stays compact as an icon; full access keeps its warning tone
        // and every mode announces its full name via aria-label and tooltip.
        renderTrigger={
          toolbar
            ? ({ props, open, selected }) => (
                <Button
                  {...props}
                  variant={labeled ? "chip" : "ghost"}
                  size="sm"
                  iconOnly={!labeled}
                  label={label}
                  startIcon={labeled && value === "auto" ? undefined : selected[0]?.icon}
                  endIcon={labeled ? <ChevronDown className="icon-xs" /> : undefined}
                  selected={open}
                  tone={value === "full-access" ? "warning" : undefined}
                  data-access-picker-trigger=""
                  data-access-picker-compact={labeled ? undefined : ""}
                  onMouseDown={(event: MouseEvent) => event.preventDefault()}
                >
                  {labeled ? label : undefined}
                </Button>
              )
            : undefined
        }
        triggerProps={{
          "data-access-picker-trigger": "",
          "aria-label": label,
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
