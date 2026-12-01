import { expect, it } from "vitest";
import type { HostStore } from "../store";
import { savedPromptWords, sendSavedPrompt } from "./saved-prompt";
import { launchSessionRun } from "./sessionRuns";

it("counts only for its own command, also in later work that it starts", async () => {
  expect(savedPromptWords("first")).toBeUndefined();
  await sendSavedPrompt("first", "Use /lint", async () => {
    await Promise.resolve();
    expect(savedPromptWords("first")).toBe("Use /lint");
    expect(savedPromptWords("drained-row")).toBeUndefined();
  });
  expect(savedPromptWords("first")).toBeUndefined();
});

it.each([
  ["a task", "Work alone.\n\nUse $lint", ["Use $lint"], undefined, "Use $lint"],
  ["a continued task", "Use $lint\n\nFindings: $deploy", ["Use $lint"], "chat", "Use $lint"],
  ["words kept as JSON", '{"objective":"Use\\n$lint"}', ["Use\n$lint"], undefined, "Use\n$lint"],
  ["words that are not in the prompt", "Findings: $deploy", ["Use $lint"], undefined, undefined],
  ["no words", "Use $deploy", [], undefined, undefined],
  ["a reviewer or subagent", "Use $deploy", undefined, undefined, undefined],
] as const)("marks only the saved words: %s", async (_name, prompt, words, resume, expected) => {
  let marked: string | undefined;
  const result = await launchSessionRun(
    {} as HostStore,
    {
      updateSession: async () => {},
      command: async (command: { type: string; commandId: string }) => {
        if (command.type === "send") marked = savedPromptWords(command.commandId);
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
      prompt,
      ...(words ? { savedWords: [...words] } : {}),
      ...(resume ? { resumeSessionId: resume } : {}),
    },
  );
  expect(result).toMatchObject({ sessionId: "chat", runId: "run" });
  expect(marked).toBe(expected);
});
