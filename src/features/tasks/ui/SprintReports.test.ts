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

it("defers velocity history until expanded, keeps the closed summary visible and reuses frozen siblings", async () => {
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
  const completed: HostSprint = {
    ...active,
    id: "old",
    name: "Old sprint",
    state: "completed",
    completedAt: 2000,
  };
  const liveOld: HostSprint = {
    ...active,
    id: "legacy",
    name: "Legacy sprint",
    state: "completed",
    completedAt: 3000,
  };
  const totals = {
    tasks: 2,
    points: 4,
    completedPoints: 2,
    remainingPoints: 2,
    unestimated: 0,
    deleted: 0,
  };
  const result = (sprint: HostSprint, frozen = sprint.state === "completed"): SprintReport => ({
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
    frozen,
  });
  let legacyBehavior: "fail" | "live" | "frozen" = "fail";
  const report = vi.fn(async (id: string) => {
    if (id === active.id) return result(active, false);
    if (id === completed.id) return result(completed, true);
    if (legacyBehavior === "fail")
      throw new Error("Host rejected request: Legacy report unavailable");
    return result(liveOld, legacyBehavior === "frozen");
  });
  const render = (sprintId: string, cursor: number, sprints = [active, completed, liveOld]) =>
    act(async () =>
      root.render(
        createElement(SprintReports, {
          sprintId,
          board: {
            ...controller(sprints),
            supported: true,
            allowedProjects: [project],
            sources: [{ environmentId: "local", cursor, syncedAt: 1000 }],
            report,
          } as SprintBoardController,
        }),
      ),
    );

  // While Velocity is collapsed, cursor changes fetch only the selected sprint and no history.
  await render(active.id, 1);
  expect(report.mock.calls.map(([id]) => id)).toEqual([active.id]);
  expect(host.querySelector('[aria-label="Sprint progress"]')).not.toBeNull();
  const findDisclosure = (label: string) =>
    Array.from(host.querySelectorAll("details")).find((entry) =>
      entry.querySelector("summary")?.textContent?.includes(label),
    )!;
  const velocityDisclosure = findDisclosure("Sprint velocity");
  expect(velocityDisclosure).toBeTruthy();
  expect(velocityDisclosure.querySelector("tbody")).toBeNull();

  await render(active.id, 2);
  expect(report.mock.calls.filter(([id]) => id === completed.id || id === liveOld.id)).toEqual([]);

  // Expanding Velocity fetches each eligible completed sprint once, keeps frozen siblings
  // and shows the sibling error inside Velocity instead of at report level.
  await act(async () => {
    velocityDisclosure.open = true;
    velocityDisclosure.dispatchEvent(new Event("toggle"));
  });
  expect(report.mock.calls.filter(([id]) => id === completed.id)).toHaveLength(1);
  expect(report.mock.calls.filter(([id]) => id === liveOld.id)).toHaveLength(1);
  expect(velocityDisclosure.textContent).toContain("Old sprint");
  expect(velocityDisclosure.querySelector('[role="alert"]')).not.toBeNull();
  const topAlerts = Array.from(host.querySelectorAll('[role="alert"]')).filter(
    (node) => !velocityDisclosure.contains(node),
  );
  expect(topAlerts).toHaveLength(0);

  // When a cursor or sibling revision changes, frozen siblings are NOT refetched,
  // while the failed or live sibling revalidates.
  legacyBehavior = "live";
  await render(active.id, 3);
  expect(report.mock.calls.filter(([id]) => id === completed.id)).toHaveLength(1);
  expect(report.mock.calls.filter(([id]) => id === liveOld.id)).toHaveLength(2);
  expect(velocityDisclosure.textContent).toContain("Legacy sprint");

  // A subsequent cursor change still skips the frozen sibling and revalidates only the live row.
  legacyBehavior = "frozen";
  await render(active.id, 4);
  expect(report.mock.calls.filter(([id]) => id === completed.id)).toHaveLength(1);
  expect(report.mock.calls.filter(([id]) => id === liveOld.id)).toHaveLength(3);

  // Once both are frozen, further cursor changes issue zero historical reads.
  await render(active.id, 5);
  expect(report.mock.calls.filter(([id]) => id === completed.id)).toHaveLength(1);
  expect(report.mock.calls.filter(([id]) => id === liveOld.id)).toHaveLength(3);

  // Selecting an already-frozen completed sprint reuses the cached snapshot.
  await render(completed.id, 5);
  expect(host.textContent).toContain("Old sprint");
  expect(report.mock.calls.filter(([id]) => id === completed.id)).toHaveLength(1);
});

it("issues a fresh live report read when the source cursor changes while an earlier read is in flight", async () => {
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
  const makeReport = (completedPoints: number): SprintReport => {
    const totals = {
      tasks: 4,
      points: 10,
      completedPoints,
      remainingPoints: 10 - completedPoints,
      unestimated: 0,
      deleted: 0,
    };
    return {
      sprint: active,
      tasks: [],
      totals,
      projects: { [sprintProjectKey(project)]: totals },
      sources: [],
      ledger: [],
      frozen: false,
    };
  };
  const first = Promise.withResolvers<SprintReport>();
  const second = Promise.withResolvers<SprintReport>();
  let call = 0;
  const report = vi.fn(() => {
    call++;
    return call === 1 ? first.promise : second.promise;
  });
  const render = (cursor: number) =>
    act(async () =>
      root.render(
        createElement(SprintReports, {
          sprintId: active.id,
          board: {
            ...controller([active]),
            supported: true,
            allowedProjects: [project],
            sources: [{ environmentId: "local", cursor, syncedAt: 1000 }],
            report,
          } as SprintBoardController,
        }),
      ),
    );

  await render(1);
  expect(report).toHaveBeenCalledTimes(1);

  // Source cursor advances while the first live read is still pending.
  await render(2);
  expect(report).toHaveBeenCalledTimes(2);

  // Even if the stale first answer arrives first, the new cursor's answer wins.
  await act(async () => {
    first.resolve(makeReport(2));
    await Promise.resolve();
  });
  await act(async () => {
    second.resolve(makeReport(8));
    await Promise.resolve();
  });
  expect(host.textContent).toContain("8 / 10");
  expect(host.textContent).not.toContain("2 / 10");
});
