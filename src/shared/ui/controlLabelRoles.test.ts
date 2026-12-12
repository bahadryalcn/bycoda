// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Tab, TabList, Tabs } from "./Tabs";

async function mount(node: ReactElement) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(node));
  return {
    container,
    done: async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

it("truncates a Button on the control itself", async () => {
  const { container, done } = await mount(
    createElement(Button, { truncate: true, tooltipWhen: "overflow", tooltip: "Long" }, "Label"),
  );
  try {
    const button = container.querySelector("button")!;
    expect(button.hasAttribute("data-truncate")).toBe(true);
    expect(button.hasAttribute("data-leading")).toBe(false);
    expect(button.className).toContain("text");
  } finally {
    await done();
  }
});

it("truncates the text of a Badge and keeps the badge attributes", async () => {
  const { container, done } = await mount(
    createElement(Badge, { tone: "info", truncate: true }, "Organisation"),
  );
  try {
    const badge = container.firstElementChild!;
    const text = badge.querySelector("[data-truncate]")!;
    expect(text.textContent).toBe("Organisation");
    expect(badge.textContent).toBe("Organisation");
    expect(badge.getAttribute("data-tone")).toBe("info");
    expect(badge.hasAttribute("data-truncate")).toBe(false);
  } finally {
    await done();
  }
});

it("never truncates a capped count", async () => {
  const { container, done } = await mount(
    createElement(Badge, { variant: "count", truncate: true }, 120),
  );
  try {
    expect(container.querySelector("[data-truncate]")).toBeNull();
    expect(container.textContent).toBe("99+");
  } finally {
    await done();
  }
});

const strip = (tab: object, list: object = {}) =>
  createElement(
    Tabs,
    { value: "a", onValueChange: () => {}, panels: "none", children: null },
    createElement(
      TabList,
      { label: "Views", ...list },
      createElement(Tab, { value: "a", ...tab }, "Alpha"),
    ),
  );

it("clips a Tab on the tab element that tooltipWhen measures, and sets its line height", async () => {
  const { container, done } = await mount(
    strip({ truncate: true, leading: "tight", tooltipWhen: "overflow", tooltip: "Alpha view" }),
  );
  try {
    const tab = container.querySelector('[role="tab"]')!;
    expect(tab.hasAttribute("data-truncate")).toBe(true);
    expect(tab.getAttribute("data-leading")).toBe("tight");
    expect(tab.hasAttribute("data-tooltip-owner")).toBe(true);
  } finally {
    await done();
  }
});
