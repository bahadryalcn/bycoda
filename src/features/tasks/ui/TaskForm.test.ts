import { expect, it } from "vitest";
import { RUN_TIME_LIMIT_OPTIONS as AUTOMATION_LIMITS } from "../../automations/model/automationLimitOptions";
import { newGoalDraft } from "../model/goalClient";
import { newTaskDraft } from "../model/taskClient";
import { RUN_TIME_LIMIT_OPTIONS as TASK_LIMITS } from "./TaskFormFields";

it("names a 0 time limit the Host default for tasks, epics and automations", () => {
  for (const options of [TASK_LIMITS, AUTOMATION_LIMITS])
    expect(options.find((option) => option.value === "0")?.label).toBe("Host default");
});

it("starts task and epic drafts with the same time limit", () => {
  expect(newTaskDraft("G:/app", "claude", "claude:test").maxRunMinutes).toBe(
    newGoalDraft("G:/app", "claude", "claude:test").maxRunMinutes,
  );
});
