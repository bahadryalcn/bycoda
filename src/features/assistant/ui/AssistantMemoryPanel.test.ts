// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { AssistantMemory } from "../../../shared/model/host-contracts/assistant";
import { AssistantMemoryPanel } from "./AssistantMemoryPanel";

function memory(
  overrides: Partial<AssistantMemory> & Pick<AssistantMemory, "id" | "kind" | "text">,
): AssistantMemory {
  return {
    version: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    scope: "all",
    source: "typed",
    quote: "",
    active: true,
    forbiddenTerms: [],
    ...overrides,
  };
}

function baseProps(entries: AssistantMemory[]) {
  return {
    entries,
    ruleCount: entries.filter((entry) => entry.kind === "rule").length,
    query: "",
    searching: false,
    pending: false,
    errorFor: vi.fn(),
    onQuery: vi.fn(),
    onAdd: vi.fn(),
    onEdit: vi.fn(),
    onToggle: vi.fn(),
    onDelete: vi.fn(),
  };
}

it.each(["", "missing"])("does not call a failed memory read empty for query %s", (query) => {
  const html = renderToStaticMarkup(
    createElement(AssistantMemoryPanel, {
      ...baseProps([]),
      query,
      searchError: "Read failed",
    }),
  );
  expect(html).toContain("Could not search memory.");
  expect(html).not.toContain("Nothing saved here yet");
  expect(html).not.toContain("No results");
});

it("filters memory entries by category tabs and omits Active only when all entries are active", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const entries = [
    memory({ id: "r1", kind: "rule", text: "Keep answers brief." }),
    memory({ id: "p1", kind: "profile", text: "Works in CET." }),
    memory({ id: "f1", kind: "fact", text: "Prefers pnpm." }),
  ];
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(createElement(AssistantMemoryPanel, baseProps(entries))));
    expect(host.querySelector('[role="tablist"][aria-label="Memory categories"]')).not.toBeNull();
    expect(host.querySelector('[role="switch"][aria-label="Active only"]')).toBeNull();
    expect(host.querySelectorAll("article")).toHaveLength(3);

    const rulesTab = host.querySelector<HTMLButtonElement>('[role="tab"][data-tab-value="rule"]')!;
    await act(async () => rulesTab.click());
    expect(host.querySelectorAll("article")).toHaveLength(1);
    expect(host.textContent).toContain("Keep answers brief.");
    expect(host.textContent).not.toContain("Works in CET.");

    const learnedTab = host.querySelector<HTMLButtonElement>(
      '[role="tab"][data-tab-value="fact"]',
    )!;
    await act(async () => learnedTab.click());
    expect(host.querySelectorAll("article")).toHaveLength(1);
    expect(host.textContent).toContain("Prefers pnpm.");

    const allTab = host.querySelector<HTMLButtonElement>('[role="tab"][data-tab-value="all"]')!;
    await act(async () => allTab.click());
    expect(host.querySelectorAll("article")).toHaveLength(3);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("hides inactive entries with Active only and resets empty filtered results", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const entries = [
    memory({ id: "r1", kind: "rule", text: "Active rule", active: true }),
    memory({ id: "p1", kind: "profile", text: "Paused profile", active: false }),
  ];
  const host = document.createElement("div");
  const root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(createElement(AssistantMemoryPanel, baseProps(entries))));
    const activeOnly = host.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Active only"]',
    )!;
    expect(activeOnly).not.toBeNull();
    expect(host.querySelectorAll("article")).toHaveLength(2);

    await act(async () => activeOnly.click());
    expect(host.querySelectorAll("article")).toHaveLength(1);
    expect(host.textContent).toContain("Active rule");
    expect(host.textContent).not.toContain("Paused profile");

    const profileTab = host.querySelector<HTMLButtonElement>(
      '[role="tab"][data-tab-value="profile"]',
    )!;
    await act(async () => profileTab.click());
    expect(host.querySelectorAll("article")).toHaveLength(0);
    expect(host.textContent).toContain("No results");

    const resetButton = [...host.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Reset",
    )!;
    expect(resetButton).toBeDefined();
    await act(async () => resetButton.click());
    expect(host.querySelectorAll("article")).toHaveLength(2);
    expect(host.textContent).toContain("Paused profile");
    expect(activeOnly.getAttribute("aria-checked")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
