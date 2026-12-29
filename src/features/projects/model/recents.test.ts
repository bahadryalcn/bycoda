import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  archiveProject,
  canOpenTerminalIn,
  forgetProject,
  loadArchivedProjects,
  loadPinnedProjects,
  loadProjectRailOrder,
  loadRecents,
  newProjectPaths,
  looksLikeProject,
  readArchivedProjects,
  projectRailItems,
  projectRailSections,
  rememberProject,
  rememberImportedProjects,
  replaceProjectPath,
  savePinnedProjects,
  saveProjectRailOrder,
  syncProjectRailOrder,
} from "./recents";

const ARCHIVED_STORAGE_KEY = "bycoda.archivedProjects";

function mockLocalStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
}

describe("canOpenTerminalIn", () => {
  it("allows the home folder and local projects, not roots or remote projects", () => {
    expect(canOpenTerminalIn("~")).toBe(true);
    expect(canOpenTerminalIn("/Users/me")).toBe(true);
    expect(canOpenTerminalIn("C:\Users\me")).toBe(true);
    expect(canOpenTerminalIn("/Users/me/code/app")).toBe(true);
    expect(canOpenTerminalIn("")).toBe(false);
    expect(canOpenTerminalIn("/")).toBe(false);
    expect(canOpenTerminalIn("remote://env-mac/Users/me/code/app")).toBe(false);
  });
});

describe("looksLikeProject", () => {
  it("rejects plugin links while preserving remote filesystem projects", () => {
    expect(looksLikeProject("plugin://gmail-plugin-gmail-openai-curated-remote")).toBe(false);
    expect(looksLikeProject("plugin://sites-plugin-sites-openai-bundled-bir")).toBe(false);
    expect(looksLikeProject("https://example.com/project")).toBe(false);
    expect(looksLikeProject("remote://env-mac/Users/me/code/app")).toBe(true);
  });
  it("rejects the home directory so it is never indexed", () => {
    // Home arrives expanded from `default_cwd`. Walking it reaches
    // ~/Library, which makes macOS prompt for access to other apps' data.
    expect(looksLikeProject("/Users/me")).toBe(false);
    expect(looksLikeProject("/Users/me/")).toBe(false);
    expect(looksLikeProject("/home/me")).toBe(false);
    expect(looksLikeProject("C:/Users/me")).toBe(false);
    expect(looksLikeProject("C:\\Users\\me")).toBe(false);
    expect(looksLikeProject("~")).toBe(false);
  });

  it("rejects system roots and app bundles", () => {
    expect(looksLikeProject("/")).toBe(false);
    expect(looksLikeProject("")).toBe(false);
    expect(looksLikeProject("C:/")).toBe(false);
    expect(looksLikeProject("C:")).toBe(false);
    expect(looksLikeProject("/Applications/Some.app/Contents")).toBe(false);
  });

  it("accepts real projects, including ones directly under home", () => {
    expect(looksLikeProject("/Users/me/code/app")).toBe(true);
    expect(looksLikeProject("/Users/me/Desktop")).toBe(true);
    expect(looksLikeProject("/tmp/scratch")).toBe(true);
    expect(looksLikeProject("C:/Users/me/code/app")).toBe(true);
  });
});

