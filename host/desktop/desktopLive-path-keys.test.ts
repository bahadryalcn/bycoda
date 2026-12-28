import { expect, it, vi } from "vitest";
import { DesktopLive } from "./desktopLive";
import { pathKey } from "../../src/shared/lib/paths";

const calls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../domains/projects/work-visibility", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../domains/projects/work-visibility")>();
  return {
    ...actual,
    workFolderKey: (path: string) => {
      calls.count++;
      return actual.workFolderKey(path);
    },
  };
});

/** Directory reads repeat on idle timers; a folder spelling is normalized only once. */
it("normalizes each folder spelling once across directory reads", () => {
  const live = new DesktopLive();
  live.beat({
    clientId: "a",
    sessions: [],
    projectDirectoryRevision: "1",
    projectDirectory: {
      version: 1,
      groups: [],
      excludedPaths: [],
      excludedGroupIds: [],
      projects: [{ cwd: "G:/Projects/app", name: "App" }],
    },
  });
  const rows = [{ id: "a", cwd: "G:\\Projects\\App\\", name: "App" }];
  const first = live.projectDirectory(rows, "host");
  const normalized = calls.count;
  expect(live.projectDirectory(rows, "host")).toEqual(first);
  expect(first.projects.map((project) => project.id)).toEqual(["a"]);
  expect(calls.count).toBe(normalized);
});

/** The desktop reports a hidden folder by its own key, which turns `\\?\` into `//?/`. */
it("keeps a folder hidden when the desktop reports its extended-length spelling", () => {
  const live = new DesktopLive();
  live.beat({
    clientId: "a",
    sessions: [],
    projectDirectoryRevision: "1",
    projectDirectory: {
      version: 1,
      groups: [],
      excludedPaths: [pathKey("\\\\?\\C:\\repo")],
      excludedGroupIds: [],
      projects: [{ cwd: "C:/open", name: "Open" }],
    },
  });
  expect(live.protects(["C:\\repo"])).toBe(true);
  expect(live.protects(["C:\\open"])).toBe(false);
  const rows = [
    { id: "hidden", cwd: "C:\\repo", name: "Hidden" },
    { id: "open", cwd: "C:\\open", name: "Open" },
  ];
  expect(live.projectDirectory(rows, "host").projects.map(({ id }) => id)).toEqual(["open"]);
});
