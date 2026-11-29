import { describe, expect, it } from "vitest";
import type { HostTask } from "./hostTasks";
import { matchesWorkCrew, matchesWorkSource, workSources } from "./workSource";

const task = (extra: Partial<HostTask> = {}) => ({ id: "t", ...extra }) as HostTask;

describe("work source", () => {
  it("counts a plain board task as the owner's", () => {
    expect([...workSources(task())]).toEqual(["me"]);
    expect([...workSources(task({ source: "manual", origin: { kind: "session" } }))]).toEqual([
      "me",
    ]);
  });

  it("names assistant, repeat, steward and crew work", () => {
    expect([...workSources(task({ origin: { kind: "room" } }))]).toEqual(["assistant"]);
    expect([...workSources(task({ origin: { kind: "voice" } }))]).toEqual(["assistant"]);
    expect([...workSources(task({ origin: { kind: "assistant" } }))]).toEqual(["assistant"]);
    expect([...workSources(task({ epicId: "assistant-job1" }))]).toEqual(["assistant"]);
    expect([...workSources(task({ source: "automation" }))]).toEqual(["repeat"]);
    expect([...workSources(task({ automationId: "a" }))]).toEqual(["repeat"]);
    expect([...workSources(task({ source: "steward" }))]).toEqual(["steward"]);
    expect([...workSources(task({ executor: { kind: "crew", crewDefinitionId: "c1" } }))]).toEqual([
      "crew",
    ]);
    expect([...workSources(task({ crewRunId: "r" }))]).toEqual(["crew"]);
  });

  it("keeps every source a task has", () => {
    const both = task({
      automationId: "a",
      executor: { kind: "crew", crewDefinitionId: "c" },
    });
    expect(matchesWorkSource(both, "repeat")).toBe(true);
    expect(matchesWorkSource(both, "crew")).toBe(true);
    expect(matchesWorkSource(both, "me")).toBe(false);
    expect(matchesWorkSource(both, "all")).toBe(true);
  });

  it("matches a crew by its definition, chosen directly or by auto", () => {
    const direct = task({ executor: { kind: "crew", crewDefinitionId: "c1" } });
    const auto = task({
      executor: { kind: "auto" },
      resolved: { executor: { kind: "crew", crewDefinitionId: "c2" } },
    } as Partial<HostTask>);
    expect(matchesWorkCrew(direct, "c1")).toBe(true);
    expect(matchesWorkCrew(direct, "c2")).toBe(false);
    expect(matchesWorkCrew(auto, "c2")).toBe(true);
    expect(matchesWorkCrew(task(), "c1")).toBe(false);
    expect(matchesWorkCrew(task(), "all")).toBe(true);
  });
});
