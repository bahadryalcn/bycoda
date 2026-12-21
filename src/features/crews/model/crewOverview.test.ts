import { describe, expect, it } from "vitest";
import type { CrewDefinition, SavedCrewAgent } from "./crew";
import type { CrewRunView } from "./crewClient";
import { computeCrewOverview, runNeedsAttention } from "./crewOverview";

function makeDefinition(id: string, name = id): CrewDefinition {
  return {
    id,
    name,
    agents: [],
    policy: {
      maxParallel: 2,
      maxAssignments: 10,
      maxRunMinutes: 60,
      allowSubagents: false,
    },
    updatedAt: 1,
  };
}

function makeAgent(id: string, name = id): SavedCrewAgent {
  return {
    id,
    name,
    role: "specialist",
    instructions: "",
    selection: "fixed",
    candidates: [],
    updatedAt: 1,
  };
}

function makeRun(
  id: string,
  overrides: Partial<CrewRunView> & { definitionId?: string } = {},
): CrewRunView {
  const { definitionId = "team-1", ...rest } = overrides;
  return {
    id,
    projectId: "p1",
    definition: makeDefinition(definitionId, definitionId),
    status: "active",
    assignments: [],
    messages: [],
    notifications: {},
    tasks: [],
    createdAt: 1,
    updatedAt: 10,
    ...rest,
  } as CrewRunView;
}

describe("crewOverview", () => {
  it("counts teams, members, ongoing active/paused runs, and runs needing attention", () => {
    const overview = computeCrewOverview({
      definitions: [makeDefinition("team-1"), makeDefinition("team-2")],
      agents: [makeAgent("a1"), makeAgent("a2"), makeAgent("a3")],
      runs: [
        makeRun("r-active", { definitionId: "team-1", status: "active", updatedAt: 20 }),
        makeRun("r-paused-review", {
          definitionId: "team-1",
          status: "paused",
          updatedAt: 30,
          tasks: [{ id: "t1", status: "review", title: "Review UI" } as CrewRunView["tasks"][0]],
        }),
        makeRun("r-finished", {
          definitionId: "team-2",
          status: "finished",
          updatedAt: 50,
          error: "Finished with error",
          messages: [{ id: "m1", from: "x", text: "Old question", createdAt: 1 }],
        }),
      ],
    });

    expect(overview.teams).toBe(2);
    expect(overview.members).toBe(3);
    expect(overview.ongoingCount).toBe(2);
    expect(overview.attentionCount).toBe(1);
    expect(overview.teamsWithOngoing).toBe(1);
    expect(overview.teamsWithAttention).toBe(1);
    expect(overview.firstOngoingRun?.id).toBe("r-paused-review");
    expect(overview.firstAttentionRun?.id).toBe("r-paused-review");
  });

  it("includes ongoing and attention runs whose team definition was deleted", () => {
    const overview = computeCrewOverview({
      definitions: [makeDefinition("team-1")],
      agents: [],
      runs: [
        makeRun("r-orphan-active", {
          definitionId: "deleted-team",
          status: "active",
          updatedAt: 10,
        }),
        makeRun("r-orphan-error", {
          definitionId: "deleted-team",
          status: "paused",
          updatedAt: 40,
          error: "Worker crashed",
        }),
      ],
    });

    expect(overview.teams).toBe(1);
    expect(overview.ongoingCount).toBe(2);
    expect(overview.attentionCount).toBe(1);
    expect(overview.teamsWithOngoing).toBe(0);
    expect(overview.teamsWithAttention).toBe(0);
    expect(overview.firstOngoingRun?.id).toBe("r-orphan-error");
    expect(overview.firstAttentionRun?.id).toBe("r-orphan-error");
  });

  it("detects decision, review, blocked, and run error states as needing attention while ignoring finished runs", () => {
    expect(
      runNeedsAttention(
        makeRun("r1", {
          messages: [{ id: "m1", from: "lead", text: "Approve?", createdAt: 1 }],
        }),
      ),
    ).toBe(true);
    expect(
      runNeedsAttention(
        makeRun("r2", {
          tasks: [{ id: "t1", status: "blocked", title: "Blocked" } as CrewRunView["tasks"][0]],
        }),
      ),
    ).toBe(true);
    expect(runNeedsAttention(makeRun("r3", { error: "Transport failed" }))).toBe(true);
    expect(runNeedsAttention(makeRun("r4", { error: "   " }))).toBe(false);
    expect(runNeedsAttention(makeRun("r5", { status: "finished", error: "Old failure" }))).toBe(
      false,
    );
  });
});
