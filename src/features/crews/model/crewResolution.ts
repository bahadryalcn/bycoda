import { redactDiagnosticText } from "@bycoda/account-contracts";
import { errorText } from "../../../shared/lib/errors";
import type { CrewDefinition } from "./crew";
import type { useProjectCrews } from "./crewClient";

export type CrewSelectionStatus = "none" | "pending" | "failed" | "resolved" | "missing";

export type ProjectCrewsQuery = Pick<
  ReturnType<typeof useProjectCrews>,
  "data" | "error" | "isFetching" | "refetch"
> &
  Partial<
    Pick<ReturnType<typeof useProjectCrews>, "visibleError" | "errorDetails" | "pendingFailure">
  >;

export interface ResolvedCrewSelection {
  crews: CrewDefinition[];
  crew: CrewDefinition | undefined;
  status: CrewSelectionStatus;
  valid: boolean;
  loading: boolean;
  hasFailure: boolean;
  errorDetails: string | undefined;
}

/**
 * Classifies how a saved crew choice resolves against the project's crew list query.
 * Keeps pending/graced loads, failed first reads, cached matches and confirmed missing crews
 * distinct so controls never suggest replacing a crew on a transient read failure.
 */
export function resolveCrewSelection(
  query: ProjectCrewsQuery,
  machineId: string | undefined,
  crewId: string | undefined,
): ResolvedCrewSelection {
  const sameMachine = Boolean(machineId) && query.data?.machine.id === machineId;
  const supported = sameMachine && Boolean(query.data?.taskExecutionSupported);
  const crews = supported ? query.data!.definitions : [];
  const crew = crewId ? crews.find((entry) => entry.id === crewId) : undefined;
  const pendingFailure = Boolean(query.pendingFailure);
  const hasFailure = !pendingFailure && Boolean(query.visibleError || query.error);
  const errorDetails =
    query.errorDetails ??
    (query.error ? redactDiagnosticText(errorText(query.error)) : query.visibleError);

  let status: CrewSelectionStatus;
  if (!crewId) status = "none";
  else if (crew) status = "resolved";
  else if (sameMachine) status = "missing";
  else if (pendingFailure || (query.isFetching && !hasFailure)) status = "pending";
  else if (hasFailure) status = "failed";
  else status = "missing";

  return {
    crews,
    crew,
    status,
    valid: status === "none" || status === "resolved",
    loading: status === "pending",
    hasFailure,
    errorDetails,
  };
}
