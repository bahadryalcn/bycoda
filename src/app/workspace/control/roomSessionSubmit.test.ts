import { beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { resetSessionsStore } from "../../../features/sessions/model/sessionsStore";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  read: vi.fn(),
  getSession: vi.fn(),
  run: vi.fn(),
  here: vi.fn(),
  remote: vi.fn(),
  locked: new Set<string>(),
}));
vi.mock("../../../features/group-lock/model/groupLock", () => ({
  getGroupLockView: () => ({ lock: { lockedProjectKeys: mocks.locked } }),
}));
vi.mock("./appRequest", () => ({
  AppRequestRefusedError: class extends Error {},
  AppRequestUnknownError: class extends Error {},
  sendAppRequest: mocks.send,
  readAppRequest: mocks.read,
}));
vi.mock("../../../features/orchestration/model/orchestration", () => ({
  orchestrator: { run: mocks.run },
}));
vi.mock("../../../features/sessions/data/sessionStore", () => ({ getSession: mocks.getSession }));
vi.mock("../../../features/connections/model/sessionExecutionBinding", () => ({
  sessionRunsHere: mocks.here,
}));
vi.mock("../../../features/connections/model/sessionMachineTarget", () => ({
  remoteSessionProject: mocks.remote,
}));

import { AppRequestRefusedError, AppRequestUnknownError } from "./appRequest";
import { readRoomSubmission, submitRoomSession } from "./roomSessionSubmit";

const target = { projectCwd: "C:/shop", valid: () => true };
const input = { sessionId: "chat", requestId: "room-123", text: "work" };
const lookup = { sessionId: "chat", submissionId: "room-123" };
const allowed = async () => true;
let chat: Session;

beforeEach(() => {
  chat = { ...newSession("codex", "C:/shop"), id: "chat" };
  resetSessionsStore([]);
  mocks.locked.clear();
  mocks.getSession.mockReset().mockImplementation(async () => chat);
  mocks.send.mockReset().mockResolvedValue({ alreadyRecorded: false, draft: false });
  mocks.read.mockReset().mockResolvedValue(undefined);
  mocks.run.mockReset().mockReturnValue(null);
  mocks.here.mockReset().mockReturnValue(true);
  mocks.remote.mockReset().mockReturnValue(undefined);
});

it("sends to a started chat that the Host runs, also when it is closed", async () => {
  expect(await submitRoomSession(input, target, allowed)).toEqual({
    action: "workspace.sessions.submit",
    status: "accepted",
    requestId: "room-123",
    sessionId: "chat",
    alreadySubmitted: false,
  });
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      session: chat,
      requestId: "room-123",
      text: "work",
      agentText: true,
    }),
  );
  mocks.send.mockResolvedValue({ alreadyRecorded: true, draft: false });
  expect(await submitRoomSession(input, target, allowed)).toMatchObject({ alreadySubmitted: true });
});

it("follows new Room turns once and never re-arms a completed follow from a receipt", async () => {
  const follow = vi.fn(async () => {});
  await submitRoomSession(input, target, allowed, undefined, follow);
  expect(follow).toHaveBeenCalledExactlyOnceWith("chat", "C:/shop");
  mocks.send.mockResolvedValue({ alreadyRecorded: true, draft: false });
  await submitRoomSession(input, target, allowed, undefined, follow);
  expect(follow).toHaveBeenCalledTimes(1);
});

it("passes on how to open a chat that has not started", async () => {
  const open = vi.fn(allowed);
  await submitRoomSession(input, target, allowed, open);
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ open }));
  expect(open).not.toHaveBeenCalled();
});

it("refuses chats outside the Room's authority, also by the Host's copy", async () => {
  await submitRoomSession(input, target, allowed);
  const { allows } = mocks.send.mock.calls[0][0];
  expect(allows(chat)).toBe(true);
  expect(allows({ ...chat, orchestrationLeadId: "lead" })).toBe(false);
  expect(allows({ ...chat, inboxAsk: true })).toBe(false);
  expect(allows({ ...chat, cwd: "C:/other" })).toBe(false);
  // The Host copy has the project folder as cwd, so a worktree is no other project.
  expect(allows({ ...chat, worktreeCwd: "C:/shop-wt/a" })).toBe(true);
  expect(allows({ ...chat, cwd: "", worktreeCwd: undefined })).toBe(false);
  expect(allows({ ...chat, modelSettings: { backgroundOwner: "task" } })).toBe(false);
  mocks.send.mockClear();

  const refuse = () =>
    expect(submitRoomSession(input, target, allowed)).rejects.toThrow("local desktop target");
  mocks.here.mockReturnValue(false);
  await refuse();
  mocks.here.mockReturnValue(true);
  mocks.remote.mockReturnValue({});
  await refuse();
  mocks.remote.mockReturnValue(undefined);
  mocks.run.mockReturnValue({});
  await refuse();
  mocks.run.mockReturnValue(null);
  chat = { ...chat, id: "other" };
  await refuse();
  expect(mocks.send).not.toHaveBeenCalled();
});