describe("projectRailSections", () => {
  it("keeps saved order and does not move the current project first", () => {
    const recents = [
      { path: "/tmp/older", openedAt: 1 },
      { path: "/tmp/current", openedAt: 2 },
    ];
    const { pinned, projects } = projectRailSections(
      recents,
      "/tmp/current/",
      ["/tmp/older", "/tmp/current"],
      [],
    );
    expect([...pinned, ...projects].map((item) => item.path)).toEqual([
      "/tmp/older",
      "/tmp/current",
    ]);
  });

  it("places pinned projects before unpinned ones", () => {
    const recents = [
      { path: "/tmp/a", openedAt: 1 },
      { path: "/tmp/b", openedAt: 2 },
      { path: "/tmp/c", openedAt: 3 },
    ];
    const { pinned, projects } = projectRailSections(
      recents,
      "/tmp/a",
      ["/tmp/a", "/tmp/b", "/tmp/c"],
      ["/tmp/b"],
    );
    expect(pinned.map((item) => item.path)).toEqual(["/tmp/b"]);
    expect(projects.map((item) => item.path)).toEqual(["/tmp/a", "/tmp/c"]);
  });

  it("appends new projects without reordering existing entries", () => {
    const recents = [
      { path: "/tmp/older", openedAt: 1 },
      { path: "/tmp/new", openedAt: 3 },
    ];
    const projects = new Map([
      ["/tmp/older", { path: "/tmp/older", openedAt: 1 }],
      ["/tmp/new", { path: "/tmp/new", openedAt: 3 }],
    ]);
    expect(syncProjectRailOrder(["/tmp/older"], projects)).toEqual(["/tmp/older", "/tmp/new"]);
  });
});

describe("projectRailItems", () => {
  it("ignores home as a current folder", () => {
    expect(
      projectRailItems([{ path: "/tmp/app", openedAt: 1 }], "/Users/me").map((item) => item.path),
    ).toEqual(["/tmp/app"]);
  });
});

describe("forgetProject", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  afterEach(() => {
    mockLocalStorage();
  });

  it("drops the recent entry, rail order slot, and pin", () => {
    rememberProject("/tmp/keep");
    rememberProject("/tmp/gone");
    saveProjectRailOrder(["/tmp/keep", "/tmp/gone"]);
    savePinnedProjects(["/tmp/gone"]);

    expect(forgetProject("/tmp/gone").map((item) => item.path)).toEqual(["/tmp/keep"]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/tmp/keep"]);
    expect(loadProjectRailOrder()).toEqual(["/tmp/keep"]);
    expect(loadPinnedProjects()).toEqual([]);
  });

  it("treats differently-cased Windows paths as one project", () => {
    rememberProject("C:/Users/me/Code/App");
    rememberProject("c:/users/ME/code/app");
    expect(loadRecents().map((item) => item.path)).toEqual(["c:/users/ME/code/app"]);
  });

  it("deduplicates extended-prefix and plain Windows drive spellings in recents", async () => {
    await rememberProject("\\\\?\\G:\\Projects\\App");
    await rememberProject("G:/Projects/App");
    expect(loadRecents().map((item) => item.path)).toEqual(["G:/Projects/App"]);

    await rememberProject("remote://PC//?/G:/Projects/RemoteApp");
    await rememberProject("remote://PC/G:/Projects/RemoteApp");
    expect(loadRecents().map((item) => item.path)).toEqual([
      "remote://PC/G:/Projects/RemoteApp",
      "G:/Projects/App",
    ]);
  });
});

describe("replaceProjectPath", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  it("keeps rail order and pin state under the renamed path", () => {
    rememberProject("/work/other");
    rememberProject("/work/bycoda");
    saveProjectRailOrder(["/work/other", "/work/bycoda"]);
    savePinnedProjects(["/work/bycoda"]);

    expect(
      replaceProjectPath("/work/bycoda", "/work/bycoda-personal").map((item) => item.path),
    ).toEqual(["/work/bycoda-personal", "/work/other"]);
    expect(loadProjectRailOrder()).toEqual(["/work/other", "/work/bycoda-personal"]);
    expect(loadPinnedProjects()).toEqual(["/work/bycoda-personal"]);
  });
});

