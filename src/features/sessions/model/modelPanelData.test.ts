import { describe, expect, it } from "vitest";
import {
  accountSwitcherKind,
  accountUsageSummary,
  ascendingEffortOptions,
  selectionLimitIssues,
  settingControlKind,
  settingGridColumns,
  splitPanelSettings,
} from "./modelPanelData";
import { encodeAdvisor, encodeSubagents } from "../../../shared/model/host-contracts/delegation";
import type { ModelSetting } from "./models";
import type { ProviderRateLimits } from "../../providers/public/accountUsage";

const select = (id: string, count: number): ModelSetting => ({
  id,
  label: id,
  kind: "select",
  value: "0",
  options: Array.from({ length: count }, (_, index) => ({
    value: String(index),
    label: String(index),
  })),
});

const limits = (windows: Partial<ProviderRateLimits>): ProviderRateLimits => ({
  provider: "claude",
  session: null,
  weekly: null,
  monthly: null,
  resetCredits: null,
  updatedAt: 0,
  error: null,
  status: "ok",
  ...windows,
});

describe("accountSwitcherKind", () => {
  it("changes only at one, two and six accounts", () => {
    expect([0, 1, 2, 3, 5, 6, 10].map(accountSwitcherKind)).toEqual([
      "none",
      "label",
      "menu",
      "menu",
      "menu",
      "search",
      "search",
    ]);
  });
});

describe("settingControlKind", () => {
  it("keeps every control inline, sized by its option count", () => {
    expect(settingControlKind({ ...select("fast", 2), kind: "toggle" })).toBe("toggle");
    expect(settingControlKind(select("effort", 6))).toBe("effort");
    expect(settingControlKind(select("crossAdvisor", 4))).toBe("choices");
    expect(settingControlKind(select("autoCompact", 3))).toBe("segmented");
    expect(settingControlKind(select("autoCompactWindow", 6))).toBe("slider");
    expect(settingControlKind(select("agentProfile", 12))).toBe("list");
  });

  it("drops a segmented switch whose labels would not fit", () => {
    const compact = select("autoCompact", 3);
    expect(settingControlKind(compact, ["Default", "On", "Off"])).toBe("segmented");
    expect(settingControlKind(compact, ["Claude varsayılanı", "Açık", "Kapalı"])).toBe("grid");
  });

  it("picks grid columns that fill whole rows", () => {
    expect(settingGridColumns(["200K", "300K", "1M"])).toBe(3);
    expect(settingGridColumns(["Claude default", "200K"])).toBe(2);
    expect(settingGridColumns(["Claude varsayılanı", "Açık", "Kapalı"])).toBe(3);
    expect(settingGridColumns(["Default", "200K", "300K", "500K"])).toBe(4);
    expect(settingGridColumns(["Claude varsayılanı", "200K", "300K", "500K"])).toBe(2);
    expect(settingGridColumns(["Claude default", "200K", "300K", "500K", "750K", "1M"])).toBe(3);
    expect(settingGridColumns(["Long label one", "Long label two", "a", "b", "c"])).toBe(2);
  });
});

describe("ascendingEffortOptions", () => {
  const values = (list: string[]) =>
    ascendingEffortOptions(list.map((value) => ({ value }))).map((option) => option.value);

  it("reverses a catalog that lists reasoning highest first", () => {
    expect(values(["xhigh", "high", "medium", "low"])).toEqual(["low", "medium", "high", "xhigh"]);
  });

  it("keeps ascending and unknown levels in catalog order", () => {
    expect(values(["low", "medium", "high", "max", "ultrathink"])).toEqual([
      "low",
      "medium",
      "high",
      "max",
      "ultrathink",
    ]);
    expect(values(["fast", "deep"])).toEqual(["fast", "deep"]);
  });
});

describe("splitPanelSettings", () => {
  it("puts delegation rows on the Agents tab and everything else on Settings", () => {
    // Menu order: delegation, Context, then Reasoning beside the trigger.
    const split = splitPanelSettings([
      select("autoCompact", 3),
      select("effort", 3),
      select("crossSubagents", 3),
      select("subagentPolicy", 2),
      select("crossAdvisor", 3),
    ]);
    // Reasoning leads in the panel; the menu order is reversed.
    expect(split.model.map((setting) => setting.id)).toEqual(["effort", "autoCompact"]);
    // Single choices lead; the policy sits above the growing subagent list, which comes last.
    expect(split.agents.map((setting) => setting.id)).toEqual([
      "crossAdvisor",
      "subagentPolicy",
      "crossSubagents",
    ]);
  });
});