it("passes the authority and target check on to every later wait", async () => {
  let valid = true;
  const authorize = vi.fn(allowed);
  await submitRoomSession(input, { ...target, valid: () => valid }, authorize);
  const { admit } = mocks.send.mock.calls[0][0];
  await expect(admit()).resolves.toBeUndefined();
  valid = false;
  await expect(admit()).rejects.toThrow("authority is unavailable");
  valid = true;
  authorize.mockResolvedValueOnce(false);
  await expect(admit()).rejects.toThrow("authority is unavailable");
  // The target may lock while the authority check itself waits.
  authorize.mockImplementationOnce(async () => {
    valid = false;
    return true;
  });
  await expect(admit()).rejects.toThrow("authority is unavailable");
});

it("sends nothing when authority ends while the chat loads", async () => {
  // Only the chat's own worktree is locked, so the Room's target is still valid.
  chat = { ...chat, worktreeCwd: "/shop-wt/a" };
  await submitRoomSession(input, target, allowed);
  const { admit, allows } = mocks.send.mock.calls[0][0];
  await expect(admit()).resolves.toBeUndefined();
  mocks.locked.add("/shop-wt/a");
  await expect(admit()).rejects.toThrow("local desktop target");
  expect(allows(chat)).toBe(false);
  mocks.send.mockClear();
  await expect(submitRoomSession(input, target, allowed)).rejects.toThrow("local desktop target");
  mocks.locked.clear();

  const authorize = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(submitRoomSession(input, target, authorize)).rejects.toThrow(
    "authority is unavailable",
  );
  expect(mocks.send).not.toHaveBeenCalled();
});

it("reports an unknown outcome when authority ends after the send", async () => {
  const authorize = vi.fn(allowed);
  mocks.send.mockImplementation(async () => {
    authorize.mockResolvedValue(false);
    return { alreadyRecorded: false, draft: false };
  });
  await expect(submitRoomSession(input, target, authorize)).rejects.toBeInstanceOf(
    AppRequestUnknownError,
  );
});

it("reads a submission from the Host and never sends", async () => {
  expect(await readRoomSubmission(lookup, target, allowed)).toEqual({
    ...lookup,
    state: "unknown",
  });
  mocks.read.mockResolvedValue({ receipt: {}, block: { id: "block", role: "user", text: "work" } });
  expect(await readRoomSubmission(lookup, target, allowed)).toEqual({
    ...lookup,
    state: "recorded",
    blockId: "block",
  });
  mocks.read.mockRejectedValue(new Error("offline"));
  expect(await readRoomSubmission(lookup, target, allowed)).toMatchObject({ state: "unknown" });
  expect(mocks.send).not.toHaveBeenCalled();
});

it("keeps preflight authorization separate from dispatch admission", async () => {
  const calls: (boolean | undefined)[] = [];
  const authorize = vi.fn(async (preflight?: boolean) => {
    calls.push(preflight);
    return true;
  });
  mocks.send.mockImplementationOnce(async ({ admit }) => {
    await admit("preflight");
    throw new Error("Session is busy or has an unsent draft.");
  });
  await expect(submitRoomSession(input, target, authorize)).rejects.toThrow(
    "Session is busy or has an unsent draft.",
  );
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every((preflight) => preflight === true)).toBe(true);

  calls.length = 0;
  let valid = true;
  const raceAuthorize = vi.fn(async (preflight?: boolean) => {
    calls.push(preflight);
    if (preflight === false) valid = false;
    return true;
  });
  mocks.send.mockImplementationOnce(async ({ admit }) => {
    await admit("dispatch");
    return { alreadyRecorded: false, draft: false };
  });
  await expect(
    submitRoomSession(input, { ...target, valid: () => valid }, raceAuthorize),
  ).rejects.toBeInstanceOf(AppRequestRefusedError);
  expect(calls[calls.length - 1]).toBe(false);
});
