// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SprintReports } from "./SprintReports";
import type { SprintBoardController } from "../model/sprintClient";
import { sprintProjectKey, type HostSprint, type SprintReport } from "../model/hostSprints";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const controller = (sprints: { id: string; name: string }[]) =>
  ({
    supported: false,
    sprints,
    sources: [],
    planning: new Map(),
    tasks: [],
    machines: [],
    syncFailures: {},
    taskRef: () => undefined,
  }) as unknown as SprintBoardController;
const button = (label: string) =>
  Array.from(host.querySelectorAll("button")).find((entry) => entry.textContent?.trim() === label);

it("offers the next step instead of an empty report when no sprint exists", () => {
  const openSprints = vi.fn();
  act(() =>
    root.render(
      createElement(SprintReports, {
        board: controller([]),
        sprintId: "",
        onOpenSprints: openSprints,
      }),
    ),
  );
  expect(host.textContent).toContain("No sprints yet");
  // No chart or velocity placeholder without a sprint.
  expect(host.textContent).not.toContain("Sprint velocity");
  act(() => button("Go to Sprints")!.click());
  // One action only: the backlog is not offered from an empty report.
  expect(button("Open backlog")).toBeUndefined();
  expect(openSprints).toHaveBeenCalledTimes(1);
});

it("lets the owner choose an existing sprint from the empty report", () => {
  act(() =>
    root.render(
      createElement(SprintReports, {
        board: controller([{ id: "s1", name: "Sprint one" }]),
        sprintId: "",
        onChooseSprint: vi.fn(),
        onOpenSprints: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector('button[aria-label^="Sprint"], [aria-label="Sprint"]')).not.toBeNull();
  expect(button("Open sprints")).toBeDefined();
});

it("embeds in the sprint page without its own heading, sprint choice or Refresh", () => {
  act(() =>
    root.render(
      createElement(SprintReports, {
        board: controller([{ id: "s1", name: "Sprint one" }]),
        sprintId: "s1",
        embedded: true,
        onChooseSprint: vi.fn(),
        onOpenSprints: vi.fn(),
      }),
    ),
  );
  expect(host.querySelector("[data-embedded]")).not.toBeNull();
  expect(button("Refresh")).toBeUndefined();
  expect(button("Open sprints")).toBeUndefined();
  expect(host.querySelector('[aria-label="Sprint"]')).toBeNull();
  expect(host.querySelector("h2")).toBeNull();
});

it("shows live progress independently and reuses one read for each frozen sprint", async () => {
  const project = { environmentId: "local", projectId: "p", cwd: "/demo", name: "Demo" };
  const active: HostSprint = {
    id: "active",
    name: "Current sprint",
    state: "active",
    revision: 1,
    createdAt: 1000,
    updatedAt: 1000,
    projects: [project],
    capacityPoints: null,
    projectCapacities: {},
  };
  const completed: HostSprint = { ...active, id: "old", name: "Old sprint", state: "completed" };
  const totals = {
    tasks: 2,
    points: 4,
    completedPoints: 2,
    remainingPoints: 2,
    unestimated: 0,
    deleted: 0,
  };
  const result = (sprint: HostSprint): SprintReport => ({
    sprint,
    tasks: [],
    totals,
    projects: { [sprintProjectKey(project)]: totals },
    sources: [],
    ledger: [
      {
        at: 1000,
        sequence: 1,
        sprintId: sprint.id,
        kind: "start",
        totals,
        projects: { [sprintProjectKey(project)]: totals },
      },
    ],
    frozen: sprint.state === "completed",
  });
  const history = Promise.withResolvers<SprintReport>();
  const report = vi.fn(async (id: string) => (id === active.id ? result(active) : history.promise));
  const render = (sprintId: string, cursor: number) =>
    act(async () =>
      root.render(
        createElement(SprintReports, {
          sprintId,
          board: {
            ...controller([active, completed]),
            supported: true,
            allowedProjects: [project],
            sources: [{ environmentId: "local", cursor, syncedAt: 1000 }],
            report,
          } as SprintBoardController,
        }),
      ),
    );
  await render(active.id, 1);
  expect(report.mock.calls[0]).toEqual([active.id]);
  expect(host.querySelector('[aria-label="Sprint progress"]')).not.toBeNull();
  await render(active.id, 2);
  expect(host.querySelector('[aria-label="Sprint progress"]')).not.toBeNull();
  expect(report.mock.calls.filter(([id]) => id === completed.id)).toHaveLength(1);
  await act(async () => history.resolve(result(completed)));
  const details = Array.from(host.querySelectorAll("details")).filter((disclosure) =>
    ["Burndown data and scope changes", "Sprint velocity"].some((label) =>
      disclosure.querySelector("summary")?.textContent?.includes(label),
    ),
  );
  expect(details).toHaveLength(2);
  for (const disclosure of details) {
    expect(disclosure.querySelector("tbody")).toBeNull();
    await act(async () => {
      disclosure.open = true;
      disclosure.dispatchEvent(new Event("toggle"));
    });
    expect(disclosure.querySelector("tbody")).not.toBeNull();
    expect(disclosure.textContent).toContain("2");
    await act(async () => {
      disclosure.open = false;
      disclosure.dispatchEvent(new Event("toggle"));
    });
    expect(disclosure.querySelector("tbody")).toBeNull();
  }
  await render(completed.id, 2);
  expect(host.textContent).toContain("Old sprint");
  expect(report.mock.calls.filter(([id]) => id === completed.id)).toHaveLength(1);
});
