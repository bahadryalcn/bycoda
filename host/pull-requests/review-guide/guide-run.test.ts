import { describe, expect, it, vi } from "vitest";
import type { AgentModel } from "../../../src/shared/model/agentModel";
import { pickGuideModel, runGuide, type GuideModelPorts } from "./guide-run";

const model = (harness: "claude" | "codex", id: string, name = id): AgentModel => ({
  id,
  harness,
  name,
  nativeId: id,
});

function ports(overrides: Partial<GuideModelPorts> = {}): GuideModelPorts {
  return {
    providers: ["cursor", "codex", "claude"],
    disabledProviders: async () => [],
    catalog: async (harness) =>
      harness === "claude"
        ? [model("claude", "opus"), model("claude", "haiku", "Haiku")]
        : [model("codex", "gpt-big"), model("codex", "gpt-mini", "Mini")],
    ...overrides,
  };
}

describe("pickGuideModel", () => {
  it("takes the first provider of Claude and Codex that is on, with its economical model", async () => {
    const choice = await pickGuideModel({ enabled: true }, ports(), "/project");
    expect(choice.harness).toBe("codex");
    expect(choice.model.id).toBe("gpt-mini");
    const off = await pickGuideModel(
      { enabled: true },
      ports({ disabledProviders: async () => ["codex"] }),
      "/project",
    );
    expect(off.harness).toBe("claude");
    expect(off.model.id).toBe("haiku");
  });

  it("uses the model the settings name", async () => {
    const choice = await pickGuideModel(
      { enabled: true, model: { harness: "claude", model: "opus" } },
      ports(),
      "/project",
    );
    expect(choice).toMatchObject({ harness: "claude", model: { id: "opus" }, modelSettings: {} });
  });

  it("refuses providers other than Claude and Codex, or none on this Host", async () => {
    await expect(
      pickGuideModel(
        { enabled: true, model: { harness: "cursor", model: "x" } },
        ports(),
        "/project",
      ),
    ).rejects.toThrow("Claude or Codex");
    await expect(
      pickGuideModel({ enabled: true }, ports({ providers: ["cursor"] }), "/project"),
    ).rejects.toThrow("need Claude or Codex");
  });
});

describe("runGuide", () => {
  it("runs in its own read-only process in the checkout with the 15 minute deadline", async () => {
    const run = vi.fn(async () => '{"stops":[]}');
    const signal = new AbortController().signal;
    const result = await runGuide(
      {
        checkout: "/guides/run/checkout",
        projectCwd: "/project",
        prompt: "Tour",
        settings: { enabled: true, model: { harness: "claude", model: "haiku" } },
        signal,
      },
      ports({ run }),
    );
    expect(result).toEqual({
      output: '{"stops":[]}',
      model: { harness: "claude", model: "haiku" },
    });
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/guides/run/checkout",
        harness: "claude",
        model: "haiku",
        intent: "plan",
        ephemeral: true,
        untrustedCwd: true,
        modelSettings: expect.objectContaining({ nativeTools: "read-only" }),
        prompt: "Tour",
        timeoutMs: 15 * 60_000,
        signal,
      }),
    );
  });
});
