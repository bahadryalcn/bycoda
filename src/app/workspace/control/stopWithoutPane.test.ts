import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostSession } from "../../../features/connections/model/protocol";
import {
  REMOTE_STOP_CONFIRM_MS,
  resetRemoteStopsForTests,
} from "../../../features/connections/model/remoteTurnStop";
import { newSession, type Session } from "../../../features/sessions/model/session";

const host = vi.hoisted(() => ({
  find: vi.fn(),
  read: vi.fn(),
  dispatch: vi.fn(),
  stored: vi.fn(),
}));
vi.mock("./startedChat", () => ({
  findStartedChat: host.find,
  readStartedChat: host.read,
  startedChatClient: () => ({ dispatchCommand: host.dispatch }),
}));
vi.mock("../../../features/sessions/data/sessionStore", async (original) => ({
  ...(await original<typeof import("../../../features/sessions/data/sessionStore")>()),
  getSession: host.stored,
}));

import { noteShownRun, resetShownRunsForTests } from "./shownRuns";
import { stopWithoutPane } from "./stopWithoutPane";

let chat: Session;
let updatedAt = 1;
const unconfirmed = vi.fn();
const running = (runId: string) =>
  ({
    id: chat.id,
    status: "running",
    runId,
    revision: 5,
    updatedAt: ++updatedAt,
  }) as unknown as HostSession;

beforeEach(() => {
  vi.useFakeTimers();
  resetShownRunsForTests();
  resetRemoteStopsForTests();
  unconfirmed.mockReset();
  chat = newSession("codex", "/shop");
  host.find.mockReset().mockResolvedValue({
    machineId: "local",
    environmentId: "home",
    sessionId: chat.id,
  });
  host.read.mockReset().mockImplementation(async () => running("run-1"));
  host.dispatch.mockReset().mockResolvedValue({ revision: 6 });
  host.stored.mockReset().mockResolvedValue(null);
  noteShownRun(chat.id, running("run-1"));
});

afterEach(() => {
  resetRemoteStopsForTests();
  vi.useRealTimers();
});

it("stops exactly the shown run, once for two presses", async () => {
  await Promise.all([
    stopWithoutPane(chat.id, chat, unconfirmed),
    stopWithoutPane(chat.id, chat, unconfirmed),
  ]);
  expect(host.dispatch).toHaveBeenCalledOnce();
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({
    type: "cancel",
    sessionId: chat.id,
    runId: "run-1",
  });
});

it("never stops a newer run, and the next press means that one", async () => {
  host.read.mockImplementation(async () => running("run-2"));
  await expect(stopWithoutPane(chat.id, chat, unconfirmed)).rejects.toThrow("not shown here");
  expect(host.dispatch).not.toHaveBeenCalled();
  await stopWithoutPane(chat.id, chat, unconfirmed);
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({ runId: "run-2" });
});

it("keeps the run shown at the press when a newer one appears while it waits", async () => {
  host.find.mockImplementation(async () => {
    noteShownRun(chat.id, running("run-2"));
    return { machineId: "local", environmentId: "home", sessionId: chat.id };
  });
  host.read.mockImplementation(async () => running("run-2"));
  await expect(stopWithoutPane(chat.id, chat, unconfirmed)).rejects.toThrow("not shown here");
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("stops nothing when the run already ended", async () => {
  host.read.mockImplementation(async () => ({ ...running("run-1"), status: "idle" }));
  await stopWithoutPane(chat.id, chat, unconfirmed);
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("gives the Host's reason when the run may still be going", async () => {
  host.dispatch.mockRejectedValue(new Error("Permission denied"));
  await expect(stopWithoutPane(chat.id, chat, unconfirmed)).rejects.toThrow("Permission denied");
});

it("reports an accepted Stop whose turn did not end", async () => {
  await stopWithoutPane(chat.id, chat, unconfirmed);
  await vi.advanceTimersByTimeAsync(REMOTE_STOP_CONFIRM_MS);
  expect(unconfirmed).toHaveBeenCalledOnce();
});

it("finds a closed chat, and says when there is none", async () => {
  host.stored.mockResolvedValueOnce(chat);
  await stopWithoutPane(chat.id, undefined, unconfirmed);
  expect(host.find).toHaveBeenCalledWith(chat, true);
  expect(host.dispatch).toHaveBeenCalledOnce();
  await expect(stopWithoutPane(chat.id, undefined, unconfirmed)).rejects.toThrow("not found");
});
