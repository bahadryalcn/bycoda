// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { openCrewsPageAt } from "../../model/crewsPage";
import { CrewsPage } from "./CrewsPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const crews = vi.hoisted(() => ({
  definitions: [{ id: "d1", name: "Crew One" }] as unknown[],
  runs: [] as unknown[],
}));
const managed = vi.hoisted(() => vi.fn());
const library = vi.hoisted(() => vi.fn());
const board = vi.hoisted(() => vi.fn());

vi.mock("../../model/crewClient", () => ({
  useProjectCrews: () => ({
    isSuccess: true,
    data: {
      modelPoolsSupported: true,
      taskExecutionSupported: true,
      machine: { id: "host" },
      project: { id: "p" },
      definitions: crews.definitions,
      runs: crews.runs,
    },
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
function mount() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(createElement(CrewsPage, { cwd: "/p" })));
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
  crews.runs = [];
  vi.clearAllMocks();
});

it("has Teams and Members tabs and no Work tab", () => {
  mount();
  expect(tabs()).toEqual(["Teams", "Members"]);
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
    expect.objectContaining({ definitionId: "d9", initialRunId: "r9" }),
  );
  act(() => button(page, "work-dialog")!.click());
  expect(page.textContent).not.toContain("work-dialog");
});

it("shows work in other projects on the Teams tab", () => {
  const page = mount();
  expect(page.textContent).toContain("elsewhere-body");
  act(() => openCrewsPageAt({ tab: "members" }));
  expect(page.textContent).not.toContain("elsewhere-body");
});
