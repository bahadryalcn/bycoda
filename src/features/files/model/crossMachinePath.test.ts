import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { cachedRemotePlatform } from "../../connections/public/connections";
import { remoteProjectsOn } from "../../connections/public/remoteProjects";
import { loadRecents } from "../../projects/public/recents";
import { statFilesSettled } from "../../../platform/tauri/fs";
import { isForeignOsLocalPath, resolveCrossMachinePath } from "./crossMachinePath";

const platform = vi.hoisted(() => ({ os: "win" as "win" | "mac" | "linux" | "unknown" }));
vi.mock("../../../platform/tauri/platform", () => ({
  get IS_WIN() {
    return platform.os === "win";
  },
  get IS_MAC() {
    return platform.os === "mac";
  },
  get IS_LINUX() {
    return platform.os === "linux";
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../connections/public/connections", () => ({ cachedRemotePlatform: vi.fn() }));
vi.mock("../../../platform/tauri/fs", () => ({ statFilesSettled: vi.fn() }));
vi.mock("../../projects/public/recents", () => ({ loadRecents: vi.fn() }));
vi.mock("../../connections/public/remoteProjects", async (original) => ({
  ...(await original<typeof import("../../connections/public/remoteProjects")>()),
  remoteProjectsOn: vi.fn(),
}));

type Machine = {
  id: string;
  environmentId: string;
  localHost?: boolean;
  name?: string;
  platform?: "win32" | "darwin" | "linux";
};
function machines(
  list: Machine[],
  projects: Record<string, string[]> = {},
  recents: string[] = [],
) {
  vi.mocked(invoke).mockResolvedValue(
    list.map((machine) => ({ name: machine.id, endpoint: "https://host.example", ...machine })),
  );
  const platforms = new Map(list.map((machine) => [machine.environmentId, machine.platform]));
  vi.mocked(cachedRemotePlatform).mockImplementation((environmentId) =>
    platforms.get(environmentId),
  );
  vi.mocked(remoteProjectsOn).mockImplementation((environmentId) =>
    (projects[environmentId] ?? []).map((cwd) => ({
      key: `${environmentId}:${cwd}`,
      environmentId,
      projectId: cwd,
      cwd,
    })),
  );
  vi.mocked(loadRecents).mockReturnValue(recents.map((path) => ({ path, openedAt: 1 })));
}

beforeEach(() => {
  platform.os = "win";
  vi.mocked(invoke).mockReset();
  vi.mocked(cachedRemotePlatform).mockReset();
  vi.mocked(statFilesSettled).mockReset();
  vi.mocked(remoteProjectsOn).mockReset();
  vi.mocked(loadRecents).mockReset();
});

describe("isForeignOsLocalPath", () => {
  it("on Windows recognizes POSIX paths only", () => {
    expect(isForeignOsLocalPath("/Users/dev/a.ts")).toBe(true);
    expect(isForeignOsLocalPath("C:/Work/a.ts")).toBe(false);
    expect(isForeignOsLocalPath("/C:/Work/a.ts")).toBe(false);
    expect(isForeignOsLocalPath("//server/share/a.ts")).toBe(false);
    expect(isForeignOsLocalPath("remote://mac/Users/dev/a.ts")).toBe(false);
  });

  it("on macOS and Linux recognizes Windows drive paths only", () => {
    platform.os = "mac";
    expect(isForeignOsLocalPath("C:/Work/a.ts")).toBe(true);
    expect(isForeignOsLocalPath("C:\\Work\\a.ts")).toBe(true);
    expect(isForeignOsLocalPath("/Users/dev/a.ts")).toBe(false);
    expect(isForeignOsLocalPath("remote://pc/C:/Work/a.ts")).toBe(false);

    platform.os = "linux";
    expect(isForeignOsLocalPath("C:/Work/a.ts")).toBe(true);
    expect(isForeignOsLocalPath("/home/dev/a.ts")).toBe(false);
  });

  it("treats no path as foreign when the local platform is unknown", () => {
    platform.os = "unknown";
    expect(isForeignOsLocalPath("C:/Work/a.ts")).toBe(false);
    expect(isForeignOsLocalPath("/Users/dev/a.ts")).toBe(false);
  });
});

describe("resolveCrossMachinePath", () => {
  it("leaves paths of this computer's system untouched without asking anything", async () => {
    expect(await resolveCrossMachinePath("C:/Work/a.ts")).toBe("C:/Work/a.ts");
    expect(await resolveCrossMachinePath("remote://mac/Users/a.ts")).toBe(
      "remote://mac/Users/a.ts",
    );
    expect(invoke).not.toHaveBeenCalled();
  });

  it("prefers the machine whose project contains the path", async () => {
    machines(
      [
        { id: "m1", environmentId: "mac-1" },
        { id: "m2", environmentId: "mac-2" },
      ],
      { "mac-1": ["/Users/one/repo"] },
      ["remote://mac-2/Users/two/shop"],
    );
    expect(await resolveCrossMachinePath("/Users/two/shop/src/a.ts")).toBe(
      "remote://mac-2/Users/two/shop/src/a.ts",
    );
    expect(statFilesSettled).not.toHaveBeenCalled();
  });

  it("asks every machine of the path's system when no project contains it", async () => {
    machines(
      [
        { id: "m1", environmentId: "mac-1" },
        { id: "m2", environmentId: "mac-2" },
        { id: "w1", environmentId: "pc" },
      ],
      { "mac-1": ["/Users/one/repo"], "mac-2": ["/Users/two/repo"], pc: ["C:/Work"] },
    );
    vi.mocked(statFilesSettled).mockResolvedValue([
      { path: "remote://mac-1/tmp/report.md", unavailable: new Error("offline") },
      { path: "remote://mac-2/tmp/report.md", mtimeMs: 4, isDir: false },
    ]);
    expect(await resolveCrossMachinePath("/tmp/report.md")).toBe("remote://mac-2/tmp/report.md");
    expect(statFilesSettled).toHaveBeenCalledWith([
      "remote://mac-1/tmp/report.md",
      "remote://mac-2/tmp/report.md",
    ]);
  });

  it("keeps the path when several machines match and none has it", async () => {
    machines(
      [
        { id: "m1", environmentId: "mac-1" },
        { id: "m2", environmentId: "mac-2" },
      ],
      { "mac-1": ["/Users/one/repo"], "mac-2": ["/Users/two/repo"] },
    );
    vi.mocked(statFilesSettled).mockResolvedValue([
      { path: "remote://mac-1/tmp/x.md", mtimeMs: null, isDir: false },
      { path: "remote://mac-2/tmp/x.md", mtimeMs: null, isDir: false, unverified: true },
    ]);
    expect(await resolveCrossMachinePath("/tmp/x.md")).toBe("/tmp/x.md");
  });

  it("routes any path to the only connected machine of that system", async () => {
    machines(
      [
        { id: "local", environmentId: "this-pc", localHost: true },
        { id: "m1", environmentId: "mac-1" },
        { id: "w1", environmentId: "pc" },
      ],
      { "this-pc": ["/Users/never"], "mac-1": ["/Users/one/repo"], pc: ["D:/Work"] },
    );
    expect(await resolveCrossMachinePath("/Users/one/Downloads/shot.png")).toBe(
      "remote://mac-1/Users/one/Downloads/shot.png",
    );
    expect(statFilesSettled).not.toHaveBeenCalled();
  });

  it("routes to a connected machine with zero projects using its cached Host platform", async () => {
    machines([
      { id: "local", environmentId: "this-pc", localHost: true, platform: "win32" },
      { id: "mac", environmentId: "mac-empty", platform: "darwin" },
    ]);
    expect(await resolveCrossMachinePath("/Users/kraba/Desktop/not.md")).toBe(
      "remote://mac-empty/Users/kraba/Desktop/not.md",
    );
    expect(statFilesSettled).not.toHaveBeenCalled();

    platform.os = "mac";
    machines([{ id: "pc", environmentId: "pc-empty", platform: "win32" }]);
    expect(await resolveCrossMachinePath("C:\\Users\\kraba\\Desktop\\not.md")).toBe(
      "remote://pc-empty/C:/Users/kraba/Desktop/not.md",
    );
  });

  it("routes Windows paths from a Mac to the connected Windows machine", async () => {
    platform.os = "mac";
    machines(
      [
        { id: "m1", environmentId: "mac-1" },
        { id: "w1", environmentId: "pc" },
      ],
      { "mac-1": ["/Users/one/repo"] },
      ["remote://pc/C:/Work/Repo"],
    );
    expect(await resolveCrossMachinePath("C:\\Work\\Repo\\a.ts")).toBe(
      "remote://pc/C:/Work/Repo/a.ts",
    );
    expect(await resolveCrossMachinePath("c:/elsewhere/b.ts")).toBe(
      "remote://pc/c:/elsewhere/b.ts",
    );
  });

  it("asks the cwd's machine first among several", async () => {
    machines(
      [
        { id: "m1", environmentId: "mac-1" },
        { id: "m2", environmentId: "mac-2" },
      ],
      { "mac-1": ["/Users/one/repo"], "mac-2": ["/Users/two/repo"] },
    );
    vi.mocked(statFilesSettled).mockImplementation(async (paths) =>
      paths.map((path) => ({ path, mtimeMs: 1, isDir: false })),
    );
    expect(await resolveCrossMachinePath("/tmp/a.md", "remote://mac-2/Users/two/repo")).toBe(
      "remote://mac-2/tmp/a.md",
    );
  });

  it("keeps the path when no machine of its system is known or the list cannot be read", async () => {
    machines([{ id: "w1", environmentId: "pc" }], { pc: ["C:/Work"] });
    expect(await resolveCrossMachinePath("/Users/dev/a.ts")).toBe("/Users/dev/a.ts");
    machines([{ id: "m1", environmentId: "mac-1" }]);
    expect(await resolveCrossMachinePath("/Users/dev/a.ts")).toBe("/Users/dev/a.ts");
    vi.mocked(invoke).mockRejectedValue(new Error("no native"));
    expect(await resolveCrossMachinePath("/Users/dev/a.ts")).toBe("/Users/dev/a.ts");
  });
});
