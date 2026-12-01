import { beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../../features/sessions/model/session";
import { resetSessionsStore, sessionsRef } from "../../../features/sessions/model/sessionsStore";
import { appRequestCommandId } from "../../../shared/lib/id/appRequestId";

const host = vi.hoisted(() => ({
  created: true,
  status: "idle",
  projectId: "shop",
  capabilities: [] as string[],
  machineEnabled: true,
  request: vi.fn(),
  session: { id: "", cwd: "", blocks: [] as unknown[] },
  receipts: new Map<string, { commandId: string; sessionId: string; revision: number }>(),
  dispatch: vi.fn(),
  statusRead: vi.fn(),
  pending: vi.fn(),
  budgets: vi.fn(),
  gate: vi.fn(),
  getSession: vi.fn(),
}));
vi.mock("../../../features/connections/model/connections", () => ({
  remoteRequest: host.request,
  sessionExecutionClientForMachine: () => ({
    commandStatus: host.statusRead,
    dispatchCommand: host.dispatch,
  }),
  loadRemoteCapabilities: async () => host.capabilities,
  remoteMachineFor: async () => ({ id: "laptop" }),
  remoteSessionFor: (id: string) => (id === "tab" ? "chat" : undefined),
}));
vi.mock("../../../features/connections/model/machineEnabled", () => ({
  isMachineEnabled: () => host.machineEnabled,
}));
vi.mock("../../../features/connections/model/sessionMachineTarget", () => ({
  remoteSessionProject: (session: { cwd: string }) =>
    session.cwd === "connected:/shop"
      ? { key: session.cwd, environmentId: "there", projectId: "shop", cwd: "/shop" }
      : undefined,
  remoteSessionProjectKey: (session: { cwd: string }) => session.cwd,
}));
vi.mock("../../../features/connections/model/localHost", () => ({
  refreshLocalHostSessions: vi.fn(async () => {}),
}));
vi.mock("../../../features/connections/model/sessionExecutionBinding", () => ({
  hostSessionBinding: (session: { id: string }) => ({
    machineId: "machine",
    environmentId: "here",
    projectId: "shop",
    sessionId: session.id,
    created: host.created,
  }),
}));
vi.mock("../../../features/connections/model/remoteOutbox", () => ({
  readDurableRemoteCommand: host.pending,
  remoteIntentAuthority: () => ({}),
}));
vi.mock("../../../features/connections/model/remoteSessionDirs", () => ({
  remoteSessionAdditionalDirs: () => [],
}));
vi.mock("../../../features/connections/model/sendBudgetGate", () => ({
  gateSendBudget: host.gate,
  sendBudgetIdentity: (session: Session) => session.model,
}));
vi.mock("../../../features/usage/public/sendBudgetGate", () => ({
  blockingUsageBudgets: host.budgets,
}));
vi.mock("../../../features/sessions/data/sessionStore", () => ({ getSession: host.getSession }));

import {
  AppRequestUnknownError,
  readAppRequest,
  readRequestedChat,
  sendAppRequest,
} from "./appRequest";

type Sent = { type: string; commandId: string; sessionId: string; text: string };
/** Like the Host: a command id is recorded once, and its message has the same id. */
const record = (command: Sent) => {
  const saved = host.receipts.get(command.commandId);
  if (saved) return saved;
  const receipt = { commandId: command.commandId, sessionId: command.sessionId, revision: 2 };
  host.receipts.set(command.commandId, receipt);
  host.session.blocks.push({
    id: command.commandId,
    role: "user",
    text: command.text,
    ...(command.type === "draft" ? { draft: true } : {}),
  });
  return receipt;
};

let chat: Session;
const send = (patch: Partial<Parameters<typeof sendAppRequest>[0]> = {}) =>
  sendAppRequest({
    session: chat,
    requestId: "request-1",
    text: "Check the shop",
    allows: () => true,
    admit: async () => {},
    ...patch,
  });

beforeEach(() => {
  // What the app knows about a closed chat: no pane and no messages.
  chat = { ...newSession("codex", "/shop"), id: "chat" };
  resetSessionsStore([chat]);
  host.created = true;
  host.status = "idle";
  host.projectId = "shop";
  host.capabilities = [];
  host.machineEnabled = true;
  host.request.mockReset().mockImplementation(async () => ({
    status: host.status,
    projectId: host.projectId,
    session: host.session,
    revision: 1,
  }));
  host.session = { ...chat, blocks: [] };
  host.receipts.clear();
  host.dispatch.mockReset().mockImplementation(async (command: Sent) => record(command));
  host.statusRead
    .mockReset()
    .mockImplementation(async (id: string) => host.receipts.get(id) ?? null);
  host.pending.mockReset().mockResolvedValue({ revision: 0 });
  host.budgets.mockReset().mockReturnValue([]);
  host.gate.mockReset().mockResolvedValue({ kind: "send" });
  host.getSession.mockReset().mockResolvedValue(null);
});

it("sends to a started chat without a pane and answers from the Host record", async () => {
  expect(await readAppRequest(chat, "request-1")).toBeUndefined();
  expect(await send()).toEqual({ alreadyRecorded: false, draft: false });
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({
    type: "send",
    commandId: await appRequestCommandId("chat", "request-1"),
    sessionId: "chat",
    text: "Check the shop",
  });
  expect((await readAppRequest(chat, "request-1"))?.block?.text).toBe("Check the shop");
});

it("never sends a repeated request again, also when nothing is left in memory", async () => {
  await send();
  host.status = "running";
  resetSessionsStore([]);
  expect(await send()).toEqual({ alreadyRecorded: true, draft: false });
  await expect(send({ text: "Something else" })).rejects.toThrow("different submission");
  expect(host.dispatch).toHaveBeenCalledOnce();
});

it("records one message when two windows send the same request at once", async () => {
  await Promise.all([send(), send()]);
  expect(host.session.blocks).toHaveLength(1);
});

it("accepts a message whose reply was lost, because the Host recorded it", async () => {
  host.dispatch.mockImplementation(async (command: Sent) => {
    record(command);
    throw new Error("connection closed");
  });
  expect(await send()).toEqual({ alreadyRecorded: true, draft: false });
  expect(host.session.blocks).toHaveLength(1);
});

it("reports an unknown outcome, and a retry finds the first attempt", async () => {
  host.dispatch.mockRejectedValueOnce(
    Object.assign(new Error("no reply"), { delivery: "unknown" }),
  );
  await expect(send()).rejects.toBeInstanceOf(AppRequestUnknownError);
  // The first attempt reaches the Host late.
  record(host.dispatch.mock.calls[0][0]);
  expect(await send()).toMatchObject({ alreadyRecorded: true });
  expect(host.dispatch).toHaveBeenCalledOnce();
  expect(host.session.blocks).toHaveLength(1);
});

it("sends nothing while the Host cannot say whether it has the request", async () => {
  host.statusRead.mockRejectedValue(new Error("offline"));
  await expect(send()).rejects.toBeInstanceOf(AppRequestUnknownError);
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("does not confirm or resend a recorded request whose message left the chat", async () => {
  await send();
  host.session.blocks = [];
  await expect(send()).rejects.toBeInstanceOf(AppRequestUnknownError);
  expect(host.dispatch).toHaveBeenCalledOnce();
});

it("passes on a definite Host refusal as not sent", async () => {
  host.dispatch.mockRejectedValue(
    Object.assign(new Error("This session is already running"), {
      code: "RPC_WS_REMOTE",
      uncertain: false,
    }),
  );
  const error: unknown = await send().catch((reason: unknown) => reason);
  expect(error).not.toBeInstanceOf(AppRequestUnknownError);
  expect(String(error)).toContain("already running");
});

it("refuses busy, drafted, disallowed and unstarted chats by the Host copy", async () => {
  host.status = "running";
  await expect(send()).rejects.toThrow("busy");
  host.status = "idle";
  host.session.blocks = [{ id: "draft", role: "user", text: "Later", draft: true }];
  await expect(send()).rejects.toThrow("unsent draft");
  host.session.blocks = [];
  await expect(send({ allows: () => false })).rejects.toThrow("unavailable");
  host.pending.mockResolvedValue({ command: { type: "send" }, revision: 1 });
  await expect(send()).rejects.toThrow("earlier message");
  host.pending.mockResolvedValue({ revision: 1 });
  host.created = false;
  await expect(send()).rejects.toThrow("not started");
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("refuses commands that the Host would run instead of recording", async () => {
  await expect(send({ text: " /clear " })).rejects.toThrow("Chat commands");
  await expect(send({ text: "/compact" })).rejects.toThrow("Chat commands");
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("stops when any single authority check fails, up to the last one before the send", async () => {
  const admit = vi.fn(async () => {});
  await send({ requestId: "counted", admit });
  const checks = admit.mock.calls.length;
  expect(checks).toBeGreaterThanOrEqual(4);
  host.dispatch.mockClear();
  for (let failing = 1; failing <= checks; failing += 1) {
    let current = 0;
    await expect(
      send({
        requestId: `lost-${failing}`,
        admit: async () => {
          current += 1;
          if (current === failing) throw new Error("authority lost");
        },
      }),
    ).rejects.toThrow("authority lost");
  }
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("keeps usage budgets, and reads the chat again after their check", async () => {
  host.budgets.mockReturnValue([{}]);
  host.gate.mockResolvedValueOnce({ kind: "blocked", reason: "Over budget" });
  await expect(send()).rejects.toThrow("Over budget");
  host.gate.mockImplementationOnce(async () => {
    host.status = "running";
    return { kind: "send" };
  });
  await expect(send()).rejects.toThrow("busy");
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("saves a draft once, and never sends it as a message", async () => {
  expect(await send({ draft: true })).toEqual({ alreadyRecorded: false, draft: true });
  expect(await send({ draft: true })).toEqual({ alreadyRecorded: true, draft: true });
  await expect(send()).rejects.toThrow("unsent draft");
  expect(host.dispatch).toHaveBeenCalledOnce();
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({ type: "draft" });
});

it("sends saved conversation context once", async () => {
  chat = { ...chat, pendingContextReplay: "Earlier work" };
  resetSessionsStore([chat]);
  await send();
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({ contextReplay: "Earlier work" });
  expect(sessionsRef.current[0].pendingContextReplay).toBeUndefined();
});

it("finds a chat that its request already started, after a restart", async () => {
  resetSessionsStore([]);
  expect(await readRequestedChat("chat")).toBeUndefined();
  host.getSession.mockResolvedValue(chat);
  host.session.blocks = [{ id: "first", role: "user", text: "Check the shop" }];
  expect((await readRequestedChat("chat"))?.blocks).toHaveLength(1);
});

const connectedTab = (): Session => ({ ...chat, id: "tab", cwd: "connected:/shop" });

it("reaches a chat on a connected computer only for the owner's messages", async () => {
  host.created = false;
  await expect(send({ session: connectedTab() })).rejects.toThrow("not started");
  expect(host.dispatch).not.toHaveBeenCalled();

  await send({ session: connectedTab(), connected: true });
  expect(host.request.mock.calls[0]).toEqual([
    "laptop",
    "sessions.get",
    { sessionId: "chat" },
    true,
    false,
    "there",
  ]);
  expect(host.pending).toHaveBeenCalledWith("connected:/shop", "there", "chat", "tab");
  // An older Host refuses a field it does not know.
  expect(host.dispatch.mock.calls[0][0]).not.toHaveProperty("additionalDirs");
});

it("refuses a connected chat that moved, lost its computer or cannot take the context", async () => {
  const owner = { session: connectedTab(), connected: true };
  await expect(send({ ...owner, ciContext: "Evidence" })).rejects.toThrow("Update the Host");
  host.projectId = "other";
  await expect(send(owner)).rejects.toThrow("unavailable");
  host.machineEnabled = false;
  await expect(send(owner)).rejects.toThrow("not connected");
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("sends CI evidence beside the text", async () => {
  await send({ ciContext: "Evidence" });
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({
    text: "Check the shop",
    ciContext: "Evidence",
  });
});
