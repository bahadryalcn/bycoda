import { beforeEach, expect, it, vi } from "vitest";
import { remoteRequest } from "../../connections/model/connections";
import type { RemoteMachine } from "../../connections/model/protocol";
import { machineCapabilities, machineProjects } from "../../automations/model/machineSnapshot";
import {
  WORK_COMPOSE_CAPABILITY,
  workRecordId,
} from "../../../shared/model/host-contracts/work-draft";
import { newTaskDraft } from "./taskClient";
import { taskClientErrors } from "./taskClientErrors";
import {
  composeWork,
  saveBoardTask,
  settleComposeAttempt,
  WorkTargetChangedError,
} from "./workComposeClient";
import { newComposerDraft, withComposerChoice } from "./workComposerDraft";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(),
}));
vi.mock("../../connections/model/connections", () => ({ remoteRequest: vi.fn() }));
vi.mock("../../connections/model/remoteMachineChannel", () => ({
  subscribeRemoteMachineChannel: vi.fn(),
}));
vi.mock("../../automations/model/machineSnapshot", () => ({
  machineCapabilities: vi.fn(),
  machineProjects: vi.fn(),
  invalidateMachineSnapshot: vi.fn(),
}));

const local: RemoteMachine = {
  id: "local",
  environmentId: "local-env",
  name: "My PC",
  endpoint: "http://127.0.0.1:3776",
  localHost: true,
};

const planDraft = () =>
  withComposerChoice(
    newComposerDraft({ ...newTaskDraft("G:/app", "codex", "gpt-5"), prompt: "Plan the release." }),
    { shape: "plan" },
  );

const calls = (method: string) =>
  vi.mocked(remoteRequest).mock.calls.filter((call) => call[1] === method);

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(machineProjects).mockResolvedValue([{ id: "p", cwd: "G:/app", name: "app" }]);
  vi.mocked(machineCapabilities).mockResolvedValue([WORK_COMPOSE_CAPABILITY]);
});

it("uploads an epic's image to the executing Host and sends only its reference", async () => {
  const image = {
    id: crypto.randomUUID(),
    name: "shot.png",
    mimeType: "image/png",
    size: 3,
    kind: "image" as const,
  };
  const draft = {
    ...planDraft(),
    attachments: [{ ...image, data: "YWJj", path: "G:/private/shot.png" }],
  };
  await expect(composeWork([local], draft)).rejects.toThrow(
    /Update bycoda on this project’s computer/,
  );
  expect(remoteRequest).not.toHaveBeenCalled();
  vi.mocked(machineCapabilities).mockResolvedValue([
    WORK_COMPOSE_CAPABILITY,
    "work.attachments.v1",
  ]);
  vi.mocked(remoteRequest).mockImplementation(async (_, method) =>
    method === "attachments.upload" ? { offset: 3 } : { kind: "goal", id: "work-1" },
  );
  await composeWork([local], draft);
  expect(calls("attachments.upload")[0]?.[0]).toBe(local.id);
  const payload = calls("work.compose")[0]?.[2];
  expect(payload).toMatchObject({ draft: { attachments: [image] } });
  expect(JSON.stringify(payload)).not.toContain("G:/private");
  expect(JSON.stringify(payload)).not.toContain("YWJj");
});

it("sends one work.compose keyed by the draft's receipt", async () => {
  vi.mocked(remoteRequest).mockResolvedValue({ kind: "goal", id: "work-1" });
  const draft = planDraft();
  await expect(composeWork([local], draft)).resolves.toEqual({ kind: "goal", id: "work-1" });
  const [[machineId, , params]] = calls("work.compose");
  expect(machineId).toBe("local");
  expect(params).toMatchObject({
    draft: { requestId: draft.creation!.id, shape: "plan", projectIds: ["p"] },
  });
});

