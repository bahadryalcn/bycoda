import { it, expect, vi } from "vitest";
import { RecipeStepSchema } from "./automations";
import { WorkAttachmentsSchema } from "./session-commands";
import {
  sessionWorkActions,
  controlSessionWork,
  sessionWorkRefresh,
  type SessionWorkItem,
} from "./session-work";

const scope = { projectId: "p", sessionId: "chat" };
it("keeps uploaded images on task steps without accepting local paths or oversized lists", () => {
  const file = {
    id: "ac463c0b-ad64-4ab3-a65f-5cbbaa998617",
    kind: "image",
    name: "design.png",
    mimeType: "image/png",
    size: 17,
  };
  const step = { id: "first", kind: "task", title: "Match design", request: "Check layout" };
  expect(RecipeStepSchema.parse({ ...step, attachments: [file] })).toEqual({
    ...step,
    attachments: [file],
  });
  expect(WorkAttachmentsSchema.safeParse([{ ...file, path: "/local" }]).success).toBe(false);
  expect(WorkAttachmentsSchema.safeParse(Array(21).fill(file)).success).toBe(false);
});
const item: SessionWorkItem = {
  kind: "automation",
  id: "weekly",
  title: "Weekly report",
  status: "enabled",
  enabled: true,
  updatedAt: 42,
};
const row = {
  id: item.id,
  name: item.title,
  enabled: true,
  updatedAt: 42,
  createdAt: 4,
  projectId: "p",
  scheduleKind: "weekly",
  time: "09:00",
  minute: 0,
  dayOfWeek: 2,
  nextRunAt: 900,
  prompt: "report",
  modelSettings: {},
  model: "agent",
  harness: "codex",
  runtimeMode: "supervised",
  maxRunMinutes: 30,
  maxRunsPerDay: 1,
};

it("uses the exact configuration for pause and never stops the current run implicitly", async () => {
  const request = vi.fn().mockResolvedValueOnce([row]);
  const active = { ...item, runId: "r" };
  expect(sessionWorkActions(active)).toEqual(["stopRun", "pause"]);
  await controlSessionWork(request, scope, active, "pause");
  expect(request).toHaveBeenLastCalledWith("automations.save", {
    automation: { ...row, enabled: false, expectedConfiguration: row },
  });
  await controlSessionWork(request, scope, active, "stopRun");
  expect(request).toHaveBeenLastCalledWith("automations.stopRun", {
    automationId: item.id,
    runId: "r",
  });
});
it("rejects stale or foreign schedules before writing", async () => {
  for (const current of [
    { ...row, updatedAt: 43 },
    { ...row, projectId: "other" },
    { ...row, enabled: false },
  ]) {
    const request = vi.fn().mockResolvedValue([current]);
    await expect(controlSessionWork(request, scope, item, "pause")).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  }
});
it("does not skip a plan decision or retry a task awaiting instructions", async () => {
  expect(sessionWorkActions({ ...item, kind: "goal", status: "awaiting-approval" })).toEqual([]);
  expect(sessionWorkActions({ ...item, kind: "task", status: "input" })).toEqual([]);
  const request = vi.fn();
  await expect(controlSessionWork(request, scope, item, "stop")).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("checks the current chat before starting work, including queued and stopped tasks", async () => {
  for (const status of ["todo", "queued", "blocked"]) {
    const task = { ...item, kind: "task" as const, status };
    const request = vi.fn().mockResolvedValueOnce([task]);
    await controlSessionWork(request, scope, task, status === "blocked" ? "retry" : "start");
    expect(request.mock.calls).toEqual([
      ["work.forSession", scope],
      ["tasks.start", { taskId: item.id }],
    ]);
  }
  const request = vi.fn().mockResolvedValue([{ ...item, updatedAt: 90 }]);
  await expect(controlSessionWork(request, scope, item, "runNow")).rejects.toThrow("changed");
  expect(request).toHaveBeenCalledTimes(1);
});

it("does not poll idle empty sessions", () => {
  expect(sessionWorkRefresh([], false)).toBe(false);
  expect(sessionWorkRefresh([], true)).toBe(5000);
  expect(sessionWorkRefresh([item], false)).toBe(30000);
});
