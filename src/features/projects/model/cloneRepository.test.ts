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
    expect(repositoryDestination("https://github.com/bycoda/app.git", "")).toBeNull();
  });

  it("clones a repository and opens the returned folder", async () => {
    const clone = vi.fn(async () => "G:/Projects/app");
    const open = vi.fn();
    const result = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "G:/Projects",
      clone,
      isDirectory: async () => false,
      open,
    });
    expect(clone).toHaveBeenCalledWith("https://github.com/bycoda/app.git", "G:/Projects");
    expect(open).toHaveBeenCalledWith("G:/Projects/app");
    expect(result).toEqual({
      status: "opened",
      path: "G:/Projects/app",
      name: "app",
      existed: false,
    });
  });

  it("opens an existing git checkout without cloning again", async () => {
    const clone = vi.fn();
    const open = vi.fn();
    const result = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "G:/Projects",
      clone,
      isDirectory: async (path) => path === "G:/Projects/app" || path === "G:/Projects/app/.git",
      open,
    });
    expect(clone).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith("G:/Projects/app");
    expect(result).toEqual({
      status: "opened",
      path: "G:/Projects/app",
      name: "app",
      existed: true,
    });
  });

  it("refuses to touch an existing non-git folder at the destination", async () => {
    const clone = vi.fn();
    const open = vi.fn();
    const result = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "G:/Projects",
      clone,
      isDirectory: async (path) => path === "G:/Projects/app",
      open,
    });
    expect(clone).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(result).toEqual({
      status: "failed",
      reason: "exists",
      destination: "G:/Projects/app",
    });
  });

  it("classifies missing git binary separately from other clone errors", async () => {
    const missingGit = await cloneAndOpenRepository({
      url: "https://github.com/bycoda/app.git",
      parent: "G:/Projects",
      clone: async () => {
        throw new Error("git is not installed");
      },
      isDirectory: async () => false,
      open: vi.fn(),
    });
    expect(missingGit.status).toBe("failed");
    if (missingGit.status === "failed") expect(missingGit.reason).toBe("git-missing");

    const invalid = await cloneAndOpenRepository({
      url: "ftp://example.com/repo",
      parent: "G:/Projects",
      clone: vi.fn(),
      isDirectory: async () => false,
      open: vi.fn(),
    });
    expect(invalid).toEqual({ status: "failed", reason: "invalid-url" });
  });
});
