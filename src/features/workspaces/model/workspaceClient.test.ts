import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { settleEditorDrafts } from "../../source-control/public/worktrees";
import { flushEditorDrafts } from "../../files/public/editorDraftFlush";
import { hostProjectFor } from "../../automations/model/hostAutomationClient";
import { machineCapabilities } from "../../automations/model/machineSnapshot";
import { remoteRequest } from "../../connections/model/connections";
import {
  getSendWorkspaceCapabilities,
  resetSendWorkspaceCapabilities,
  resolveWorkspaceContext,
  workspaceRequest,
  WorkspaceCapabilityError,
  WorkspaceProjectRequiredError,
} from "./workspaceClient";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../automations/model/hostAutomationClient", () => ({
  hostProjectFor: vi.fn(),
  backgroundMachineFor: vi.fn(),
}));
vi.mock("../../automations/model/machineSnapshot", () => ({ machineCapabilities: vi.fn() }));
vi.mock("../../connections/model/connections", () => ({ remoteRequest: vi.fn() }));
vi.mock("../../source-control/public/worktrees", () => ({ settleEditorDrafts: vi.fn() }));
vi.mock("../../files/public/editorDraftFlush", () => ({ flushEditorDrafts: vi.fn() }));
const local = { id: "local-machine", environmentId: "env-local" };
const remote = { id: "remote-machine", environmentId: "env-remote" };
beforeEach(() => {
  vi.resetAllMocks();
  resetSendWorkspaceCapabilities();
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "local_host_connect" ? local : [local, remote],
  );
  vi.mocked(hostProjectFor).mockResolvedValue({ id: "host-project", cwd: "/repo", name: "repo" });
  vi.mocked(machineCapabilities).mockResolvedValue([
    "workspaces.managed.v1",
    "workspaces.policy.v1",
    "workspaces.delivery.v1",
  ]);
});

it.each(["", "  ", "~"])("rejects projectless paths before querying the Host (%j)", async (cwd) => {
  await expect(resolveWorkspaceContext(cwd)).rejects.toBeInstanceOf(WorkspaceProjectRequiredError);
  expect(invoke).not.toHaveBeenCalled();
  expect(hostProjectFor).not.toHaveBeenCalled();
});

it("resolves real host IDs and sends owner writes over authenticated transport", async () => {
  expect(await resolveWorkspaceContext("/repo")).toEqual({
    cwd: "/repo",
    projectId: "host-project",
    environmentId: "env-local",
    machineId: "local-machine",
  });
  await workspaceRequest(
    "projects.workspacePolicy.get",
    { projectId: "/repo", environmentId: "local" },
    { cwd: "/repo" },
  );
  expect(remoteRequest).toHaveBeenCalledWith(
    "local-machine",
    "projects.workspacePolicy.get",
    { projectId: "host-project", environmentId: "env-local" },
    false,
    true,
  );
});

it("pins an explicit session owner project/environment and forwards that identity to Native", async () => {
  await workspaceRequest(
    "projects.workspacePolicy.get",
    { projectId: "bound-project", environmentId: "env-local" },
    {
      cwd: "/repo",
      environmentId: "env-local",
      machineId: "local-machine",
      ownerProjectId: "bound-project",
    },
  );
  expect(hostProjectFor).not.toHaveBeenCalled();
  expect(remoteRequest).toHaveBeenCalledWith(
    "local-machine",
    "projects.workspacePolicy.get",
    { projectId: "bound-project", environmentId: "env-local" },
    false,
    true,
    "env-local",
  );
});

it("never falls back to the local host when a remote project is disconnected", async () => {
  vi.mocked(invoke).mockResolvedValue([local]);
  await expect(
    workspaceRequest(
      "workspaces.get",
      { workspaceId: "owned" },
      { cwd: "remote://env-remote/repo" },
    ),
  ).rejects.toThrow("not connected");
  expect(invoke).not.toHaveBeenCalledWith("local_host_connect");
  expect(remoteRequest).not.toHaveBeenCalled();
});

