// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetRetainedState } from "../../../shared/hooks/useRetainedState";
import { JiraBoardView } from "./JiraBoardView";
import type { JiraBoardIssue } from "../model/jiraBoard";
import { setLanguagePreference } from "../../../shared/i18n";
import { saveAllowedJiraBoardIds, saveHiddenJiraProjectIds } from "../model/jira";
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
const issue: JiraBoardIssue = {
  provider: "jira",
  kind: "jira",
  id: "1",
  identifier: "ENG-1",
  number: 1,
  title: "Fix login",
  url: "https://acme.atlassian.net/browse/ENG-1",
  state: "Ready",
  statusId: "1",
  stateType: "new",
  updatedAt: "",
  labels: [],
  assignees: [],
  draft: false,
  repo: "ENG",
  teamId: "1",
  teamName: "Engineering",
  projectPath: "",
};
const config = {
  columns: [
    { name: "Ready", statusIds: ["1"] },
    { name: "Working", statusIds: ["3"] },
  ],
  rankFieldId: 10,
  sprints: [
    { id: 21, name: "Sprint 21", state: "active", goal: "Deliver" },
    { id: 22, name: "Sprint 22", state: "future", goal: "" },
  ],
};
let root: Root;
let container: HTMLDivElement;
const changed = vi.fn();
beforeEach(async () => {
  resetRetainedState();
  localStorage.clear();
  saveAllowedJiraBoardIds([7]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await setLanguagePreference("en");
  changed.mockReset();
  invoke.mockReset();
  invoke.mockImplementation(async (command, args) => {
    if (command === "jira_list_boards") return [{ id: 7, name: "Engineering", kind: "scrum" }];
    if (command === "jira_board_configuration") return config;
    if (command === "jira_board_issues")
      return { issues: args.scope === "sprint" ? [] : [issue], nextPageToken: null };
    if (command === "jira_issue_transitions")
      return [{ id: "31", name: "Start work", statusId: "3", requiresFields: false }];
    return null;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(JiraBoardView, { revision: 0, onSelect: vi.fn(), onChanged: changed }),
    ),
  );
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  localStorage.clear();
});
async function click(text: string) {
  const named = (b: HTMLElement) => b.textContent === text || b.getAttribute("aria-label") === text;
  // Menu choices (rendered in a popup layer) win over board buttons with the same name.
  const button =
    [...document.body.querySelectorAll<HTMLElement>("[role^='menuitem']")].find(named) ??
    [...container.querySelectorAll<HTMLElement>("button")].find(named) ??
    // Sprint groups are Disclosures: the summary row starts with the group name.
    [...container.querySelectorAll<HTMLElement>("summary")].find((s) =>
      s.textContent?.startsWith(text),
    );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
it("names the status on backlog cards only; a kanban column already is the status", () => {
  const card = () => container.querySelector("article")!.textContent;
  expect(card()).toContain("ENG-1");
  expect(card()).not.toContain("Ready");
});

it("restores the board mode and search after leaving the board and returning", async () => {
  await click("Backlog & sprints");
  await act(async () => {
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "login");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(JiraBoardView, {
        revision: 0,
        onSelect: vi.fn(),
        onChanged: changed,
      }),
    ),
  );
  expect(container.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe("login");
  expect(
    [...container.querySelectorAll("button")]
      .find((button) => button.textContent === "Backlog & sprints")!
      .getAttribute("aria-selected"),
  ).toBe("true");
});
it("requires board permission and clears a revoked board without fetching it again", async () => {
  invoke.mockClear();
  await act(async () => saveAllowedJiraBoardIds([]));
  expect(container.textContent).not.toContain("ENG-1");
  expect(container.textContent).toContain("Select allowed boards in Settings");
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps the selected board when the refreshed catalogue still includes it", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_list_boards"
      ? Promise.resolve([
          { id: 8, name: "Operations", kind: "scrum" },
          { id: 7, name: "Engineering", kind: "scrum" },
        ])
      : previous(command, args),
  );
  invoke.mockClear();
  await act(async () => saveAllowedJiraBoardIds([7, 8]));
  expect(invoke).toHaveBeenCalledWith("jira_board_configuration", { boardId: 7 });
  expect(invoke).not.toHaveBeenCalledWith("jira_board_configuration", { boardId: 8 });
});

it("keeps Kanban issues visible when Jira does not support the board backlog", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) => {
    if (command === "jira_list_boards")
      return Promise.resolve([{ id: 7, name: "Engineering", kind: "kanban" }]);
    if (command === "jira_board_issues" && args.scope === "backlog")
      return Promise.reject("Backlogs are not supported on this board");
    return previous(command, args);
  });
  await click("Refresh");
  await click("Backlog & sprints");
  expect(container.textContent).toContain("ENG-1");
  // Planning lists the board first; the backlog group reads when it is opened.
  await click("Backlog");
  expect(container.textContent).toContain("ENG-1");
  expect(container.textContent).toContain("Backlog is not enabled for this Jira board");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("falls back to All board issues in Kanban when Backlog is unsupported and retries board errors without calling backlog again", async () => {
  const previous = invoke.getMockImplementation()!;
  let failBoard = false;
  invoke.mockImplementation((command, args) => {
    if (command === "jira_list_boards")
      return Promise.resolve([{ id: 7, name: "Engineering", kind: "kanban" }]);
    if (command === "jira_board_issues" && args.scope === "backlog")
      return Promise.reject("Backlogs are not supported on this board");
    if (command === "jira_board_issues" && args.scope === "board" && failBoard)
      return Promise.reject("Board temporarily unavailable");
    return previous(command, args);
  });

  // Select Backlog from the Kanban Issue scope picker.
  const scopeTrigger = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Issue scope"]')!;
  await act(async () => scopeTrigger().click());
  const backlogOption = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) => option.textContent?.includes("Backlog"),
  )!;
  expect(backlogOption).toBeDefined();
  await act(async () => backlogOption.click());

  // Scope resets to All board issues, cards and capability notice are visible.
  expect(scopeTrigger().textContent).toContain("All board issues");
  expect(container.textContent).toContain("ENG-1");
  expect(container.textContent).toContain("Backlog is not enabled for this Jira board");
  expect(container.querySelector('[role="alert"]')).toBeNull();

  // Refresh does not call jira_board_issues with scope: "backlog" again.
  invoke.mockClear();
  await click("Refresh");
  expect(
    invoke.mock.calls.some(
      ([command, args]) => command === "jira_board_issues" && args?.scope === "backlog",
    ),
  ).toBe(false);
  expect(
    invoke.mock.calls.some(
      ([command, args]) => command === "jira_board_issues" && args?.scope === "board",
    ),
  ).toBe(true);
  expect(scopeTrigger().textContent).toContain("All board issues");

  // If the board fallback itself fails, normal group error + Retry recovers the board.
  failBoard = true;
  await act(async () => scopeTrigger().click());
  const backlogOption2 = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) => option.textContent?.includes("Backlog"),
  )!;
  await act(async () => backlogOption2.click());
  expect(scopeTrigger().textContent).toContain("All board issues");
  expect(container.textContent).toContain("Backlog is not enabled for this Jira board");
  expect(container.textContent).toContain("Board temporarily unavailable");

  failBoard = false;
  invoke.mockClear();
  await click("Retry");
  expect(container.textContent).toContain("ENG-1");
  expect(container.textContent).not.toContain("Board temporarily unavailable");
  expect(
    invoke.mock.calls.some(
      ([command, args]) => command === "jira_board_issues" && args?.scope === "backlog",
    ),
  ).toBe(false);
});

