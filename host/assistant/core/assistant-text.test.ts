import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
vi.mock("../../../src/integrations/harness/core/register", () => ({
  registerBuiltinHarnesses: vi.fn(),
}));
vi.mock("../../../src/integrations/harness/core/registry", () => ({
  runHarnessTextPrompt: vi.fn(),
  canAttachTextPromptImage: (harness: string) => harness === "codex" || harness === "claude",
  canKeepTextConversation: (harness: string) => harness === "codex" || harness === "claude",
  stopHarnessTextConversation: vi.fn(async () => undefined),
}));
import {
  runHarnessTextPrompt,
  stopHarnessTextConversation,
} from "../../../src/integrations/harness/core/registry";
import { assistantText } from "./assistant-text";
import type { AssistantProfile } from "../../../src/shared/model/host-contracts/assistant";

const paths: string[] = [];
afterEach(() => {
  vi.resetAllMocks();
  for (const path of paths.splice(0)) rmSync(path, { recursive: true, force: true });
});
const profile = {
  execution: {
    harness: "codex",
    model: "codex:test",
    modelSettings: { effort: "low" },
  },
} as AssistantProfile;
function runner() {
  const path = mkdtempSync(join(tmpdir(), "bycoda-assistant-text-"));
  paths.push(path);
  return assistantText(path);
}
it("keeps isolated reasoning and accounts monotonic valid provider metrics", async () => {
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (input) => {
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: 100,
      outputTokens: 30,
    });
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: 90,
      outputTokens: 10,
    });
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: -100,
      outputTokens: 20,
    });
    return "Answer";
  });
  expect(await runner()(profile, "Prompt")).toEqual({
    text: "Answer",
    tokens: 130,
  });
  expect(runHarnessTextPrompt).toHaveBeenCalledWith(
    expect.objectContaining({
      harness: "codex",
      model: "test",
      modelSettings: { effort: "low" },
      noNativeTools: true,
      ephemeral: true,
      timeoutMs: 90000,
    }),
  );
  // Plan mode tells the model to refuse every change, so the operator would only make excuses.
  expect(vi.mocked(runHarnessTextPrompt).mock.calls[0]![0].intent).toBeUndefined();
});
it("retains only a valid provider-reported context window for the next Chief admission", async () => {
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (input) => {
    input.onEvent?.({ type: "context", used: 5000, window: 128000 });
    input.onEvent?.({ type: "context", used: 5500, window: 0 });
    return "Answer";
  });
  expect(await runner()(profile, "Prompt")).toEqual({
    text: "Answer",
    contextWindow: 128000,
  });
});
it("does not manufacture usage when the provider reports no metrics", async () => {
  vi.mocked(runHarnessTextPrompt).mockResolvedValue("Answer");
  expect(await runner()(profile, "Prompt")).toEqual({ text: "Answer" });
});
it("carries utility allowances without turning a conversational request into a persistent thread", async () => {
  vi.mocked(runHarnessTextPrompt).mockResolvedValue("Answer");
  await runner()(profile, "Prompt", undefined, undefined, {
    maxOutputTokens: 125,
    maxOutputChars: 500,
  });
  expect(runHarnessTextPrompt).toHaveBeenCalledWith(
    expect.objectContaining({
      ephemeral: true,
      maxOutputTokens: 125,
      maxOutputChars: 500,
    }),
  );
});
it("opts only the Chief into its durably captured provider thread", async () => {
  vi.mocked(runHarnessTextPrompt).mockResolvedValue("Answer");
  const onThreadId = vi.fn(async () => undefined);
  await runner()(profile, "Current canonical state", undefined, {
    threadId: "chief-thread",
    onThreadId,
  });
  expect(runHarnessTextPrompt).toHaveBeenCalledWith(
    expect.objectContaining({
      ephemeral: false,
      threadId: "chief-thread",
      onThreadId: expect.any(Function),
      noNativeTools: true,
    }),
  );
  // The runner wraps the callback (abort checks, model memory), so assert forwarding.
  await vi.mocked(runHarnessTextPrompt).mock.calls[0]![0].onThreadId!("captured");
  expect(onThreadId).toHaveBeenCalledWith("captured");
});
it("refuses late output after reasoning cancellation", async () => {
  const controller = new AbortController();
  vi.mocked(runHarnessTextPrompt).mockImplementation(async () => {
    controller.abort();
    return "Late answer";
  });
  await expect(runner()(profile, "Prompt", controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
});
it("counts Codex cached reads at one tenth of a token in supervisor tokens", async () => {
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (input) => {
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: 1_000_000,
      outputTokens: 20_000,
      cacheReadTokens: 950_000,
    });
    return "Answer";
  });
  expect(await runner()(profile, "Prompt")).toEqual({ text: "Answer", tokens: 165_000 });
});
it("adds actual compaction and reasoning metrics without counting repeated snapshots twice", async () => {
  const receipt = vi.fn(async () => undefined);
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (input) => {
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: 100,
      outputTokens: 30,
    });
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: 90,
      outputTokens: 20,
    });
    await input.onCompacted!({ threadId: "chief-thread" });
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: 200,
      outputTokens: 40,
    });
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: 100,
      outputTokens: 10,
    });
    return "Answer";
  });
  expect(
    await runner()(profile, "Canonical handoff", undefined, {
      threadId: "chief-thread",
      onThreadId: async () => undefined,
      compactBefore: true,
      onCompacted: receipt,
    }),
  ).toEqual({ text: "Answer", tokens: 370 });
  expect(receipt).toHaveBeenCalledWith({ threadId: "chief-thread" });
});
it("keeps total usage unknown when compaction metrics are missing", async () => {
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (input) => {
    await input.onCompacted!({ threadId: "chief-thread" });
    input.onEvent?.({
      type: "turn.metrics",
      inputTokens: 200,
      outputTokens: 40,
    });
    return "Answer";
  });
  expect(
    await runner()(profile, "Canonical handoff", undefined, {
      threadId: "chief-thread",
      onThreadId: async () => undefined,
      compactBefore: true,
      onCompacted: async () => undefined,
    }),
  ).toEqual({ text: "Answer" });
});
it("rejects reasoning output if the adapter skipped the requested compaction receipt", async () => {
  vi.mocked(runHarnessTextPrompt).mockResolvedValue("Answer");
  await expect(
    runner()(profile, "Canonical handoff", undefined, {
      threadId: "chief-thread",
      onThreadId: async () => undefined,
      compactBefore: true,
      onCompacted: async () => undefined,
    }),
  ).rejects.toThrow("confirm Chief compaction");
});
it("runs reply and Chief under their own pool rows and accounts, and keeps the profile when no pool is saved", async () => {
  vi.mocked(runHarnessTextPrompt).mockResolvedValue("Answer");
  const path = mkdtempSync(join(tmpdir(), "bycoda-assistant-text-"));
  paths.push(path);
  const select = vi.fn(async (role: string) =>
    role === "reply"
      ? {
          execution: {
            harness: "claude" as const,
            model: "claude:quick",
            modelSettings: { effort: "low" },
            runtimeMode: "auto" as const,
            maxRunMinutes: 5,
            providerAccountId: "work",
          },
          rowId: "r",
          reason: "first",
        }
      : { held: "limits" as const, nextResetAt: 7 },
  );
  await assistantText(path, "reply", select as never)(profile, "Prompt");
  expect(runHarnessTextPrompt).toHaveBeenLastCalledWith(
    expect.objectContaining({
      harness: "claude",
      model: "quick",
      providerAccountId: "work",
      modelSettings: { effort: "low" },
    }),
  );
  await expect(
    assistantText(path, "chief", select as never)(profile, "Prompt"),
  ).rejects.toMatchObject({ name: "AssistantModelsHeldError", nextResetAt: 7 });
  await assistantText(path, "reply", (async () => null) as never)(profile, "Prompt");
  const last = vi.mocked(runHarnessTextPrompt).mock.calls.at(-1)![0];
  expect(last).toMatchObject({ harness: "codex", model: "test" });
  expect(last).not.toHaveProperty("providerAccountId");
});

