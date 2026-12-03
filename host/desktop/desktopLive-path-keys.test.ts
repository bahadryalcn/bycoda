import { expect, it, vi } from "vitest";
import { DesktopLive } from "./desktopLive";

const calls = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../src/features/sync/model/syncProjectId", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/features/sync/model/syncProjectId")>();
  return {
    ...actual,
    canonicalHostPath: (path: string) => {
      calls.count++;
      return actual.canonicalHostPath(path);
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
