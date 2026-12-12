import { t, useLocale } from "../../../shared/i18n";
import { InlineError } from "../../../shared/ui/InlineError";
import { ModelChoiceField } from "../../model-routing/public/choice";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { openModelsSettings } from "../../settings/public/modelsSettingsLink";
import type { CrewAgent } from "../model/crew";
import { withPrimaryCandidate } from "../model/crewRoster";
import { MemberModelPicker } from "./MemberModelPicker";

/** One shared choice field; the first candidate is the concrete fixed/fallback model. */
export function MemberModelSection({
  cwd,
  agent,
  onChange,
  machineId,
  modelPoolsSupported = false,
  modelError,
}: {
  cwd: string;
  agent: CrewAgent;
  onChange: (patch: Partial<CrewAgent>) => void;
  machineId?: string;
  modelPoolsSupported?: boolean;
  modelError?: string;
}) {
  useLocale();
  const candidate = agent.candidates[0];
  return (
    <div className="flex min-w-0 max-w-full flex-col gap-2">
      <ModelChoiceField
        // oxlint-disable-next-line jsx-a11y/aria-role -- Routing role, never forwarded to the DOM.
        routingRole="crew.member"
        presentation="chip"
        fixedLabel={
          candidate ? (
            <ModelLabel model={candidate.model} harness={candidate.harness} />
          ) : (
            t("Choose a model")
          )
        }
        allowDefault
        machineId={machineId}
        supported={modelPoolsSupported}
        value={
          agent.selection === "fixed" ? { kind: "fixed" } : (agent.modelChoice ?? { kind: "fixed" })
        }
        onChange={(modelChoice) =>
          onChange({
            modelChoice,
            selection: modelChoice.kind === "fixed" ? "fixed" : "automatic",
          })
        }
        onManage={() => openModelsSettings("order")}
        fixed={
          <MemberModelPicker
            cwd={cwd}
            value={candidate}
            presentation={modelPoolsSupported && machineId ? "field" : "inline"}
            onChange={(next) =>
              onChange({ candidates: withPrimaryCandidate(agent.candidates, next) })
            }
          />
        }
      />
      {modelError ? <InlineError details={modelError} /> : null}
    </div>
  );
}