it("persists the resolved Chief identity before exposing its provider thread", async () => {
  const path = mkdtempSync(join(tmpdir(), "bycoda-assistant-text-"));
  paths.push(path);
  const order: string[] = [];
  const choice = {
    execution: {
      harness: "claude" as const,
      model: "claude:chosen",
      providerAccountId: "work",
      modelSettings: {},
      runtimeMode: "supervised" as const,
      maxRunMinutes: 10,
    },
    rowId: "entry",
    reason: "first",
  };
  const select = Object.assign(
    vi.fn(async () => choice),
    {
      rememberThread: vi.fn(async () => {
        order.push("pin");
      }),
    },
  );
  vi.mocked(runHarnessTextPrompt).mockImplementation(async (input) => {
    await input.onThreadId?.("provider-thread");
    return "Answer";
  });
  await assistantText(path, "chief", select)(profile, "Prompt", undefined, {
    onThreadId: async () => {
      order.push("context");
    },
  });
  expect(order).toEqual(["pin", "context"]);
  expect(select.rememberThread).toHaveBeenCalledWith("provider-thread", choice);
});

it("keeps every step of a conversation on its first model and hands over the image", async () => {
  vi.mocked(runHarnessTextPrompt).mockResolvedValue("Answer");
  const path = mkdtempSync(join(tmpdir(), "bycoda-assistant-text-"));
  paths.push(path);
  const choose = vi.fn(async () => ({
    execution: {
      harness: "claude" as const,
      model: `claude:choice-${choose.mock.calls.length}`,
      modelSettings: {},
      runtimeMode: "auto" as const,
      maxRunMinutes: 5,
    },
    rowId: "r",
    reason: "first",
  }));
  const run = assistantText(path, "reply", choose as never);
  const step = (value: object) =>
    run(profile, "Whole", undefined, undefined, undefined, undefined, {
      conversationId: "c",
      ...value,
    });
  await step({});
  expect(await step({ continuation: "New", image: "iVBORw0KGgo" })).toMatchObject({
    seesImages: true,
  });
  expect(runHarnessTextPrompt).toHaveBeenLastCalledWith(
    expect.objectContaining({
      model: "claude-choice-1",
      conversationId: "c",
      prompt: "Whole",
      continuation: "New",
      previewImage: "iVBORw0KGgo",
    }),
  );
  await run.endConversation("c");
  expect(stopHarnessTextConversation).toHaveBeenCalledWith("claude", "c");
  await step({});
  expect(runHarnessTextPrompt).toHaveBeenLastCalledWith(
    expect.objectContaining({ model: "claude-choice-2" }),
  );
});
it("tells a text-only model that it cannot see the image", async () => {
  vi.mocked(runHarnessTextPrompt).mockResolvedValue("Answer");
  const textOnly = {
    execution: { harness: "opencode", model: "opencode:test", modelSettings: {} },
  } as unknown as AssistantProfile;
  const answer = await runner()(textOnly, "Whole", undefined, undefined, undefined, undefined, {
    conversationId: "c",
    continuation: "New",
    image: "iVBORw0KGgo",
  });
  expect(answer).not.toHaveProperty("seesImages");
  // It answers every step from the whole prompt, so the caller has to count all of it.
  expect(answer.rereads).toBe(true);
  const sent = vi.mocked(runHarnessTextPrompt).mock.calls[0]![0];
  expect(sent).not.toHaveProperty("previewImage");
  for (const text of [sent.prompt, sent.continuation!]) {
    expect(text).toContain("this model receives text only");
    expect(text).not.toContain("iVBORw0KGgo");
  }
});
