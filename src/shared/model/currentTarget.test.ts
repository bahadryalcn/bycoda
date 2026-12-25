import { describe, expect, it } from "vitest";
import { currentAccountId, currentModel, type KeptAccount } from "./currentTarget";
import type { HarnessId } from "./harnessIdentity";

const pick = (harness: HarnessId, saved: string, offered: string[]) =>
  currentModel(
    harness,
    saved,
    offered.map((id) => ({ id })),
  )?.id;

describe("currentModel", () => {
  it("keeps a model that is still offered, even when a newer one is", () => {
    expect(pick("codex", "codex:gpt-6.1-sol", ["codex:gpt-6.2-sol", "codex:gpt-6.1-sol"])).toBe(
      "codex:gpt-6.1-sol",
    );
  });

  it.each([
    [
      "codex",
      "codex:gpt-6.1-sol",
      ["codex:gpt-6.2-astra", "codex:gpt-6.2-sol", "codex:gpt-6.10-sol"],
      "codex:gpt-6.10-sol",
    ],
    [
      "claude",
      "claude:haiku-4-5-20251001",
      ["claude:sonnet-5-6", "claude:haiku-5-5"],
      "claude:haiku-5-5",
    ],
    // The alias follows the newest release by itself.
    ["claude", "claude:opus-5", ["claude:opus-5-5", "claude:opus"], "claude:opus"],
    ["grok", "grok:grok-4.6", ["grok:grok-4.7-build-fast", "grok:grok-4.7"], "grok:grok-4.7"],
    [
      "antigravity",
      "antigravity:gemini-3.8-flash-high",
      ["antigravity:gemini-4.1-flash-low", "antigravity:gemini-4.1-flash-high"],
      "antigravity:gemini-4.1-flash-high",
    ],
  ] as const)("moves %s %s to the newest of its family", (harness, saved, offered, expected) => {
    expect(pick(harness, saved, [...offered])).toBe(expected);
  });

  it("uses the same strength of the same vendor when the family is gone", () => {
    expect(
      pick("antigravity", "antigravity:gemini-3.8-flash", [
        "antigravity:claude-sonnet-5-5",
        "antigravity:gemini-4-argon",
        "antigravity:gemini-4-neon",
      ]),
    ).toBe("antigravity:gemini-4-argon");
  });

  it("never replaces a free model by a paid one, or guesses without a match", () => {
    expect(
      pick("opencode", "opencode:opencode/glm-5.3-flash-free", ["opencode:opencode/glm-6-flash"]),
    ).toBeUndefined();
    expect(pick("codex", "codex:gpt-6.1-sol", [])).toBeUndefined();
    expect(pick("codex", "codex:gpt-6-luna", ["codex:gpt-6.2-sol"])).toBeUndefined();
  });
});

describe("currentAccountId", () => {
  const personal: KeptAccount = { id: "me", kind: "personal", isDefault: true };
  const work: KeptAccount = { id: "job", kind: "work", isDefault: false };
  const kept = [personal, work];

  it("keeps a listed account, whatever the project's scope", () => {
    expect(currentAccountId({ accountId: "me", kept, scope: "work" })).toBe("me");
  });

  it("replaces a removed or unnamed account by the conversation's, the project's, then the scope's", () => {
    for (const accountId of ["removed", undefined]) {
      expect(
        currentAccountId({ accountId, kept, chatAccountId: "job", projectAccountId: "me" }),
      ).toBe("job");
      expect(currentAccountId({ accountId, kept, projectAccountId: "job" })).toBe("job");
      expect(currentAccountId({ accountId, kept, scope: "work" })).toBe("job");
      expect(currentAccountId({ accountId, kept })).toBe("me");
    }
  });

  it("never moves removed work to an account of the other scope", () => {
    expect(
      currentAccountId({ accountId: "removed", kept: [personal], scope: "work" }),
    ).toBeUndefined();
  });

  it("asks when two accounts fit equally", () => {
    const two = [work, { ...work, id: "job-2" }];
    expect(currentAccountId({ kept: two, scope: "work" })).toBeUndefined();
  });

  it("reads an entry without an account as the only one there is", () => {
    expect(currentAccountId({ kept: [{ id: "default" }], scope: "work" })).toBe("default");
  });
});
