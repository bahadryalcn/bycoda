import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  admitFirstRequest,
  refuseFirstRequest,
  type FirstRequest,
} from "../../../features/connections/model/firstRequest";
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
  pane: undefined as
    | { submitRequest?: (request: FirstRequest) => Promise<void> | undefined }
    | undefined,
  runsHere: true,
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
  sessionRunsHere: () => host.runsHere,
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
vi.mock("../../../features/connections/model/remoteSessionActions", () => ({
  remoteSessionActions: () => host.pane,
  waitForRemoteSessionActions: async () => !!host.pane,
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
  AppRequestRefusedError,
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
  host.pane = undefined;
  host.runsHere = true;
});
afterEach(() => vi.restoreAllMocks());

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

it("sends and saves drafts in a worktree chat, but never in another project's", async () => {
  // Like the Host: its copy has the worktree as cwd.
  for (const saved of [{ cwd: "/shop-wt/a", worktreeCwd: "/shop-wt/a" }, { cwd: "/shop-wt/a" }]) {
    host.session = { ...chat, ...saved, blocks: [] };
    const allows = vi.fn((target: Session) => target.cwd === "/shop");
    await send({ requestId: `send-${Object.keys(saved).length}`, allows });
    await send({ requestId: `draft-${Object.keys(saved).length}`, draft: true, allows });
    expect(allows.mock.calls.every(([target]) => target.worktreeCwd === "/shop-wt/a")).toBe(true);
  }
  expect(host.dispatch).toHaveBeenCalledTimes(4);

  host.projectId = "bakery";
  for (const cwd of ["/bakery-wt/a", "/shop", "/shop-wt/a"]) {
    host.session = { ...chat, cwd, blocks: [] };
    await expect(
      send({ requestId: "foreign", allows: (target) => target.cwd === "/shop" }),
    ).rejects.toThrow("unavailable");
  }
  expect(host.dispatch).toHaveBeenCalledTimes(4);
});

it("keeps the answer of a recorded message after other work takes the chat over", async () => {
  await send();
  const allows = vi.fn(() => false);
  expect(await send({ allows })).toEqual({ alreadyRecorded: true, draft: false });
  await expect(send({ requestId: "request-2", allows })).rejects.toThrow("unavailable");
  expect(host.dispatch).toHaveBeenCalledTimes(1);
});

const start = ({ commandId, text, draft }: FirstRequest) => {
  record({ type: draft ? "draft" : "send", commandId, sessionId: "chat", text });
  host.created = true;
};
/** An unstarted chat without a pane. The waits between the checks pass at once. */
function unstarted() {
  host.created = false;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => {
    queueMicrotask(run);
    return 0;
  }) as never);
  // Like the pane: the create is admitted, saved, admitted again and then recorded.
  const submitRequest = vi.fn(async (request: FirstRequest): Promise<void> => {
    await admitFirstRequest(request.commandId, () => true);
    await admitFirstRequest(request.commandId, () => true);
    start(request);
  });
  const open = vi.fn(async () => {
    host.pane = { submitRequest };
    return true;
  });
  return { submitRequest, open };
}

it("starts a chat once through its pane, which it opens only when there is none", async () => {
  const { submitRequest, open } = unstarted();
  expect(await send({ requestId: "first-1", open })).toEqual({
    alreadyRecorded: false,
    draft: false,
  });
  expect(submitRequest.mock.calls[0][0]).toMatchObject({
    commandId: await appRequestCommandId("chat", "first-1"),
    text: "Check the shop",
    draft: false,
  });
  expect(host.pending).toHaveBeenCalledWith("/shop", "here", null, "chat");
  expect(await send({ requestId: "first-1", open })).toMatchObject({ alreadyRecorded: true });
  expect(submitRequest).toHaveBeenCalledOnce();
  expect(host.dispatch).not.toHaveBeenCalled();

  host.created = false;
  host.session.blocks = [];
  expect(await send({ requestId: "first-draft", draft: true, open })).toEqual({
    alreadyRecorded: false,
    draft: true,
  });
  expect(open).toHaveBeenCalledOnce();
});

it("does not start a chat without its pane or its action, or on another computer", async () => {
  const { submitRequest, open } = unstarted();
  await expect(send({ requestId: "none-1" })).rejects.toThrow("not started");
  await expect(send({ requestId: "none-2", ciContext: "Evidence", open })).rejects.toThrow(
    "not started",
  );
  host.runsHere = false;
  await expect(send({ requestId: "none-3", open })).rejects.toThrow("not started");
  host.runsHere = true;
  await expect(send({ requestId: "none-4", open: async () => false })).rejects.toThrow(
    "could not be opened",
  );
  host.pane = {};
  await expect(send({ requestId: "none-5", open })).rejects.toThrow("Nothing was sent");
  // This pane never becomes ready.
  host.pane = { submitRequest: () => undefined };
  await expect(send({ requestId: "none-6", open })).rejects.toThrow("Nothing was sent");
  expect(submitRequest).not.toHaveBeenCalled();
  expect(host.receipts.size).toBe(0);
});