it("falls back to All board issues in Kanban when Retry after a temporary backlog error reports unsupported", async () => {
  const previous = invoke.getMockImplementation()!;
  let backlogAttempts = 0;
  invoke.mockImplementation((command, args) => {
    if (command === "jira_list_boards")
      return Promise.resolve([{ id: 7, name: "Engineering", kind: "kanban" }]);
    if (command === "jira_board_issues" && args.scope === "backlog") {
      backlogAttempts += 1;
      return Promise.reject(
        backlogAttempts === 1
          ? "Temporary gateway error"
          : "Backlogs are not supported on this board",
      );
    }
    return previous(command, args);
  });

  const scopeTrigger = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label^="Issue scope"]')!;
  await act(async () => scopeTrigger().click());
  const backlogOption = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) => option.textContent?.includes("Backlog"),
  )!;
  await act(async () => backlogOption.click());

  expect(scopeTrigger().textContent).toContain("Backlog");
  expect(container.textContent).toContain("Temporary gateway error");

  await click("Retry");
  expect(scopeTrigger().textContent).toContain("All board issues");
  expect(container.textContent).toContain("ENG-1");
  expect(container.textContent).toContain("Backlog is not enabled for this Jira board");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("clears issues when every project is excluded", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_list_projects"
      ? Promise.resolve([{ id: "1", key: "ENG", name: "Engineering" }])
      : previous(command, args),
  );
  invoke.mockClear();
  await act(async () => saveHiddenJiraProjectIds(["1"]));
  expect(container.textContent).not.toContain("ENG-1");
  expect(invoke).not.toHaveBeenCalledWith("jira_board_issues", expect.anything());
});
it("performs a keyboard status move through the real transition ID", async () => {
  expect(container.querySelector('section[aria-label="Ready"]')?.textContent).toContain("ENG-1");
  await click("Move ENG-1");
  await click("Working");
  expect(invoke).toHaveBeenCalledWith("jira_issue_transition", {
    key: "ENG-1",
    transitionId: "31",
  });
  expect(changed).toHaveBeenCalledTimes(1);
});
it("shows active and future sprints and moves backlog issues to the selected sprint", async () => {
  await click("Backlog & sprints");
  // Planning opens the first sprint; collapse it and open the backlog group.
  await click("Sprint 21");
  await click("Backlog");
  await click("Move ENG-1");
  await click("Sprint 21");
  expect(invoke).toHaveBeenCalledWith("jira_board_move", {
    boardId: 7,
    key: "ENG-1",
    target: "sprint",
    sprintId: 21,
    beforeKey: null,
    afterKey: null,
  });
});
it("requires an explicit workflow choice and never posts a required-fields transition", async () => {
  invoke.mockImplementation(async (command) => {
    if (command === "jira_issue_transitions")
      return [
        { id: "41", name: "Resolve", statusId: "3", requiresFields: true },
        { id: "42", name: "Begin", statusId: "3", requiresFields: false },
      ];
    return null;
  });
  await click("Move ENG-1");
  await click("Working");
  expect(container.querySelector<HTMLButtonElement>("button:disabled")?.textContent).toBeTruthy();
  const resolve = [...container.querySelectorAll("button")].find((b) =>
    b.textContent?.startsWith("Resolve"),
  );
  expect(resolve?.disabled || resolve?.getAttribute("aria-disabled") === "true").toBe(true);
  expect(invoke).not.toHaveBeenCalledWith("jira_issue_transition", expect.anything());
  await click("Cancel");
});
it("keeps failed writes visible after reloading the server state", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_issue_transition"
      ? Promise.reject("Permission denied")
      : previous(command, args),
  );
  await click("Move ENG-1");
  await click("Working");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "The Jira request failed.",
  );
  // A short readable reason is shown under the title as written, not behind Details.
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Permission denied");
  expect(container.querySelector('section[aria-label="Ready"]')?.textContent).toContain("ENG-1");
});
it("does not claim an empty sprint after its refresh failed", async () => {
  await click("Backlog & sprints");
  const sprint = () =>
    container.querySelector<HTMLElement>('.jira-board-sprint[aria-label="Sprint 21"]')!;
  expect(sprint().textContent).toContain("Drop issues here");
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues"
      ? Promise.reject(new Error("Sprint unavailable"))
      : previous(command, args),
  );
  await click("Refresh");
  expect(sprint().textContent).toContain("Could not load these issues.");
  expect(sprint().textContent).toContain("Sprint unavailable");
  expect(sprint().textContent).not.toContain("Drop issues here");
  expect(sprint().querySelector('[role="alert"]')).not.toBeNull();
});
it("loads subsequent issue pages and does not duplicate cards", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues"
      ? Promise.resolve({
          issues: args.nextPageToken
            ? [issue, { ...issue, id: "2", identifier: "ENG-2" }]
            : [issue],
          nextPageToken: args.nextPageToken ? null : "next",
        })
      : previous(command, args),
  );
  await click("Refresh");
  const region = container.querySelector(".jira-board-columns")!;
  const list = region.querySelector("[data-continuous-list]")!;
  await act(async () => {
    region.dispatchEvent(new Event("scroll", { bubbles: true }));
    const horizontalWheel = new WheelEvent("wheel", { bubbles: true, deltaY: 90 });
    // Happy DOM's WheelEvent does not copy modifier keys from its init argument.
    Object.defineProperty(horizontalWheel, "shiftKey", { value: true });
    list.dispatchEvent(horizontalWheel);
  });
  expect(invoke).not.toHaveBeenCalledWith(
    "jira_board_issues",
    expect.objectContaining({ nextPageToken: "next" }),
  );
  await act(async () => list.dispatchEvent(new Event("scroll", { bubbles: true })));
  expect(invoke).toHaveBeenCalledWith("jira_board_issues", {
    boardId: 7,
    scope: "board",
    sprintId: null,
    nextPageToken: "next",
    projectIds: null,
  });
  expect(container.querySelectorAll(".jira-board-card")).toHaveLength(2);
});

