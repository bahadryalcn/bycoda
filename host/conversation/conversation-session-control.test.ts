import { describe, expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { StoreDatabase } from "../store-db";
import { SessionQueues } from "../sessions/session-queue";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type { RuntimeLogSubjectPrincipal } from "../execution/runtime-log-tools";
import type { QueuedMessage } from "../../src/features/sessions/model/session";
import type { SharedQueue } from "../../src/features/connections/model/sharedQueue";
import { dispatchSessionControl, sessionMessageCovers } from "./conversation-session-control";
import { conversationToolCatalog, sessionConversationToolCatalog } from "./conversation-tools";
import type { SessionControlPorts } from "./conversation-session-control";
import {
  ConversationManagementTools,
  type ManagementReceipt,
} from "./conversation-management-tools";

function setup() {
  const target = {
    projectId: "project",
    revision: 4,
    authorityGeneration: 2,
    status: "running",
    runId: "run-1",
    session: {
      id: "target",
      title: "Target",
      harness: "codex",
      model: "codex:default",
      modelSettings: {},
      blocks: [{ id: "draft", draft: true, role: "user", text: "unfinished" }],
    },
  } as unknown as HostSession;
  const sender = {
    ...target,
    session: { ...target.session, id: "sender", title: "Source conversation" },
  };
  const before = {
    revision: 3,
    status: "paused" as const,
    editingId: "old",
    messages: [{ id: "old", text: "owner draft", attachments: [] }],
    drain: { holder: "desktop", epoch: 1, expiresAt: 123_456 },
  };
  const change = vi.fn((_next: SharedQueue | undefined) => {});
  const ports = {
    session: vi.fn(async (id: string) => (id === "sender" ? sender : target)),
    queues: {
      get: vi.fn<SessionControlPorts["queues"]["get"]>(async () => before),
      update: vi.fn<SessionControlPorts["queues"]["update"]>(async (_id, next) => {
        change(next(before));
        return before;
      }),
    },
    owned: vi.fn(async () => false),
    cancel: vi.fn<SessionControlPorts["cancel"]>(async (_target, _id, check) => {
      await check();
      return { state: "accepted" };
    }),
    steer: vi.fn<SessionControlPorts["steer"]>(async () => "not-taken"),
    atomic: <T>(work: () => Promise<T>) => work(),
    link: async (id: string) => `link:${id}`,
  };
  const principal: RuntimeLogSubjectPrincipal = {
    kind: "session",
    sessionId: "sender",
    projectId: "project",
    provider: "codex",
  };
  const authorized = vi.fn(async () => true);
  const input = {
    requestId: "request",
    sessionId: "target",
    text: "Please check the API",
  };
  return { target, sender, before, change, ports, principal, authorized, input };
}

it("binds a spoken correction to the observed run and never queues it", async () => {
  const f = setup();
  const principal = {
    kind: "assistant-thread",
    threadId: "room",
    projectId: "project",
    provider: "assistant",
  } as const;
  const send = (runId: string, mode = "steer") =>
    dispatchSessionControl(
      "sessions.message",
      { ...f.input, mode, runId },
      principal,
      f.authorized,
      f.ports,
    );
  await expect(send("run-1", "auto")).rejects.toThrow();
  await expect(send("other")).rejects.toThrow("run changed");
  f.ports.queues.get.mockImplementationOnce(async () => {
    f.ports.session.mockResolvedValue({ ...f.target, runId: "run-2" });
    return f.before;
  });
  await expect(send("run-1")).rejects.toThrow("run changed");
  expect(f.ports.steer).not.toHaveBeenCalled();
  f.ports.steer.mockResolvedValueOnce("steered");
  await expect(send("run-2")).resolves.toMatchObject({ delivery: "steered" });
  expect(f.ports.steer).toHaveBeenCalledWith(
    expect.objectContaining({ runId: "run-2" }),
    expect.objectContaining({ author: expect.objectContaining({ kind: "assistant-room" }) }),
    false,
  );
  expect(f.ports.queues.update).not.toHaveBeenCalled();
});

it("exposes finite control tools to both Room and coding sessions, as writes", () => {
  for (const catalog of [conversationToolCatalog(), sessionConversationToolCatalog()])
    for (const action of ["sessions.message", "sessions.cancel"])
      expect(catalog.find((tool) => tool.action === action)?.annotations?.readOnlyHint).toBe(false);
});

it("sends nothing the approval port refuses and never repeats an uncertain message", async () => {
  const f = setup();
  const receipts = new Map<string, ManagementReceipt>();
  let approve = false;
  const execute = vi.fn(async () => {
    await dispatchSessionControl("sessions.message", f.input, f.principal, f.authorized, f.ports);
    throw new Error("Acknowledgement lost");
  });
  const tools = new ConversationManagementTools({
    receipt: async (key) => receipts.get(key),
    saveReceipt: async (key, value) => {
      receipts.set(key, value);
    },
    approve: async (operation) => ({ approved: approve, operationHash: operation.operationHash }),
    execute,
  });
  expect(await tools.call("sessions.message", f.input, f.principal, f.authorized)).toMatchObject({
    state: "failed",
  });
  expect(execute).not.toHaveBeenCalled();
  approve = true;
  const input = { ...f.input, requestId: "approved" };
  expect(await tools.call("sessions.message", input, f.principal, f.authorized)).toMatchObject({
    state: "uncertain",
  });
  expect(await tools.call("sessions.message", input, f.principal, f.authorized)).toMatchObject({
    state: "uncertain",
  });
  expect(execute).toHaveBeenCalledOnce();
  expect(f.change).toHaveBeenCalledOnce();
});

it.each(["session", "assistant-thread"] as const)(
  "queues %s messages without changing owner drafts, pause, editing or lease",
  async (kind) => {
    const f = setup();
    const principal =
      kind === "session"
        ? f.principal
        : ({
            kind,
            threadId: "room",
            projectId: "project",
            provider: "assistant",
          } as RuntimeLogSubjectPrincipal);
    const result = await dispatchSessionControl(
      "sessions.message",
      f.input,
      principal,
      f.authorized,
      f.ports,
    );
    expect(result).toMatchObject({
      delivery: "queued",
      sessionId: "target",
      link: "link:target",
      waitsFor: "the owner to resume that conversation's queue",
    });
    const next = f.change.mock.calls[0]![0] as { messages: QueuedMessage[] };
    expect(next).toMatchObject({ status: "paused", editingId: "old", drain: f.before.drain });
    expect(next.messages[0]).toEqual(f.before.messages[0]);
    expect(next.messages[1]).toMatchObject({
      text: f.input.text,
      authorityGeneration: 2,
      author: { kind: kind === "session" ? "conversation" : "assistant-room" },
    });
    expect(f.target.session.blocks[0]!.text).toBe("unfinished");
    expect(f.ports.cancel).not.toHaveBeenCalled();
  },
);

it.each(["revoked", "project", "managed", "self", "owned", "blank", "archived"])(
  "refuses %s message admission before queue mutation",
  async (reason) => {
    const f = setup();
    if (reason === "revoked") f.authorized.mockResolvedValue(false);
    if (reason === "project") f.target.projectId = "other";
    if (reason === "archived") f.target.archived = true;
    if (reason === "managed") f.target.managedBy = { assistant: true, jobId: "job", managedAt: 1 };
    if (reason === "self") f.input.sessionId = "sender";
    if (reason === "owned") f.ports.owned.mockResolvedValue(true);
    if (reason === "blank") f.input.text = "   ";
    await expect(
      dispatchSessionControl("sessions.message", f.input, f.principal, f.authorized, f.ports),
    ).rejects.toThrow();
    expect(f.change).not.toHaveBeenCalled();
    expect(f.ports.steer).not.toHaveBeenCalled();
  },
);

describe("delivery mode", () => {
  const send = (f: ReturnType<typeof setup>, mode?: "auto" | "queue" | "steer") =>
    dispatchSessionControl(
      "sessions.message",
      { ...f.input, ...(mode ? { mode } : {}) },
      f.principal,
      f.authorized,
      f.ports,
    );

  it("writes into a running turn by default and queues nothing", async () => {
    const f = setup();
    f.ports.steer.mockResolvedValue("steered");
    expect(await send(f)).toEqual({
      delivery: "steered",
      sessionId: "target",
      messageId: expect.stringMatching(/^session_control_/),
      link: "link:target",
    });
    expect(f.change).not.toHaveBeenCalled();
    const [target, message, fallback] = f.ports.steer.mock.calls[0]!;
    expect(target).toBe(f.target);
    expect(message).toMatchObject({
      text: f.input.text,
      author: { kind: "conversation", id: "sender", operationId: "request" },
    });
    expect(fallback).toBe(true);
  });

  it("queues what the running turn did not take, under the same id", async () => {
    const f = setup();
    const result = await send(f);
    expect(f.ports.steer).toHaveBeenCalledOnce();
    const next = f.change.mock.calls[0]![0] as { messages: QueuedMessage[] };
    expect(result).toMatchObject({ delivery: "queued", messageId: next.messages[1]!.id });
    expect(f.ports.steer.mock.calls[0]![1].id).toBe(next.messages[1]!.id);
  });

  it("never steers in queue mode", async () => {
    const f = setup();
    f.before.status = "active" as never;
    expect(await send(f, "queue")).toMatchObject({
      delivery: "queued",
      waitsFor: "that conversation's current turn to end",
    });
    expect(f.ports.steer).not.toHaveBeenCalled();
  });

  it.each(["idle", "waits for the owner"])(
    "leaves a turn that is %s alone and queues instead",
    async (state) => {
      const make = () => {
        const f = setup();
        if (state === "idle") Object.assign(f.target, { status: "idle", runId: undefined });
        else Object.assign(f.target.session, { pendingQuestion: { requestId: 1, questions: [] } });
        return f;
      };
      const auto = make();
      expect(await send(auto)).toMatchObject({ delivery: "queued" });
      expect(auto.ports.steer).not.toHaveBeenCalled();
      const steer = make();
      await expect(send(steer, "steer")).rejects.toThrow("no running turn");
      expect(steer.ports.steer).not.toHaveBeenCalled();
      expect(steer.change).not.toHaveBeenCalled();
    },
  );

  it("delivers nothing in steer mode when the turn did not take it", async () => {
    const f = setup();
    await expect(send(f, "steer")).rejects.toThrow("Nothing was delivered");
    expect(f.ports.steer.mock.calls[0]![2]).toBe(false);
    expect(f.change).not.toHaveBeenCalled();
  });

  it("queues nothing when the Host cannot tell whether the turn took it", async () => {
    const f = setup();
    f.ports.steer.mockRejectedValue(new Error("could not confirm"));
    await expect(send(f)).rejects.toThrow("could not confirm");
    expect(f.change).not.toHaveBeenCalled();
  });
});

describe("a message without the owner's approval", () => {
  const chat = (id: string, session: Record<string, unknown> = {}, patch = {}) =>
    ({
      projectId: "shop",
      status: "idle",
      ...patch,
      session: { id, cwd: "/shop", runtimeMode: "auto", modelSettings: {}, blocks: [], ...session },
    }) as unknown as HostSession;
  const message = (requestId: string, text = "Please check") => ({
    requestId,
    sessionId: "other",
    text,
  });
  async function covers(input: Record<string, unknown>, other = chat("other")) {
    const source = chat("chat");
    return sessionMessageCovers(store, input, source, async (id) =>
      id === "chat" ? source : other,
    );
  }
  let store: HostStore;

  it("goes to a chat of the same project with no more access", async () => {
    store = new HostStore(":memory:");
    try {
      expect(await covers(message("a"), chat("other", { runtimeMode: "supervised" }))).toBe(true);
      expect(await covers(message("b"))).toBe(true);
      for (const other of [
        chat("other", { runtimeMode: "full-access" }),
        chat("other", { runtimeMode: "unknown" }),
        chat("other", {}, { projectId: "other-project" }),
        chat("other", {}, { managedBy: { assistant: true } }),
      ])
        expect(await covers(message("c"), other)).toBe(false);
      // A refused check saves no limit, and the same request is never approved twice.
      expect(await covers(message("c"))).toBe(true);
      expect(await covers(message("c"))).toBe(false);
      expect(await covers({ ...message("d"), text: 4 })).toBe(false);
      // A sender that other work owns keeps the owner's approval.
      const owned = chat("chat", { modelSettings: { delegationParent: "parent" } });
      expect(
        await sessionMessageCovers(store, message("e"), owned, async (id) =>
          id === "chat" ? owned : chat("other"),
        ),
      ).toBe(false);
    } finally {
      await store.close();
    }
  });

  it.each(["/compact", "  /goal ship it", "/review", " $skill check"])(
    "asks the owner about a text that looks like a command: %s",
    async (text) => {
      store = new HostStore(":memory:");
      try {
        expect(await covers(message("r", text))).toBe(false);
      } finally {
        await store.close();
      }
    },
  );
});

it("rechecks authority after queue reads and preserves existing rows on revocation", async () => {
  const f = setup();
  f.ports.queues.get.mockImplementation(async () => {
    f.authorized.mockResolvedValue(false);
    return f.before;
  });
  await expect(
    dispatchSessionControl("sessions.message", f.input, f.principal, f.authorized, f.ports),
  ).rejects.toThrow("revoked");
  expect(f.change).not.toHaveBeenCalled();
});

it("persists approved sender provenance in the real shared queue without taking its lease", async () => {
  const f = setup();
  const database = new StoreDatabase(":memory:");
  const queues = new SessionQueues(database);
  try {
    const before = await queues.change(
      "target",
      { messages: [] },
      {
        status: "paused",
        messages: [{ id: "owner", text: "unsent owner message", attachments: [] }],
      },
      "desktop:owner",
    );
    const result = await dispatchSessionControl(
      "sessions.message",
      f.input,
      f.principal,
      f.authorized,
      { ...f.ports, queues },
    );
    const after = await queues.get("target");
    expect(after.status).toBe("paused");
    expect(after.drain).toEqual(before.drain);
    expect(after.messages).toHaveLength(2);
    expect(result).toMatchObject({ messageId: after.messages[1]!.id });
    expect(after.messages[1]).toMatchObject({
      text: f.input.text,
      author: { kind: "conversation", id: "sender", name: "Source conversation" },
    });
  } finally {
    await database.close();
  }
});

it("cancels only the reviewed run and rechecks at command admission", async () => {
  const f = setup();
  const input = { requestId: "stop", sessionId: "target", runId: "run-1" };
  await expect(
    dispatchSessionControl("sessions.cancel", input, f.principal, f.authorized, f.ports),
  ).resolves.toEqual({ state: "accepted" });
  expect(f.ports.cancel).toHaveBeenCalledOnce();
  f.target.runId = "run-2";
  await expect(
    dispatchSessionControl("sessions.cancel", input, f.principal, f.authorized, f.ports),
  ).rejects.toThrow("run changed");
  expect(f.ports.cancel).toHaveBeenCalledOnce();
  expect(f.change).not.toHaveBeenCalled();
});

it("allows streaming revision changes while stopping the same reviewed run", async () => {
  const f = setup();
  f.ports.cancel.mockImplementation(async (_target, _id, check) => {
    f.target.revision++;
    await check();
    return { state: "accepted" };
  });
  await expect(
    dispatchSessionControl(
      "sessions.cancel",
      { requestId: "stop", sessionId: "target", runId: "run-1" },
      f.principal,
      f.authorized,
      f.ports,
    ),
  ).resolves.toEqual({ state: "accepted" });
});

it("repeats a request from before a project merge under its original command ID", async () => {
  const f = setup();
  const cancel = (projectId: string, ports: SessionControlPorts) =>
    dispatchSessionControl(
      "sessions.cancel",
      { requestId: "stop", sessionId: "target", runId: "run-1" },
      { ...f.principal, projectId },
      f.authorized,
      ports,
    );
  await cancel("project", f.ports);
  f.target.projectId = f.sender.projectId = "survivor";
  await cancel("survivor", { ...f.ports, acceptedProjectId: async () => "project" });
  const [first, repeated] = f.ports.cancel.mock.calls.map((call) => call[1]);
  expect(repeated).toBe(first);
});

it("keeps an identifiable sender when its Unicode title exceeds the provenance limit", async () => {
  const f = setup();
  f.sender.session.title = "👨‍👩‍👧‍👦".repeat(200);
  await dispatchSessionControl("sessions.message", f.input, f.principal, f.authorized, f.ports);
  const next = f.change.mock.calls[0]![0] as { messages: QueuedMessage[] };
  expect(next.messages[1]!.author).toMatchObject({ kind: "conversation", name: "sender" });
});

it("rejects a replacement run after review before the cancel effect", async () => {
  const f = setup();
  f.ports.cancel.mockImplementation(async (_target, _id, check) => {
    f.target.runId = "replacement";
    await check();
    return {};
  });
  await expect(
    dispatchSessionControl(
      "sessions.cancel",
      { requestId: "stop", sessionId: "target", runId: "run-1" },
      f.principal,
      f.authorized,
      f.ports,
    ),
  ).rejects.toThrow("run changed");
});
