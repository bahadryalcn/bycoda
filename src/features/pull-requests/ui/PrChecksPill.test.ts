// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { t } from "../../../shared/i18n";
import type { ChecksSummary } from "../../../shared/model/host-contracts/pull-requests";
import { PrChecksPill, prChecksPillText } from "./PrChecksPill";

function checks(overrides: Partial<ChecksSummary>): ChecksSummary {
  return {
    state: "passing",
    total: 22,
    running: 0,
    passed: 22,
    failed: 0,
    awaitingApproval: 0,
    requiredTotal: 0,
    failing: [],
    ...overrides,
  };
}

describe("prChecksPillText", () => {
  it("reads running checks first, even beside a failure", () => {
    expect(
      prChecksPillText(
        checks({ state: "failing", total: 21, running: 1, failed: 1, passed: 19 }),
        t,
      ),
    ).toEqual({
      status: "running",
      text: "1 of 21 running",
      label: "1 of 21 checks running",
    });
  });

  it("names failures once nothing runs", () => {
    expect(prChecksPillText(checks({ state: "failing", failed: 2, passed: 20 }), t)).toEqual({
      status: "failed",
      text: "2 failed",
      label: "2 checks failed",
    });
  });

  it("does not call cancelled checks failures", () => {
    const failing = checks({ state: "failing", failed: 2, passed: 20 });
    expect(prChecksPillText(failing, t, String, 2)).toEqual({
      status: "warning",
      text: "2 cancelled",
      label: "2 checks cancelled",
    });
    expect(prChecksPillText(failing, t, String, 1)?.text).toBe("1 failed");
  });

  it("reads a settled run as passed of total", () => {
    expect(prChecksPillText(checks({}), t)).toEqual({
      status: "done",
      text: "22/22",
      label: "22 of 22 checks passed",
    });
    // Skipped checks count in the total but did not pass: the run is not all green.
    expect(prChecksPillText(checks({ passed: 20 }), t)?.status).toBe("warning");
  });

  it("waits on workflow approval before reporting failures", () => {
    expect(
      prChecksPillText(checks({ state: "pending", awaitingApproval: 3, passed: 19 }), t)?.text,
    ).toBe("3 awaiting approval");
  });

  it("shows nothing without checks", () => {
    expect(prChecksPillText(checks({ state: "none", total: 0, passed: 0 }), t)).toBeNull();
  });
});

it("selects the checks when chosen", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onSelect = vi.fn();
  await act(async () =>
    root.render(
      createElement(PrChecksPill, { checks: checks({ failed: 2, passed: 20 }), onSelect }),
    ),
  );
  const pill = container.querySelector<HTMLButtonElement>("[data-pr-checks-pill]")!;
  expect(pill.getAttribute("aria-label")).toBe("2 checks failed");
  expect(pill.textContent).toContain("2 failed");
  await act(async () => pill.click());
  expect(onSelect).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