it("keeps known columns while awaiting issues and reuses configuration across modes", async () => {
  const previous = invoke.getMockImplementation()!;
  let resolvePage!: (page: unknown) => void;
  invoke.mockClear();
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues" && args.scope === "sprint"
      ? new Promise((resolve) => {
          resolvePage = resolve;
        })
      : previous(command, args),
  );
  await click("Backlog & sprints");
  expect(
    container.querySelector('[aria-label="Sprint 21"] [data-jira-cards-loading]'),
  ).not.toBeNull();
  expect(container.querySelector('[aria-label="Backlog"]')).not.toBeNull();
  expect(invoke).not.toHaveBeenCalledWith("jira_board_configuration", expect.anything());
  await act(async () => resolvePage({ issues: [issue], nextPageToken: null }));
  expect(container.querySelector('[aria-label="Sprint 21"] .jira-board-card')).not.toBeNull();
});

it("commits each open planning group without waiting for the rest of the refresh", async () => {
  await click("Backlog & sprints");
  await click("Backlog");
  const previous = invoke.getMockImplementation()!;
  let finishBacklog!: (page: unknown) => void;
  invoke.mockImplementation((command, args) => {
    if (command === "jira_board_issues" && args.scope === "backlog")
      return new Promise((resolve) => {
        finishBacklog = resolve;
      });
    if (command === "jira_board_issues" && args.scope === "sprint")
      return Promise.resolve({
        issues: [{ ...issue, title: "New sprint issue" }],
        nextPageToken: null,
      });
    return previous(command, args);
  });
  await click("Refresh");
  expect(container.querySelector('[aria-label="Sprint 21"]')?.textContent).toContain(
    "New sprint issue",
  );
  expect(container.querySelector('[aria-label="Backlog"]')?.textContent).toContain("Fix login");
  expect(container.textContent).not.toContain("Updates have not been verified.");
  await act(async () => finishBacklog({ issues: [], nextPageToken: null }));
  expect(container.querySelector('[aria-label="Backlog"] .jira-board-card')).toBeNull();
});
it("supports keyboard ranking within a column", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues"
      ? Promise.resolve({
          issues: [issue, { ...issue, id: "2", identifier: "ENG-2" }],
          nextPageToken: null,
        })
      : previous(command, args),
  );
  await click("Refresh");
  await click("Move ENG-1");
  await click("Rank later");
  expect(invoke).toHaveBeenCalledWith("jira_board_move", {
    boardId: 7,
    key: "ENG-1",
    target: "rank",
    sprintId: null,
    beforeKey: null,
    afterKey: "ENG-2",
  });
});

