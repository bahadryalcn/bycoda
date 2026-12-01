import { beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../../../features/sessions/model/session";
import { getSessions, resetSessionsStore } from "../../../features/sessions/model/sessionsStore";
import type { VoiceSessionCreate } from "../../../features/voice/model/voiceWorkspaceActions";

const mocks = vi.hoisted(() => ({ send: vi.fn(), locked: new Set<string>() }));
vi.mock("../../../features/group-lock/model/groupLock", async (original) => ({
  ...(await original<typeof import("../../../features/group-lock/model/groupLock")>()),
  getGroupLockView: () => ({ lock: { lockedProjectKeys: mocks.locked } }),
}));
vi.mock("./appRequest", () => ({
  AppRequestUnknownError: class extends Error {},
  readAppRequest: vi.fn(),
  sendAppRequest: mocks.send,
}));
vi.mock("../../../features/orchestration/model/orchestration", () => ({
  orchestrator: { run: () => null },
}));
vi.mock("../../../features/sessions/data/sessionStore", () => ({ getSession: async () => null }));
vi.mock("../../../features/connections/model/sessionExecutionBinding", () => ({
  sessionRunsHere: () => true,
}));
vi.mock("../../../features/connections/model/sessionMachineTarget", () => ({
  remoteSessionProject: () => undefined,
}));

import { createVoiceWorkspaceActions } from "../bridges/useVoiceWorkspaceActions";
import { AppRequestUnknownError } from "./appRequest";
import { createRoomSession, isSubmittedRoomCreate } from "./roomSessionCreate";

const input = { requestId: "room-1", prompt: "Check the shop", submit: true };
const allowed = async () => true;
const open = vi.fn(allowed);
const follow = vi.fn(async () => {});
let valid = true;
const target = { projectCwd: "/shop", valid: () => valid };
const onCreate = vi.fn(async (request: VoiceSessionCreate) => {
  const chat = newSession("codex", request.projectPath);
  resetSessionsStore([...getSessions(), chat]);
  return chat.id;
});
let workspace: ReturnType<typeof createVoiceWorkspaceActions>;
const create = (operationId = "native-1", change = {}, authorize = allowed) =>
  createRoomSession({ ...input, ...change }, target, authorize, workspace, operationId, open);

beforeEach(() => {
  valid = true;
  mocks.locked.clear();
  mocks.send.mockReset().mockResolvedValue({ alreadyRecorded: false, draft: false });
  open.mockClear();
  onCreate.mockClear();
  follow.mockReset().mockResolvedValue(undefined);
  resetSessionsStore([]);
  workspace = createVoiceWorkspaceActions(() => ({
    getProjects: () => [{ path: "/shop" }],
    getSessions: () => getSessions(),
    getActiveSessionId: () => undefined,
    getProjectPath: () => "/shop",
    onCreate,
    onFollowCreated: follow,
  }));
});

it("takes only creates that send their first message", () => {
  const action = "workspace.sessions.create";
  expect(isSubmittedRoomCreate(action, input)).toBe(true);
  expect(isSubmittedRoomCreate(action, { ...input, submit: false })).toBe(false);
  expect(isSubmittedRoomCreate(action, { requestId: "room-1" })).toBe(false);
  expect(isSubmittedRoomCreate("workspace.sessions.submit", input)).toBe(false);
});

it("opens an empty chat, sends its message, and follows it only when the Host has it", async () => {
  mocks.send.mockImplementation(async () => {
    expect(follow).not.toHaveBeenCalled();
    return { alreadyRecorded: false, draft: false };
  });
  const result = await create("native-1", { harness: "codex", model: "codex:test" });
  const [chat] = getSessions();
  // The pane's own send cannot tell a refusal from a sent message.
  expect(onCreate).toHaveBeenCalledExactlyOnceWith({
    projectPath: "/shop",
    requestId: "native-1",
    prompt: "",
    submit: false,
    workspaceRequestId: "native-1",
    harness: "codex",
    model: "codex:test",
  });
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      session: chat,
      requestId: "native-1",
      text: "Check the shop",
      agentText: true,
      open,
    }),
  );
  expect(result).toEqual({
    action: "workspace.sessions.create",
    status: "accepted",
    projectPath: "/shop",
    sessionId: chat.id,
    submissionId: "native-1",
    submitted: true,
  });
  expect(follow).toHaveBeenCalledExactlyOnceWith({
    sessionId: chat.id,
    projectPath: "/shop",
    prompt: "Check the shop",
  });
});

