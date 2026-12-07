import type { MouseEvent } from "react";
import { useT } from "../../../shared/i18n";
import { DEFAULT_RUNTIME_MODE, type RuntimeMode } from "../model/session";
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
  /** The composer toolbar trigger: an icon at the default mode, icon and name at any other. */
  toolbar?: boolean;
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
        // The toolbar trigger rests as a plain icon. A mode other than the safe default earns
        // its name (and full access its warning ink) until the composer gets narrow.
        renderTrigger={
          toolbar
            ? ({ props, open, selected }) => {
                const trigger = {
                  ...props,
                  variant: "ghost",
                  size: "sm",
                  startIcon: selected[0]?.icon,
                  selected: open,
                  "data-access-picker-trigger": "",
                  "data-access-picker-compact": "",
                  onMouseDown: (event: MouseEvent) => event.preventDefault(),
                } as const;
                return value === DEFAULT_RUNTIME_MODE ? (
                  <Button {...trigger} iconOnly label={current.label} />
                ) : (
                  <Button
                    {...trigger}
                    aria-label={current.label}
                    tone={value === "full-access" ? "warning" : undefined}
                  >
                    <span className="@max-[31rem]/chat-composer:hidden">{current.label}</span>
                  </Button>
                );
              }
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