async function showTwoReadyIssues() {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues"
      ? Promise.resolve({
          issues: [issue, { ...issue, id: "2", identifier: "ENG-2" }],
          nextPageToken: null,
        })
      : previous(command, args),
  );
  await click("Refresh");
}
const hint = () => document.querySelector<HTMLElement>(".pointer-drop-hint");
const announcement = () =>
  document.querySelector<HTMLElement>("[data-drag-announcer]")?.textContent ?? "";
const handle = (key: string) =>
  container.querySelector<HTMLElement>(`button[aria-label="Drag ${key}"]`)!;
function pointer(target: Element | Window, type: string, init: PointerEventInit = {}) {
  return act(async () => {
    target.dispatchEvent(
      new PointerEvent(type, { pointerId: 5, bubbles: true, cancelable: true, ...init }),
    );
  });
}
async function dragIssue(key: string, over: () => Element | null) {
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: over });
  await pointer(handle(key), "pointerdown", { button: 0, clientX: 5, clientY: 5 });
  await pointer(handle(key), "pointermove", { clientX: 60, clientY: 60 });
}
afterEach(() => {
  Reflect.deleteProperty(document, "elementFromPoint");
});
const column = (name: string) =>
  container.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
const card = (key: string) =>
  [...container.querySelectorAll<HTMLElement>(".jira-board-card")].find((el) =>
    el.textContent?.includes(key),
  )!;
