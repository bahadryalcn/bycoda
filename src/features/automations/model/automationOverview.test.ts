import { describe, expect, it } from "vitest";
import { pathKey } from "../../../shared/lib/paths";
import type { LockSnapshot } from "../../group-lock/public/lockState";
import { newAutomationDraft, type Automation } from "./automations";
import {
  automationLastRunSkipped,
  automationNeedsAttention,
  buildAutomationOverview,
  summarizeAutomations,
} from "./automationOverview";

function sampleAutomation(overrides: Partial<Automation> = {}): Automation {
  return {
    ...newAutomationDraft("/work/alpha", "codex", "gpt-5"),
    id: "auto-1",
    name: "Alpha review",
    prompt: "Review latest commits",
    nextRunAt: 0,
    createdAt: 1,
    updatedAt: 1,
    enabled: true,
    ...overrides,
  };
}

function lockWith(lockedPaths: readonly string[]): LockSnapshot {
  return {
    lockedGroupIds: new Set(lockedPaths.length ? ["locked-group"] : []),
    lockedProjectKeys: new Set(lockedPaths.map((path) => pathKey(path))),
  };
}

const UNLOCKED: LockSnapshot = {
  lockedGroupIds: new Set(),
  lockedProjectKeys: new Set(),
};

describe("automationOverview", () => {
  it("excludes locked projects before computing KPI totals and visible rows", () => {
    const unlockedActive = sampleAutomation({ id: "open-1", cwd: "/work/open", enabled: true });
    const lockedFailed = sampleAutomation({
      id: "secret-1",
      cwd: "/work/secret",
      enabled: true,
      lastRunStatus: "failed",
      host: {
        machineId: "local",
        machineName: "This computer",
        projectId: "secret",
        needsInput: true,
      },
    });
    const result = buildAutomationOverview([unlockedActive, lockedFailed], {
      lock: lockWith(["/work/secret"]),
      query: "",
      projectFilter: "all",
      statusFilter: "all",
      groupLabels: {},
    });

    expect(result.unlocked.map((entry) => entry.id)).toEqual(["open-1"]);
    expect(result.counts).toEqual({
      all: 1,
      active: 1,
      paused: 0,
      needsAttention: 0,
      skipped: 0,
    });
    expect(result.visible.map((entry) => entry.id)).toEqual(["open-1"]);
  });

  it("computes counts after project and search scoping, before applying the status filter", () => {
    const alphaActive = sampleAutomation({
      id: "alpha-active",
      name: "Nightly tests",
      cwd: "/work/alpha",
      enabled: true,
    });
    const alphaPaused = sampleAutomation({
      id: "alpha-paused",
      name: "Nightly lint",
      cwd: "/work/alpha",
      enabled: false,
    });
    const alphaFailed = sampleAutomation({
      id: "alpha-failed",
      name: "Nightly deploy",
      cwd: "/work/alpha",
      enabled: true,
      lastRunStatus: "failed",
    });
    const betaActive = sampleAutomation({
      id: "beta-active",
      name: "Nightly backup",
      cwd: "/work/beta",
      enabled: true,
    });

    const result = buildAutomationOverview([alphaActive, alphaPaused, alphaFailed, betaActive], {
      lock: UNLOCKED,
      query: "nightly",
      projectFilter: "/work/alpha",
      statusFilter: "paused",
      groupLabels: {},
    });

    expect(result.counts).toEqual({
      all: 3,
      active: 2,
      paused: 1,
      needsAttention: 1,
      skipped: 0,
    });
    expect(result.visible.map((entry) => entry.id)).toEqual(["alpha-paused"]);
  });

  it("counts failed and needsInput as needsAttention while keeping skipped distinct", () => {
    const failed = sampleAutomation({
      id: "failed",
      enabled: true,
      lastRunStatus: "failed",
    });
    const waiting = sampleAutomation({
      id: "waiting",
      enabled: true,
      lastRunStatus: "running",
      host: {
        machineId: "local",
        machineName: "This computer",
        projectId: "alpha",
        needsInput: true,
      },
    });
    const skipped = sampleAutomation({
      id: "skipped",
      enabled: true,
      lastRunStatus: "skipped",
      lastRunError: "Missed schedule window while host slept.",
    });
    const pausedFailed = sampleAutomation({
      id: "paused-failed",
      enabled: false,
      lastRunStatus: "failed",
    });

    expect(automationNeedsAttention(failed)).toBe(true);
    expect(automationNeedsAttention(waiting)).toBe(true);
    expect(automationNeedsAttention(skipped)).toBe(false);
    expect(automationLastRunSkipped(skipped)).toBe(true);
    expect(automationLastRunSkipped(failed)).toBe(false);

    const counts = summarizeAutomations([failed, waiting, skipped, pausedFailed]);
    expect(counts).toEqual({
      all: 4,
      active: 3,
      paused: 1,
      needsAttention: 3,
      skipped: 1,
    });

    const attentionResult = buildAutomationOverview([failed, waiting, skipped, pausedFailed], {
      lock: UNLOCKED,
      query: "",
      projectFilter: "all",
      statusFilter: "attention",
      groupLabels: {},
    });
    expect(attentionResult.visible.map((entry) => entry.id)).toEqual([
      "failed",
      "waiting",
      "paused-failed",
    ]);
  });
});