it("waits until a pane that just opened is ready", async () => {
  const { submitRequest, open } = unstarted();
  submitRequest.mockReturnValueOnce(undefined as never);
  expect(await send({ requestId: "ready", open })).toMatchObject({ alreadyRecorded: false });
  expect(submitRequest).toHaveBeenCalledTimes(2);
});

it("refuses busy, drafted and disallowed chats before it opens them", async () => {
  const { open } = unstarted();
  await expect(send({ requestId: "no-1", open, allows: () => false })).rejects.toThrow(
    "unavailable",
  );
  resetSessionsStore([{ ...chat, busy: true }]);
  await expect(send({ requestId: "no-2", open })).rejects.toThrow("busy");
  resetSessionsStore([
    { ...chat, blocks: [{ id: "draft", role: "user", text: "Later", draft: true }] },
  ]);
  await expect(send({ requestId: "no-3", open })).rejects.toThrow("unsent draft");
  resetSessionsStore([chat]);
  host.pending.mockResolvedValue({ command: { type: "create", commandId: "owner" }, revision: 1 });
  await expect(send({ requestId: "no-4", open })).rejects.toThrow("earlier message");
  expect(open).not.toHaveBeenCalled();
});

it("starts nothing when any single authority check fails, also the ones in the pane", async () => {
  const { open } = unstarted();
  const admit = vi.fn(async () => {});
  await send({ requestId: "admit-all", open, admit });
  // At the start, before and after opening, then in the pane before its save and its dispatch.
  expect(admit).toHaveBeenCalledTimes(5);
  for (let failing = 1; failing <= 5; failing += 1) {
    host.created = false;
    host.pane = undefined;
    host.receipts.clear();
    host.session.blocks = [];
    let checks = 0;
    const error: unknown = await send({
      requestId: `admit-${failing}`,
      open,
      admit: async () => {
        checks += 1;
        if (checks === failing) throw new Error("authority lost");
      },
    }).catch((reason: unknown) => reason);
    // After the save, another window may have sent it.
    if (failing === 5) expect(error).toBeInstanceOf(AppRequestUnknownError);
    else expect(String(error)).toContain("authority lost");
    expect(host.receipts.size).toBe(0);
  }
});

it("checks again in the pane whether the chat may take the request", async () => {
  const { submitRequest, open } = unstarted();
  let allowed = true;
  submitRequest.mockImplementationOnce(async (request) => {
    allowed = false;
    await admitFirstRequest(request.commandId, () => true);
    start(request);
  });
  await expect(send({ requestId: "moved", open, allows: () => allowed })).rejects.toThrow(
    "unavailable",
  );
  expect(host.receipts.size).toBe(0);
});

it("joins the running attempt of the same request, and refuses other text under its id", async () => {
  const { submitRequest, open } = unstarted();
  let release = () => {};
  const prepared = new Promise<void>((resolve) => {
    release = resolve;
  });
  submitRequest.mockImplementationOnce(async (request) => {
    await prepared;
    await admitFirstRequest(request.commandId, () => true);
    start(request);
  });
  // With these instant waits a call can stop waiting before the pane is done.
  const first = Promise.allSettled([send({ requestId: "twice", open })]);
  await vi.waitFor(() => expect(submitRequest).toHaveBeenCalledOnce());
  await expect(send({ requestId: "twice", text: "Something else", open })).rejects.toThrow(
    "different submission",
  );
  const second = Promise.allSettled([send({ requestId: "twice", open })]);
  release();
  await Promise.all([first, second]);
  expect(await send({ requestId: "twice", open })).toMatchObject({ alreadyRecorded: true });
  expect(submitRequest).toHaveBeenCalledOnce();
  expect(host.session.blocks).toHaveLength(1);
});

it("reports an unknown outcome without a record in time, and never hands it over again", async () => {
  const { submitRequest, open } = unstarted();
  submitRequest.mockImplementationOnce(async (request) => {
    await admitFirstRequest(request.commandId, () => true);
  });
  for (let attempt = 0; attempt < 2; attempt += 1)
    await expect(send({ requestId: "lost", open })).rejects.toBeInstanceOf(AppRequestUnknownError);
  // The create reaches the Host late.
  start(submitRequest.mock.calls[0][0]);
  expect(await send({ requestId: "lost", open })).toMatchObject({ alreadyRecorded: true });
  expect(submitRequest).toHaveBeenCalledOnce();
});

it("accepts a first message whose reply was lost, and passes on a proven refusal", async () => {
  const { submitRequest, open } = unstarted();
  submitRequest.mockImplementationOnce(async (request) => {
    await admitFirstRequest(request.commandId, () => true);
    start(request);
    throw new Error("connection closed");
  });
  expect(await send({ requestId: "reply", open })).toMatchObject({ alreadyRecorded: false });

  host.created = false;
  submitRequest.mockImplementationOnce(async (request) => {
    await admitFirstRequest(request.commandId, () => true);
    refuseFirstRequest(request.commandId, "no model");
  });
  await expect(send({ requestId: "refused", open })).rejects.toThrow("no model");
});

