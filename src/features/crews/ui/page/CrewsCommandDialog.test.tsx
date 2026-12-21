// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LockSnapshot } from "../../../group-lock/public/lockState";
import type { CrewDefinition, SavedCrewAgent } from "../../model/crew";
import type { CrewRunView } from "../../model/crewClient";
import { CrewsCommandDialog, type CrewsCommandDialogProps } from "./CrewsCommandDialog";

let root: Root | undefined;
let container: HTMLDivElement;

const EMPTY_LOCK: LockSnapshot = {
  lockedGroupIds: new Set(),
  lockedProjectKeys: new Set(),
};

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function makeDefinition(id: string, name: string): CrewDefinition {
  return {
    id,
    name,
    agents: [
      {
        id: `${id}-lead`,
        name: "Lead",
        role: "coordinator",
        instructions: "",
        selection: "fixed",
        candidates: [],
      },
    ],
    policy: {
      maxParallel: 2,
      maxAssignments: 10,
      maxRunMinutes: 60,
      allowSubagents: false,
    },
    updatedAt: 1,
  };
}

function makeAgent(id: string, name: string, extra: Partial<SavedCrewAgent> = {}): SavedCrewAgent {
  return {
    id,
    name,
    role: "specialist",
    instructions: "Focus on reliability",
    selection: "fixed",
    candidates: [],
    updatedAt: 1,
    ...extra,
  };
}

function makeRun(id: string, title: string, definition: CrewDefinition): CrewRunView {
  return {
    id,
    title,
    projectId: "p1",
    definition,
    status: "active",
    assignments: [],
    messages: [],
    notifications: {},
    tasks: [],
    createdAt: 1,
    updatedAt: 50,
  } as CrewRunView;
}

function makeProps(overrides: Partial<CrewsCommandDialogProps> = {}): CrewsCommandDialogProps {
  const webCrew = makeDefinition("d-web", "Website Crew");
  return {
    cwd: "/repo",
    lock: EMPTY_LOCK,
    data: {
      definitions: [webCrew, makeDefinition("d-mobile", "Mobile Crew")],
      agents: [makeAgent("a1", "UI Designer", { handle: "ui" })],
      runs: [makeRun("r1", "Ship settings page", webCrew)],
    },
    onSelect: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
}

async function renderDialog(props: CrewsCommandDialogProps) {
  await act(async () => {
    root!.render(createElement(CrewsCommandDialog, props));
  });
  return document.querySelector<HTMLInputElement>("[data-crews-command-search]")!;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

it("supports ArrowDown, ArrowUp, and Enter navigation across actions, teams, runs, and members", async () => {
  const props = makeProps();
  const input = await renderDialog(props);

  // Actions order: New crew (0), New member (1), View team work (2).
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  });

  const active = document.querySelector<HTMLButtonElement>(
    '[data-crews-command-dialog] button[data-active="true"]',
  );
  expect(active?.textContent).toContain("New member");

  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onSelect).toHaveBeenCalledWith({ kind: "action", id: "new-member" });
  expect(props.onClose).toHaveBeenCalledTimes(1);
});

it("filters teams, runs, and members and dispatches the selected jump action", async () => {
  const props = makeProps();
  const input = await renderDialog(props);

  await act(async () => setInputValue(input, "Ship settings"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onSelect).toHaveBeenCalledWith({
    kind: "run",
    runId: "r1",
    definitionId: "d-web",
  });

  await act(async () => setInputValue(input, "UI Designer"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onSelect).toHaveBeenCalledWith({
    kind: "member",
    agentId: "a1",
    name: "UI Designer",
  });

  await act(async () => setInputValue(input, "Mobile Crew"));
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(props.onSelect).toHaveBeenCalledWith({
    kind: "team",
    definitionId: "d-mobile",
    name: "Mobile Crew",
  });
});

it("shows empty state with Clear search and keeps group containers non-shrinking", async () => {
  const props = makeProps();
  const input = await renderDialog(props);
  const groups = [...document.querySelectorAll("[data-crews-command-group]")];
  expect(groups.length).toBeGreaterThanOrEqual(4);
  for (const group of groups) {
    expect(group.className).toContain("shrink-0");
  }

  await act(async () => setInputValue(input, "no-such-crew-item"));
  const dialog = document.querySelector("[data-crews-command-dialog]")!;
  expect(dialog.textContent).toContain("No matches");

  const clear = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === "Clear search",
  )!;
  await act(async () => clear.click());
  expect(input.value).toBe("");
  expect(dialog.textContent).toContain("Website Crew");
});

it("hides all project teams, members, and runs when the project is locked", async () => {
  const props = makeProps({
    lock: {
      lockedGroupIds: new Set(["g1"]),
      lockedProjectKeys: new Set(["/repo"]),
    },
  });
  await renderDialog(props);
  const dialog = document.querySelector("[data-crews-command-dialog]")!;
  expect(dialog.textContent).not.toContain("Website Crew");
  expect(dialog.textContent).not.toContain("UI Designer");
  expect(dialog.textContent).not.toContain("Ship settings page");
  expect(dialog.textContent).toContain("View team work");
});