it("keeps a sent message sent when the chat cannot be followed", async () => {
  follow.mockRejectedValue(new Error("Host offline"));
  expect(await create()).toMatchObject({ status: "accepted", submitted: true });
});

it("names the chat and the reason when its message was refused", async () => {
  for (const reason of ["The budget is used up.", "The account is signed out.", "Refused."]) {
    mocks.send.mockRejectedValueOnce(new Error(reason));
    const result = await create(`native-${reason.length}`);
    expect(result).toMatchObject({
      status: "accepted",
      submitted: false,
      sessionId: getSessions().at(-1)!.id,
      error: expect.stringContaining(reason),
      next: expect.stringContaining("Nothing was sent."),
    });
  }
  expect(follow).not.toHaveBeenCalled();
});

it("reports an unknown outcome as uncertain, and never as a refusal", async () => {
  mocks.send.mockRejectedValue(new AppRequestUnknownError());
  expect(await create()).toMatchObject({
    status: "uncertain",
    sessionId: getSessions()[0].id,
    submissionId: "native-1",
    next: expect.stringContaining("do not create another session"),
  });
  expect(follow).not.toHaveBeenCalled();
});

it("checks the authority, the project and the lock again at every wait", async () => {
  let authorized = true;
  mocks.send.mockImplementation(async (request) => {
    await expect(request.admit()).resolves.toBeUndefined();
    valid = false;
    await expect(request.admit()).rejects.toThrow("authority is unavailable");
    valid = true;
    authorized = false;
    await expect(request.admit()).rejects.toThrow("authority is unavailable");
    authorized = true;
    mocks.locked.add("/shop");
    expect(request.allows(request.session)).toBe(false);
    await expect(request.admit()).rejects.toThrow("local desktop target");
    valid = false;
    throw new Error("The chat Secret plans is busy.");
  });
  const result = await create("native-1", {}, async () => authorized);
  expect(result).toMatchObject({ status: "accepted", submitted: false });
  // The reason could name something that is locked now.
  expect(JSON.stringify(result)).not.toContain("Secret plans");
});

it("sends nothing when authority ends while the chat opens, or after the send says unknown", async () => {
  onCreate.mockImplementationOnce(async (request) => {
    const chat = newSession("codex", request.projectPath);
    resetSessionsStore([chat]);
    valid = false;
    return chat.id;
  });
  expect(await create()).toMatchObject({ submitted: false, sessionId: getSessions()[0].id });
  expect(mocks.send).not.toHaveBeenCalled();

  valid = true;
  mocks.send.mockImplementation(async () => {
    valid = false;
    return { alreadyRecorded: false, draft: false };
  });
  expect(await create("native-2")).toMatchObject({ status: "uncertain" });
  expect(follow).not.toHaveBeenCalled();
});

it("opens nothing without authority or with an invalid request", async () => {
  await expect(create("native-1", {}, async () => false)).rejects.toThrow(
    "authority is unavailable",
  );
  for (const change of [
    { prompt: " " },
    { prompt: "x".repeat(16001) },
    { requestId: "" },
    { submit: false },
  ])
    await expect(create("native-1", change)).rejects.toThrow("Invalid Room session request.");
  expect(await create("native-1", { other: true })).toMatchObject({ status: "rejected" });
  onCreate.mockRejectedValueOnce(new Error("The provider is unavailable."));
  expect(await create("native-2")).toMatchObject({ status: "rejected" });
  expect(mocks.send).not.toHaveBeenCalled();
  expect(getSessions()).toEqual([]);
});

it("uses one chat and one message id for one delivery, and never shares them between Rooms", async () => {
  const results = await Promise.all([create(), create()]);
  expect(onCreate).toHaveBeenCalledOnce();
  expect(new Set(results.map((result) => result.sessionId)).size).toBe(1);
  // `sendAppRequest` sends the same chat and request id at most once.
  for (const [request] of mocks.send.mock.calls)
    expect(request).toMatchObject({ requestId: "native-1", session: getSessions()[0] });

  // Another Room can use the same request id. The native app gives that delivery another id.
  const other = await create("native-2");
  expect(onCreate).toHaveBeenCalledTimes(2);
  expect(other.sessionId).not.toBe(results[0].sessionId);
  expect(mocks.send.mock.lastCall![0].requestId).toBe("native-2");
});
