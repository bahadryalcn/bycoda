// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import { advisorModelName } from "../model/advisorModelName";
import { AdvisorPanelHost, AdvisorRow } from "./AdvisorRow";
import { AdvisorSheet } from "./AdvisorSheet";
import { useSubagentSheet } from "./SubagentSheet";
import { VIEW_SUBAGENT_EVENT } from "./subagentFocus";
import { HARNESS_ICONS } from "../../../shared/ui/identity/HarnessIcon";
import { resetHarnessModelOverlays, setHarnessModels, type AgentModel } from "../model/models";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetHarnessModelOverlays();
  vi.unstubAllGlobals();
});

const advisor = (status: string, detail?: string): Block =>
  ({
    id: "adv",
    role: "tool",
    text: "advisor",
    tool: { callId: "adv", kind: "advisor", title: "advisor", status, detail },
  }) as Block;

const fable = { crossAdvisor: '{"harness":"claude","model":"claude:fable-5-2"}' };

/** The row inside a session pane, whose side panel answers its open request. */
const row = (props: Parameters<typeof AdvisorRow>[0]) =>
  createElement(AdvisorPanelHost.Provider, { value: true }, createElement(AdvisorRow, props));

it("names the advisor model from the conversation's selection", () => {
  expect(advisorModelName(fable)).toBe("Fable 5.2");
  expect(advisorModelName({ advisor: "fable" })).toBe("Fable");
  expect(advisorModelName({ advisor: "off" })).toBeUndefined();
  expect(advisorModelName(undefined)).toBeUndefined();
});

it("explains an unavailable advisor model inline and keeps the technical details accessible", () => {
  act(() =>
    root.render(row({ block: advisor("failed", "model_not_found"), modelSettings: fable })),
  );
  expect(container.textContent).toContain("The advisor model is unavailable.");
  expect(container.querySelector("[data-advisor-open]")?.getAttribute("aria-label")).toBe(
    "Details · Fable 5.2",
  );
});

it("refreshes the advisor name when the live model catalog changes", () => {
  const settings = { crossAdvisor: '{"harness":"claude","model":"claude:advisor-fixture"}' };
  const publish = (name: string) =>
    act(() =>
      setHarnessModels("claude", [
        {
          id: "claude:advisor-fixture",
          nativeId: "advisor-fixture",
          harness: "claude",
          name,
        } as AgentModel,
      ]),
    );
  publish("Advisor first");
  act(() => root.render(row({ block: advisor("pending"), modelSettings: settings })));
  expect(container.textContent).toContain("Consulting Advisor first…");
  publish("Advisor updated");
  expect(container.textContent).toContain("Consulting Advisor updated…");
});

it("says it is consulting while running, then consulted with a done mark", () => {
  act(() => root.render(row({ block: advisor("pending"), modelSettings: fable })));
  expect(container.textContent).toContain("Consulting Fable 5.2…");
  expect(container.querySelector("[data-subagent-advisor]")?.textContent).toBe("Advisor");
  expect(container.querySelector("img")?.getAttribute("src")).toBe(HARNESS_ICONS.claude);
  expect(container.querySelector('[data-working-variant], [class*="sweep"]')).not.toBeNull();
  act(() =>
    root.render(
      row({
        block: advisor("completed", "Check the migration order first."),
        modelSettings: fable,
      }),
    ),
  );
  expect(container.textContent).toContain("Consulted Fable 5.2");
  expect(container.querySelector('[data-advisor-status="done"]')).not.toBeNull();
  // The advice itself lives in the side panel, not under the row.
  expect(container.textContent).not.toContain("Check the migration order first.");
  expect(container.querySelector("details")).toBeNull();
});