describe("accountUsageSummary", () => {
  const now = 1_000_000;

  it.each([
    [99.8, now + 1, "ok", false],
    [100, now + 1, "ok", true],
    [100, now + 1, "fetching", true],
    [100, null, "ok", true],
    [100, now, "ok", false],
    [100, now + 1, "unavailable", false],
  ] as const)(
    "reads %s percent with reset %s and status %s as exhausted=%s",
    (usedPercent, resetsAt, status, exhausted) => {
      expect(
        accountUsageSummary(
          limits({ status, session: { usedPercent, windowMinutes: 300, resetsAt } }),
          now,
        ).exhausted,
      ).toBe(exhausted);
    },
  );

  it("reports the tightest window and its reset", () => {
    expect(
      accountUsageSummary(
        limits({
          session: { usedPercent: 20, windowMinutes: 300, resetsAt: now + 60_000 },
          weekly: { usedPercent: 57.6, windowMinutes: 10_080, resetsAt: now + 120_000 },
        }),
        now,
      ),
    ).toEqual({ usedPercent: 58, resetsAt: now + 120_000, exhausted: false });
  });

  it("reports when the last exhausted window will reset", () => {
    expect(
      accountUsageSummary(
        limits({
          session: { usedPercent: 100, windowMinutes: 300, resetsAt: now + 60_000 },
          weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: now + 120_000 },
        }),
        now,
      ),
    ).toEqual({ usedPercent: 100, resetsAt: now + 120_000, exhausted: true });
  });

  it("counts a window whose reset has passed as unused", () => {
    expect(
      accountUsageSummary(
        limits({ weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt: now - 1 } }),
        now,
      ),
    ).toEqual({ usedPercent: 0, resetsAt: null, exhausted: false });
  });

  it("has no usage without fresh data", () => {
    expect(accountUsageSummary(undefined, now)).toEqual({
      usedPercent: null,
      resetsAt: null,
      exhausted: false,
    });
    expect(accountUsageSummary(limits({ status: "error" }), now)).toEqual({
      usedPercent: null,
      resetsAt: null,
      exhausted: false,
    });
  });

  it("retains the observed percentage and reset for a failed background refresh", () => {
    expect(
      accountUsageSummary(
        limits({
          status: "error",
          updatedAt: now - 60_000,
          weekly: { usedPercent: 53, windowMinutes: 10_080, resetsAt: now + 120_000 },
        }),
        now,
      ),
    ).toEqual({ usedPercent: 53, resetsAt: now + 120_000, exhausted: false });
  });
});

describe("selectionLimitIssues", () => {
  const limitReason = (harness: string, accountId?: string) =>
    harness === "codex" && (!accountId || accountId === "default")
      ? "Limit reached. Resets in 3h."
      : undefined;

  it("blocks sending when main model or advisor is exhausted, and warns only for subagents", () => {
    const both = selectionLimitIssues({
      harness: "codex",
      accountId: "default",
      values: {
        crossAdvisor: encodeAdvisor({ harness: "codex", model: "codex:gpt-6.2-astra" })!,
        crossSubagents: encodeSubagents([
          { harness: "codex", model: "codex:gpt-6.1-terra" },
          { harness: "claude", model: "claude:sonnet-5.5" },
        ])!,
      },
      limitReason,
    });
    expect(both.blocking).toBe(true);
    expect(both.mainReason).toContain("Limit reached");
    expect(both.advisorReason).toContain("Limit reached");
    expect(both.limitedSubagentCount).toBe(1);

    const subagentOnly = selectionLimitIssues({
      harness: "claude",
      accountId: "default",
      values: {
        crossSubagents: encodeSubagents([{ harness: "codex", model: "codex:gpt-6.1-terra" }])!,
      },
      limitReason,
    });
    expect(subagentOnly.blocking).toBe(false);
    expect(subagentOnly.limitedSubagentCount).toBe(1);
  });
});
