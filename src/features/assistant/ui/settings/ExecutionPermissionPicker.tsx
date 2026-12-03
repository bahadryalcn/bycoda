import { t } from "../../../../shared/i18n";
import { runtimeModeHint, runtimeModeLabel } from "../../model/runtimeModeText";
import { Select } from "../../../../shared/ui/Select";
import { RUNTIME_MODES, type RuntimeMode } from "../../../sessions/public/session";
import { RUNTIME_MODE_ICONS } from "../../../sessions/public/runtimeModeOptions";
import { ProfileRow } from "./SettingsProfileRow";

/** Composer access modes and the selected mode's guidance. */
export function ExecutionPermissionPicker({
  value,
  onChange,
}: {
  value: RuntimeMode;
  onChange: (mode: RuntimeMode) => void;
}) {
  return (
    <ProfileRow
      label={t("Execution permissions")}
      description={`${runtimeModeLabel(value)}: ${runtimeModeHint(value)}`}
    >
      {() => (
        <Select
          hideLabel
          label={t("Execution permissions")}
          value={value}
          options={RUNTIME_MODES.map((mode) => {
            const Icon = RUNTIME_MODE_ICONS[mode];
            return {
              value: mode,
              label: runtimeModeLabel(mode),
              icon: (
                <Icon
                  className="icon-sm"
                  tone={mode === "full-access" ? "warning" : undefined}
                  strokeWidth={1.75}
                />
              ),
            };
          })}
          onValueChange={(next) => onChange(next as RuntimeMode)}
        />
      )}
    </ProfileRow>
  );
}
