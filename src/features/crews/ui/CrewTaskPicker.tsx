import { LoadingText } from "../../../shared/ui/LoadingText";
import { useEffect } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { Alert } from "../../../shared/ui/Alert";
import { InlineError } from "../../../shared/ui/InlineError";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { useProjectCrews } from "../model/crewClient";
import { resolveCrewSelection } from "../model/crewResolution";

/**
 * Choose the crew a task runs with. Shown only once the owner picked Crew as the executor;
 * selecting never starts it. A saved crew that is gone says so instead of being replaced.
 */
export function CrewTaskPicker({
  cwd,
  machineId,
  value,
  disabled,
  onChange,
  onValidityChange,
}: {
  cwd: string;
  machineId?: string;
  value?: string;
  disabled?: boolean;
  onChange: (id: string) => void;
  onValidityChange: (valid: boolean) => void;
}) {
  useLocale();
  const crews = useProjectCrews(cwd, !!cwd && !!machineId);
  const centrally = useConnectionErrorShownCentrally(crews.error);
  const resolution = resolveCrewSelection(crews, machineId, value);
  // Reports validity to the form that owns Save; the picker has no other way to block it.
  useEffect(() => onValidityChange(resolution.valid), [resolution.valid, onValidityChange]);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <SearchableSelect
        label={t("Crew")}
        value={value ?? ""}
        disabled={disabled}
        options={resolution.crews.map((definition) => ({
          value: definition.id,
          label: definition.name,
          description: definition.projectId ? t("This project") : t("All projects on this host"),
        }))}
        onChange={onChange}
      />
      {resolution.loading && <LoadingText>{t("Loading crews…")}</LoadingText>}
      {resolution.hasFailure && !centrally && (
        <InlineError
          details={resolution.errorDetails}
          retry={{
            onRetry: () => {
              void crews.refetch().catch(() => {});
            },
            label: t("Retry"),
            pending: crews.isFetching,
          }}
        >
          {t("Could not load the crews for this project.")}
        </InlineError>
      )}
      {resolution.status === "missing" && (
        <Alert tone="warning">{t("Connect an updated host and choose an available crew.")}</Alert>
      )}
    </div>
  );
}
