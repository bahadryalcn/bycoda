import type { HostStore } from "../store";
import { isFixedRouting, modelTarget, resolveRunModel } from "../tasks/model-routing";
import type { HostEpic } from "./epic-prompts";

/** Planner overrides stay fixed; routed epics use each run's own role. */
export async function resolveEpicRunModel(
  store: HostStore,
  epic: HostEpic,
  role: "goal.planner" | "goal.finalReview",
) {
  const explicit = role === "goal.planner" ? epic.plannerExecution : undefined;
  const input = explicit ?? epic;
  const resolution = await resolveRunModel(
    store,
    role,
    input,
    explicit || isFixedRouting(epic) ? { kind: "fixed" } : { kind: "default" },
    epic.leadProjectId ?? epic.projectIds[0],
  );
  return { resolution, target: resolution.ok ? resolution.target : modelTarget(input) };
}
