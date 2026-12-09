// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PrSummaryTab } from "./PrSummaryTab";

let shell: HTMLDivElement;
let panel: HTMLDivElement;
let root: Root;

const render = (revealChecks: number) =>
  act(async () =>
    root.render(
      createElement(PrSummaryTab, {
        cwd: "/repo",
        detail: undefined,
        description: "Description",
        checks: "Checks list",
        comments: null,
        commentCount: null,
        revealChecks,
      }),
    ),
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // The app shell clips but can still be scrolled by script; the panel is the only scroller.
  shell = document.createElement("div");
  shell.style.overflow = "hidden";
  panel = document.createElement("div");
  panel.style.overflowY = "auto";
  shell.append(panel);
  document.body.append(shell);
  root = createRoot(panel);
});

afterEach(async () => {
  await act(async () => root.unmount());
  shell.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reveals the checks by scrolling only the panel's own scroller", async () => {
  await render(0);
  const section = panel.querySelector<HTMLElement>("[data-pr-summary-checks]")!;
  const scrollIntoView = vi.fn();
  section.scrollIntoView = scrollIntoView;
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 400, 500));
  vi.spyOn(section, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 420, 400, 80));
  expect(panel.scrollTop).toBe(0);

  await render(1);

  expect(scrollIntoView).not.toHaveBeenCalled();
  // 320px below the scroller's top, less the section's scroll margin when its class resolves.
  expect(panel.scrollTop).toBe(
    320 - (Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0),
  );
  expect(shell.scrollTop).toBe(0);
  expect(document.documentElement.scrollTop).toBe(0);
});
