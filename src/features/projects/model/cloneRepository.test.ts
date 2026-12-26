import { describe, expect, it, vi } from "vitest";
import {
  cloneAndOpenRepository,
  isCloneableGitUrl,
  repositoryDestination,
} from "./cloneRepository";

describe("cloneRepository", () => {
  it("validates supported Git URL protocols and infers destinations", () => {
    expect(isCloneableGitUrl("https://github.com/bycoda/app.git")).toBe(true);
    expect(isCloneableGitUrl("http://git.local/team/repo")).toBe(true);
    expect(isCloneableGitUrl("git@github.com:bycoda/app.git")).toBe(true);
    expect(isCloneableGitUrl("ssh://git@example.com/org/repo.git")).toBe(true);
    expect(isCloneableGitUrl("git://example.com/repo.git")).toBe(true);
    expect(isCloneableGitUrl("file:///tmp/repo")).toBe(false);
    expect(isCloneableGitUrl("not-a-url")).toBe(false);
    expect(isCloneableGitUrl("https://github.com/")).toBe(true);
    expect(repositoryDestination("https://github.com/bycoda/app.git", "G:/Projects/")).toBe(
      "G:/Projects/app",
    );
    expect(repositoryDestination("git@github.com:bycoda/app.git", "G:/Projects")).toBe(
      "G:/Projects/app",
    );
    expect(repositoryDestination("https://github.com/bycoda/app.git", "C:\\Users\\me\\")).toBe(
      "C:\\Users\\me\\app",
    );
    expect(repositoryDestination("https://github.com/bycoda/app.git", "")).toBeNull();
  });

  it("starts a background clone on this computer and opens the project when it resolves", async () => {
    let finishClone!: (path: string | undefined) => void;
    const startClone = vi.fn(
      () => new Promise<string | undefined>((resolve) => (finishClone = resolve)),
    );
    const open = vi.fn();
    const target = { label: "This computer" };
    const result = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "G:/Projects",
      target,
      startClone,
      isDirectory: async () => false,
      open,
    });
    expect(startClone).toHaveBeenCalledWith({
      target,
      url: "https://github.com/bycoda/app.git",
      parent: "G:/Projects",
    });
    expect(result.status).toBe("started");
    expect(open).not.toHaveBeenCalled();
    finishClone("G:/Projects/app");
    if (result.status === "started") {
      expect(await result.done).toBe("G:/Projects/app");
    }
    expect(open).toHaveBeenCalledWith("G:/Projects/app");
  });

  it("clones onto another computer without checking local directories and opens the remote path", async () => {
    let finishClone!: (path: string | undefined) => void;
    const startClone = vi.fn(
      () => new Promise<string | undefined>((resolve) => (finishClone = resolve)),
    );
    const isDirectory = vi.fn(async () => true);
    const open = vi.fn();
    const target = { machineId: "vps-1", environmentId: "env-vps", label: "Build VPS" };
    const result = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "/home/dev",
      target,
      startClone,
      isDirectory,
      open,
    });
    expect(isDirectory).not.toHaveBeenCalled();
    expect(startClone).toHaveBeenCalledWith({
      target,
      url: "https://github.com/bycoda/app.git",
      parent: "/home/dev",
    });
    expect(result.status).toBe("started");
    finishClone("remote://env-vps/home/dev/app");
    if (result.status === "started") {
      expect(await result.done).toBe("remote://env-vps/home/dev/app");
    }
    expect(open).toHaveBeenCalledWith("remote://env-vps/home/dev/app");
  });

  it("does not open anything when a background clone is cancelled or dismissed", async () => {
    const startClone = vi.fn(async () => undefined);
    const open = vi.fn();
    const result = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "/home/dev",
      target: { machineId: "vps-1", environmentId: "env-vps", label: "Build VPS" },
      startClone,
      isDirectory: async () => false,
      open,
    });
    expect(result.status).toBe("started");
    if (result.status === "started") expect(await result.done).toBeUndefined();
    expect(open).not.toHaveBeenCalled();
  });

  it("opens an existing local git checkout without starting a clone", async () => {
    const startClone = vi.fn();
    const open = vi.fn();
    const result = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "G:/Projects",
      target: { label: "This computer" },
      startClone,
      isDirectory: async (path) => path === "G:/Projects/app" || path === "G:/Projects/app/.git",
      open,
    });
    expect(startClone).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith("G:/Projects/app");
    expect(result).toEqual({
      status: "opened",
      path: "G:/Projects/app",
      name: "app",
      existed: true,
    });
  });

  it("refuses to touch an existing non-git folder at the destination on this computer", async () => {
    const startClone = vi.fn();
    const open = vi.fn();
    const result = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "G:/Projects",
      target: { label: "This computer" },
      startClone,
      isDirectory: async (path) => path === "G:/Projects/app",
      open,
    });
    expect(startClone).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(result).toEqual({
      status: "failed",
      reason: "exists",
      destination: "G:/Projects/app",
    });
  });

  it("rejects invalid repository URLs before starting a clone", async () => {
    const startClone = vi.fn();
    const invalid = await cloneAndOpenRepository({
      url: "ftp://example.com/repo",
      parent: "G:/Projects",
      target: { label: "This computer" },
      startClone,
      isDirectory: async () => false,
      open: vi.fn(),
    });
    expect(startClone).not.toHaveBeenCalled();
    expect(invalid).toEqual({ status: "failed", reason: "invalid-url" });
  });
});