it("checks the execution machine capability before attempting creation", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([]);
  await expect(
    workspaceRequest(
      "workspaces.resume",
      { workspaceId: "owned", expectedRevision: 4, idempotencyKey: "resume" },
      { cwd: "/repo" },
    ),
  ).rejects.toBeInstanceOf(WorkspaceCapabilityError);
  expect(remoteRequest).not.toHaveBeenCalled();
});

describe("local managed cleanup", () => {
  const plan = {
    token: "reviewed-plan",
    workspaceId: "owned",
    expectedRevision: 4,
    path: "/worktrees/owned",
    branchRef: "refs/heads/by/owned",
  };
  const apply = {
    workspaceId: "owned",
    expectedRevision: 4,
    planToken: "reviewed-plan",
    idempotencyKey: "remove-once",
  };
  const receipt = { workspaceId: "owned", retainedBranchRef: plan.branchRef };
  let terminalCheck: (path: string) => void;
  beforeEach(() => {
    terminalCheck = () => undefined;
    vi.mocked(machineCapabilities).mockResolvedValue(["workspaces.lifecycle.v1"]);
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "local_host_connect") return { ...local, localHost: true };
      if (command === "desktop_worktree_terminal_check")
        return terminalCheck((args as { path: string }).path);
      throw new Error(`Unexpected command ${command}`);
    });
    vi.mocked(settleEditorDrafts).mockResolvedValue(undefined);
    vi.mocked(flushEditorDrafts).mockResolvedValue(undefined);
  });
  const preview = () =>
    workspaceRequest(
      "workspaces.cleanup.plan",
      { workspaceId: "owned", expectedRevision: 4 },
      { cwd: "/repo" },
    );
  const applyPlan = () => workspaceRequest("workspaces.cleanup.apply", apply, { cwd: "/repo" });

  it("sends the Host's own plan and apply after the desktop checks, and no removed native command", async () => {
    vi.mocked(remoteRequest).mockResolvedValueOnce(plan).mockResolvedValueOnce(receipt);
    await expect(preview()).resolves.toEqual(plan);
    await expect(applyPlan()).resolves.toEqual(receipt);
    expect(vi.mocked(remoteRequest).mock.calls.map(([, method]) => method)).toEqual([
      "workspaces.cleanup.plan",
      "workspaces.cleanup.apply",
    ]);
    // Pending editor text goes to the Host before the preview, and files open in the previewed
    // folder are checked before it is kept and again before the apply.
    expect(flushEditorDrafts).toHaveBeenCalledTimes(1);
    expect(vi.mocked(settleEditorDrafts).mock.calls).toEqual([[plan.path], [plan.path]]);
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(([command]) => command === "desktop_worktree_terminal_check"),
    ).toEqual([
      ["desktop_worktree_terminal_check", { path: plan.path }],
      ["desktop_worktree_terminal_check", { path: plan.path }],
    ]);
  });

  it("refuses at preview while a desktop terminal is open in the folder", async () => {
    terminalCheck = () => {
      throw new Error("Close the terminals using this worktree first.");
    };
    vi.mocked(remoteRequest).mockResolvedValueOnce(plan);
    await expect(preview()).rejects.toThrow("Close the terminals");
    vi.mocked(remoteRequest).mockClear();
    // No preview was kept, so the apply cannot reach the Host either.
    await expect(applyPlan()).rejects.toThrow("preview expired");
    expect(remoteRequest).not.toHaveBeenCalled();
  });

  it("refuses the apply when a terminal was opened after the preview", async () => {
    vi.mocked(remoteRequest).mockResolvedValueOnce(plan);
    await preview();
    vi.mocked(remoteRequest).mockClear();
    terminalCheck = () => {
      throw new Error("Close the terminals using this worktree first.");
    };
    await expect(applyPlan()).rejects.toThrow("Close the terminals");
    expect(remoteRequest).not.toHaveBeenCalled();
  });

  it("sends no apply while text open in the folder cannot reach the Host", async () => {
    vi.mocked(remoteRequest).mockResolvedValueOnce(plan);
    vi.mocked(settleEditorDrafts).mockRejectedValue(new Error("flush failed"));
    await expect(preview()).rejects.toThrow("flush failed");
    vi.mocked(remoteRequest).mockClear();
    await expect(applyPlan()).rejects.toThrow();
    expect(remoteRequest).not.toHaveBeenCalled();
  });

  it("does not let a failing editor outside the folder stop the preview", async () => {
    vi.mocked(remoteRequest).mockResolvedValueOnce(plan);
    vi.mocked(flushEditorDrafts).mockRejectedValue(new Error("other project"));
    await expect(preview()).resolves.toEqual(plan);
  });

  it("rejects a plan for another workspace or revision", async () => {
    vi.mocked(remoteRequest).mockResolvedValueOnce({ ...plan, expectedRevision: 5 });
    await expect(preview()).rejects.toThrow("preview again");
  });

  it("rejects a receipt that retained another branch", async () => {
    vi.mocked(remoteRequest)
      .mockResolvedValueOnce(plan)
      .mockResolvedValueOnce({ ...receipt, retainedBranchRef: "refs/heads/other" });
    await preview();
    await expect(applyPlan()).rejects.toThrow("different cleanup receipt");
  });
});

