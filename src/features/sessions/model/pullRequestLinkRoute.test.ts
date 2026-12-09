import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  served: vi.fn(async (_cwd: string) => true),
  repositories: vi.fn(async (_cwd: string): Promise<string[]> => ["me/app", "Acme/App"]),
}));
vi.mock("../../pull-requests/public/snapshot", () => ({
  pullRequestsServed: (cwd: string) => host.served(cwd),
}));
vi.mock("../../inbox/public/githubStatus", () => ({
  discoverGithubRepositories: (cwd: string) => host.repositories(cwd),
}));

import { pullRequestOpensInPanel } from "./pullRequestLinkRoute";

beforeEach(() => {
  vi.clearAllMocks();
  host.served.mockResolvedValue(true);
  host.repositories.mockResolvedValue(["me/app", "Acme/App"]);
});

describe("pullRequestOpensInPanel", () => {
  it("opens the project's own or upstream repository's pull requests in the panel", async () => {
    expect(await pullRequestOpensInPanel("/repo", "me/app")).toBe(true);
    expect(await pullRequestOpensInPanel("/repo", "acme/app")).toBe(true);
    expect(await pullRequestOpensInPanel("/repo", "acme/other")).toBe(false);
  });

  it("keeps projectless chats, outdated Hosts and unreadable checkouts out of the panel", async () => {
    expect(await pullRequestOpensInPanel(undefined, "me/app")).toBe(false);
    expect(await pullRequestOpensInPanel("~", "me/app")).toBe(false);
    expect(host.served).not.toHaveBeenCalled();
    host.served.mockResolvedValue(false);
    expect(await pullRequestOpensInPanel("/repo", "me/app")).toBe(false);
    host.served.mockResolvedValue(true);
    host.repositories.mockRejectedValue(new Error("gh is signed out"));
    expect(await pullRequestOpensInPanel("/repo", "me/app")).toBe(false);
  });
});
