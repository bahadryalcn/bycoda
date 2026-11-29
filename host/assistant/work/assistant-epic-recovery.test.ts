import { describe, expect, it, vi } from "vitest";
import type {
  AssistantProfile,
  AssistantProjectJob,
} from "../../../src/shared/model/host-contracts/assistant";
import { AssistantEpicMissingError, EPIC_RESENT, resubmitEpic } from "./assistant-epic-recovery";

const job = {
  id: "j1",
  kind: "project",
  status: "planning",
  dispatchState: "submitted",
  epicId: "assistant-j1",
  taskIds: [],
  sessionIds: [],
} as unknown as AssistantProjectJob;
const profile = {} as AssistantProfile;

describe("resubmitEpic", () => {
  it("re-sends a submitted job whose epic row is missing, under its stable epic id", async () => {
    const createEpic = vi.fn(async () => ({ epicId: "assistant-j1" }));
    const resent = await resubmitEpic(new AssistantEpicMissingError(), job, profile, {
      createEpic,
    });
    expect(resent).toBe(true);
    expect(createEpic).toHaveBeenCalledWith({ job, profile });
    expect(EPIC_RESENT).toContain("resubmitted to the planner");
  });

  it("leaves other errors, and jobs that already reached the planner, alone", async () => {
    const createEpic = vi.fn(async () => ({ epicId: "assistant-j1" }));
    const cases: Array<[unknown, AssistantProjectJob]> = [
      [new Error("The linked epic is unavailable."), job],
      [Object.assign(new Error("scope"), { code: "ASSISTANT_JOB_SCOPE" }), job],
      [new AssistantEpicMissingError(), { ...job, dispatchState: "unknown" } as never],
      [new AssistantEpicMissingError(), { ...job, status: "running" } as never],
      [new AssistantEpicMissingError(), { ...job, taskIds: ["t1"] } as never],
      [new AssistantEpicMissingError(), { ...job, sessionIds: ["s1"] } as never],
      [new AssistantEpicMissingError(), { ...job, awaitingOwnerRestart: true } as never],
      [new AssistantEpicMissingError(), { ...job, pendingTaskDeletion: true } as never],
    ];
    for (const [error, candidate] of cases)
      expect(await resubmitEpic(error, candidate, profile, { createEpic })).toBe(false);
    expect(createEpic).not.toHaveBeenCalled();
  });

  it("returns false when the resubmission fails, so the next tick retries it", async () => {
    const createEpic = vi.fn(async () => {
      throw new Error("Choose an execution provider and model before starting jobs.");
    });
    expect(await resubmitEpic(new AssistantEpicMissingError(), job, profile, { createEpic })).toBe(
      false,
    );
  });
});

it("carries the typed missing-epic code", () => {
  const error = new AssistantEpicMissingError();
  expect(error.code).toBe("ASSISTANT_EPIC_MISSING");
  expect(error.message).toBe("The linked epic is unavailable.");
});