it("refuses a Host without work.compose before writing", async () => {
  vi.mocked(machineCapabilities).mockResolvedValue([]);
  await expect(composeWork([local], planDraft())).rejects.toThrow("Update");
  expect(remoteRequest).not.toHaveBeenCalled();
});

it("returns the exact Host and project of a newly scheduled automation", async () => {
  vi.mocked(remoteRequest).mockResolvedValue({ kind: "automation", id: "scheduled" });
  const draft = withComposerChoice(planDraft(), { when: "repeat" });
  await expect(composeWork([local], draft)).resolves.toMatchObject({
    kind: "automation",
    automationTarget: {
      id: "scheduled",
      machineId: "local",
      environmentId: "local-env",
      projectId: "p",
    },
  });
});

it("resends an unchanged draft after a lost reply: the Host returns the first result", async () => {
  vi.mocked(remoteRequest)
    .mockRejectedValueOnce(new Error("lost reply"))
    .mockResolvedValue({ kind: "goal", id: "work-1" });
  const draft = planDraft();
  await expect(composeWork([local], draft)).rejects.toThrow("lost reply");
  await composeWork([local], draft);
  expect(calls("work.compose")).toHaveLength(2);
  expect(calls("epics.list")).toHaveLength(0);
});

it("gives the target before it sends, and sends nothing when that fails", async () => {
  vi.mocked(remoteRequest).mockResolvedValue({ kind: "goal", id: "work-1" });
  const draft = planDraft();
  const full = vi.fn(() => {
    throw new Error("storage is full");
  });
  await expect(composeWork([local], draft, full)).rejects.toThrow("storage is full");
  expect(calls("work.compose")).toHaveLength(0);
  expect(draft.creation?.attempted).toBeUndefined();

  const save = vi.fn(() => expect(calls("work.compose")).toHaveLength(0));
  await composeWork([local], draft, save);
  expect(save).toHaveBeenCalledWith(JSON.stringify(["local", "local-env", "p"]), "local-env");
  expect(calls("work.compose")).toHaveLength(1);
});

it("looks for a restored attempt first, and never on another Host", async () => {
  const draft = planDraft();
  const target = JSON.stringify(["local", "local-env", "p"]);
  const restored = { id: draft.creation!.id, target, attempted: true, via: "goal" as const };
  const id = await workRecordId(restored.id);
  vi.mocked(remoteRequest).mockResolvedValue([{ id }]);
  await expect(composeWork([local], { ...draft, creation: { ...restored } })).resolves.toEqual({
    kind: "goal",
    id,
    recovered: true,
  });

  vi.mocked(remoteRequest).mockClear();
  await expect(
    composeWork([{ ...local, environmentId: "new-env" }], { ...draft, creation: restored }),
  ).rejects.toBeInstanceOf(WorkTargetChangedError);
  expect(remoteRequest).not.toHaveBeenCalled();
});

it("returns the earlier save instead of sending a changed draft", async () => {
  const draft = planDraft();
  const id = await workRecordId(draft.creation!.id);
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method) => {
    if (method === "work.compose") throw new Error("lost reply");
    if (method === "epics.list") return [{ id }];
    throw new Error(`unexpected ${method}`);
  });
  await expect(composeWork([local], draft)).rejects.toThrow("lost reply");
  await expect(
    composeWork([local], { ...draft, prompt: "Plan the release, twice." }),
  ).resolves.toEqual({ kind: "goal", id, recovered: true });
  expect(calls("work.compose")).toHaveLength(1);
});

it("sends the changed draft under the same id once the earlier save is known absent", async () => {
  const draft = planDraft();
  vi.mocked(remoteRequest)
    .mockRejectedValueOnce(new Error("lost reply"))
    .mockResolvedValueOnce([])
    .mockResolvedValue({ kind: "goal", id: "work-1" });
  await expect(composeWork([local], draft)).rejects.toThrow("lost reply");
  await composeWork([local], { ...draft, prompt: "Changed." });
  const sent = calls("work.compose");
  expect(sent).toHaveLength(2);
  expect((sent[1][2] as { draft: { requestId: string } }).draft.requestId).toBe(draft.creation!.id);
});

