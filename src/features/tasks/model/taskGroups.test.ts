import { describe, expect, it } from "vitest";
import { TASK_STATUSES } from "./hostTasks";
import { TASK_GROUPS, epicColumn, epicGroup, taskGroup } from "./taskGroups";

describe("task groups", () => {
  it("puts review and waiting work under Needs you and keeps Blocked apart", () => {
    expect(taskGroup({ status: "review" })).toBe("needsYou");
    expect(taskGroup({ status: "running", needsInput: true })).toBe("needsYou");
    expect(taskGroup({ status: "verifying", needsInput: true })).toBe("needsYou");
    expect(taskGroup({ status: "queued", needsInput: true })).toBe("needsYou");
    expect(taskGroup({ status: "queued", stop: { nextAction: "provide_input" } })).toBe("needsYou");
    expect(taskGroup({ status: "running" })).toBe("running");
    expect(taskGroup({ status: "verifying" })).toBe("running");
    expect(taskGroup({ status: "queued" })).toBe("todo");
    expect(taskGroup({ status: "todo" })).toBe("todo");
    expect(taskGroup({ status: "blocked" })).toBe("blocked");
    expect(taskGroup({ status: "done" })).toBe("done");
  });

  it("files an epic under the group and column of its own state", () => {
    expect(epicGroup({ status: "awaiting-approval" })).toBe("needsYou");
    expect(epicGroup({ status: "running", finalAcceptance: { status: "failed" } })).toBe(
      "needsYou",
    );
    expect(epicGroup({ status: "cancelled", unstoppedTaskIds: ["t"] })).toBe("needsYou");
    expect(epicGroup({ status: "planning" })).toBe("running");
    expect(epicGroup({ status: "running" })).toBe("running");
    expect(epicGroup({ status: "blocked" })).toBe("blocked");
    expect(epicGroup({ status: "done" })).toBe("done");
    expect(epicGroup({ status: "cancelled" })).toBe("done");
    expect(epicColumn({ status: "awaiting-approval" })).toBe("review");
    expect(epicColumn({ status: "planning" })).toBe("running");
    expect(epicColumn({ status: "blocked" })).toBe("blocked");
    expect(epicColumn({ status: "cancelled" })).toBe("done");
  });

  it("assigns every status to a listed group", () => {
    for (const status of TASK_STATUSES) expect(TASK_GROUPS).toContain(taskGroup({ status }));
  });
});
