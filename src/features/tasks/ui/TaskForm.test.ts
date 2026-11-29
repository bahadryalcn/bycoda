import { expect, it } from "vitest";
import { RUN_TIME_LIMIT_OPTIONS as AUTOMATION_LIMITS } from "../../automations/model/automationLimitOptions";
import { RUN_TIME_LIMIT_OPTIONS as TASK_LIMITS } from "./TaskFormFields";

it("names a 0 time limit the Host default for tasks, epics and automations", () => {
  for (const options of [TASK_LIMITS, AUTOMATION_LIMITS])
    expect(options.find((option) => option.value === "0")?.label).toBe("Host default");
});