it("drags an issue over another column with one badge, an inside mark and an announcement", async () => {
  await showTwoReadyIssues();
  await dragIssue("ENG-1", () => column("Working"));
  expect(document.querySelectorAll(".pointer-drop-hint")).toHaveLength(1);
  expect(hint()?.textContent).toBe("ENG-1Move to Working");
  expect(column("Working").getAttribute("data-drop-indicator")).toBe("inside");
  expect(announcement()).toBe("Move to Working");
  expect(container.querySelectorAll("[data-drop-indicator]")).toHaveLength(1);
});
it("marks the card a ranked drop lands before, and refuses the dragged card itself", async () => {
  await showTwoReadyIssues();
  await dragIssue("ENG-1", () => card("ENG-2"));
  expect(hint()?.textContent).toBe("ENG-1Reorder in Ready");
  expect(card("ENG-2").getAttribute("data-drop-indicator")).toBe("before");
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => card("ENG-1"),
  });
  await pointer(handle("ENG-1"), "pointermove", { clientX: 61, clientY: 61 });
  expect(card("ENG-1").getAttribute("data-drop-indicator")).toBeNull();
  expect(hint()?.textContent).toBe("ENG-1Drop on a column");
});
it("cancels on Escape or blur without writing and leaves no badge, mark or grab cursor", async () => {
  await showTwoReadyIssues();
  for (const end of [
    () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })),
    () => window.dispatchEvent(new Event("blur")),
  ]) {
    await dragIssue("ENG-1", () => column("Working"));
    expect(hint()).not.toBeNull();
    await act(async () => {
      end();
    });
    expect(hint()).toBeNull();
    expect(container.querySelector("[data-drop-indicator]")).toBeNull();
    expect(document.documentElement.classList.contains("is-grabbing")).toBe(false);
    expect(announcement()).toContain("Drag cancelled");
    await pointer(handle("ENG-1"), "pointerup", { clientX: 60, clientY: 60 });
  }
  expect(invoke).not.toHaveBeenCalledWith("jira_issue_transition", expect.anything());
  expect(invoke).not.toHaveBeenCalledWith("jira_board_move", expect.anything());
});
it("takes Escape for the drag before a later window listener that would leave the view", async () => {
  await showTwoReadyIssues();
  await dragIssue("ENG-1", () => column("Working"));
  expect(hint()).not.toBeNull();
  // Registered after the drag started, the way the Inbox's own listener may be.
  const seen: boolean[] = [];
  const later = (event: KeyboardEvent) => seen.push(event.defaultPrevented);
  window.addEventListener("keydown", later);
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
  window.removeEventListener("keydown", later);
  expect(seen).toEqual([true]);
  expect(hint()).toBeNull();
  await pointer(handle("ENG-1"), "pointerup", { clientX: 60, clientY: 60 });
});
it("releases over another column through the same transition rule and clears the feedback", async () => {
  await showTwoReadyIssues();
  await dragIssue("ENG-1", () => column("Working"));
  await pointer(handle("ENG-1"), "pointerup", { clientX: 60, clientY: 60 });
  expect(hint()).toBeNull();
  expect(container.querySelector("[data-drop-indicator]")).toBeNull();
  expect(invoke).toHaveBeenCalledWith("jira_issue_transition", {
    key: "ENG-1",
    transitionId: "31",
  });
});
it("clears an open drag when the board unmounts", async () => {
  await showTwoReadyIssues();
  await dragIssue("ENG-1", () => column("Working"));
  expect(hint()).not.toBeNull();
  act(() => root.unmount());
  expect(hint()).toBeNull();
  expect(document.documentElement.classList.contains("is-grabbing")).toBe(false);
  root = createRoot(container);
});