describe("archiveProject", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  afterEach(() => {
    mockLocalStorage();
  });

  it("files the project in the archive and takes it off the rail", () => {
    rememberProject("/tmp/keep");
    rememberProject("/tmp/gone");
    savePinnedProjects(["/tmp/gone"]);

    expect(archiveProject("/tmp/gone").map((item) => item.path)).toEqual(["/tmp/keep"]);
    expect(loadArchivedProjects().map((item) => item.path)).toEqual(["/tmp/gone"]);
    expect(loadPinnedProjects()).toEqual([]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/tmp/keep"]);
  });

  it("opening a project again restores it from the archive", () => {
    rememberProject("/tmp/gone");
    archiveProject("/tmp/gone");
    expect(loadArchivedProjects()).toHaveLength(1);

    rememberProject("/tmp/gone");
    expect(loadArchivedProjects()).toEqual([]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/tmp/gone"]);
  });

  it("remembers pin state on archive and restores the local pin on unarchive", async () => {
    await rememberProject("/tmp/pinned");
    await rememberProject("/tmp/plain");
    savePinnedProjects(["/tmp/pinned"]);

    archiveProject("/tmp/pinned");
    archiveProject("/tmp/plain");
    expect(loadPinnedProjects()).toEqual([]);
    expect(loadArchivedProjects()).toEqual([
      expect.objectContaining({ path: "/tmp/plain" }),
      expect.objectContaining({ path: "/tmp/pinned", pinned: true }),
    ]);

    await rememberProject("/tmp/pinned");
    await rememberProject("/tmp/plain");
    expect(loadPinnedProjects()).toEqual(["/tmp/pinned"]);
  });

  it("reports unreadable archive storage as unavailable instead of an empty archive", () => {
    expect(readArchivedProjects()).toEqual({ state: "ready", items: [] });

    rememberProject("/tmp/gone");
    archiveProject("/tmp/gone");
    expect(readArchivedProjects().state).toBe("ready");
    expect(readArchivedProjects().items.map((item) => item.path)).toEqual(["/tmp/gone"]);

    localStorage.setItem(ARCHIVED_STORAGE_KEY, "{not json");
    expect(readArchivedProjects()).toEqual({ state: "unavailable", items: [] });
    localStorage.setItem(ARCHIVED_STORAGE_KEY, JSON.stringify({ path: "/tmp/gone" }));
    expect(readArchivedProjects()).toEqual({ state: "unavailable", items: [] });
    expect(loadArchivedProjects()).toEqual([]);
  });

  it("delete drops an archived project instead of restoring it", () => {
    rememberProject("/tmp/gone");
    archiveProject("/tmp/gone");
    forgetProject("/tmp/gone");
    expect(loadArchivedProjects()).toEqual([]);
    expect(loadRecents()).toEqual([]);
  });
});

describe("the limit of remembered projects", () => {
  const remote = (index: number) => `remote://studio-env/srv/p${index}`;
  const fill = (paths: string[]) =>
    localStorage.setItem(
      "bycoda.recentProjects",
      JSON.stringify(paths.map((path, index) => ({ path, openedAt: 1000 - index }))),
    );
  const full = Array.from({ length: 200 }, (_, index) => remote(index));
  const paths = () => loadRecents().map((item) => item.path);
  beforeEach(mockLocalStorage);

  it("opening a project drops only its own computer's oldest", async () => {
    fill([...full, "C:/work/app"]);
    await rememberProject(remote(200));
    expect(paths()).toHaveLength(201);
    expect(paths()[0]).toBe(remote(200));
    expect(paths()).toContain("C:/work/app");
    expect(paths()).toContain("remote://studio-env/srv/p198");
    expect(paths()).not.toContain(remote(199));
  });

  it("an import adds a local project while another computer's list is full", () => {
    fill(full);
    rememberImportedProjects([
      { path: "C:/work/app", lastUsedAt: 5 },
      { path: "remote://laptop-env/srv/blog", lastUsedAt: 4 },
      { path: remote(200), lastUsedAt: 3 },
    ]);
    expect(paths()).toEqual([...full, "C:/work/app", "remote://laptop-env/srv/blog"]);
  });
});

describe("newProjectPaths", () => {
  it("returns only paths that were not known before, ignoring case on drive paths and trailing slashes", () => {
    expect(newProjectPaths(["C:/Work/A", "/work/b"], ["c:/work/a", "/work/b/", "/work/c"])).toEqual(
      ["/work/c"],
    );
  });

  it("returns nothing when the open was cancelled", () => {
    expect(newProjectPaths(["/work/a"], ["/work/a"])).toEqual([]);
  });
});