it("writes nothing when the earlier save cannot be checked", async () => {
  const draft = withComposerChoice(planDraft(), { shape: "task", when: "repeat" });
  vi.mocked(remoteRequest)
    .mockRejectedValueOnce(new Error("lost reply"))
    .mockRejectedValueOnce(new Error("offline"));
  await expect(composeWork([local], draft)).rejects.toThrow("lost reply");
  await expect(composeWork([local], { ...draft, prompt: "Changed." })).rejects.toThrow("offline");
  expect(calls("automations.list")).toHaveLength(1);
  expect(calls("work.compose")).toHaveLength(1);
});

it("settles an uncertain plan attempt before the same receipt goes to tasks.save", async () => {
  const draft = planDraft();
  vi.mocked(remoteRequest)
    .mockRejectedValueOnce(new Error("lost reply"))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce([{ id: await workRecordId(draft.creation!.id) }]);
  await expect(composeWork([local], draft)).rejects.toThrow("lost reply");
  const copy = structuredClone(draft);
  // Known absent: the receipt is cleared for a task save under the same id.
  await expect(settleComposeAttempt([local], draft)).resolves.toBeUndefined();
  expect(draft.creation).toEqual({ id: copy.creation!.id, target: copy.creation!.target });
  // Landed: the earlier plan is returned and no task is written.
  await expect(settleComposeAttempt([local], copy)).resolves.toMatchObject({
    kind: "goal",
    recovered: true,
  });
});

const taskDraft = () => ({
  ...newTaskDraft("G:/app", "codex", "gpt-5"),
  prompt: "Fix the label.",
  preflightRequirements: [{ kind: "skill" as const, id: "notes", required: true }],
  workflowId: "release",
  workflowVersion: 2,
});

const hostTask = (id: string) => ({
  id,
  projectId: "p",
  title: "Fix the label.",
  prompt: "Fix the label.",
  harness: "codex",
  model: "gpt-5",
  runtimeMode: "auto",
  status: "todo",
  createdAt: 1,
  updatedAt: 1,
});

it("creates a board task through work.compose, keeping its resources and template", async () => {
  const draft = taskDraft();
  const id = await workRecordId(draft.creation!.id);
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method) => {
    if (method === "work.compose") return { kind: "task", id };
    if (method === "tasks.list") return [hostTask(id)];
    throw new Error(`unexpected ${method}`);
  });
  const saved = await saveBoardTask([local], draft, "todo");
  expect(saved).toMatchObject({ id, machineId: "local", cwd: "G:/app" });
  const [[, , params]] = calls("work.compose");
  expect(params).toMatchObject({
    draft: {
      requestId: draft.creation!.id,
      shape: "task",
      when: { kind: "later" },
      projectIds: ["p"],
      preflightRequirements: [{ kind: "skill", id: "notes", required: true }],
      workflow: { id: "release", version: 2 },
      // The model the owner picked stays the task's model.
      execution: { modelChoice: { kind: "fixed" } },
    },
  });
  expect(calls("tasks.save")).toHaveLength(0);
});

it("resends the same task draft after a lost reply and creates one task", async () => {
  const draft = taskDraft();
  const id = await workRecordId(draft.creation!.id);
  let replies = 0;
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method) => {
    if (method === "work.compose") {
      if (replies++ === 0) throw new Error("lost reply");
      return { kind: "task", id };
    }
    if (method === "tasks.list") return [hostTask(id)];
    throw new Error(`unexpected ${method}`);
  });
  await expect(saveBoardTask([local], draft, "queued")).rejects.toThrow("lost reply");
  await expect(saveBoardTask([local], draft, "queued")).resolves.toMatchObject({ id });
  const sent = calls("work.compose");
  expect(sent).toHaveLength(2);
  expect(sent[0][2]).toEqual(sent[1][2]);
});