it("keeps remote cleanup on its owning machine without a local native removal", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue(["workspaces.lifecycle.v1"]);
  await workspaceRequest(
    "workspaces.cleanup.plan",
    { workspaceId: "owned", expectedRevision: 4 },
    { cwd: "remote://env-remote/repo" },
  );
  expect(remoteRequest).toHaveBeenCalledWith(
    "remote-machine",
    "workspaces.cleanup.plan",
    { workspaceId: "owned", expectedRevision: 4 },
    false,
    true,
  );
  expect(
    vi.mocked(invoke).mock.calls.some(([command]) => command === "desktop_worktree_terminal_check"),
  ).toBe(false);
  expect(settleEditorDrafts).not.toHaveBeenCalled();
});

it("requires publication support for publish reviews and never retries an uncertain write", async () => {
  await expect(
    workspaceRequest(
      "workspaces.delivery.review",
      {
        workspaceId: "owned",
        expectedRevision: 4,
        action: "publish",
        publication: {
          repository: "owner/repo",
          remote: "origin",
          baseBranchRef: "refs/heads/main",
          headBranchRef: "refs/heads/work",
          title: "Change",
          body: "",
        },
      },
      { cwd: "/repo" },
    ),
  ).rejects.toThrow("Update bycoda Host");
  expect(remoteRequest).not.toHaveBeenCalled();
  vi.mocked(remoteRequest).mockRejectedValue(new Error("connection lost"));
  await expect(
    workspaceRequest(
      "workspaces.delivery.merge",
      {
        workspaceId: "owned",
        expectedRevision: 4,
        idempotencyKey: "same-op",
        planToken: "review-shas",
      },
      { cwd: "/repo" },
    ),
  ).rejects.toThrow("connection lost");
  expect(remoteRequest).toHaveBeenCalledTimes(1);
});

it("reuses a successful per-send capability lookup, never a failure, until reset on machine changes", async () => {
  vi.mocked(machineCapabilities).mockRejectedValueOnce(new Error("offline"));
  await expect(getSendWorkspaceCapabilities({ cwd: "/repo" })).rejects.toThrow("offline");
  await Promise.resolve();
  expect(await getSendWorkspaceCapabilities({ cwd: "/repo" })).toContain("workspaces.managed.v1");
  expect(await getSendWorkspaceCapabilities({ cwd: "/repo" })).toContain("workspaces.managed.v1");
  expect(machineCapabilities).toHaveBeenCalledTimes(2);
  resetSendWorkspaceCapabilities();
  await getSendWorkspaceCapabilities({ cwd: "/repo" });
  expect(machineCapabilities).toHaveBeenCalledTimes(3);
});
