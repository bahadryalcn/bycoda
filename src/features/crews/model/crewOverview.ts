import type { ProjectCrews, CrewRunView } from "./crewClient";
import { crewOpenAttention } from "./crewPresentation";
import { activeCrewRuns } from "./crewRoster";

export type CrewsStatusFilter = "all" | "attention" | "ongoing" | "idle";
export type CrewsTeamsLayout = "cards" | "list";

export type CrewOverview = {
  teams: number;
  members: number;
  ongoingCount: number;
  attentionCount: number;
  teamsWithOngoing: number;
  teamsWithAttention: number;
  firstOngoingRun?: CrewRunView;
  firstAttentionRun?: CrewRunView;
};

/**
 * Whether an unfinished run requires owner attention: an open decision, a task awaiting review,
 * a blocked task, or a reported run error.
 */
export function runNeedsAttention(run: CrewRunView): boolean {
  if (run.status === "finished") return false;
  return crewOpenAttention(run) !== null || Boolean(run.error?.trim());
}

function newestFirst(a: CrewRunView, b: CrewRunView): number {
  return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
}

/**
 * Top-level Control Room KPIs derived from a project's loaded crews payload.
 * Ongoing and attention counts include runs whose saved team definition was deleted so
 * active work is never hidden from the owner.
 */
export function computeCrewOverview(
  data: Pick<ProjectCrews, "definitions" | "agents" | "runs">,
): CrewOverview {
  const ongoingRuns = data.runs.filter((run) => run.status !== "finished").sort(newestFirst);
  const attentionRuns = ongoingRuns.filter(runNeedsAttention);

  let teamsWithOngoing = 0;
  let teamsWithAttention = 0;
  for (const definition of data.definitions) {
    const runs = activeCrewRuns(ongoingRuns, definition.id);
    if (runs.length > 0) {
      teamsWithOngoing += 1;
      if (runs.some(runNeedsAttention)) teamsWithAttention += 1;
    }
  }

  return {
    teams: data.definitions.length,
    members: data.agents.length,
    ongoingCount: ongoingRuns.length,
    attentionCount: attentionRuns.length,
    teamsWithOngoing,
    teamsWithAttention,
    firstOngoingRun: ongoingRuns[0],
    firstAttentionRun: attentionRuns[0],
  };
}
