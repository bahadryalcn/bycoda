// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../i18n";
import { ActivityHeatmap as AppActivityHeatmap } from "../../Charts";
import { ActivityHeatmap } from "./activity-heatmap";

const days = [{ date: "2025-01-01", count: 2 }];
const base = { days, label: "Contributions in 2025", period: "2025" };

it("opens the day's tooltip when new days arrive while the pointer rests on it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.useFakeTimers();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (count: number) =>
    act(async () =>
      root.render(
        createElement(ActivityHeatmap, { ...base, days: [{ date: "2025-01-01", count }] }),
      ),
    );
  try {
    await render(2);
    await act(async () => {
      container
        .querySelector('[data-index="0"]')!
        .dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
      vi.advanceTimersByTime(300);
    });
    await render(7);
    await act(async () => vi.advanceTimersByTime(200));
    expect(container.querySelector('[class*="tip"]')!.textContent).toContain("7 contributions");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("names the level buttons group with the supplied localized label", () => {
  const html = renderToStaticMarkup(
    createElement(ActivityHeatmap, { ...base, legendLabel: "Güne seviyeye göre vurgula" }),
  );
  expect(html).toContain('aria-label="Güne seviyeye göre vurgula"');
  expect(html).not.toContain('aria-label="Highlight days by level"');
});

it("keeps the English legend name when no label is supplied", () => {
  const html = renderToStaticMarkup(createElement(ActivityHeatmap, base));
  expect(html).toContain('aria-label="Highlight days by level"');
});

it("uses the current app language for the wrapped legend group", async () => {
  const previous = getLanguagePreference();
  try {
    await setLanguagePreference("tr");
    const html = renderToStaticMarkup(createElement(AppActivityHeatmap, base));
    expect(html).toContain('aria-label="Günleri seviyeye göre vurgula"');
  } finally {
    await setLanguagePreference(previous);
  }
});

it("translates the level ranges around the unit", async () => {
  const previous = getLanguagePreference();
  try {
    await setLanguagePreference("de");
    const html = renderToStaticMarkup(
      createElement(AppActivityHeatmap, { ...base, unit: { one: "Sitzung", other: "Sitzungen" } }),
    );
    expect(html).toMatch(/Tage mit \d+ oder mehr Sitzungen hervorheben/);
    expect(html).toMatch(/Tage mit \d+ bis \d+ Sitzungen hervorheben/);
    expect(html).not.toMatch(/ or more | to \d/);
  } finally {
    await setLanguagePreference(previous);
  }
});
