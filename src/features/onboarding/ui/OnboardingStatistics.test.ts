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

function trigger(label: string): HTMLButtonElement {
  const found = [
    ...container.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
  ].find((item) => item.getAttribute("aria-label")?.startsWith(`${label}: `));
  if (!found) throw new Error(`Option not found: ${label}`);
  return found;
}

async function choose(label: string, choice: string) {
  await act(async () => trigger(label).click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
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
      section.compareDocumentPosition(trigger("Share anonymous usage statistics")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows the same defaults as Privacy settings", async () => {
    await render();
    expect(trigger("Share anonymous usage statistics").textContent).toContain("Do not send");
    expect(trigger("Share diagnostic logs").textContent).toContain("Ask every time");
  });

  it("shows existing settings, including Ask every time for statistics", async () => {
    setStatisticsMode("ask");
    setDiagnosticsMode("off");
    await render();
    expect(trigger("Share anonymous usage statistics").textContent).toContain("Ask every time");
    expect(trigger("Share diagnostic logs").textContent).toContain("Do not send");
  });

  it("persists each onboarding choice in the store read by Privacy settings", async () => {
    await render();
    await choose("Share diagnostic logs", "Send every time");
    expect(getDiagnosticsMode()).toBe("auto");
    expect(getStatisticsMode()).toBe("off");
    await choose("Share anonymous usage statistics", "Send every time");
    expect(getStatisticsMode()).toBe("auto");
    await act(async () => {
      setDiagnosticsMode("off");
    });
    expect(trigger("Share diagnostic logs").textContent).toContain("Do not send");
  });
});
