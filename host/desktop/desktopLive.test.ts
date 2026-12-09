import { describe, expect, it, vi } from "vitest";
import { DesktopLive, DESKTOP_BEAT_STALE_MS, parseDesktopProjectDirectory } from "./desktopLive";
import type {
  DesktopProjectDirectory,
  HostProject,
} from "../../src/features/connections/model/protocol";

describe("privacy-filtered project directory", () => {
  it("lists one entry per folder when legacy rows spell its path differently", () => {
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
    const row = (id: string, cwd: string) => ({ id, cwd, name: "App" });
    const listed = (rows: ReturnType<typeof row>[]) =>
      live.projectDirectory(rows, "host").projects.map((project) => project.id);
    const backslash = row("b-id", "G:\\Projects\\app");
    const slash = row("a-id", "G:/Projects/app");
    expect(listed([backslash, slash])).toEqual(["a-id"]);
    expect(listed([slash, backslash])).toEqual(["a-id"]);
    // The row spelled like the desktop wins over a lower id.
    expect(listed([row("a-id", "G:\\Projects\\app"), row("b-id", "G:/Projects/app")])).toEqual([
      "b-id",
    ]);
  });
  it("renews only an acknowledged client's exact privacy revision and requires content after reset", () => {
    let now = 0;
    const live = new DesktopLive(() => now);
    const projection = {
      version: 1 as const,
      groups: [],
      excludedPaths: [],
      excludedGroupIds: [],
      projects: [{ cwd: "/work", name: "Work" }],
    };
    expect(
      live.beat({
        clientId: "a",
        sessions: [],
        projectDirectoryRevision: "1",
        projectDirectory: projection,
      }).projectDirectoryRevision,
    ).toBe("1");
    now = 15_000;
    expect(
      live.beat({ clientId: "a", sessions: [], projectDirectoryRevision: "1" })
        .projectDirectoryRevision,
    ).toBe("1");
    now = 25_000;
    expect(live.projectDirectory([], "host").privacyReady).toBe(true);
    expect(
      live.beat({ clientId: "a", sessions: [], projectDirectoryRevision: "wrong" })
        .projectDirectoryRevision,
    ).toBeUndefined();
    now = 35_001;
    expect(live.projectDirectory([], "host").privacyReady).toBe(false);
    const restarted = new DesktopLive(() => now);
    expect(
      restarted.beat({ clientId: "a", sessions: [], projectDirectoryRevision: "1" })
        .projectDirectoryRevision,
    ).toBeUndefined();
    expect(
      restarted.beat({ clientId: "b", sessions: [], projectDirectoryRevision: "1" })
        .projectDirectoryRevision,
    ).toBeUndefined();
    expect(
      restarted.beat({
        clientId: "a",
        sessions: [],
        projectDirectoryRevision: "2",
        projectDirectory: { ...projection, excludedPaths: undefined },
      }).projectDirectoryRevision,
    ).toBeUndefined();
  });

  it("carries saved identity through host IDs, replacements, and privacy exclusions", () => {
    const live = new DesktopLive(() => 0);
    const projection = {
      version: 1 as const,
      projects: [
        {
          cwd: "/work",
          name: "Work",
          appearance: {
            color: "hsl(120 100% 50%)",
            logo: "data:image/png;base64,iVBORw0KGgoAAA==",
            icon: { path: "M1 1h10v10z", highlight: "#aabbcc" },
          },
        },
      ],
      groups: [],
      excludedPaths: [],
      excludedGroupIds: [],
    };
    live.beat({ clientId: "desktop", sessions: [], projectDirectory: projection });
    expect(
      live.projectDirectory([{ id: "registered", cwd: "/work", name: "old" }], "host").projects[0],
    ).toMatchObject({
      id: "registered",
      name: "Work",
      appearance: { ...projection.projects[0].appearance, color: "#00ff00" },
    });
    live.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectory: { ...projection, projects: [{ cwd: "/work", name: "Work" }] },
    });
    expect(live.projectDirectory([], "host").projects[0].appearance).toBeUndefined();
    live.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectory: { ...projection, excludedPaths: ["/work"] },
    });
    expect(live.projectDirectory([], "host").projects).toEqual([]);
  });
  it("forwards desktop rail pins in desktop order and rejects malformed pins", () => {
    const live = new DesktopLive(() => 0);
    const projection = {
      version: 1 as const,
      projects: [
        { cwd: "/pinned", name: "Pinned", pinned: true },
        { cwd: "/plain", name: "Plain", pinned: false },
        { cwd: "/legacy", name: "Legacy" },
      ],
      groups: [],
      excludedPaths: [],
      excludedGroupIds: [],
    };
    live.beat({ clientId: "desktop", sessions: [], projectDirectory: projection });
    const projects = live.projectDirectory(
      [{ id: "registered", cwd: "/pinned", name: "old" }],
      "host",
    ).projects;
    expect(projects.map((project) => [project.cwd, project.pinned])).toEqual([
      ["/pinned", true],
      ["/plain", undefined],
      ["/legacy", undefined],
    ]);
    expect(
      parseDesktopProjectDirectory({
        ...projection,
        projects: [{ cwd: "/pinned", name: "Pinned", pinned: "yes" }],
      }),
    ).toBeUndefined();
  });
  it("uses desktop visibility and order while carrying read-only session organization", () => {
    const live = new DesktopLive(() => 0);
    const sessionLayout = {
      folders: [{ id: "f", name: "Work", sessionIds: ["s"], collapsed: false }],
      order: { loose: ["s"] },
    };
    live.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectory: {
        version: 1,
        groups: [],
        excludedPaths: [],
        excludedGroupIds: [],
        projects: [
          { cwd: "/second", name: "Second", sessionLayout },
          { cwd: "/first", name: "First" },
        ],
      },
    });
    const result = live.projectDirectory(
      [
        { id: "a", cwd: "/first", name: "First" },
        { id: "ghost", cwd: "/removed", name: "Removed" },
        { id: "b", cwd: "/second", name: "Second" },
      ],
      "host",
    );
    expect(result.projects.map((project) => project.id)).toEqual(["b", "a"]);
    expect(result.projects[0]?.sessionLayout).toEqual(sessionLayout);
    expect(JSON.stringify(result)).not.toContain("Removed");
  });
  const projection = (): DesktopProjectDirectory => ({
    version: 1,
    groups: [{ id: "work", name: "Work" }],
    projects: [
      { cwd: "G:/Projects/shared", name: "Shared", groupId: "work" },
      { cwd: "G:/New", name: "New", groupId: "work" },
    ],
    excludedPaths: ["G:/Private"],
    excludedGroupIds: ["private"],
  });
  it("lists one host ID per folder and adds desktop-only folders without registering them", () => {
    const live = new DesktopLive(() => 0);
    const registered: HostProject[] = Array.from({ length: 80 }, (_, index) => ({
      id: `p${index}`,
      cwd: index < 2 ? "g:/projects/shared" : `G:/Projects/${index}`,
      name: `P${index}`,
    }));
    live.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectory: {
        ...projection(),
        projects: [
          ...projection().projects,
          ...registered.slice(2).map(({ cwd, name }) => ({ cwd, name })),
        ],
      },
    });
    const result = live.projectDirectory(
      [...registered, { id: "private", cwd: "g:\\private", name: "Secret" }],
      "host",
    );
    expect(result.privacyReady).toBe(true);
    expect(result.projects.find((project) => project.id === "p0")?.name).toBe("Shared");
    expect(result.projects.some((project) => project.id === "p1")).toBe(false);
    expect(result.projects.find((project) => project.id === "p2")?.name).toBe("P2");
    expect(result.projects.filter((project) => project.registered)).toHaveLength(79);
    expect(
      result.projects
        .filter((project) => project.id === "p0")
        .every((project) => project.groupId === "work"),
    ).toBe(true);
    expect(result.projects.find((project) => project.cwd === "G:/New")).toMatchObject({
      id: "loc:host:g:/new",
      registered: false,
    });
    expect(JSON.stringify(result)).not.toContain("Secret");
  });
  it("fails closed before a valid desktop snapshot and after it becomes stale", () => {
    let now = 0;
    const live = new DesktopLive(() => now);
    const registered = [{ id: "p", cwd: "/private", name: "Private" }];
    expect(live.projectDirectory(registered, "host")).toMatchObject({
      privacyReady: false,
      projects: [],
      groups: [],
    });
    live.beat({ clientId: "desktop", sessions: [], projectDirectory: projection() });
    now = DESKTOP_BEAT_STALE_MS + 1;
    expect(live.projectDirectory(registered, "host")).toMatchObject({
      privacyReady: false,
      projects: [],
      groups: [],
    });
  });
  it("retains the stricter privacy snapshot while other desktop windows are alive", () => {
    let now = 0;
    const live = new DesktopLive(() => now);
    live.beat({
      clientId: "A",
      sessions: [],
      projectDirectory: {
        ...projection(),
        groups: [],
        projects: [],
        excludedGroupIds: ["work"],
        excludedPaths: ["G:/Projects/shared"],
      },
    });
    now = 1;
    live.beat({ clientId: "B", sessions: [], projectDirectory: projection() });
    const result = live.projectDirectory(
      [
        { id: "shared", cwd: "g:/projects/shared", name: "Shared" },
        { id: "new", cwd: "G:/New", name: "New" },
      ],
      "host",
    );
    expect(result.groups).toEqual([]);
    expect(result.projects).toEqual([]);
  });
  it("rejects malformed protection metadata instead of treating it as no exclusions", () => {
    const live = new DesktopLive(() => 0);
    live.beat({ clientId: "other", sessions: [], projectDirectory: projection() });
    live.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectory: { ...projection(), excludedPaths: undefined },
    });
    expect(live.projectDirectory([], "host").privacyReady).toBe(false);
  });
  it("strips monograms and folder icons from projectDirectory while serving them from projectIcons", () => {
    const live = new DesktopLive(() => 0);
    const monogram = {
      code: "BY",
      shapePath: "M11 0.5 A10.5 10.5 0 1 1 10.99 0.5 Z",
      fill: "#1355c3",
      ink: "#ffffff",
      fontSize: 10.8,
      letterSpacing: "-0.45",
    };
    const folderIcon = { path: "M12 2L15 8", highlight: "#86efac" };
    live.beat({
      clientId: "desktop",
      sessions: [],
      projectDirectory: {
        version: 1,
        groups: [
          {
            id: "work",
            name: "Work",
            color: "#1355c3",
            appearance: { color: "#1355c3", monogram },
          },
        ],
        projects: [
          {
            cwd: "G:/Projects/bycoda",
            name: "bycoda",
            groupId: "work",
            appearance: { color: "#1355c3", monogram },
            sessionLayout: {
              folders: [
                {
                  id: "f1",
                  name: "Release",
                  sessionIds: ["s1"],
                  collapsed: false,
                  color: "#22c55e",
                  icon: folderIcon,
                },
              ],
              order: {},
            },
          },
          {
            cwd: "G:/Projects/secret",
            name: "secret",
            appearance: { color: "#1355c3", monogram },
          },
        ],
        excludedPaths: ["G:/Projects/secret"],
        excludedGroupIds: [],
      },
    });
    const registered = [{ id: "p-bycoda", cwd: "G:/Projects/bycoda", name: "bycoda" }];
    const directory = live.projectDirectory(registered, "host");
    expect(directory.projects[0]?.appearance).toEqual({ color: "#1355c3" });
    expect(directory.groups[0]?.appearance).toEqual({ color: "#1355c3" });
    expect("icon" in (directory.projects[0]?.sessionLayout?.folders[0] ?? {})).toBe(false);
    const icons = live.projectIcons(registered, "host");
    expect(icons.monograms).toEqual({ work: monogram, "p-bycoda": monogram });
    expect(icons.folderIcons).toEqual({ "p-bycoda": { f1: folderIcon } });
  });
});

describe("project directory change notification", () => {
  const projection = (name: string) => ({
    version: 1 as const,
    groups: [],
    excludedPaths: [],
    excludedGroupIds: [],
    projects: [{ cwd: "/work", name }],
  });
  it("announces a changed projection and a lapsed window, not an unchanged heartbeat", () => {
    let now = 0;
    const live = new DesktopLive(() => now);
    const changes = vi.fn();
    live.onDirectoryChange = changes;
    const beat = (extra: Record<string, unknown>) =>
      live.beat({ clientId: "a", sessions: [], ...extra });
    beat({ projectDirectoryRevision: "1", projectDirectory: projection("One") });
    expect(changes).toHaveBeenCalledTimes(1);
    beat({ projectDirectoryRevision: "1", projectDirectory: projection("One") });
    beat({ projectDirectoryRevision: "1" });
    expect(changes).toHaveBeenCalledTimes(1);
    beat({ projectDirectoryRevision: "2", projectDirectory: projection("Two") });
    expect(changes).toHaveBeenCalledTimes(2);
    now = 30_000;
    live.beat({ clientId: "b", sessions: [] });
    expect(changes).toHaveBeenCalledTimes(3);
  });
});
