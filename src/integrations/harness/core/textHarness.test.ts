// Git text generation runs on the Host. These cover the harness-level selected-model functions
// themselves: the signal and the original naming job reach the provider run unchanged. The Host
// rules (model, account, advisor, automatic small model, malformed output) are tested in
// host/git/git-text-generation.test.ts, the renderer's request in
// src/features/source-control/model/localGitTextGeneration.test.ts.
import type { HostRunHandle } from "./hostRun";
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("./registry", () => ({
  runHarnessTextPrompt: vi.fn(),
  generateHarnessCommitMessage: vi.fn(),
  generateHarnessPrContent: vi.fn(),
  warmupHarnessText: vi.fn(),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  gitStagedContext: vi.fn(async () => ({
    branch: "feature",
    summary: "file.ts",
    patch: "+change",
  })),
  gitRangeContext: vi.fn(async () => ({
    base: "main",
    head: "feature",
    commitSummary: "Fix",
    diffSummary: "file.ts",
    diffPatch: "+change",
  })),
}));
import { runHarnessTextPrompt } from "./registry";
import { generateCommitMessage, generatePrContent } from "./textHarness";

beforeEach(() => {
  vi.clearAllMocks();
});

// #1369: the selected-model PR path forwards the dialog's abort signal to the provider run.
it("forwards the abort signal for PR generation", async () => {
  vi.mocked(runHarnessTextPrompt).mockResolvedValue('{"title":"Fix","body":"Body"}');
  const controller = new AbortController();
  await generatePrContent(
    "/repo",
    "claude",
    { harness: "claude", model: "claude:sonnet-5", modelSettings: {} },
    undefined,
    controller.signal,
  );
  expect(runHarnessTextPrompt).toHaveBeenCalledWith(
    expect.objectContaining({ signal: controller.signal }),
  );
  controller.abort();
  await expect(
    generatePrContent(
      "/repo",
      "claude",
      { harness: "claude", model: "claude:sonnet-5", modelSettings: {} },
      undefined,
      controller.signal,
    ),
  ).rejects.toThrow();
});

it("rejects malformed output and cancelled requests", async () => {
  const choice = { harness: "claude" as const, model: "claude:sonnet-5", modelSettings: {} };
  vi.mocked(runHarnessTextPrompt).mockResolvedValue("");
  await expect(generateCommitMessage("/repo", undefined, undefined, choice)).rejects.toThrow(
    "Could not generate",
  );
  vi.clearAllMocks();
  const controller = new AbortController();
  controller.abort();
  await expect(
    generateCommitMessage("/repo", undefined, controller.signal, choice),
  ).rejects.toThrow();
  expect(runHarnessTextPrompt).not.toHaveBeenCalled();
});

it("passes a captured original naming job through selected text generation", async () => {
  const hostRun = Object.freeze({}) as HostRunHandle;
  const operation = {};
  const control = Object.freeze({}) as HostRunHandle;
  const context = { operation, hostRun, hostControlRun: control };
  vi.mocked(runHarnessTextPrompt).mockResolvedValue('{"subject":"Scoped Git text","body":""}');
  const work = generateCommitMessage(
    "/repo",
    "claude",
    undefined,
    { harness: "claude", model: "claude:sonnet-5", modelSettings: {} },
    context,
  );
  context.hostRun = Object.freeze({}) as HostRunHandle;
  await expect(work).resolves.toBe("Scoped Git text");
  const input = vi.mocked(runHarnessTextPrompt).mock.calls[0][0];
  expect(input.operationContext?.operation).toBe(operation);
  expect(input.operationContext?.hostRun).toBe(hostRun);
});
