// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { WorkingIndicator } from "./WorkingIndicator";

const mounted: Root[] = [];

it("keeps the compact working dot decorative", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  mounted.push(root);
  act(() => root.render(createElement(WorkingIndicator, { variant: "dot" })));
  const indicator = container.querySelector<HTMLElement>('[data-working-variant="dot"]')!;
  expect(indicator).not.toBeNull();
  expect(indicator.getAttribute("aria-hidden")).toBe("true");
  expect(indicator.className).toContain("working-dot");
  expect(indicator.children).toHaveLength(0);
});

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => {
  for (const root of mounted.splice(0)) act(() => root.unmount());
});

it("draws four bars", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  mounted.push(root);
  act(() => root.render(createElement(WorkingIndicator)));
  expect(container.querySelectorAll('[aria-hidden="true"] span span')).toHaveLength(4);
});

it("is decorative by default and one polite status when it carries a label", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  mounted.push(root);
  act(() => root.render(createElement(WorkingIndicator)));
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  act(() => root.render(createElement(WorkingIndicator, { label: "Running checks" })));
  const status = container.querySelector('[role="status"]')!;
  expect(status.getAttribute("aria-hidden")).toBeNull();
  expect(status.textContent).toBe("Running checks");
  expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
  // The bars stay hidden from assistive technology.
  expect(status.querySelector("span[aria-hidden='true']")).not.toBeNull();
});

it("owns its size variant and keeps consumer classes for placement only", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  mounted.push(root);
  act(() => root.render(createElement(WorkingIndicator)));
  const element = container.firstElementChild!;
  // Default follows the icon-xs slot that status icons use.
  expect(element.getAttribute("data-size")).toBe("xs");
  act(() => root.render(createElement(WorkingIndicator, { size: "md", className: "ml-1" })));
  expect(element.getAttribute("data-size")).toBe("md");
  expect(element.classList.contains("ml-1")).toBe(true);
});

it("uses one agent-work implementation for labels and compact marks", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  mounted.push(root);
  act(() =>
    root.render(createElement(WorkingIndicator, { children: "Thinking…", label: "Agent working" })),
  );
  expect(container.querySelectorAll('[data-size="xs"]')).toHaveLength(1);
  expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(container.textContent).toContain("Thinking…");
  act(() => root.render(createElement(WorkingIndicator, { children: "Running", glyph: false })));
  expect(container.querySelector('[data-size="xs"]')).toBeNull();
  // The label is the signal: its sweep copy is decorative, hidden from assistive
  // technology and from the overflow tooltip's text and clipping checks.
  const sweep = container.querySelector("[data-tooltip-ignore]")!;
  expect(sweep.getAttribute("aria-hidden")).toBe("true");
  expect(sweep.textContent).toBe("Running");
  expect(container.textContent?.replace(sweep.textContent ?? "", "")).toBe("Running");
});
