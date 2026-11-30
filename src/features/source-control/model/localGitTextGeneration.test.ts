import { beforeEach, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ request: vi.fn(), project: vi.fn() }));
vi.mock("../../connections/public/localHost", () => ({
  ensureLocalHostProject: host.project,
  localHostRequest: host.request,
}));
vi.mock("../../providers/public/providerAccounts", async (original) => ({
  ...(await original<typeof import("../../providers/public/providerAccounts")>()),
  defaultProviderAccountId: (provider: string) => `${provider}-account`,
}));
import { localGitTextGeneration } from "./localGitTextGeneration";

const claude = { harness: "claude" as const, model: "claude:sonnet-5", modelSettings: {} };

beforeEach(() => {
  vi.clearAllMocks();
  host.project.mockResolvedValue({ id: "project" });
  host.request.mockResolvedValue({ message: "Fix generation" });
});

it("asks this computer's Host with the project, folder, kind and chosen model", async () => {
  const choice = {
    ...claude,
    modelSettings: { advisor: "opus", subagentModel: "haiku", subagentPolicy: "force" },
    providerAccountId: "work",
  };
  await expect(localGitTextGeneration("/repo", "commit", "codex", choice)).resolves.toEqual({
    message: "Fix generation",
  });
  expect(host.request).toHaveBeenCalledWith(
    "git.generateText",
    { projectId: "project", cwd: "/repo", kind: "commit", preferred: "codex", choice },
    true,
  );
});

it("runs an unpinned choice under this computer's default account", async () => {
  await localGitTextGeneration("/repo", "commit", undefined, claude);
  expect(host.request.mock.calls[0]?.[1].choice).toEqual({
    ...claude,
    providerAccountId: "claude-account",
  });
});

it("returns PR text with its base and head", async () => {
  const result = { title: "Fix", body: "Details", base: "main", head: "feature" };
  host.request.mockResolvedValue(result);
  await expect(localGitTextGeneration("/repo", "pr", "claude", claude)).resolves.toEqual(result);
});

it("rejects a reply that is neither commit nor PR text", async () => {
  host.request.mockResolvedValue({ unexpected: true });
  await expect(localGitTextGeneration("/repo", "commit")).rejects.toThrow();
});

it("passes the Host's failure on unchanged", async () => {
  host.request.mockRejectedValue(new Error("Could not generate a commit message."));
  await expect(localGitTextGeneration("/repo", "commit", undefined, claude)).rejects.toThrow(
    "Could not generate a commit message.",
  );
});

it("never asks the Host once cancelled", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    localGitTextGeneration("/repo", "commit", undefined, claude, controller.signal),
  ).rejects.toThrow();
  expect(host.project).not.toHaveBeenCalled();
  expect(host.request).not.toHaveBeenCalled();
});

it("stops waiting when cancelled mid-request and ignores the late reply", async () => {
  const controller = new AbortController();
  let fail: (error: Error) => void = () => {};
  host.request.mockReturnValue(new Promise((_, reject) => (fail = reject)));
  const work = localGitTextGeneration("/repo", "pr", undefined, claude, controller.signal);
  const settled = expect(work).rejects.toThrow("stopped");
  await vi.waitFor(() => expect(host.request).toHaveBeenCalled());
  controller.abort(new Error("stopped"));
  await settled;
  fail(new Error("late failure"));
  await Promise.resolve();
});
