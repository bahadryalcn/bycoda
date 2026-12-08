// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { projectKey } from "../../../shared/lib/paths";
import { saveTabGroupLabel } from "../../workspace/model/tabGroups";
import {
  inboxNotificationProject,
  inboxNotificationProjectId,
  rememberInboxNotificationProjects,
  knownNotificationProject,
  sessionNotificationProject,
  knownNotificationProjectSelection,
  loadNotificationProjects,
  rememberNotificationProjects,
  subscribeNotificationProjects,
  notificationProjectsSnapshot,
  notificationProjectsViewSnapshot,
  knownNotificationProjectSelectionFrom,
  type NotificationProject,
} from "./notificationProjects";

beforeEach(() => localStorage.clear());

it("gives chats without a project a stable notification subject", () => {
  expect(knownNotificationProject("~")).toBeUndefined();
  expect(sessionNotificationProject("~")).toMatchObject({
    id: "bycoda-projectless-sessions",
    name: "Standalone chats",
  });
  expect(sessionNotificationProject("/work/app")).toEqual(knownNotificationProject("/work/app"));
});

it("reads labels once per inbox batch and never for local notification IDs", () => {
  const item = { provider: "github", repo: "acme/app", url: "", projectPath: "/work/app" } as const;
  saveTabGroupLabel(item.projectPath, "My app");
  const storage = localStorage;
  const get = vi.fn((key: string) => storage.getItem(key));
  vi.stubGlobal("localStorage", { getItem: get, setItem: storage.setItem.bind(storage) });
  const labelReads = () => get.mock.calls.filter(([key]) => key === "bycoda:tab-group:labels");
  try {
    inboxNotificationProject(item);
    get.mockClear();
    expect(inboxNotificationProjectId(item)).toBe("local:/work/app");
    expect(labelReads()).toHaveLength(0);
    rememberInboxNotificationProjects(Array(100).fill(item));
    expect(labelReads()).toHaveLength(1);
    expect(loadNotificationProjects()).toContainEqual(expect.objectContaining({ name: "My app" }));
  } finally {
    vi.unstubAllGlobals();
  }
});

it("prefers current rail labels over cached folder and repository names", () => {
  const path = "G:/Projects/upstream";
  const repository = inboxNotificationProject({
    provider: "github",
    repo: "acme/upstream",
    url: "https://github.com/acme/upstream",
    projectPath: path,
  });
  rememberNotificationProjects([repository]);
  saveTabGroupLabel(projectKey(path), "bycoda");
  expect(knownNotificationProject("g:\\projects\\upstream")?.name).toBe("bycoda");
  expect(knownNotificationProjectSelection([path]).projects[0].name).toBe("bycoda");
  rememberNotificationProjects([{ ...repository, name: "bycoda" }]);
  expect(
    inboxNotificationProject({
      provider: "github",
      repo: "acme/upstream",
      url: "https://github.com/acme/upstream",
      projectPath: path,
    }).name,
  ).toBe("bycoda");
  saveTabGroupLabel(projectKey(path), "");
  expect(knownNotificationProject(path)?.name).toBe("upstream");
});

it("invalidates open notification views on project renames", () => {
  const before = notificationProjectsSnapshot();
  let changes = 0;
  const stop = subscribeNotificationProjects(() => changes++);
  saveTabGroupLabel(projectKey("/work/app"), "bycoda");
  expect(changes).toBe(1);
  expect(notificationProjectsSnapshot()).not.toBe(before);
  stop();
  saveTabGroupLabel(projectKey("/work/app"), "renamed");
  expect(changes).toBe(1);
});

it("groups Jira notification preferences by site and stable project ID", () => {
  const item = {
    provider: "jira" as const,
    repo: "ENG",
    teamId: "10000",
    teamName: "Engineering",
    url: "https://acme.atlassian.net/browse/ENG-42",
  };
  const project = inboxNotificationProject(item);
  expect(project).toEqual({
    id: "jira:acme.atlassian.net:project:10000",
    name: "Engineering",
    detail: "Jira · acme.atlassian.net",
    kind: "jira",
    paths: [],
  });
  expect(
    inboxNotificationProject({
      ...item,
      repo: "RENAMED",
      url: "https://acme.atlassian.net/browse/RENAMED-1",
    }).id,
  ).toBe(project.id);
  expect(
    inboxNotificationProject({ ...item, url: "https://other.atlassian.net/browse/ENG-42" }).id,
  ).not.toBe(project.id);
  rememberNotificationProjects([project]);
  expect(loadNotificationProjects()).toContainEqual(project);
});

it("derives local notification identity immediately from the normalized path", () => {
  expect(knownNotificationProject("C:/Work/App")).toEqual({
    id: "local:c:/work/app",
    name: "App",
    detail: "C:/Work/App",
    kind: "local",
    paths: ["C:/Work/App"],
  });
  expect(knownNotificationProject("c:\\work\\app")?.id).toBe("local:c:/work/app");
});

