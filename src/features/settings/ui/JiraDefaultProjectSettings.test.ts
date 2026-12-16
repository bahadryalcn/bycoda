// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JiraDefaultProjectSettings } from "./JiraDefaultProjectSettings";
import {
  JIRA_DEFAULT_PROJECTS_KEY,
  readJiraDefaultProjects,
  saveJiraDefaultProject,
} from "../../inbox/public/jiraDefaultProjects";

vi.mock("../../projects/public/recents", () => ({
  useRecents: () =>
    ["remote://studio-env/srv/shop", "/work/private", "/work/app"].map((path) => ({
      path,
      openedAt: 1,
    })),
}));
vi.mock("../../group-lock/public/useGroupLock", () => ({
  useLockSnapshot: () => ({
    lockedGroupIds: new Set(["private"]),
    lockedProjectKeys: new Set(["/work/private"]),
  }),
}));
vi.mock("../../../shared/ui/SearchableSelect", () => ({
  SearchableSelect: ({
    label,
    value,
    disabled,
    options,
    onChange,
  }: {
    label: string;
    value: string;
    disabled: boolean;
    options: {
      value: string;
      label: string;
      icon?: unknown;
      meta?: string;
      group?: string;
    }[];
    onChange: (path: string) => void;
  }) =>
    createElement(
      "button",
      {
        "data-picker": "true",
        "data-options": JSON.stringify(
          options.slice(1).map(({ icon, ...rest }) => ({ ...rest, hasIcon: Boolean(icon) })),
        ),
        "aria-label": label,
        disabled,
        onClick: () => onChange("/work/app"),
      },
      value || "inherit",
    ),
}));
let root: Root;
let container: HTMLDivElement;
const props = {
  projects: [{ id: "100", key: "ENG", name: "Engineering" }],
  boards: [{ id: 7, name: "Work", kind: "kanban" as const }],
  disabled: false,
};
async function expandOverrides() {
  const summary = container.querySelector<HTMLElement>('summary[aria-expanded="false"]');
  expect(summary).not.toBeNull();
  await act(async () => summary!.click());
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("persists global, project and board settings and renders them after reopening", async () => {
  await act(async () => root.render(createElement(JiraDefaultProjectSettings, props)));
  await expandOverrides();
  const pickers = [...container.querySelectorAll<HTMLButtonElement>("button[data-picker]")];
  expect(pickers).toHaveLength(3);
  for (const picker of pickers) await act(async () => picker.click());
  expect(readJiraDefaultProjects()).toMatchObject({
    global: "/work/app",
    projects: { "100": "/work/app" },
    boards: { "7": "/work/app" },
  });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(createElement(JiraDefaultProjectSettings, props)));
  await expandOverrides();
  expect(
    [...container.querySelectorAll("button[data-picker]")].map((picker) => picker.textContent),
  ).toEqual(["/work/app", "/work/app", "/work/app"]);
  await act(async () => saveJiraDefaultProject("global", "", "/sibling"));
  expect(container.querySelector("button[data-picker]")?.textContent).toBe("/sibling");
});

it("groups folders by computer with readable paths and never names a locked one", async () => {
  saveJiraDefaultProject("boards", "7", "/work/private");
  await act(async () => root.render(createElement(JiraDefaultProjectSettings, props)));
  await expandOverrides();
  const options = (index: number) =>
    JSON.parse(
      container.querySelectorAll<HTMLElement>("button[data-picker]")[index]!.dataset.options!,
    );
  expect(options(0)).toEqual([
    { value: "/work/app", label: "app", meta: "/work", group: "This computer", hasIcon: true },
    expect.objectContaining({
      value: "remote://studio-env/srv/shop",
      label: "shop",
      meta: "/srv",
      group: expect.stringContaining("Remote computer"),
      hasIcon: true,
    }),
  ]);
  expect(options(2)).toContainEqual({
    value: "/work/private",
    label: "Unavailable",
    hasIcon: false,
  });
  expect(JSON.stringify(options(2))).not.toContain('"label":"private"');
});

it("blocks edits when settings are unreadable and recovers after sibling repair", async () => {
  localStorage.setItem(JIRA_DEFAULT_PROJECTS_KEY, "{broken");
  await act(async () => root.render(createElement(JiraDefaultProjectSettings, props)));
  expect(container.textContent).toContain("Saved Jira working folders are unavailable.");
  expect(container.querySelectorAll("button[data-picker]")).toHaveLength(0);
  await act(async () => {
    localStorage.removeItem(JIRA_DEFAULT_PROJECTS_KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: JIRA_DEFAULT_PROJECTS_KEY }));
  });
  await expandOverrides();
  expect(container.querySelectorAll("button[data-picker]")).toHaveLength(3);
});