it("rejects a pending board read after board permission is revoked", async () => {
  const loaded = vi.fn();
  await act(async () =>
    root.render(
      createElement(JiraBoardView, {
        revision: 0,
        onSelect: vi.fn(),
        onChanged: changed,
        onIssuesLoaded: loaded,
      }),
    ),
  );
  const previous = invoke.getMockImplementation()!;
  let resolvePage!: (value: unknown) => void;
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues"
      ? new Promise((resolve) => {
          resolvePage = resolve;
        })
      : previous(command, args),
  );
  await click("Refresh");
  expect(resolvePage).toBeDefined();
  await act(async () => saveAllowedJiraBoardIds([]));
  loaded.mockClear();
  await act(async () => resolvePage({ issues: [issue], nextPageToken: null }));
  expect(container.textContent).not.toContain("ENG-1");
  expect(loaded.mock.calls.flat().flat()).not.toContainEqual(issue);
});

it("offers continuation when an empty page still has a cursor", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues"
      ? Promise.resolve(
          args.nextPageToken
            ? { issues: [issue], nextPageToken: null }
            : { issues: [], nextPageToken: "next" },
        )
      : previous(command, args),
  );
  await click("Refresh");
  await click("Load more issues");
  expect(container.textContent).toContain("ENG-1");
});

it("opens an issue after a below-threshold pointer gesture", async () => {
  const select = vi.fn();
  await act(async () =>
    root.render(
      createElement(JiraBoardView, {
        revision: 0,
        onSelect: select,
        onChanged: changed,
      }),
    ),
  );
  const open = container.querySelector<HTMLButtonElement>(".jira-board-card-open")!;
  await pointer(open, "pointerdown", { button: 0, pointerType: "mouse", clientX: 5, clientY: 5 });
  await pointer(open, "pointermove", { pointerType: "mouse", clientX: 7, clientY: 7 });
  await pointer(open, "pointerup", { pointerType: "mouse", clientX: 7, clientY: 7 });
  await act(async () => open.click());
  expect(select).toHaveBeenCalledWith(
    expect.objectContaining({ identifier: "ENG-1", jiraBoardId: 7 }),
  );
  expect(invoke).not.toHaveBeenCalledWith("jira_board_move", expect.anything());
});

it("keeps loaded issues and offers retry after a later page fails", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues"
      ? args.nextPageToken
        ? Promise.reject("Page unavailable")
        : Promise.resolve({ issues: [issue], nextPageToken: "next" })
      : previous(command, args),
  );
  await click("Refresh");
  await click("Load more issues");
  expect(container.textContent).toContain("ENG-1");
  expect(container.textContent).toContain("Could not load these issues.");
  expect(container.textContent).toContain("Page unavailable");
  expect(container.textContent).toContain("Retry");
});

it("leaves touch gestures on the card to scrolling and still opens detail", async () => {
  const select = vi.fn();
  await act(async () =>
    root.render(
      createElement(JiraBoardView, {
        revision: 0,
        onSelect: select,
        onChanged: changed,
      }),
    ),
  );
  const open = container.querySelector<HTMLButtonElement>(".jira-board-card-open")!;
  await pointer(open, "pointerdown", { button: 0, pointerType: "touch", clientX: 5, clientY: 5 });
  await pointer(open, "pointermove", { pointerType: "touch", clientX: 70, clientY: 70 });
  await pointer(open, "pointerup", { pointerType: "touch", clientX: 70, clientY: 70 });
  await act(async () => open.click());
  expect(select).toHaveBeenCalledOnce();
  expect(hint()).toBeNull();
});
it("names the board group and its last verification when a refresh failed over loaded issues", async () => {
  const previous = invoke.getMockImplementation()!;
  invoke.mockImplementation((command, args) =>
    command === "jira_board_issues"
      ? Promise.reject(new Error("Jira unavailable"))
      : previous(command, args),
  );
  await click("Refresh");
  const text = container.textContent ?? "";
  // Which data could not be verified: the group's name, not a generic "data".
  expect(text).toContain("Updates have not been verified.");
  expect(text).not.toContain("Showing last loaded data.");
  expect(text).toContain("Jira unavailable");
});