it("keeps separate checkout and worktree paths as separate projects", () => {
  const selection = knownNotificationProjectSelection(["/work/app", "/work/app-review"]);
  expect(selection.projects.map((project) => project.id)).toEqual([
    "local:/work/app",
    "local:/work/app-review",
  ]);
});

it("includes requested paths and provider-only catalog projects", () => {
  rememberNotificationProjects([
    {
      id: "linear:project:roadmap",
      name: "Roadmap",
      detail: "Linear",
      kind: "linear",
      paths: [],
    },
    {
      id: "local:/old/path",
      name: "old",
      detail: "/old/path",
      kind: "local",
      paths: ["/old/path"],
    },
  ]);
  expect(
    knownNotificationProjectSelection(["/work/app"]).projects.map((project) => project.id),
  ).toEqual(["linear:project:roadmap", "local:/work/app"]);
});

it("joins a large catalog with one scan of its stored paths", () => {
  const paths = Array.from({ length: 64 }, (_, index) => `/work/project-${index}`);
  const readPaths = vi.fn((path: string) => [path]);
  const stored: NotificationProject[] = paths.map((path, index) => ({
    id: `repository-${index}`,
    name: "Cached name",
    detail: path,
    kind: "repository",
    get paths() {
      return readPaths(path);
    },
  }));
  const projects = knownNotificationProjectSelectionFrom(paths, stored, {
    [projectKey(paths[0])]: "Current name",
  }).projects;
  expect(projects.map((project) => project.id)).toEqual(stored.map((project) => project.id));
  expect(projects[0].name).toBe("Current name");
  // One catalog read and one copy of the matches returned to the caller.
  expect(readPaths.mock.calls.length).toBeLessThanOrEqual(2 * paths.length);
});

it("preserves first-match precedence when catalog paths overlap", () => {
  const path = "G:/Projects/App";
  const first: NotificationProject = {
    id: "first",
    name: "First catalog entry",
    detail: "Repository",
    kind: "repository",
    paths: [path],
  };
  const second = { ...first, id: "second", name: "Second catalog entry" };
  expect(
    knownNotificationProjectSelectionFrom(["g:\\projects\\app"], [first, second], {
      [projectKey(path)]: "Rail name",
    }).projects,
  ).toEqual([{ ...first, name: "Rail name" }, second]);
});

it("uses the same local ID when Inbox enriches a path with repository metadata", () => {
  const project = inboxNotificationProject({
    provider: "github",
    repo: "acme/app",
    url: "https://github.com/acme/app/pull/5",
    projectPath: "/work/app",
  });
  expect(project).toMatchObject({
    id: "local:/work/app",
    name: "app",
    kind: "repository",
  });
  rememberNotificationProjects([project]);
  expect(knownNotificationProject("/work/app")).toEqual(project);
});

it("keeps provider-only repository and Linear identities", () => {
  expect(
    inboxNotificationProject({
      provider: "github",
      repo: "Acme/App",
      url: "git@github.com:Acme/App.git",
    }).id,
  ).toBe("repository:github.com/acme/app");
  expect(
    inboxNotificationProject({
      provider: "linear",
      repo: "PROD",
      url: "https://linear.app/acme/issue/PROD-1",
      projectId: "launch",
      projectName: "Launch",
      teamId: "product",
      teamName: "Product",
    }).id,
  ).toBe("linear:project:launch");
});

it("uses a new catalog version so old Git-derived path mappings are ignored", () => {
  localStorage.setItem(
    "bycoda.notificationProjects.v1",
    JSON.stringify([
      {
        id: "repository:github.com/old/app",
        name: "old/app",
        detail: "github.com",
        kind: "repository",
        paths: ["/work/app"],
      },
    ]),
  );
  expect(loadNotificationProjects()).toEqual([]);
  expect(knownNotificationProject("/work/app")?.id).toBe("local:/work/app");
});

it("serves a stable catalog view that follows catalog and label writers and selects like the store reader", () => {
  const path = "G:/Projects/upstream";
  const first = notificationProjectsViewSnapshot();
  expect(notificationProjectsViewSnapshot()).toBe(first);
  const listener = vi.fn();
  const unsubscribe = subscribeNotificationProjects(listener);
  try {
    rememberNotificationProjects([
      inboxNotificationProject({
        provider: "github",
        repo: "acme/upstream",
        url: "https://github.com/acme/upstream",
        projectPath: path,
      }),
    ]);
    saveTabGroupLabel(projectKey(path), "bycoda");
    expect(listener).toHaveBeenCalled();
    const next = notificationProjectsViewSnapshot();
    expect(next).not.toBe(first);
    expect(notificationProjectsViewSnapshot()).toBe(next);
    expect(knownNotificationProjectSelectionFrom([path], next.catalog, next.labels)).toEqual(
      knownNotificationProjectSelection([path]),
    );
  } finally {
    unsubscribe();
  }
});
