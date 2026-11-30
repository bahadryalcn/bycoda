import { beforeEach, expect, it, vi } from "vitest";
import type { runHarnessTextPrompt } from "../../src/integrations/harness/core/registry";
vi.mock("../../src/integrations/harness/core/register", () => ({
  registerBuiltinHarnesses: vi.fn(),
}));
import { generateGitText } from "./git-text-generation";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
} from "../../src/features/sessions/model/models";

const choice = {
  harness: "codex" as const,
  model: "codex:gpt-6.1-sol",
  modelSettings: {},
  providerAccountId: "remote-account",
};
const staged = { branch: "feature", summary: "remote.ts", patch: "+remote change" };
const range = {
  base: "main",
  head: "feature",
  commitSummary: "Fix remote",
  diffSummary: "remote.ts",
  diffPatch: "+remote change",
};
const run = vi.fn(
  async (_input: Parameters<typeof runHarnessTextPrompt>[0]) =>
    '{"subject":"Fix remote","body":"Details"}',
);
const authorize = vi.fn(async () => {});
beforeEach(() => {
  vi.clearAllMocks();
  resetHarnessModelOverlays();
  run.mockResolvedValue('{"subject":"Fix remote","body":"Details"}');
});

it("uses Host checkout, model, account and bounded isolated execution", async () => {
  const context = vi.fn(async () => staged);
  await expect(
    generateGitText(
      "/remote/repo",
      { projectId: "p", kind: "commit", choice },
      { context, authorize, run },
    ),
  ).resolves.toEqual({ message: "Fix remote\n\nDetails" });
  expect(context).toHaveBeenCalledWith("commit");
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      cwd: "/remote/repo",
      harness: "codex",
      model: "gpt-6.1-sol",
      providerAccountId: "remote-account",
      timeoutMs: 90_000,
      ephemeral: true,
    }),
  );
  expect(run.mock.calls[0][0].prompt).toContain("+remote change");
  expect(authorize).toHaveBeenCalledOnce();
});

it("rechecks authority after diff reads before entering the provider", async () => {
  authorize.mockRejectedValueOnce(new Error("Revoked"));
  await expect(
    generateGitText(
      "/remote/repo",
      { projectId: "p", kind: "commit", choice },
      { context: async () => staged, authorize, run },
    ),
  ).rejects.toThrow("Revoked");
  expect(run).not.toHaveBeenCalled();
});

it("uses the configured Host provider's live catalog with no saved Git model", async () => {
  const catalog = vi.fn(async () => [
    {
      id: "codex:live-economy",
      harness: "codex" as const,
      name: "Live Luna",
      nativeId: "live-model-v2",
    },
  ]);
  await expect(
    generateGitText(
      "/remote/repo",
      { projectId: "p", kind: "commit", preferred: "codex" },
      { context: async () => staged, authorize, run, catalog },
    ),
  ).resolves.toEqual({ message: "Fix remote\n\nDetails" });
  expect(catalog).toHaveBeenCalledExactlyOnceWith("codex");
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({ harness: "codex", model: "live-model-v2" }),
  );
});

it("preserves remote PR base and head", async () => {
  run.mockResolvedValueOnce('{"title":"Fix remote","body":"Details"}');
  await expect(
    generateGitText(
      "/remote/repo",
      { projectId: "p", kind: "pr", choice },
      { context: async () => range, authorize, run },
    ),
  ).resolves.toEqual({ title: "Fix remote", body: "Details", base: "main", head: "feature" });
});

it("reports malformed provider replies and provider errors without synthesizing success", async () => {
  run.mockResolvedValueOnce("");
  await expect(
    generateGitText(
      "/remote/repo",
      { projectId: "p", kind: "commit", choice },
      { context: async () => staged, authorize, run },
    ),
  ).rejects.toThrow("Could not generate a commit message");
  run.mockRejectedValueOnce(new Error("Provider unavailable"));
  await expect(
    generateGitText(
      "/remote/repo",
      { projectId: "p", kind: "pr", choice },
      { context: async () => range, authorize, run },
    ),
  ).rejects.toThrow("Provider unavailable");
});

