import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { cancelProjectSearch, searchProject, replaceProject } from "./search";
import { setRemoteCommandRunner } from "../../../platform/tauri/fs";
import { searchSessionContent, searchSessions } from "../../sessions/data/sessionStore";
import { localHostRequest } from "../../connections/model/localHost";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  isTauri: () => true,
}));
vi.mock("../../connections/model/localHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/model/localHost")>()),
  localHostRequest: vi.fn(),
}));

describe("project search cancellation", () => {
  beforeEach(() => {
    vi.mocked(invoke).mockReset();
  });

  it("passes the owner id with search and cancel commands", async () => {
    const options = {
      cwd: "/repo",
      query: "needle",
      searchId: "search-7",
    };
    vi.mocked(invoke).mockResolvedValueOnce({ matches: [], truncated: false });
    vi.mocked(invoke).mockResolvedValueOnce(undefined);

    await searchProject(options);
    await cancelProjectSearch(options.cwd, options.searchId);

    expect(invoke).toHaveBeenNthCalledWith(1, "search_project", { options });
    expect(invoke).toHaveBeenNthCalledWith(2, "cancel_project_search", {
      cwd: "/repo",
      searchId: "search-7",
    });
  });

  it("asks the Host to search sessions with the trimmed query", async () => {
    vi.mocked(localHostRequest).mockResolvedValueOnce({ hits: [], truncated: false });

    await searchSessions({ query: " needle " });

    expect(localHostRequest).toHaveBeenCalledWith("sessions.search", { query: "needle" });
  });

  it("sends only the set filters with a content search", async () => {
    vi.mocked(localHostRequest).mockResolvedValueOnce({
      sessions: [],
      truncated: false,
      pending: 3,
    });

    const result = await searchSessionContent({
      query: " needle ",
      cwds: ["C:/Work/One/"],
      harness: "codex",
      since: 5,
    });

    expect(localHostRequest).toHaveBeenCalledWith("sessions.searchContent", {
      query: "needle",
      cwds: ["C:/Work/One"],
      harness: "codex",
      since: 5,
    });
    expect(result.pending).toBe(3);
  });

  it("passes an explicit index retry and preserves committed results with an index error", async () => {
    const sessions = [{ sessionId: "healthy" }];
    vi.mocked(localHostRequest).mockResolvedValueOnce({
      sessions,
      truncated: false,
      pending: 1,
      indexError: "Stored transcript could not be indexed",
    });

    const result = await searchSessionContent({ query: "needle", retryIndex: true });

    expect(localHostRequest).toHaveBeenCalledWith("sessions.searchContent", {
      query: "needle",
      retryIndex: true,
    });
    expect(result.sessions).toBe(sessions);
    expect(result.indexError).toBe("Stored transcript could not be indexed");
    expect(result.pending).toBe(1);
  });

  it("routes remote cancellation to the path-owning machine", async () => {
    const remote = vi.fn().mockResolvedValue(undefined);
    setRemoteCommandRunner(remote);
    await cancelProjectSearch("remote://env/home/me/repo", "remote-search");
    expect(remote).toHaveBeenCalledWith("cancel_project_search", {
      cwd: "remote://env/home/me/repo",
      searchId: "remote-search",
    });
    expect(invoke).not.toHaveBeenCalled();
  });
});

it("routes replacement preview and reviewed writes to each owning machine", async () => {
  const options = {
    cwd: "/repo",
    query: "old",
    searchId: "replace-1",
    replacement: "$1",
    dryRun: true,
  };
  await replaceProject(options);
  expect(invoke).toHaveBeenLastCalledWith("replace_project", { options });
  const remote = vi.fn().mockResolvedValue({
    filesChanged: 1,
    replacements: 2,
    failures: [],
    revisions: { "a.txt": "hash" },
  });
  setRemoteCommandRunner(remote);
  const reviewed = {
    ...options,
    cwd: "remote://env/repo",
    dryRun: false,
    revisions: { "a.txt": "hash" },
  };
  await replaceProject(reviewed);
  expect(remote).toHaveBeenLastCalledWith("replace_project", { options: reviewed });
});
