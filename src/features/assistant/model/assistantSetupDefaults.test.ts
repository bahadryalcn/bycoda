import { expect, it } from "vitest";
import {
  assistantSetupDefaults,
  assistantSetupProfilePatch,
  assistantSetupStartingProfile,
} from "./assistantSetupDefaults";

it("offers one million tokens for a missing, zero or below-minimum budget without granting authority", () => {
  for (const [dailyTokenBudget, setupComplete] of [
    [undefined, false],
    [0, false],
    [5, false],
    // A completed profile without a usable budget would otherwise block quick setup.
    [0, true],
    [19_999, true],
  ] as const) {
    const profile = Object.freeze({
      dailyTokenBudget,
      setupComplete,
      autonomy: "report" as const,
      enabled: false,
    });
    expect(assistantSetupDefaults(profile)).toEqual({ ...profile, dailyTokenBudget: 1_000_000 });
    expect(profile.dailyTokenBudget).toBe(dailyTokenBudget);
  }
});

it("retains chosen budgets at or above the minimum", () => {
  for (const profile of [
    { dailyTokenBudget: 20_000, setupComplete: false },
    { dailyTokenBudget: 275_000, setupComplete: true },
  ])
    expect(assistantSetupDefaults(profile)).toBe(profile);
});

it("gives an untouched unconfigured profile safe report-only starting defaults without granting execution", () => {
  const starting = assistantSetupStartingProfile({
    setupComplete: false,
    autonomy: "report",
    planApproval: "large",
    confirmJobs: false,
    allowRoutineQuestions: false,
    execution: null,
    dailyTokenBudget: 0,
  });
  expect(starting).toEqual({
    setupComplete: false,
    autonomy: "report",
    planApproval: "always",
    confirmJobs: true,
    allowRoutineQuestions: false,
    execution: null,
    dailyTokenBudget: 1_000_000,
  });
});

it("does not reset pre-configured access or completed profiles during setup initialization", () => {
  const execution = {
    harness: "codex" as const,
    model: "codex:owner-worker",
    modelSettings: { effort: "high" },
    runtimeMode: "full-access" as const,
    maxRunMinutes: 45,
  };
  const preconfigured = [
    {
      setupComplete: false,
      autonomy: "chief" as const,
      planApproval: "never" as const,
      confirmJobs: false,
      allowRoutineQuestions: true,
      execution,
      dailyTokenBudget: 500_000,
    },
    {
      setupComplete: false,
      autonomy: "report" as const,
      permissionLevel: "ask" as const,
      planApproval: "large" as const,
      confirmJobs: false,
      allowRoutineQuestions: false,
      execution: null,
      dailyTokenBudget: 500_000,
    },
    {
      setupComplete: true,
      autonomy: "report" as const,
      planApproval: "large" as const,
      confirmJobs: false,
      allowRoutineQuestions: false,
      execution: null,
      dailyTokenBudget: 500_000,
    },
  ];
  for (const profile of preconfigured) {
    expect(assistantSetupStartingProfile(profile)).toEqual(profile);
  }
});

it("omits job grants and standing permissions when saving identity edits for a configured assistant", () => {
  const execution = {
    harness: "codex" as const,
    model: "codex:stale-draft",
    modelSettings: { effort: "low" },
    runtimeMode: "supervised" as const,
    maxRunMinutes: 60,
  };
  const patch = assistantSetupProfilePatch(
    {
      name: "Nova",
      dailyTokenBudget: 1_000_000,
      autonomy: "report",
      confirmJobs: true,
      planApproval: "always",
      allowRoutineQuestions: false,
      execution,
      chiefExecution: execution,
      replyExecution: execution,
      planningExecution: execution,
      permissionLevel: "everything",
      permissionProjectIds: ["p1"],
      criticalExclusions: [],
    },
    { current: { setupComplete: true, enabled: false }, voice: false },
  );
  expect(patch.name).toBe("Nova");
  expect(patch.setupComplete).toBe(true);
  expect(patch).not.toHaveProperty("enabled");
  expect(patch).not.toHaveProperty("activeStart");
  expect(patch).not.toHaveProperty("nudgeLimit");
  for (const key of [
    "execution",
    "chiefExecution",
    "replyExecution",
    "planningExecution",
    "autonomy",
    "allowRoutineQuestions",
    "confirmJobs",
    "planApproval",
    "permissionLevel",
    "permissionProjectIds",
    "criticalExclusions",
  ]) {
    expect(Object.prototype.hasOwnProperty.call(patch, key)).toBe(false);
  }
});