it("runs the selected native model with its advisor and subagent settings", async () => {
  await generateGitText(
    "/repo",
    {
      projectId: "p",
      kind: "commit",
      choice: {
        harness: "claude",
        model: "claude:sonnet-5",
        modelSettings: { advisor: "opus", subagentModel: "haiku", subagentPolicy: "force" },
      },
    },
    { context: async () => staged, authorize, run },
  );
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      harness: "claude",
      model: "claude-sonnet-5",
      modelSettings: expect.objectContaining({
        advisor: "opus",
        subagentModel: "haiku",
        subagentPolicy: "force",
      }),
      intent: "plan",
    }),
  );
});

it.each([
  ["claude", "claude:sonnet-5"],
  ["codex", "codex:gpt-5.4"],
  ["grok", "grok:grok-build"],
] as const)("runs commit generation under the selected %s account", async (harness, model) => {
  await generateGitText(
    "/repo",
    {
      projectId: "p",
      kind: "commit",
      choice: { harness, model, modelSettings: {}, providerAccountId: "work" },
    },
    { context: async () => staged, authorize, run },
  );
  expect(run).toHaveBeenCalledWith(expect.objectContaining({ harness, providerAccountId: "work" }));
});

it("uses Codex advertised reasoning and service tier for PR generation", async () => {
  setHarnessModels("codex", [
    {
      id: "codex:test",
      harness: "codex",
      name: "Test",
      nativeId: "test",
      settings: [
        {
          id: "effort",
          label: "Reasoning",
          kind: "select",
          value: "medium",
          options: [
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
          ],
        },
        {
          id: "serviceTier",
          label: "Speed",
          kind: "select",
          value: "auto",
          options: [
            { value: "auto", label: "Auto" },
            { value: "fast", label: "Fast" },
          ],
        },
      ],
    },
  ]);
  run.mockResolvedValueOnce('{"title":"Fix generation","body":"Description"}');
  await expect(
    generateGitText(
      "/repo",
      {
        projectId: "p",
        kind: "pr",
        preferred: "claude",
        choice: {
          harness: "codex",
          model: "codex:test",
          modelSettings: { effort: "high", serviceTier: "fast" },
        },
      },
      { context: async () => range, authorize, run },
    ),
  ).resolves.toEqual({
    title: "Fix generation",
    body: "Description",
    base: "main",
    head: "feature",
  });
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      harness: "codex",
      model: "test",
      modelSettings: { effort: "high", serviceTier: "fast", autoCompactWindow: "default" },
    }),
  );
});

it("automatically uses a small Claude model with Advisor off", async () => {
  await generateGitText(
    "/repo",
    { projectId: "p", kind: "commit", preferred: "claude" },
    { context: async () => staged, authorize, run },
  );
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      harness: "claude",
      model: "claude-haiku-4-5",
      modelSettings: expect.objectContaining({ advisor: "off", subagentModel: "default" }),
    }),
  );
});

it("automatically prefers Codex Luna and low reasoning over the main flagship", async () => {
  run.mockResolvedValueOnce('{"title":"Fix generation","body":"Description"}');
  const catalog = async () => [
    { id: "codex:sol", harness: "codex" as const, name: "GPT Sol", nativeId: "gpt-sol" },
    {
      id: "codex:luna",
      harness: "codex" as const,
      name: "GPT Luna",
      nativeId: "gpt-luna",
      settings: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          kind: "select" as const,
          value: "high",
          options: [
            { value: "high", label: "High" },
            { value: "low", label: "Low" },
          ],
        },
      ],
    },
  ];
  await generateGitText(
    "/repo",
    { projectId: "p", kind: "pr", preferred: "codex" },
    { context: async () => range, authorize, run, catalog },
  );
  expect(run).toHaveBeenCalledWith(
    expect.objectContaining({
      harness: "codex",
      model: "gpt-luna",
      // The Host's live catalog entry advertises no compaction setting, so none is added.
      modelSettings: { reasoningEffort: "low" },
    }),
  );
});

it("reads no checkout and runs no provider when no model is available", async () => {
  const context = vi.fn(async () => staged);
  await expect(
    generateGitText(
      "/repo",
      { projectId: "p", kind: "commit", preferred: "codex" },
      { context, authorize, run, catalog: async () => [] },
    ),
  ).rejects.toThrow("No text generation model is available");
  expect(context).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});
