import { describe, expect, it } from "vitest";
import type { HostTask } from "../model/hostTasks";
import { statusTextTone, taskDisplayStatus } from "./TaskStatusLine";

const baseTask = (patch: Partial<HostTask> = {}): HostTask => ({
  id: "t1",
  projectId: "proj-1",
  title: "Deliver changes",
  prompt: "Do the work",
  harness: "claude",
  model: "claude:test",
  modelSettings: {},
  runtimeMode: "auto",
  maxRunMinutes: 0,
  status: "review",
  createdAt: 1000,
  updatedAt: 1000,
  ...patch,
});

describe("taskDisplayStatus", () => {
  it("uses warning tone for suspended automatic merge awaiting renewed owner approval", () => {
    const status = taskDisplayStatus(
      baseTask({
        status: "review",
        branch: "bycoda/t/1",
        merged: false,
        autoMerge: true,
        deliveryState: "awaitingOwner",
        deliveryApprovalRequired: true,
      }),
    );
    expect(status.label).toBe("Review changes");
    expect(status.tone).toBe("warning");
    expect(statusTextTone(status)).toBe("needs-you");
  });

  it("keeps delivery_blocked danger tone when a merge error is present", () => {
    const status = taskDisplayStatus(
      baseTask({
        status: "review",
        branch: "bycoda/t/1",
        merged: false,
        autoMerge: true,
        deliveryState: "awaitingOwner",
        deliveryApprovalRequired: true,
        mergeError: "Conflicts in main",
      }),
    );
    expect(status.kind).toBe("delivery_blocked");
    expect(status.tone).toBe("danger");
  });
});
