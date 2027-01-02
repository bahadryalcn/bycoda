// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { openCrewsPageAt } from "../../model/crewsPage";
import { CrewsPage } from "./CrewsPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const crews = vi.hoisted(() => ({
  issue: undefined as undefined | "turned-off" | "offline",
  definitions: [{ id: "d1", name: "Crew One" }] as unknown[],
  agents: [{ id: "a1" }] as unknown[],
  runs: [] as unknown[],
}));
const managed = vi.hoisted(() => vi.fn());
const library = vi.hoisted(() => vi.fn());
const board = vi.hoisted(() => vi.fn());
const readCrews = vi.hoisted(() => vi.fn());
const lockedProjects = vi.hoisted(() => new Set<string>());

vi.mock("../../model/crewClient", () => ({
  useProjectCrews: (cwd: string, enabled = true) => {
    if (enabled) readCrews(cwd);
    return {
      isSuccess: true,
      connectionIssue: crews.issue && {
        machineName: "Harbor",
        issue: { reason: crews.issue, retrying: false },
      },
      data:
        crews.issue === "turned-off"
          ? undefined
          : {
              modelPoolsSupported: true,
              taskExecutionSupported: true,
              machine: { id: "host", name: "Fixture computer" },
              project: { id: cwd, name: "Fixture project" },
              definitions: crews.definitions,
              agents: crews.agents,
              runs: crews.runs,
            },
    };
  },
}));
vi.mock("../../../group-lock/public/useGroupLock", () => ({
  useLockSnapshot: () => ({ lockedProjectKeys: lockedProjects }),
}));
vi.mock("./useCrewsPageScope", () => ({
  useCrewsPageScope: (cwd: string) => ({
    cwd,
    machines: [
      { id: "host", name: "Fixture computer", endpoint: "http://host" },
      { id: "other", name: "Other computer", endpoint: "http://other" },
    ],
    machineId: "host",
    pending: false,
    failure: null,
    choose: vi.fn(),
  }),
}));
vi.mock("../../../tasks/public/workBoard", () => ({ openWorkBoardAt: board }));
vi.mock("../CrewDialogHost", () => ({ CrewDialogHost: () => null }));
vi.mock("../CrewLibrary", () => ({
  CrewLibrary: (props: { newMemberOpen: boolean }) => {
    library(props.newMemberOpen);
    return createElement("div", null, "members-body");
  },
}));
vi.mock("../CrewSessions", () => ({
  CrewManagementDialog: (props: {
    definitionId?: string;
    initialRunId?: string;
    onClose: () => void;
  }) => {
    managed(props);
    return createElement("button", { "data-close": "", onClick: props.onClose }, "work-dialog");
  },
}));
vi.mock("./CrewsActive", () => ({
  CrewsActive: () => createElement("div", null, "elsewhere-body"),
}));
vi.mock("./CrewsTeams", () => ({ CrewsTeams: () => createElement("div", null, "teams-body") }));

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLElement | undefined;
function mount(embedded = false) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(CrewsPage, { cwd: "/p", embedded })));
  return host;
}
const tabs = () => [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
const button = (page: HTMLElement, label: string) =>
  [...page.querySelectorAll("button")].find((item) => item.textContent === label);
const headerAction = (page: HTMLElement) =>
  [...page.querySelectorAll("button")].find((item) =>
    ["New crew", "New member"].includes(item.textContent ?? ""),
  )!;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  crews.definitions = [{ id: "d1", name: "Crew One" }];
  crews.agents = [{ id: "a1" }];
  crews.runs = [];
  crews.issue = undefined;
  lockedProjects.clear();
  vi.clearAllMocks();
});

it.each(["turned-off", "offline"] as const)(
  "explains %s instead of an infinite crew skeleton or unmarked cached rows",
  (issue) => {
    crews.issue = issue;
    const page = mount(true);
    expect(page.querySelector('[aria-label="Loading crews…"]')).toBeNull();
    expect(page.textContent).toContain("Harbor");
    expect(page.textContent?.includes("teams-body")).toBe(issue === "offline");
  },
);

it("identifies the scoped project and machine inside Workflows", () => {
  const page = mount(true);
  expect(page.textContent).toContain("Fixture project");
  expect(page.textContent).toContain("Fixture computer");
});

it("shows Teams and Members tabs with counts and no overview strip", () => {
  const page = mount();
  expect(tabs()).toEqual(["Teams1", "Members1"]);
  expect(page.querySelector('[role="group"][aria-label="Crews overview"]')).toBeNull();
});

