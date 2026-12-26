import { describe, expect, it } from "vitest";
import type { AgentModel } from "./models";
import { newSession, type HarnessId, type Session } from "./session";
import {
  formatUsageLimitReset,
  suggestUsageLimitModels,
  usageLimitAfterTargetChange,
  USAGE_LIMIT_RESUME_GRACE_MS,
  usageLimitResetDelay,
  usageLimitResumeDue,
  type UsageLimitModelCatalog,
} from "./usageLimit";

function limited(patch: Partial<Session> = {}): Session {
  return {
    ...newSession("codex", "/tmp/project"),
    usageLimit: { resetsAt: 10_000, resumeAtReset: true },
    ...patch,
  };
}

it.each([{ model: "codex:other" }, { providerAccountId: "work" }, { harness: "claude" as const }])(
  "offers manual continuation when the confirmed target changes to %j",
  (target) => {
    const before = limited();
    const next = { ...before, ...target };
    const recovery = usageLimitAfterTargetChange(before, next);
    expect(recovery?.recoveryFrom).toBeDefined();
    expect(usageLimitResumeDue({ ...next, usageLimit: recovery }, 100_000)).toBe(false);
    expect(usageLimitAfterTargetChange({ ...next, usageLimit: recovery }, before)).toEqual(
      before.usageLimit,
    );
    expect(usageLimitAfterTargetChange(before, before)).toBe(before.usageLimit);
  },
);

describe("usageLimitResumeDue", () => {
  it("waits for the reset plus a grace period", () => {
    expect(usageLimitResumeDue(limited(), 10_000)).toBe(false);
    expect(usageLimitResumeDue(limited(), 10_000 + USAGE_LIMIT_RESUME_GRACE_MS)).toBe(true);
  });

  it("only resumes idle sessions the user armed", () => {
    const later = 10_000 + USAGE_LIMIT_RESUME_GRACE_MS;
    expect(usageLimitResumeDue(limited({ busy: true }), later)).toBe(false);
    expect(usageLimitResumeDue(limited({ usageLimit: { resetsAt: 10_000 } }), later)).toBe(false);
    expect(usageLimitResumeDue(limited({ usageLimit: { resumeAtReset: true } }), later)).toBe(
      false,
    );
  });
});

describe("usageLimitResetDelay", () => {
  // Regression for #464: the flip to "Limit has reset" must be scheduled at resetsAt,
  // not left to the minute clock (which can trail the reset by up to a minute).
  it("schedules the flip exactly at the reset", () => {
    expect(usageLimitResetDelay(10_000, 4_000)).toBe(6_000);
  });

  it("is due immediately once the reset has passed", () => {
    expect(usageLimitResetDelay(10_000, 10_000)).toBe(0);
    expect(usageLimitResetDelay(10_000, 25_000)).toBe(0);
  });

  it("leaves a reset beyond one timer to the minute clock", () => {
    const maxTimer = 2_147_483_647;
    expect(usageLimitResetDelay(maxTimer, 0)).toBe(maxTimer);
    expect(usageLimitResetDelay(maxTimer + 1, 0)).toBeUndefined();
  });
});

describe("formatUsageLimitReset", () => {
  it("shows the time and what is left", () => {
    const now = new Date(2026, 8, 25, 22, 34).getTime();
    const today = new Date(2026, 8, 25, 23, 50).getTime();
    expect(formatUsageLimitReset(today, now)).toMatch(/ \(in 1h 16m\)$/);
    const tomorrow = new Date(2026, 8, 26, 3, 16).getTime();
    expect(formatUsageLimitReset(tomorrow, now)).toMatch(/26.* \(in 4h 42m\)$/);
  });
});

describe("suggestUsageLimitModels", () => {
  const catalogModels: Partial<Record<HarnessId, AgentModel[]>> = {
    codex: [
      { id: "codex:gpt-6.3-astra", harness: "codex", name: "GPT-6.3-Astra" },
      { id: "codex:gpt-6-mini", harness: "codex", name: "GPT-6 Mini" },
    ],
    claude: [
      { id: "claude:opus-5", harness: "claude", name: "Claude Opus 5" },
      { id: "claude:sonnet-5", harness: "claude", name: "Claude Sonnet 5" },
      { id: "claude:fable-5", harness: "claude", name: "Claude Fable 5" },
    ],
    antigravity: [
      { id: "antigravity:gemini-4-neon", harness: "antigravity", name: "Gemini 4 Neon" },
    ],
    cursor: [{ id: "cursor:composer-2.5", harness: "cursor", name: "Composer 2.5" }],
  };
  const makeSource = (availableHarnesses: HarnessId[]): UsageLimitModelCatalog => ({
    available: (harness) => availableHarnesses.includes(harness),
    modelsFor: (harness) => catalogModels[harness] ?? [],
    resolve: (harness, id) => {
      const list = catalogModels[harness] ?? [];
      return list.find((m) => m.id === id) ?? list[0]!;
    },
  });

  it("prioritizes recent models from other providers and skips the limited provider", () => {
    const suggestions = suggestUsageLimitModels({
      currentHarness: "codex",
      currentModelId: "codex:gpt-6.3-astra",
      recent: [
        { harness: "codex", model: "codex:gpt-6-mini" },
        { harness: "antigravity", model: "antigravity:gemini-4-neon" },
        { harness: "claude", model: "claude:sonnet-5" },
      ],
      source: makeSource(["codex", "claude", "antigravity", "cursor"]),
    });

    expect(suggestions.map((m) => m.id)).toEqual([
      "antigravity:gemini-4-neon",
      "claude:sonnet-5",
      "cursor:composer-2.5",
    ]);
  });

  it("falls back to favorites and available provider defaults when recents are empty", () => {
    const suggestions = suggestUsageLimitModels({
      currentHarness: "codex",
      currentModelId: "codex:gpt-6.3-astra",
      recent: [],
      favorites: ["claude:sonnet-5"],
      source: makeSource(["codex", "claude", "antigravity"]),
    });

    expect(suggestions.map((m) => m.id)).toEqual(["claude:sonnet-5", "antigravity:gemini-4-neon"]);
  });

  it("keeps other models on the same provider eligible for model-credit limits", () => {
    const suggestions = suggestUsageLimitModels({
      currentHarness: "claude",
      currentModelId: "claude:fable-5",
      modelCredits: true,
      recent: [{ harness: "claude", model: "claude:fable-5" }],
      source: makeSource(["claude"]),
    });

    expect(suggestions.map((m) => m.id)).toEqual(["claude:opus-5", "claude:sonnet-5"]);
  });
});
