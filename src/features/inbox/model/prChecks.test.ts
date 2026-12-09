// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { fetchCheckDetails, fetchPrChecks, hasCheckDetails, localizeCheckNotice } from "./prChecks";
import { filterCodeHostScopes, readHiddenScopes, saveHiddenScopes } from "./codeHostScopes";
import { buildCiRepairRequest } from "./ciRepair";
import type { InboxItem } from "./githubTasks";
const { hostFeatureRequest } = vi.hoisted(() => ({ hostFeatureRequest: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../connections/public/hostFeatureClient", () => ({
  hostFeatureRequest,
  featureHost: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(invoke).mockReset();
  hostFeatureRequest.mockReset();
  localStorage.clear();
});
it("reads a GitHub Actions job's details from the Host and nothing for other checks", async () => {
  const check = {
    name: "unit",
    workflow: "CI",
    state: "fail" as const,
    url: "https://github.com/acme/web/actions/runs/1/job/2",
    startedAt: null,
    completedAt: null,
    checkId: "check:2",
    hasLog: true,
  };
  hostFeatureRequest.mockResolvedValue({
    log: "boom",
    truncated: false,
    steps: [{ name: "Test", status: "failure" }],
    annotations: [],
  });
  expect(hasCheckDetails(check)).toBe(true);
  expect(await fetchCheckDetails("/w", "acme/web", 7, check)).toMatchObject({
    log: "boom",
    steps: [{ name: "Test", state: "fail" }],
    notice: null,
  });
  expect(hostFeatureRequest).toHaveBeenCalledWith(
    "/w",
    "pullRequests.service.v1",
    "pullRequests.checkLog",
    { ref: { host: "github.com", repo: "acme/web", number: 7 }, checkId: "check:2" },
  );
  hostFeatureRequest.mockClear();
  const status = { ...check, hasLog: false };
  expect(hasCheckDetails(status)).toBe(false);
  expect(await fetchCheckDetails("/w", "acme/web", 7, status)).toHaveProperty("notice");
  expect(hostFeatureRequest).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});
it("reads GitLab checks and logs through a structured native reference instead of an external URL", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    headOid: "head",
    checks: [],
    instance: "https://git.example",
  });
  expect(await fetchPrChecks("gitlab", "group/repo", 7)).toMatchObject({
    provider: "gitlab",
    instance: "https://git.example",
  });
  expect(invoke).toHaveBeenLastCalledWith("gitlab_pr_checks", {
    repo: "group/repo",
    number: 7,
  });
  const check = {
    name: "tests",
    workflow: "CI",
    state: "fail" as const,
    url: "https://untrusted.example/log",
    startedAt: null,
    completedAt: null,
    provider: "gitlab" as const,
    instance: "https://git.example",
    detailsRef: { project: "12", jobId: "34" },
  };
  vi.mocked(invoke).mockResolvedValueOnce({
    steps: [],
    annotations: [],
    log: "failure",
  });
  expect(hasCheckDetails(check)).toBe(true);
  expect(await fetchCheckDetails("", "group/repo", 7, check)).toMatchObject({
    log: "failure",
  });
  expect(invoke).toHaveBeenLastCalledWith("gitlab_check_details", {
    repo: "group/repo",
    project: "12",
    jobId: "34",
    expectedInstance: "https://git.example",
  });
});
it("routes the Azure policy build detail to the right command and does not follow a URL without a reference", async () => {
  const check = {
    name: "build",
    workflow: "policy",
    state: "fail" as const,
    url: "https://example.invalid",
    startedAt: null,
    completedAt: null,
    provider: "azuredevops" as const,
    instance: "https://dev.azure.com/org",
    detailsRef: { project: "p", buildId: "56" },
  };
  vi.mocked(invoke).mockResolvedValue({ steps: [], annotations: [] });
  await fetchCheckDetails("", "p/repo", 7, check);
  expect(invoke).toHaveBeenLastCalledWith("azure_devops_check_details", {
    repo: "p/repo",
    project: "p",
    buildId: "56",
    expectedInstance: "https://dev.azure.com/org",
  });
  vi.mocked(invoke).mockClear();
  expect(
    await fetchCheckDetails("", "p/repo", 7, { ...check, detailsRef: undefined }),
  ).toHaveProperty("notice");
  expect(invoke).not.toHaveBeenCalled();
});
it("hides the project without a local checkout and separates preferences per instance/provider", () => {
  saveHiddenScopes("gitlab", "https://one.example/", ["1", "1"]);
  expect(readHiddenScopes("gitlab", "https://one.example")).toEqual(["1"]);
  expect(readHiddenScopes("gitlab", "https://two.example")).toEqual([]);
  expect(readHiddenScopes("azuredevops", "https://one.example")).toEqual([]);
  const item = {
    provider: "gitlab",
    repo: "group/repo",
    projectPath: "",
    kind: "pr",
  } as InboxItem;
  expect(
    filterCodeHostScopes(
      [item],
      "gitlab",
      {
        instance: "x",
        projects: [{ id: "1", path: "group/repo", name: "renamed" }],
      },
      ["1"],
    ),
  ).toEqual([]);
  expect(filterCodeHostScopes([item], "gitlab", { instance: "x", projects: [] }, ["1"])).toEqual([
    item,
  ]);
  expect(
    filterCodeHostScopes(
      [{ ...item, provider: "azuredevops", repo: "Team/repo" }],
      "azuredevops",
      { instance: "x", projects: [{ id: "1", path: "Team", name: "Team" }] },
      ["1"],
    ),
  ).toEqual([]);
});
it("keeps the real MR URL, provider identity and bounded log evidence in the repair context", () => {
  const result = buildCiRepairRequest({
    provider: "gitlab",
    instance: "https://git.example",
    url: "https://git.example/g/r/-/merge_requests/9",
    repo: "g/r",
    number: 9,
    headOid: "head",
    evidence: [
      {
        name: "test",
        workflow: "CI",
        state: "fail",
        url: null,
        startedAt: null,
        completedAt: null,
        details: { steps: [], annotations: [], log: "failure\n".repeat(5000) },
      },
    ],
  });
  expect(result.target).toMatchObject({
    provider: "gitlab",
    instance: "https://git.example",
  });
  expect(result.prompt).toContain("https://git.example/g/r/-/merge_requests/9");
  expect(result.prompt).not.toContain("https://github.com/g/r");
  expect(result.prompt).toContain("failure");
  expect(result.prompt.length).toBeLessThanOrEqual(12000);
});

it("Instance origin normalize edilir, self-hosted base pathname case korunur", () => {
  saveHiddenScopes("gitlab", "https://GIT.example/GitLab/", ["12"]);
  expect(readHiddenScopes("gitlab", "https://git.example/GitLab")).toEqual(["12"]);
  expect(readHiddenScopes("gitlab", "https://git.example/gitlab/")).toEqual([]);
});

it("translates each known check notice inside a joined notice and keeps unknown ones", () => {
  const upper = (message: string) => message.toUpperCase();
  expect(localizeCheckNotice("Job log truncated. A failing task log is unavailable.", upper)).toBe(
    "JOB LOG TRUNCATED. A FAILING TASK LOG IS UNAVAILABLE.",
  );
  expect(localizeCheckNotice("script_failure", upper)).toBe("script_failure");
});
