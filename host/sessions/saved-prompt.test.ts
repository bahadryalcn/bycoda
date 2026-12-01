import { expect, it } from "vitest";
import type { HostStore } from "../store";
import { isSavedPrompt, sendSavedPrompt } from "./saved-prompt";
import { launchSessionRun } from "./sessionRuns";

it("counts only for its own command, also in later work that it starts", async () => {
  expect(isSavedPrompt("first")).toBe(false);
  await sendSavedPrompt("first", async () => {
    await Promise.resolve();
    expect(isSavedPrompt("first")).toBe(true);
    expect(isSavedPrompt("drained-row")).toBe(false);
  });
  expect(isSavedPrompt("first")).toBe(false);
});

it.each([
  ["a task", { kind: "task", id: "t", role: "worker" }, undefined, true],
  ["a continued task", { kind: "task", id: "t", role: "worker" }, "chat", true],
  ["an epic's planner", { kind: "goal", id: "e", role: "planner" }, undefined, true],
  ["a continued planner", { kind: "goal", id: "e", role: "planner" }, "chat", false],
  ["an automation", { kind: "automation", id: "a", role: "worker" }, undefined, true],
  ["a reviewer", { kind: "task", id: "t", role: "reviewer" }, undefined, false],
  ["a final review", { kind: "goal", id: "e", role: "finalReview" }, undefined, false],
  ["a crew's later message", { kind: "crew", id: "c", role: "coordinator" }, "chat", false],
  ["a subagent", undefined, undefined, false],
] as const)("marks the prompt of %s: %#", async (_name, backgroundOwner, resume, expected) => {
  let marked: boolean | undefined;
  const result = await launchSessionRun(
    {} as HostStore,
    {
      updateSession: async () => {},
      command: async (command: { type: string; commandId: string }) => {
        if (command.type === "send") marked = isSavedPrompt(command.commandId);
        return { sessionId: "chat", runId: "run" };
      },
    } as never,
    {
      projectId: "shop",
      harness: "codex",
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
      title: "Shop",
      prompt: "Use $deploy",
      ...(backgroundOwner ? { backgroundOwner } : {}),
      ...(resume ? { resumeSessionId: resume } : {}),
    },
  );
  expect(result).toMatchObject({ sessionId: "chat", runId: "run" });
  expect(marked).toBe(expected);
});