it("lands on Teams even when a run needs the owner", () => {
  crews.runs = [
    {
      id: "r1",
      status: "active",
      definition: { id: "d1" },
      messages: [{ id: "m", text: "Pick one", resolvedAt: undefined }],
      tasks: [],
      assignments: [],
    },
  ];
  const page = mount();
  expect(page.textContent).toContain("teams-body");
});

it("offers one primary header action that follows the tab", () => {
  const page = mount();
  expect(headerAction(page).textContent).toBe("New crew");
  expect(headerAction(page).getAttribute("data-button-variant")).toBe("primary");
  act(() => openCrewsPageAt({ tab: "members" }));
  expect(headerAction(page).textContent).toBe("New member");
  expect(page.querySelectorAll('button[data-button-variant="primary"]')).toHaveLength(1);
});

it("leaves creation to the illustrated empty state when there are no teams or members", () => {
  crews.definitions = [];
  crews.agents = [];
  const page = mount();
  expect(tabs()).toEqual(["Teams", "Members"]);
  expect(headerAction(page)).toBeUndefined();
  act(() => openCrewsPageAt({ tab: "members" }));
  expect(headerAction(page)).toBeUndefined();
});

it("asks the Members tab for its new-member dialog from the header", () => {
  const page = mount();
  act(() => openCrewsPageAt({ tab: "members" }));
  expect(library).toHaveBeenLastCalledWith(false);
  act(() => headerAction(page).click());
  expect(library).toHaveBeenLastCalledWith(true);
});

it("opens all crew work on the Work board from the header", () => {
  const page = mount();
  act(() => button(page, "View team work")!.click());
  expect(board).toHaveBeenCalledWith({ source: "crew" });
});

it("opens a requested run in the crew work dialog over the page", () => {
  const page = mount();
  act(() => openCrewsPageAt({ definitionId: "d9", runId: "r9" }));
  expect(page.textContent).toContain("teams-body");
  expect(managed).toHaveBeenLastCalledWith(
    expect.objectContaining({ definitionId: "d9", initialRunId: "r9", presentation: "sheet" }),
  );
  act(() => button(page, "work-dialog")!.click());
  expect(page.textContent).not.toContain("work-dialog");
});

it("opens work in its owning project while keeping the current Teams page", () => {
  const page = mount();
  act(() => openCrewsPageAt({ cwd: "/other", definitionId: "d1", runId: "r1" }));
  expect(page.textContent).toContain("teams-body");
  expect(managed).toHaveBeenLastCalledWith(
    expect.objectContaining({
      cwd: "/other",
      definitionId: "d1",
      initialRunId: "r1",
      state: expect.objectContaining({
        data: expect.objectContaining({ project: expect.objectContaining({ id: "/other" }) }),
      }),
    }),
  );
});

it("does not load a linked run in a locked project", () => {
  lockedProjects.add("/other");
  const page = mount();
  act(() => openCrewsPageAt({ cwd: "/other", runId: "r1" }));
  expect(page.textContent).toContain("teams-body");
  expect(managed).not.toHaveBeenCalled();
  expect(readCrews).not.toHaveBeenCalledWith("/other");
});

it("retires an open run when its project is locked", () => {
  const page = mount();
  act(() => openCrewsPageAt({ cwd: "/other", runId: "r1" }));
  expect(page.textContent).toContain("work-dialog");
  readCrews.mockClear();

  lockedProjects.add("/other");
  act(() => root!.render(createElement(CrewsPage, { cwd: "/p" })));
  expect(page.textContent).not.toContain("work-dialog");
  expect(readCrews).not.toHaveBeenCalledWith("/other");

  lockedProjects.clear();
  act(() => root!.render(createElement(CrewsPage, { cwd: "/p" })));
  expect(page.textContent).not.toContain("work-dialog");
});

it("shows work in other projects on the Teams tab", () => {
  const page = mount();
  expect(page.textContent).toContain("elsewhere-body");
  act(() => openCrewsPageAt({ tab: "members" }));
  expect(page.textContent).not.toContain("elsewhere-body");
});

it.each([false, true])(
  "reserves Mod+K for standalone Crews and keeps Quick jump available (embedded %s)",
  (embedded) => {
    crews.definitions = [];
    crews.agents = [];
    const page = mount(embedded);
    const shortcut = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    act(() => {
      page.dispatchEvent(shortcut);
    });
    expect(shortcut.defaultPrevented).toBe(!embedded);
    if (embedded) act(() => button(page, "Quick jump")!.click());
    expect(document.querySelectorAll("[data-crews-command-dialog]")).toHaveLength(1);
  },
);
