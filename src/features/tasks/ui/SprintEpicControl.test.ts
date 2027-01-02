// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  canAssignEpicToSprint,
  hasEligibleOpenSprint,
  type HostSprint,
  type SprintProjectRef,
} from "../model/hostSprints";
import type { SprintBoardController } from "../model/sprintClient";
import { SprintEpicControl } from "./SprintEpicControl";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const localProject: SprintProjectRef = {
  environmentId: "env-local",
  projectId: "p1",
  cwd: "/p1",
  name: "Alpha",
};
const otherProject: SprintProjectRef = {
  environmentId: "env-remote",
  projectId: "p2",
  cwd: "/p2",
  name: "Beta",
};
const plannedSprint: HostSprint = {
  id: "s-planned",
  name: "Sprint 1",
  state: "planned",
  revision: 1,
  createdAt: 1,
  updatedAt: 1,
  projects: [localProject],
  capacityPoints: null,
  projectCapacities: {},
};
const archivedSprint: HostSprint = {
  ...plannedSprint,
  id: "s-archived",
  name: "Old Sprint",
  state: "archived",
};

it("checks task and epic sprint eligibility accurately (7-5, 7-14)", () => {
  expect(
    hasEligibleOpenSprint([archivedSprint], { environmentId: "env-local", projectId: "p1" }),
  ).toBe(false);
  expect(
    hasEligibleOpenSprint([plannedSprint], { environmentId: "env-remote", projectId: "p2" }),
  ).toBe(false);
  expect(
    hasEligibleOpenSprint([plannedSprint], { environmentId: "env-local", projectId: "p1" }),
  ).toBe(true);
  expect(canAssignEpicToSprint([archivedSprint], "env-local", null)).toBe(false);
  expect(canAssignEpicToSprint([archivedSprint], "env-local", "s-archived")).toBe(true);
  expect(canAssignEpicToSprint([plannedSprint], "env-local", null)).toBe(true);
  expect(canAssignEpicToSprint([plannedSprint], "env-remote", null)).toBe(false);
});

it("assigns an existing epic to a sprint and removes it back to No sprint via setEpicContext (7-5)", async () => {
  const setEpicContext = vi.fn().mockResolvedValue({
    environmentId: "env-local",
    epicId: "epic-1",
    sprintId: "s-planned",
    revision: 1,
  });
  const onSaved = vi.fn();
  const makeBoard = (sprintId: string | null) =>
    ({
      supported: true,
      sprints: [
        plannedSprint,
        archivedSprint,
        { ...plannedSprint, id: "s-other", projects: [otherProject] },
      ],
      contexts: sprintId
        ? [{ environmentId: "env-local", epicId: "epic-1", sprintId, revision: 1 }]
        : [],
      setEpicContext,
    }) as unknown as SprintBoardController;

  await act(async () =>
    root.render(
      createElement(SprintEpicControl, {
        board: makeBoard(null),
        environmentId: "env-local",
        epicId: "epic-1",
        onSaved,
      }),
    ),
  );
  const trigger = container.querySelector<HTMLButtonElement>('button[aria-label^="Sprint:"]')!;
  expect(trigger).toBeTruthy();
  await act(async () => trigger.click());
  const sprintOpt = Array.from(document.querySelectorAll('[role="option"]')).find(
    (el) => el.textContent?.trim() === "Sprint 1",
  ) as HTMLElement;
  await act(async () => sprintOpt.click());
  expect(setEpicContext).toHaveBeenCalledWith("env-local", "epic-1", "s-planned");
  expect(onSaved).toHaveBeenCalledWith("s-planned");

  // Removing back to No sprint passes null.
  await act(async () =>
    root.render(
      createElement(SprintEpicControl, {
        board: makeBoard("s-planned"),
        environmentId: "env-local",
        epicId: "epic-1",
        onSaved,
      }),
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Sprint:"]')!.click(),
  );
  const clearOpt = Array.from(document.querySelectorAll('[role="option"]')).find(
    (el) => el.textContent?.trim() === "No sprint",
  ) as HTMLElement;
  await act(async () => clearOpt.click());
  expect(setEpicContext).toHaveBeenCalledWith("env-local", "epic-1", null);
});
