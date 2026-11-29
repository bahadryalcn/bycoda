import { expect, it } from "vitest";
import { idleRateLimits, type ProviderRateLimits } from "../../../shared/model/provider-quota";
import { planShareFingerprint, samePlanShareScope } from "./planShareQuery";

const reading = (
  updatedAt: number,
  status: ProviderRateLimits["status"] = "ok",
): ProviderRateLimits => ({
  ...idleRateLimits("claude"),
  status,
  updatedAt,
  session: { usedPercent: 10, windowMinutes: 300, resetsAt: null },
});

it("fingerprints the newest reading per account and ignores accounts without windows", () => {
  const first = planShareFingerprint({
    "claude:a": reading(1),
    "codex:b": idleRateLimits("codex"),
  });
  const second = planShareFingerprint({ "claude:a": reading(5) });
  expect(first).not.toBe(second);
  expect(second).toBe('[["claude:a",5]]');
});

it("keeps the fingerprint while a read refreshes and limits it to the requested accounts", () => {
  expect(planShareFingerprint({ "claude:a": reading(5, "fetching") })).toBe(
    planShareFingerprint({ "claude:a": reading(5) }),
  );
  expect(
    planShareFingerprint({ "claude:a": reading(5), "claude:b": reading(7) }, ["claude:b"]),
  ).toBe('[["claude:b",7]]');
});

it("keeps an estimate across quota readings but not across windows", () => {
  const key = (window: string, fingerprint: string) => [
    "usage",
    "m1",
    window,
    undefined,
    5,
    fingerprint,
  ];
  expect(samePlanShareScope(key("fiveHour", "a"), key("fiveHour", "b"))).toBe(true);
  expect(samePlanShareScope(key("fiveHour", "a"), key("weekly", "a"))).toBe(false);
});
