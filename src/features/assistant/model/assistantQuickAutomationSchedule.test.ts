import { expect, it } from "vitest";
import type { AssistantQuickAutomationAction } from "../../../shared/model/assistantQuickAutomation";
import {
  quickAutomationScheduleDraft,
  withQuickAutomationSchedule,
} from "./assistantQuickAutomationSchedule";

const action: AssistantQuickAutomationAction = {
  kind: "automation",
  projectId: "project",
  name: "Audit",
  prompt: "Audit the repository",
  harness: "codex",
  model: "",
  modelSettings: {},
  runtimeMode: "auto",
  scheduleKind: "weekly",
  minute: 15,
  time: "08:30",
  dayOfWeek: 3,
  maxRunMinutes: 0,
  maxRunsPerDay: 0,
  isolate: false,
  enabled: true,
};

it("edits a recurring quick schedule as the main automation's one Host time trigger", () => {
  const draft = quickAutomationScheduleDraft(action);
  expect(draft).toMatchObject({ runInBackground: true, cwd: "project" });
  expect(draft.hostRunAt).toBeUndefined();
  expect(draft.triggers).toEqual([
    expect.objectContaining({
      kind: "time",
      scheduleKind: "weekly",
      minute: 15,
      time: "08:30",
      dayOfWeek: 3,
    }),
  ]);
  const [trigger] = draft.triggers;
  const daily = { ...draft, triggers: [{ ...trigger!, scheduleKind: "daily" as const }] };
  expect(withQuickAutomationSchedule(action, daily)).toEqual({
    ...action,
    scheduleKind: "daily",
  });
});

it("keeps a one-time run in the main schedule and recovers a removed trigger visibly", () => {
  const once = { ...action, scheduleKind: "once" as const, runAt: 1_900_000_000_000 };
  const draft = quickAutomationScheduleDraft(once);
  expect(draft.hostRunAt).toBe(once.runAt);
  expect(draft.triggers).toEqual([]);
  expect(withQuickAutomationSchedule(once, draft)).toEqual(once);
  // Removing the only trigger leaves the default recurring schedule, never a schedule-less job.
  const removed = withQuickAutomationSchedule(once, { ...draft, hostRunAt: undefined });
  expect(removed).toMatchObject({ scheduleKind: "weekdays", time: "09:00", minute: 0 });
  expect(removed).not.toHaveProperty("runAt");
});