it("only waits for a create that a reload left in the outbox", async () => {
  const { open } = unstarted();
  const commandId = await appRequestCommandId("chat", "reload");
  const firstTurn = { type: "send", commandId, text: "Check the shop" };
  host.pending.mockResolvedValue({ command: { type: "create", firstTurn }, revision: 1 });
  await expect(send({ requestId: "reload", open })).rejects.toBeInstanceOf(AppRequestUnknownError);
  await expect(send({ requestId: "reload", text: "Something else", open })).rejects.toThrow(
    "different submission",
  );
  // An outbox that cannot be read may hold it too.
  host.pending.mockRejectedValueOnce(new Error("storage"));
  await expect(send({ requestId: "reload", open })).rejects.toBeInstanceOf(AppRequestUnknownError);
  start({ commandId, text: "Check the shop", draft: false, admit: async () => {} });
  expect(await send({ requestId: "reload", open })).toMatchObject({ alreadyRecorded: true });
  expect(open).not.toHaveBeenCalled();
  expect(host.dispatch).not.toHaveBeenCalled();
});

it("uses the direct path with the same id when the chat starts while it opens", async () => {
  const { submitRequest, open } = unstarted();
  open.mockImplementationOnce(async () => {
    host.created = true;
    host.pane = { submitRequest };
    return true;
  });
  expect(await send({ requestId: "started", open })).toMatchObject({ alreadyRecorded: false });
  expect(submitRequest).not.toHaveBeenCalled();
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({
    type: "send",
    commandId: await appRequestCommandId("chat", "started"),
  });
});

it("marks the message and draft of an AI, and never adds the mark by itself", async () => {
  host.capabilities = ["sessions.agentText.v1"];
  await send({ agentText: true });
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({
    type: "send",
    agentText: true,
    appRequest: true,
  });
  await send({ requestId: "owner" });
  expect(host.dispatch.mock.calls[1][0]).not.toHaveProperty("agentText");
  expect(host.dispatch.mock.calls[1][0]).not.toHaveProperty("appRequest");
  await send({ requestId: "draft", draft: true, agentText: true });
  expect(host.dispatch.mock.calls[2][0]).toMatchObject({
    type: "draft",
    agentText: true,
    appRequest: true,
  });
});

it("keeps the mark when the same request is sent again after a lost dispatch", async () => {
  host.capabilities = ["sessions.agentText.v1"];
  host.dispatch.mockRejectedValueOnce(
    Object.assign(new Error("no reply"), { delivery: "unknown" }),
  );
  await expect(send({ agentText: true })).rejects.toBeInstanceOf(AppRequestUnknownError);
  await send({ agentText: true });
  const [first, second] = host.dispatch.mock.calls.map(([command]) => command);
  expect(second).toEqual(first);
  expect(second).toMatchObject({ agentText: true });
});

it("sends no marked text to this computer's Host when it cannot keep the mark", async () => {
  await expect(send({ agentText: true })).rejects.toThrow("messages written by an AI");
  expect(host.dispatch).not.toHaveBeenCalled();
  const { submitRequest, open } = unstarted();
  await expect(send({ requestId: "old-host", agentText: true, open })).rejects.toThrow(
    "messages written by an AI",
  );
  expect(open).not.toHaveBeenCalled();
  expect(submitRequest).not.toHaveBeenCalled();
});

it("gives the pane of an unstarted chat the mark", async () => {
  host.capabilities = ["sessions.agentText.v1"];
  const { submitRequest, open } = unstarted();
  await send({ requestId: "marked-first", agentText: true, open });
  expect(submitRequest.mock.calls[0][0]).toMatchObject({ agentText: true });
});

it("sends CI evidence beside the text", async () => {
  await send({ ciContext: "Evidence" });
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({
    text: "Check the shop",
    ciContext: "Evidence",
  });
});

it("marks a message that the app sends by itself", async () => {
  await send({ requestId: "automatic", automatic: true });
  expect(host.dispatch.mock.calls[0][0]).toMatchObject({ automatic: true });
  await send({ requestId: "owner" });
  expect(host.dispatch.mock.calls[1][0]).not.toHaveProperty("automatic");
});

it("runs dispatch admission only right before sending and marks definitive Host refusals", async () => {
  const phases: (string | undefined)[] = [];
  const admit = vi.fn(async (phase?: string) => {
    phases.push(phase);
  });
  host.status = "running";
  await expect(send({ requestId: "busy-chat", admit })).rejects.toThrow(
    "Session is busy or has an unsent draft.",
  );
  expect(phases).not.toContain("dispatch");
  expect(host.dispatch).not.toHaveBeenCalled();

  phases.length = 0;
  host.status = "idle";
  host.dispatch.mockRejectedValueOnce(
    Object.assign(new Error("This session is already running"), {
      code: "RPC_WS_REMOTE",
      uncertain: false,
    }),
  );
  await expect(send({ requestId: "host-refused", admit })).rejects.toBeInstanceOf(
    AppRequestRefusedError,
  );
  expect(phases[phases.length - 1]).toBe("dispatch");
  expect(phases.slice(0, -1).every((phase) => phase === "preflight")).toBe(true);
});
