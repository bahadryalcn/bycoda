import { describe, expect, it } from "vitest";
import { delegationGuidance } from "./delegationGuidance";

const selected = JSON.stringify([
  { harness: "claude", model: "claude:opus-5-5", providerAccountId: "work" },
  { harness: "codex", model: "codex:gpt-6.1-sol" },
]);

describe("delegation capability", () => {
  it("omits a native suppression claim on adapters that do not enforce it", () => {
    expect(delegationGuidance({ crossSubagents: selected }, { harness: "acp" })).not.toContain(
      "Built-in subagents are off.",
    );
    expect(delegationGuidance({ crossSubagents: selected }, { harness: "opencode" })).not.toContain(
      "Built-in subagents are off.",
    );
  });
  it("omits disabled delegation", () => {
    expect(delegationGuidance(undefined)).toBe("");
    expect(delegationGuidance({ crossSubagents: "[]" })).toBe("");
  });

  it("keeps selected models behind discovery and reports the native tool state", () => {
    const settings = { crossSubagents: selected };
    const claude = delegationGuidance(settings, { harness: "claude", providerAccountId: "work" });
    expect(claude).toContain("native agent is fixed");
    expect(claude).toContain("agents.options before delegating");
    expect(claude).not.toContain("opus-5-5");
    expect(claude).not.toContain("gpt-6.1-sol");
    expect(claude.split("\n")).toHaveLength(1);
    expect(delegationGuidance(settings, { harness: "claude" })).toContain(
      "Built-in subagents are off.",
    );
    expect(delegationGuidance(settings, { harness: "codex" })).toContain(
      "Built-in subagents are off.",
    );
  });

  it("keeps the owner's rule that splittable work is delegated without being asked", () => {
    const policy =
      "Delegate independent parts without being asked and keep small, sequential or single-file work yourself. Pick the selected model that fits each part: usefulness first, then cost.";
    for (const crossSubagents of [selected, "auto"]) {
      const text = delegationGuidance({ crossSubagents }, { harness: "codex" });
      expect(text).toContain(policy);
    }
    const advisorOnly = delegationGuidance(
      { crossAdvisor: JSON.stringify({ harness: "claude", model: "claude:opus-5-5" }) },
      { harness: "codex" },
    );
    expect(advisorOnly).not.toContain("Delegate independent parts");
  });

  it("leaves the current automatic inventory to the options tool", () => {
    const text = delegationGuidance({ crossSubagents: "auto" }, { harness: "codex" });
    expect(text).toContain("agents.options");
  });

  it("advertises the advisor's route without suggesting a different account", () => {
    const settings = {
      crossAdvisor: JSON.stringify({ harness: "claude", model: "claude:opus-5-5" }),
    };
    expect(delegationGuidance(settings, { harness: "claude" })).toContain(
      "configured native advisor",
    );
    expect(delegationGuidance(settings, { harness: "codex" })).toContain(
      "conversation:agents.consult",
    );
  });
});
