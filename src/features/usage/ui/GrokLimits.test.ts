// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { idleRateLimits, type ProviderRateLimits } from "../../providers/model/rateLimits";
const state = vi.hoisted(() => ({
  limits: null as ProviderRateLimits | null,
  remaining: true,
  loadRateLimits: vi.fn(),
  loadPolledRateLimits: vi.fn(),
}));
vi.mock("../../providers/model/rateLimitsCache", () => ({
  useCachedRateLimits: () => state.limits,
  loadRateLimits: state.loadRateLimits,
  loadPolledRateLimits: state.loadPolledRateLimits,
}));
vi.mock("../../settings/model/displayPrefs", () => ({
  useShowRemainingUsage: () => state.remaining,
}));
import { GrokLimits } from "./GrokLimits";

it("shows Grok weekly remaining/used values and known reset without account controls", () => {
  state.limits = {
    ...idleRateLimits("grok"),
    status: "ok",
    weekly: { usedPercent: 19, windowMinutes: 10080, resetsAt: Date.now() + 3600000 },
  };
  state.remaining = true;
  const remaining = renderToStaticMarkup(createElement(GrokLimits, { refresh: 0 }));
  expect(remaining).toContain("81%");
  expect(remaining).toContain("Weekly");
  expect(remaining).toContain("Resets in");
  // The reset time is the countdown's tooltip, not a second line of text.
  expect(remaining).not.toContain("<br");
  expect(remaining).toContain('aria-label="Grok Build · Default account · Weekly · left"');
  expect(remaining).not.toContain("Account color");
  state.remaining = false;
  expect(renderToStaticMarkup(createElement(GrokLimits, { refresh: 0 }))).toContain("19%");
});

it("keeps unavailable data unknown and offers retry", () => {
  state.limits = { ...idleRateLimits("grok"), status: "error", error: "Grok usage unavailable" };
  const markup = renderToStaticMarkup(createElement(GrokLimits, { refresh: 0 }));
  expect(markup).toContain("Account limits unavailable.");
  expect(markup).toContain("Retry: Default account");
  expect(markup).not.toContain('role="meter"');
});

it("shares the Grok cache on mount and exposes the provider error in details", async () => {
  state.limits = {
    ...idleRateLimits("grok"),
    status: "error",
    error: "Grok usage request failed (429)",
  };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(() => root.render(createElement(GrokLimits, { refresh: 8 })));
    expect(state.loadRateLimits).toHaveBeenCalledWith(
      "grok",
      "default",
      false,
      expect.any(Function),
    );
    state.loadRateLimits.mockClear();
    const details = host.querySelector<HTMLButtonElement>('button[aria-label^="Details:"]')!;
    await act(() => details.click());
    expect(document.body.textContent).toContain("Grok usage request failed (429)");
    await act(() => details.click());
    const retry = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry: Default account",
    )!;
    await act(() => retry.click());
    expect(state.loadRateLimits).toHaveBeenCalledWith(
      "grok",
      "default",
      true,
      expect.any(Function),
    );
  } finally {
    await act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("localizes the window and quantity direction together", async () => {
  const { setLanguagePreference, t } = await import("../../../shared/i18n");
  state.limits = {
    ...idleRateLimits("grok"),
    status: "ok",
    weekly: { usedPercent: 19, windowMinutes: 10080, resetsAt: null },
  };
  await setLanguagePreference("tr");
  try {
    for (const remaining of [false, true]) {
      state.remaining = remaining;
      const markup = renderToStaticMarkup(createElement(GrokLimits, { refresh: 0 }));
      expect(markup).toContain(
        `aria-label="Grok Build · ${t("Default account")} · ${t("Weekly")} · ${t(remaining ? "left" : "used")}"`,
      );
      expect(markup).toContain(t("Reset time unavailable"));
      expect(markup).toContain(`aria-valuenow="${remaining ? 81 : 19}"`);
      expect(markup).not.toContain("<time");
    }
  } finally {
    state.remaining = true;
    await setLanguagePreference("en");
  }
});