it("opens the advice in the side panel only when there is text to read", () => {
  const views: string[] = [];
  const onView = (event: Event) => views.push((event as CustomEvent<string>).detail);
  window.addEventListener(VIEW_SUBAGENT_EVENT, onView);
  try {
    act(() => root.render(row({ block: advisor("completed", "Advice."), modelSettings: fable })));
    const open = container.querySelector<HTMLButtonElement>("[data-advisor-open]")!;
    expect(open.getAttribute("aria-label")).toBe("Show advice from Fable 5.2");
    act(() => open.click());
    expect(views).toEqual(["adv"]);

    // An encrypted result has a completion mark and no disclosure.
    act(() => root.render(row({ block: advisor("completed") })));
    expect(container.querySelector("[data-advisor-open]")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain("Consulted the advisor");
    expect(container.querySelector('[aria-label="Done"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Advice not shared by the provider");
  } finally {
    window.removeEventListener(VIEW_SUBAGENT_EVENT, onView);
  }
});

it("keeps the advice readable under the row where no side panel listens", () => {
  act(() =>
    root.render(
      createElement(AdvisorRow, {
        block: advisor("completed", "Check the order."),
        modelSettings: fable,
      }),
    ),
  );
  expect(container.querySelector("[data-advisor-open]")).toBeNull();
  const details = container.querySelector("details")!;
  expect(details.open).toBe(false);
  expect(container.querySelector("summary")?.getAttribute("aria-label")).toBe(
    "Show advice from Fable 5.2",
  );
  act(() => container.querySelector("summary")!.click());
  expect(details.open).toBe(true);
  expect(details.textContent).toContain("Check the order.");
});

it("states the outcome to assistive tech on the openable row", () => {
  act(() => root.render(row({ block: advisor("failed", "Unavailable."), modelSettings: fable })));
  const open = container.querySelector("[data-advisor-open]")!;
  expect(open.getAttribute("aria-description")).toBe("Failed");
});

it("shows a failure, and an unanswered call once the session is idle", () => {
  act(() => root.render(row({ block: advisor("failed", "Unavailable.") })));
  expect(container.textContent).toContain("Failed");
  // A failed call never claims it consulted anyone.
  expect(container.textContent).not.toContain("Consulted");
  expect(container.querySelector("[data-advisor-open]")).not.toBeNull();
  act(() => root.render(row({ block: advisor("pending"), sessionBusy: false })));
  expect(container.textContent).toContain("Interrupted");
  expect(container.textContent).not.toContain("Consulting");
  expect(container.querySelector('[data-working-variant], [class*="sweep"]')).toBeNull();
});

it("says a call Claude went on without was skipped, without repeating Advisor or Claude", () => {
  setHarnessModels("claude", [
    {
      id: "claude:fable-5-2",
      nativeId: "fable-5-2",
      harness: "claude",
      name: "Claude Fable 5.2",
    } as AgentModel,
  ]);
  act(() => root.render(row({ block: advisor("interrupted"), modelSettings: fable })));
  expect(container.textContent).toContain("Fable 5.2");
  expect(container.textContent).not.toContain("Claude Fable 5.2");
  expect(container.textContent).not.toContain("Advisor: ");
  expect(container.querySelector("[data-subagent-advisor]")?.textContent).toBe("Advisor");
  expect(container.textContent).toContain("Skipped");
  expect(container.textContent).not.toContain("No answer");
  expect(container.textContent).not.toContain("Interrupted");
  expect(container.textContent).not.toContain("Consulted");
  expect(container.querySelector("button")).toBeNull();

  // Without a named model, the row says "Advisor" once instead of doubling the badge.
  act(() => root.render(row({ block: advisor("interrupted") })));
  expect(container.textContent).toContain("Advisor");
  expect(container.querySelector("[data-subagent-advisor]")).toBeNull();
});

it("lets the session's sheet open an advisor call, and the panel shows its advice", () => {
  const blocks = [advisor("completed", "Reuse **dockAgent**.")];
  let opened: Block | undefined;
  function Probe() {
    opened = useSubagentSheet(blocks, true).block;
    return null;
  }
  act(() => root.render(createElement(Probe)));
  act(() => {
    window.dispatchEvent(new CustomEvent(VIEW_SUBAGENT_EVENT, { detail: "adv" }));
  });
  expect(opened?.id).toBe("adv");

  act(() =>
    root.render(
      createElement(AdvisorSheet, {
        block: blocks[0],
        model: "Fable 5.2",
        busy: false,
        visible: true,
        onClose: () => {},
      }),
    ),
  );
  expect(document.body.textContent).toContain("Advisor: Fable 5.2");
  expect(document.querySelector("[data-advisor-sheet]")?.textContent).toContain("Reuse dockAgent.");
});