it("keeps tasks.save for an edit and for a Host without work.compose", async () => {
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method, params) => {
    if (method === "tasks.save") return { ...hostTask("t"), ...(params as { task: object }).task };
    if (method === "tasks.list") return [];
    throw new Error(`unexpected ${method}`);
  });
  const plain = () => ({
    ...newTaskDraft("G:/app", "codex", "gpt-5"),
    prompt: "Fix the label.",
    continueUntilDone: false,
  });
  await saveBoardTask([local], { ...plain(), id: "t", creation: undefined }, "queued");
  vi.mocked(machineCapabilities).mockResolvedValue([]);
  await saveBoardTask([local], plain(), "queued");
  expect(calls("tasks.save")).toHaveLength(2);
  expect(calls("work.compose")).toHaveLength(0);
});

it("sends a multi-project plan with every project, the lead first", async () => {
  vi.mocked(machineProjects).mockResolvedValue([
    { id: "p", cwd: "G:/app", name: "app" },
    { id: "q", cwd: "G:/api", name: "api" },
  ]);
  vi.mocked(remoteRequest).mockResolvedValue({ kind: "goal", id: "work-1" });
  await composeWork([local], { ...planDraft(), planCwds: ["G:/api"] });
  const [[, , params]] = calls("work.compose");
  expect(params).toMatchObject({ draft: { projectIds: ["p", "q"] } });
});

it("checks an uncertain tasks.save under its own id before composing", async () => {
  const draft = planDraft();
  draft.creation = { ...draft.creation!, attempted: true };
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method) => {
    if (method === "tasks.list") return "not a list";
    throw new Error(`unexpected ${method}`);
  });
  await expect(composeWork([local], draft)).rejects.toThrow(taskClientErrors.creationUnchecked());
  expect(calls("work.compose")).toHaveLength(0);
});

it("does not force a fixed modelChoice when saving a crew task without model routing", async () => {
  const draft = {
    ...taskDraft(),
    executor: { kind: "crew" as const, crewDefinitionId: "crew-1" },
    continueUntilDone: false,
    review: false,
    modelChoice: undefined,
  };
  const id = await workRecordId(draft.creation!.id);
  vi.mocked(remoteRequest).mockImplementation(async (_machine, method) => {
    if (method === "work.compose") return { kind: "task", id };
    if (method === "tasks.list") return [hostTask(id)];
    throw new Error(`unexpected ${method}`);
  });
  await saveBoardTask([local], draft, "queued");
  const [[, , params]] = calls("work.compose");
  expect(
    (params as { draft: { execution: { modelChoice?: unknown } } }).draft.execution,
  ).not.toHaveProperty("modelChoice");
});

it("creates a projectless repeating task without requiring a project on the Host (K10)", async () => {
  const remote: RemoteMachine = {
    id: "remote-1",
    environmentId: "remote-env",
    name: "Studio",
    endpoint: "http://10.0.0.2:3776",
  };
  vi.mocked(remoteRequest).mockResolvedValue({ kind: "automation", id: "auto-1" });
  const draft = withComposerChoice(
    newComposerDraft({
      ...newTaskDraft("", "codex", "gpt-5"),
      machineId: "remote-1",
      prompt: "Check daily summary.",
    }),
    { when: "repeat" },
  );
  const res = await composeWork([local, remote], draft);
  expect(res).toMatchObject({
    kind: "automation",
    id: "auto-1",
    automationTarget: { id: "auto-1", machineId: "remote-1", projectId: "" },
  });
  expect(machineProjects).not.toHaveBeenCalled();
  const [[machineId, , params]] = calls("work.compose");
  expect(machineId).toBe("remote-1");
  expect(params).toMatchObject({ draft: { projectIds: [], shape: "task" } });
});
