// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { formatDate } from "../../../shared/i18n";
import {
  sprintDateNumber,
  sprintDateValue,
  SprintGoalDescription,
  SprintManagement,
} from "./SprintManagement";
import type { SprintBoardController } from "../model/sprintClient";
import type { HostSprint, SprintProjectRef } from "../model/hostSprints";
import { SprintList } from "./SprintList";

vi.mock("../model/useSprintCatalog", () => ({
  useSprintCatalog: () => ({ sources: [], loading: false }),
}));

it("round-trips calendar dates canonically as UTC midnight without shifting across time zones (7-9)", () => {
  const date = "2026-10-26";
  const encoded = sprintDateNumber(date)!;
  expect(encoded).toBe(Date.UTC(2026, 9, 26));
  expect(sprintDateValue(encoded)).toBe(date);
  expect(sprintDateValue(sprintDateNumber(sprintDateValue(encoded)))).toBe(date);
  expect(sprintDateNumber("")).toBeUndefined();
  expect(sprintDateValue(undefined)).toBe("");
});

it("keeps calendar dates identical when written in one time zone or DST midnight and read in any other zone (7-9)", () => {
  const previous = process.env.TZ;
  try {
    const zones = [
      "Etc/GMT+12",
      "America/Los_Angeles",
      "America/Havana",
      "UTC",
      "Europe/Istanbul",
      "Asia/Tokyo",
      "Pacific/Auckland",
      "Pacific/Kiritimati",
    ];
    for (const writerZone of ["Asia/Tokyo", "America/Havana", "America/Los_Angeles"]) {
      process.env.TZ = writerZone;
      for (const day of ["1970-01-01", "2026-03-08", "2026-11-01", "2026-12-28", "2027-01-01"]) {
        const saved = sprintDateNumber(day)!;
        expect(saved % 86_400_000, `${writerZone} ${day}`).toBe(0);
        for (const readerZone of zones) {
          process.env.TZ = readerZone;
          expect(sprintDateValue(saved), `${writerZone}->${readerZone} ${day}`).toBe(day);
        }
        process.env.TZ = writerZone;
      }
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

it("shows a valid epoch-zero sprint start in the selected sprint summary", () => {
  const project = {
    environmentId: "local",
    projectId: "project",
    cwd: "/project",
  } as SprintProjectRef;
  const board = {
    sprints: [
      { id: "s", name: "Epoch", state: "planned", revision: 1, projects: [project], startsAt: 0 },
    ],
    sources: [],
    planning: new Map(),
    machines: [],
    supported: false,
    loading: false,
    syncErrors: [],
    lifecycleIssue: () => undefined,
  } as unknown as SprintBoardController;
  const html = renderToStaticMarkup(
    createElement(SprintManagement, {
      board,
      projects: [project],
      selectedId: "s",
      onSelect: () => {},
    }),
  );
  expect(html).toContain(formatDate(0, { dateStyle: "medium", timeZone: "UTC" }));
});

it("displays a legacy UTC-midnight start on its UTC day and a local start on its local day", () => {
  const previous = process.env.TZ;
  const project = {
    environmentId: "local",
    projectId: "project",
    cwd: "/project",
  } as SprintProjectRef;
  try {
    // In Los Angeles the legacy instant is still Oct 25 locally; it must read as Oct 26.
    process.env.TZ = "America/Los_Angeles";
    const board = {
      sprints: [
        {
          id: "s",
          name: "Dated",
          state: "planned",
          revision: 1,
          projects: [project],
          startsAt: Date.parse("2026-10-26T00:00:00.000Z"),
          endsAt: new Date(2026, 9, 26).getTime(),
        },
      ],
      sources: [],
      planning: new Map(),
      machines: [],
      supported: false,
      loading: false,
      syncErrors: [],
      lifecycleIssue: () => undefined,
    } as unknown as SprintBoardController;
    const html = renderToStaticMarkup(
      createElement(SprintManagement, {
        board,
        projects: [project],
        selectedId: "s",
        onSelect: () => {},
      }),
    );
    expect(html.split("Oct 26, 2026").length - 1).toBe(2);
    expect(html).not.toContain("Oct 25, 2026");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

it("keeps a long sprint goal collapsed while preserving all of its content", () => {
  const goal = "A long sprint objective. ".repeat(135);
  const html = renderToStaticMarkup(createElement(SprintGoalDescription, { goal }));
  expect(html).toContain("<details");
  expect(html).not.toContain("<details open");
  expect(html).toContain("<summary");
  expect(html).toContain(goal);
  expect(html).toContain('tabindex="0"');
  const shortGoal = renderToStaticMarkup(
    createElement(SprintGoalDescription, { goal: "Ship the first flow." }),
  );
  expect(shortGoal).not.toContain("<details");
  expect(shortGoal).toContain("Ship the first flow.");
});

it("groups active sprints before history and offers the status filter when states differ", () => {
  const project = {
    environmentId: "local",
    projectId: "project",
    cwd: "/project",
    name: "alpha",
  } as SprintProjectRef;
  const make = (states: string[]) =>
    ({
      sprints: states.map((state, index) => ({
        id: `s${index}`,
        name: `Sprint ${index + 1}`,
        state,
        revision: 1,
        projects: [project],
      })),
      sources: [],
      planning: new Map(),
      machines: [],
      supported: false,
      loading: false,
      syncErrors: [],
      lifecycleIssue: () => undefined,
    }) as unknown as SprintBoardController;
  const render = (states: string[]) =>
    renderToStaticMarkup(
      createElement(SprintList, {
        rows: make(states).sprints,
        accessible: new Set(['["local","project"]']),
        onSelect: () => {},
      }),
    );
  const mixed = render(["completed", "active"]);
  expect(mixed).toContain("Sprint 1");
  expect(mixed).toContain('data-sprint-state="active"');
  expect(mixed).toContain('data-sprint-state="completed"');
  expect(mixed.indexOf('data-sprint-state="active"')).toBeLessThan(
    mixed.indexOf('data-sprint-state="completed"'),
  );
  expect(mixed).toContain("Sprint status");
  expect(render(["planned", "planned"])).not.toContain("Sprint status");
});

const pageBoard = (state: string) =>
  ({
    sprints: [
      {
        id: "s",
        name: "Sprint 12",
        state,
        revision: 1,
        projects: [
          { environmentId: "local", projectId: "project", cwd: "/project", name: "alpha" },
        ],
      },
    ],
    sources: [],
    planning: new Map(),
    machines: [],
    supported: false,
    loading: false,
    syncErrors: [],
    lifecycleIssue: () => undefined,
  }) as unknown as SprintBoardController;
const pageProject = {
  environmentId: "local",
  projectId: "project",
  cwd: "/project",
  name: "alpha",
} as SprintProjectRef;
const renderPage = (state: string, selectedId = "s") =>
  renderToStaticMarkup(
    createElement(SprintManagement, {
      board: pageBoard(state),
      projects: [pageProject],
      selectedId,
      onSelect: () => {},
    }),
  );

it("shows the sprint lifecycle action and direct editing only when eligible", () => {
  const planned = renderPage("planned");
  expect(planned).toContain("Start sprint");
  expect(planned).not.toContain("Complete sprint");
  expect(planned).toContain("More actions");
  expect(planned).toContain("Edit sprint");
  expect(planned).not.toContain("Archive sprint");
  expect(renderPage("active")).toContain("Complete sprint");
  const completed = renderPage("completed");
  expect(completed).not.toContain("Start sprint");
  expect(completed).not.toContain("Complete sprint");
  expect(completed).not.toContain("Edit sprint");
});

it("shows the sprint list with a New sprint button and no server bar", () => {
  const html = renderPage("planned", "");
  expect(html).toContain("New sprint");
  expect(html).not.toContain("Sprint server");
});

it("replaces the toolbar action with one illustrated start only for an empty catalog", () => {
  const render = (projectKey?: string) =>
    renderToStaticMarkup(
      createElement(SprintManagement, {
        board: { ...pageBoard("planned"), supported: true, sprints: [] },
        projects: [pageProject],
        selectedId: "",
        projectKey,
        onSelect: () => {},
      }),
    );
  expect(render()).toContain('data-work-start="sprint"');
  expect(render().match(/>New sprint</g)).toHaveLength(1);
  expect(render("project")).not.toContain("data-work-start");
  expect(render("project")).toContain("No sprints match these filters.");
});

it("renders Host-narrowed partial sprints in read-only mode without management actions (7-1)", () => {
  const html = renderToStaticMarkup(
    createElement(SprintManagement, {
      board: {
        ...pageBoard("planned"),
        sprints: [
          {
            id: "s",
            name: "Partial Sprint",
            state: "planned",
            revision: 1,
            createdAt: 1,
            updatedAt: 1,
            capacityPoints: null,
            projectCapacities: {},
            projects: [pageProject],
            partial: true,
          },
        ],
      },
      projects: [pageProject],
      selectedId: "s",
      onSelect: () => {},
    }),
  );
  expect(html).toContain("Partial Sprint");
  expect(html).toContain("Only accessible projects are shown.");
  expect(html).not.toContain("Start sprint");
  expect(html).not.toContain("Edit sprint");
});

it("recovers from concurrent edit revision conflict via Reload latest, offers Archive on planned sprints, and clears action errors across navigation (7-7, 7-17, 7-19)", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    const sprintV1: HostSprint = {
      id: "s1",
      name: "Sprint V1",
      state: "planned",
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
      projects: [pageProject],
      capacityPoints: null,
      projectCapacities: {},
    };
    const sprintV2: HostSprint = { ...sprintV1, name: "Sprint V2", revision: 2 };
    const sprintOther: HostSprint = { ...sprintV1, id: "s2", name: "Sprint 2" };
    const sentRevisions: number[] = [];
    const onSelect = vi.fn();
    const command = vi.fn().mockRejectedValue(new Error("Host rejected request: Sprint 1 failed"));
    const makeBoard = (sprints: HostSprint[]) =>
      ({
        supported: false,
        sprints,
        sources: [],
        planning: new Map(),
        tasks: [],
        allowedProjects: [pageProject],
        taskRef: () => undefined,
        machines: [],
        loading: false,
        initialLoading: false,
        error: null,
        syncErrors: [],
        syncFailures: {},
        coordinatorEnvironmentId: "local",
        setCoordinatorEnvironmentId: vi.fn(),
        lifecycleIssue: () => null,
        command,
        update: vi.fn(async (s: HostSprint) => {
          sentRevisions.push(s.revision);
          if (s.revision !== 2)
            throw new Error("Host rejected request: Sprint changed; refresh before saving.");
          return { ...s, revision: 3 };
        }),
      }) as unknown as SprintBoardController;

    const renderDom = (sprints: HostSprint[], selectedId = "s1") =>
      act(async () =>
        root.render(
          createElement(SprintManagement, {
            board: makeBoard(sprints),
            projects: [pageProject],
            selectedId,
            onSelect,
          }),
        ),
      );

    await renderDom([sprintV1, sprintOther], "s1");

    // 7-17: Planned sprint offers Archive sprint in More actions.
    const moreBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="More actions"]',
    )!;
    await act(async () => moreBtn.click());
    expect(document.body.textContent).toContain("Archive sprint");
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    // 7-19: Action error on s1 clears when switching to s2.
    const startBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Start sprint",
    )!;
    await act(async () => startBtn.click());
    expect(container.textContent).toContain("Sprint 1 failed");
    await renderDom([sprintV1, sprintOther], "s2");
    expect(container.textContent).not.toContain("Sprint 1 failed");

    // 7-7: Concurrent edit conflict offers Reload latest and saves with rev 2 + passes saved sprint to onSelect (7-6).
    await renderDom([sprintV1, sprintOther], "s1");
    const editBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Edit sprint",
    )!;
    await act(async () => editBtn.click());
    await renderDom([sprintV2, sprintOther], "s1");
    expect(document.body.textContent).toContain("This sprint changed since you opened it.");
    const reloadBtn = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Reload latest",
    )!;
    await act(async () => reloadBtn.click());
    const form = document.querySelector("form.sprint-form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(sentRevisions).toEqual([2]);
    expect(onSelect).toHaveBeenCalledWith("s1", expect.objectContaining({ id: "s1", revision: 3 }));
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
