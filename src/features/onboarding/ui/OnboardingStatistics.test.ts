// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getStatisticsMode, setStatisticsMode } from "../../account/model/anonymousStats";
import { getDiagnosticsMode, setDiagnosticsMode } from "../../diagnostics";
import { OnboardingStatistics } from "./OnboardingStatistics";

vi.mock("../../account", async () => ({
  ...(await vi.importActual<typeof import("../../account/model/anonymousStats")>(
    "../../account/model/anonymousStats",
  )),
  statsDisclosure: () => "Shared statistics disclosure",
}));

let root: Root;
let container: HTMLDivElement;

async function render() {
  await act(async () => root.render(createElement(OnboardingStatistics)));
}

function group(label: string): HTMLElement {
  const found = container.querySelector<HTMLElement>(`[role="radiogroup"][aria-label="${label}"]`);
  if (!found) throw new Error(`Option not found: ${label}`);
  return found;
}

const chosen = (label: string) =>
  group(label).querySelector('[role="radio"][aria-checked="true"]')?.textContent;

async function choose(label: string, choice: string) {
  const option = [...group(label).querySelectorAll<HTMLElement>('[role="radio"]')].find(
    (item) => item.textContent?.trim() === choice,
  );
  expect(option).toBeDefined();
  await act(async () => option!.click());
}

describe("OnboardingStatistics choice", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("shows the full statistics disclosure in its own section before the choice", async () => {
    await render();
    expect(container.querySelector("li")).toBeNull();
    const section = container.querySelector("section[data-stats-disclosure]")!;
    expect(section.querySelector("p")?.textContent).toBe("Shared statistics disclosure");
    const titleId = section.getAttribute("aria-labelledby");
    expect(section.querySelector("h3")?.textContent).toBe("What is sent");
    expect(section.querySelector(`[id="${titleId}"]`)?.textContent).toBe("What is sent");
    expect(
      section.compareDocumentPosition(group("Share anonymous usage statistics")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows the same defaults as Privacy settings", async () => {
    await render();
    expect(chosen("Share anonymous usage statistics")).toContain("Off");
    expect(chosen("Share diagnostic logs")).toContain("Ask");
  });

  it("shows existing settings, including Ask for statistics", async () => {
    setStatisticsMode("ask");
    setDiagnosticsMode("off");
    await render();
    expect(chosen("Share anonymous usage statistics")).toContain("Ask");
    expect(chosen("Share diagnostic logs")).toContain("Off");
  });

  it("persists each onboarding choice in the store read by Privacy settings", async () => {
    await render();
    await choose("Share diagnostic logs", "Automatic");
    expect(getDiagnosticsMode()).toBe("auto");
    expect(getStatisticsMode()).toBe("off");
    await choose("Share anonymous usage statistics", "Automatic");
    expect(getStatisticsMode()).toBe("auto");
    await act(async () => {
      setDiagnosticsMode("off");
    });
    expect(chosen("Share diagnostic logs")).toContain("Off");
  });
});
