import { describe, expect, it, vi } from "vitest";
import type { SessionCommand } from "../../../src/shared/model/host-contracts/session-commands";
import {
  createCommandService,
  type CommandServicePorts,
  type CommandQueueSnapshot,
} from "./service";
import { refuseHost } from "../context";
import { StoreDatabase } from "../../store-db";
import { HOST_STEER_CLIENT, SessionQueues } from "../../sessions/session-queue";
import { readInboxCard } from "../../../src/features/inbox/public/inboxCard";
import { readNoteContext } from "../../../src/features/notes/noteContext";
import { readHandoffCard } from "../../../src/features/sessions/model/handoffCard";
import { parseBrowserAnnotation } from "../../../src/shared/lib/browserAnnotation";

const send: SessionCommand = { type: "send", commandId: "c", sessionId: "s", text: "hello" };
const contextual: SessionCommand = {
  type: "contextual",
  commandId: "c",
  sessionId: "s",
  sourceBlockId: "a",
  expectedRevision: 8,
  mode: "handoff",
  harness: "codex",
  model: "model",
  modelSettings: {},
  previewDigest: "digest",
};
function setup() {
  const events: string[] = [];
  const receipt = { commandId: "c", sessionId: "s", revision: 9 };
  let allowed = true;
  const queue: CommandQueueSnapshot = { messages: [] };
  const ports: CommandServicePorts<{ revision: number }> = {
    cards: { note: readNoteContext, handoff: readHandoffCard, inbox: readInboxCard },
    repository: {
      receiptStatus: vi.fn(async () => undefined),
      transaction: vi.fn(async (operation) => {
        events.push("transaction:start");
        const value = await operation();
        events.push("transaction:end");
        return value;
      }),
      readView: vi.fn(async () => ({ revision: 8 })),
      modelTarget: vi.fn(async () => ({ harness: "codex", model: "model", modelSettings: {} })),
      touchWorkspace: vi.fn(async () => {
        events.push("touch");
      }),
    },
    execution: {
      isOwnerDevice: vi.fn(async (id) => id === "principal"),
      isAgentDraft: vi.fn(async () => false),
      ownedByOtherWork: vi.fn(async () => false),
      persistenceReady: vi.fn(() => true),
      validateCommand: vi.fn(() => {
        events.push("validate");
      }),
      attachmentRefs: vi.fn((raw) => {
        if (raw === undefined) return [];
        if (!Array.isArray(raw)) throw new Error("Invalid attachments");
        return raw.map((value: unknown) => {
          if (
            typeof value !== "object" ||
            value === null ||
            !("id" in value) ||
            !("size" in value) ||
            typeof value.id !== "string" ||
            typeof value.size !== "number"
          )
            throw new Error("Invalid attachment");
          return { id: value.id, size: value.size };
        });
      }),
      previewContextual: vi.fn(async () => ({ digest: "digest" })),
      prepareCreate: vi.fn(async (): Promise<unknown> => undefined),
      command: vi.fn(async () => {
        events.push("command");
        return receipt;
      }),
      clearConversation: vi.fn(async () => {
        events.push("clear");
        return receipt;
      }),
      rewind: vi.fn(async () => {
        events.push("rewind");
        return receipt;
      }),
      branch: vi.fn(async (_command, authorize) => {
        await authorize();
        events.push("branch");
        return receipt;
      }),
      assertHostMayRun: vi.fn(async () => {
        events.push("lease");
      }),
      isClearCommand: vi.fn((text) => /^\s*\/clear\s*$/i.test(text)),
      orchestratedClearRefusal: () =>
        "Orchestrator does not take another command. Remove it and send again.",
    },
    queue: {
      steerClient: HOST_STEER_CLIENT,
      reapStale: vi.fn(async () => queue),
      get: vi.fn(async () => queue),
      renew: vi.fn(async () => {}),
      assertSend: vi.fn(async () => queue),
      consumed: vi.fn(async () => {
        events.push("consumed");
      }),
      sameModelTarget: vi.fn(() => true),
      resumeReports: vi.fn(async () => {}),
      holdReports: vi.fn(async () => queue.messages.length === 0),
      onlyReportsWait: vi.fn(async () => queue.messages.length === 0),
      rowSource: vi.fn(async () => ({ owner: true })),
      kick: vi.fn(),
      leaseHeld: vi.fn((holder, detail) =>
        Object.assign(new Error(detail), { code: "LEASE_HELD", holder }),
      ),
    },
    crews: {
      ownerDirective: vi.fn(async () => {
        events.push("directive");
      }),
      managedSessionRefusal: vi.fn(async (): Promise<string | undefined> => undefined),
    },
  };
  const auth = { principalId: "principal", authorized: async () => allowed };
  return {
    ports,
    service: createCommandService(ports),
    receipt,
    auth,
    events,
    queue,
    revoke: () => {
      allowed = false;
    },
  };
}
function queuedSetup() {
  const fixture = setup();
  fixture.queue.messages.push({ id: "q", text: "hello", attachments: [] });
  return {
    ...fixture,
    command: {
      ...send,
      queued: {
        id: "q",
        clientId: "desktop",
        revision: 4,
        leaseAware: true,
        epoch: 7,
        selected: true,
      },
    },
  };
}

type Row = CommandQueueSnapshot["messages"][number];

describe("command domain admission", () => {
  it("answers a steer at once with the engine's receipt and never waits for delivery", async () => {
    const { service, ports, auth, receipt, events } = setup();
    const steer = { ...send, type: "steer", runId: "r" };
    await expect(service.dispatch(steer, auth)).resolves.toEqual(receipt);
    expect(events.at(-1)).not.toBe("transaction:start");
    expect(ports.execution.command).toHaveBeenCalledTimes(1);
    // Status reports the stored receipt as it is: a later outcome never rewrites it.
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    await expect(service.status({ commandId: "c" }, auth)).resolves.toEqual(receipt);
  });
  it("hands a steer of a queued row to the engine without claiming or consuming the row", async () => {
    const { service, ports, command, auth } = queuedSetup();
    await service.dispatch({ ...command, type: "steer", runId: "r" }, auth);
    expect(ports.queue.assertSend).toHaveBeenCalledWith(
      "s",
      "q",
      "desktop",
      4,
      true,
      expect.objectContaining({ epoch: 7 }),
    );
    expect(ports.execution.command).toHaveBeenCalledTimes(1);
    expect(ports.queue.consumed).not.toHaveBeenCalled();
  });
  it("passes exact command type to the crew owner boundary before ordinary admission", async () => {
    const { service, ports, auth } = setup();
    await service.dispatch(send, auth);
    expect(ports.crews.managedSessionRefusal).toHaveBeenCalledWith("s", "send");
    expect(ports.execution.command).toHaveBeenCalledTimes(1);
  });
  it("refuses conversation commands on a crew-managed session except from the crew service", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.crews.managedSessionRefusal).mockResolvedValue("managed by a crew");
    for (const command of [
      send,
      { ...send, type: "draft" as const },
      { type: "cancel" as const, sessionId: "s", commandId: "c2", runId: "r" },
    ])
      await expect(service.dispatch(command, auth)).rejects.toThrow("managed by a crew");
    expect(ports.execution.command).not.toHaveBeenCalled();
    await service.dispatch(send, { ...auth, principalId: "crew:run" });
    expect(ports.execution.command).toHaveBeenCalledTimes(1);
  });
  it("refuses a Room, app or agent message in a chat that other work owns", async () => {
    const draft: SessionCommand = { ...send, type: "draft" } as SessionCommand;
    for (const command of [send, draft]) {
      const { ports, service, auth } = setup();
      vi.mocked(ports.execution.ownedByOtherWork).mockResolvedValue(true);
      const refused = { code: "COMMAND_INVALID" };
      await expect(service.dispatch({ ...command, appRequest: true }, auth)).rejects.toMatchObject(
        refused,
      );
      // A known agent cannot avoid the rule by leaving the mark out.
      await expect(
        service.dispatch(command, { ...auth, principalId: "management:chat" }),
      ).rejects.toMatchObject(refused);
      expect(ports.execution.command).not.toHaveBeenCalled();
      // The owner's device and a Crew are not affected, also when the text has `agentText`.
      await service.dispatch(command, auth);
      await service.dispatch({ ...command, agentText: true }, { ...auth, principalId: "crew:run" });
      expect(ports.execution.command).toHaveBeenCalledTimes(2);
    }
  });
  it("checks the owner inside the transaction, and keeps an accepted request's receipt", async () => {
    const { ports, service, auth, receipt } = setup();
    const marked = { ...send, appRequest: true };
    let inside = false;
    vi.mocked(ports.repository.transaction).mockImplementation(async (operation) => {
      inside = true;
      return operation();
    });
    // Other work takes the chat over after the app read it.
    vi.mocked(ports.execution.ownedByOtherWork).mockImplementation(async () => inside);
    await expect(service.dispatch(marked, auth)).rejects.toMatchObject({ code: "COMMAND_INVALID" });
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    await expect(service.dispatch(marked, auth)).resolves.toEqual(receipt);
  });
  it("checks a marked first message by its reserved id and never clears a chat for it", async () => {
    const { ports, service, auth } = setup();
    vi.mocked(ports.execution.ownedByOtherWork).mockResolvedValue(true);
    const create = {
      type: "create",
      commandId: "c",
      sessionId: "s",
      projectId: "shop",
      harness: "codex",
      model: "model",
      runtimeMode: "supervised",
      firstTurn: { type: "send", commandId: "first", text: "hello", appRequest: true },
    };
    await expect(service.dispatch(create, auth)).rejects.toMatchObject({ code: "COMMAND_INVALID" });
    expect(ports.execution.ownedByOtherWork).toHaveBeenCalledWith("s", false);
    await expect(
      service.dispatch({ ...send, text: "/clear", appRequest: true }, auth),
    ).rejects.toMatchObject({ code: "COMMAND_INVALID" });
    expect(ports.execution.clearConversation).not.toHaveBeenCalled();
  });
  it("branches outside the outer transaction and the queue, and never a crew-managed session", async () => {
    const branch: SessionCommand = {
      type: "branch",
      commandId: "c",
      sessionId: "s",
      blockId: "reply",
      expectedRevision: 8,
    };
    const { service, ports, auth, events, queue, receipt, revoke } = setup();
    queue.claim = { clientId: "desktop", id: "q", token: "claim" };
    await expect(service.dispatch(branch, auth)).resolves.toEqual(receipt);
    expect(events).toEqual(["validate", "branch"]);
    expect(ports.queue.reapStale).not.toHaveBeenCalled();
    expect(ports.execution.command).not.toHaveBeenCalled();
    vi.mocked(ports.crews.managedSessionRefusal).mockResolvedValue("managed by a crew");
    await expect(service.dispatch(branch, auth)).rejects.toThrow("managed by a crew");
    vi.mocked(ports.crews.managedSessionRefusal).mockImplementation(async () => {
      revoke();
      return undefined;
    });
    await expect(service.dispatch(branch, auth)).rejects.toThrow("revoked");
    expect(events.filter((event) => event === "branch")).toHaveLength(1);
  });
  it("lets verified live control reach the engine when persistence blocks outer transactions", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.execution.persistenceReady).mockReturnValue(false);
    vi.mocked(ports.repository.transaction).mockRejectedValue(new Error("writes blocked"));
    const unconfirmed = Object.assign(new Error("control sent without receipt"), {
      code: "HOST_CONTROL_RECEIPT_UNCONFIRMED",
      controlApplied: true,
    });
    vi.mocked(ports.execution.command).mockRejectedValue(unconfirmed);
    await expect(
      service.dispatch({ type: "cancel", sessionId: "s", commandId: "c", runId: "run" }, auth),
    ).rejects.toBe(unconfirmed);
    expect(ports.execution.command).toHaveBeenCalledOnce();
    expect(ports.repository.transaction).not.toHaveBeenCalled();
    expect(ports.crews.ownerDirective).not.toHaveBeenCalled();
  });
  it("returns durable status or null with pre/post authorization", async () => {
    const { service, ports, receipt, auth, revoke } = setup();
    expect(await service.status({ commandId: "c" }, auth)).toBeNull();
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    expect(await service.status({ commandId: "c" }, auth)).toEqual(receipt);
    vi.mocked(ports.repository.receiptStatus).mockImplementation(async () => {
      revoke();
      return receipt;
    });
    await expect(service.status({ commandId: "c" }, auth)).rejects.toThrow("revoked");
  });
  it.each([
    { ...send, commandId: "" },
    { ...send, unknownMutation: true },
    { ...send, queued: { id: "q", clientId: "d", revision: -1 } },
    { ...send, type: "invented" },
  ])("rejects malformed command metadata before adoption or execution", async (command) => {
    const { service, ports, auth } = setup();
    await expect(service.dispatch(command, auth)).rejects.toThrow();
    expect(ports.execution.command).not.toHaveBeenCalled();
  });
  it("validates note semantics before a slash command or adoption can run", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.execution.validateCommand).mockImplementation(() => {
      throw new Error("Send note context as a new regular message");
    });
    await expect(
      service.dispatch(
        {
          ...send,
          text: "/clear",
          noteCard: { id: "n", slug: "n", title: "note", body: "snapshot" },
        },
        auth,
      ),
    ).rejects.toThrow("note context");
    expect(ports.execution.clearConversation).not.toHaveBeenCalled();
  });
  it.each([undefined, { legacy: true }])(
    "refuses an invalid command as not sent, because nothing ran (%o)",
    async (options) => {
      const { service, ports, auth } = setup();
      vi.mocked(ports.execution.validateCommand).mockImplementation(() => {
        throw new Error("Invalid question answers");
      });
      const answer: SessionCommand = {
        type: "answer",
        commandId: "c",
        sessionId: "s",
        runId: "run",
        requestId: 1,
        reply: { kind: "answered", answers: { q: ["yes"] } },
      };
      // Anything else reaches the client as an unknown outcome, which it can never settle.
      await expect(service.dispatch(answer, auth, options)).rejects.toMatchObject({
        name: "HostDomainRefusalError",
        code: "COMMAND_INVALID",
        category: "validation",
        retryable: false,
        delivery: "not-sent",
        message: "Invalid question answers",
      });
      expect(ports.execution.command).not.toHaveBeenCalled();
    },
  );
  it("preserves legacy HTTP's ignored top-level metadata while validating every known command field", async () => {
    const { service, ports, auth, revoke } = setup();
    await service.dispatch({ ...send, projectId: "p", title: "unrelated rename" }, auth, {
      legacy: true,
    });
    expect(ports.execution.command).toHaveBeenCalledWith(send, auth, { agentText: false });
    await expect(
      service.dispatch({ ...send, text: 42, title: "unrelated" }, auth, { legacy: true }),
    ).rejects.toThrow();
    expect(ports.execution.command).toHaveBeenCalledOnce();
    revoke();
    expect(await auth.authorized()).toBe(false);
  });
  it("retains semantic rejection of an ignored legacy field such as note context on rewind", async () => {
    const { service, ports, auth } = setup();
    const raw = {
      type: "rewind",
      commandId: "r",
      sessionId: "s",
      blockId: "a",
      noteCard: { id: "n" },
    };
    vi.mocked(ports.execution.validateCommand).mockImplementation((value) => {
      if (typeof value === "object" && value !== null && "noteCard" in value)
        throw new Error("Invalid note context");
    });
    await expect(service.dispatch(raw, auth, { legacy: true })).rejects.toThrow("note context");
    expect(ports.execution.validateCommand).toHaveBeenCalledWith(raw);
  });
  it("reconciles an accepted contextual receipt before checking a changed source", async () => {
    const { service, ports, receipt, auth } = setup();
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    expect(await service.dispatch(contextual, auth)).toEqual(receipt);
    expect(ports.execution.previewContextual).not.toHaveBeenCalled();
  });
  it("blocks stale contextual review before adopting or executing", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.execution.previewContextual).mockResolvedValue({ digest: "changed" });
    await expect(service.dispatch(contextual, auth)).rejects.toThrow("reviewed context changed");
  });
  it("runs a contextual command outside the outer transaction, so Git never holds the writer", async () => {
    const { service, ports, receipt, auth, events } = setup();
    expect(await service.dispatch(contextual, auth)).toEqual(receipt);
    expect(ports.repository.transaction).not.toHaveBeenCalled();
    expect(events).toEqual(["validate", "lease", "command", "directive", "touch"]);
  });
  it("prepares a new conversation's checkout before the writer is taken, and hands it over", async () => {
    const { service, ports, receipt, auth, events } = setup();
    vi.mocked(ports.execution.prepareCreate).mockImplementation(async () => {
      events.push("prepare");
      return "checkout";
    });
    const create: SessionCommand = {
      type: "create",
      commandId: "c",
      projectId: "p",
      harness: "codex",
      model: "model",
      runtimeMode: "supervised",
    };
    expect(await service.dispatch(create, auth)).toEqual(receipt);
    expect(events.indexOf("prepare")).toBeLessThan(events.indexOf("transaction:start"));
    expect(events.indexOf("command")).toBeGreaterThan(events.indexOf("transaction:start"));
    expect(vi.mocked(ports.execution.command).mock.calls[0][2]).toMatchObject({
      early: "checkout",
    });
  });
  it("prepares no checkout for a create that other work refuses", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.execution.ownedByOtherWork).mockResolvedValue(true);
    await expect(
      service.dispatch(
        {
          type: "create",
          commandId: "c",
          projectId: "p",
          harness: "codex",
          model: "model",
          runtimeMode: "supervised",
          firstTurn: { type: "send", commandId: "first", text: "hello", appRequest: true },
        },
        auth,
      ),
    ).rejects.toThrow("Other work runs this conversation");
    expect(ports.execution.prepareCreate).not.toHaveBeenCalled();
  });
  it("reaps stale claims then surfaces the current owning desktop as a not-sent LEASE_HELD", async () => {
    const { service, ports, queue, auth } = setup();
    queue.claim = { clientId: "owner" };
    await expect(service.dispatch(send, auth)).rejects.toMatchObject({
      name: "HostDomainRefusalError",
      code: "LEASE_HELD",
      category: "conflict",
      retryable: true,
      delivery: "not-sent",
      message: "The owning desktop is preparing a queued send. Wait for its acknowledgement.",
      cause: { holder: "owner" },
    });
    expect(ports.queue.reapStale).toHaveBeenCalledWith("s");
    expect(ports.execution.command).not.toHaveBeenCalled();
  });

  it("hands an exact desktop claim to the Host and consumes it with the command", async () => {
    const { service, ports, queue, command, auth, receipt } = queuedSetup();
    queue.claim = { id: "q", clientId: "desktop", token: "claim" };
    await expect(
      service.dispatch({ ...command, queued: { ...command.queued, claimToken: "claim" } }, auth),
    ).resolves.toEqual(receipt);
    expect(ports.queue.assertSend).toHaveBeenCalledWith("s", "q", "desktop", 4, true, {
      epoch: 7,
      legacy: false,
      claimToken: "claim",
    });
    expect(ports.queue.consumed).toHaveBeenCalledWith("s", "q", "claim");
    expect(ports.execution.command).toHaveBeenCalledOnce();
  });

  it("refuses a different client's claim even with a copied token", async () => {
    const { service, ports, queue, command, auth } = queuedSetup();
    queue.claim = { id: "q", clientId: "other", token: "claim" };
    await expect(
      service.dispatch({ ...command, queued: { ...command.queued, claimToken: "claim" } }, auth),
    ).rejects.toMatchObject({ code: "LEASE_HELD" });
    expect(ports.execution.command).not.toHaveBeenCalled();
  });

  it("rechecks queued authority after waiting for writer retirement", async () => {
    const { service, ports, command, auth } = queuedSetup();
    // The first admission succeeds; the second must run inside the receipt transaction.
    vi.mocked(ports.queue.assertSend).mockResolvedValueOnce({
      messages: [{ id: "q", text: "hello", attachments: [] }],
    });
    vi.mocked(ports.queue.assertSend).mockRejectedValueOnce(new Error("queue changed"));
    await expect(service.dispatch(command, auth)).rejects.toThrow("queue changed");
    expect(ports.queue.assertSend).toHaveBeenCalledTimes(2);
    expect(ports.execution.command).not.toHaveBeenCalled();
    expect(ports.queue.consumed).not.toHaveBeenCalled();
  });

  it("settles a real SQLite desktop claim atomically with Host command admission", async () => {
    const db = new StoreDatabase(":memory:");
    try {
      const queues = new SessionQueues(db);
      const { service, ports, auth } = setup();
      const before = await queues.change(
        "s",
        { messages: [] },
        { messages: [{ id: "q", text: "hello", attachments: [] }], status: "active" },
        "desktop",
      );
      const claimed = await queues.claim("s", "q", "desktop", before.revision, true, {
        legacy: true,
      });
      ports.repository.transaction = (work) => db.scope(work);
      ports.queue.get = (id) => queues.get(id);
      ports.queue.reapStale = (id) => queues.reapStale(id);
      ports.queue.renew = (id, clientId) => queues.renew(id, clientId);
      ports.queue.assertSend = (...args) => queues.assertSend(...args);
      ports.queue.consumed = (...args) => queues.consumed(...args);
      await service.dispatch(
        {
          ...send,
          queued: {
            id: "q",
            clientId: "desktop",
            revision: claimed.revision,
            selected: true,
            claimToken: claimed.claim!.token,
          },
        },
        auth,
      );
      const after = await queues.get("s");
      expect(after.messages).toEqual([]);
      expect(after.claim).toBeUndefined();
      expect(after.settled).toMatchObject({ token: claimed.claim!.token, accepted: true });
      expect(await queues.finish("s", claimed.claim!.token, true)).toEqual(after);
      expect(ports.execution.command).toHaveBeenCalledOnce();
    } finally {
      await db.close();
    }
  });
  it("refuses a run lease held elsewhere before execution with the message clients match", async () => {
    const { service, ports, auth } = setup();
    // The run-lease port raises the typed refusal itself; the service passes it through.
    vi.mocked(ports.execution.assertHostMayRun).mockRejectedValue(
      refuseHost(
        new Error("LEASE_HELD: This session is running in bycoda on that computer."),
        "LEASE_HELD",
        "conflict",
        true,
      ),
    );
    const error = await service.dispatch(send, auth).catch((cause: unknown) => cause);
    expect(error).toMatchObject({
      code: "LEASE_HELD",
      category: "conflict",
      retryable: true,
      delivery: "not-sent",
      message: "LEASE_HELD: This session is running in bycoda on that computer.",
    });
    expect(ports.execution.command).not.toHaveBeenCalled();
  });
  it.each([
    {
      name: "content",
      change: (row: Row) => {
        row.text = "edited elsewhere";
      },
      message: "Queued message content changed.",
    },
    {
      name: "authority",
      change: (row: Row) => {
        row.authorityGeneration = 99;
      },
      message: "Queued message authority changed. Review it before sending.",
    },
  ])(
    "refuses a changed queued $name as a validation refusal that was not sent",
    async ({ change, message }) => {
      const { service, ports, command, auth } = queuedSetup();
      change((await ports.queue.get("s")).messages[0]);
      const error = await service.dispatch(command, auth).catch((cause: unknown) => cause);
      expect(error).toMatchObject({
        code: "QUEUE_ROW_CHANGED",
        category: "validation",
        retryable: false,
        delivery: "not-sent",
        message,
      });
      expect(ports.execution.command).not.toHaveBeenCalled();
    },
  );
  it("keeps a failure after the command started as a plain, unknown-outcome error", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.execution.command).mockRejectedValue(new Error("provider failed mid-write"));
    const error = await service.dispatch({ ...send, text: "go" }, auth).catch((cause) => cause);
    expect(error).toEqual(new Error("provider failed mid-write"));
    expect(error).not.toHaveProperty("delivery");
  });
  it("preserves selected-row and lease-aware epoch authority and consumes atomically", async () => {
    const { service, ports, command, auth, events } = queuedSetup();
    await service.dispatch(command, auth);
    expect(ports.queue.assertSend).toHaveBeenCalledWith("s", "q", "desktop", 4, true, {
      epoch: 7,
      legacy: false,
    });
    expect(ports.queue.renew).not.toHaveBeenCalled();
    expect(events).toEqual([
      "validate",
      "lease",
      "lease",
      "transaction:start",
      "command",
      "consumed",
      "directive",
      "transaction:end",
      "touch",
    ]);
  });
  it("renews legacy queue ownership and makes steer an explicit selected row", async () => {
    const { service, ports, auth } = queuedSetup();
    await service.dispatch(
      {
        ...send,
        type: "steer",
        runId: "run",
        queued: { id: "q", clientId: "desktop", revision: 4 },
      },
      auth,
    );
    expect(ports.queue.renew).toHaveBeenCalledWith("s", "desktop");
    expect(ports.queue.assertSend).toHaveBeenCalledWith("s", "q", "desktop", 4, true, {
      epoch: undefined,
      legacy: true,
      joinsTurn: true,
    });
  });
  it("lets a queued row's steer pass only the Host's write of another row", async () => {
    for (const [claim, passes] of [
      [{ id: "other", clientId: "host:steer", token: "t" }, true],
      [{ id: "q", clientId: "host:steer", token: "t" }, false],
      [{ id: "other", clientId: "desktop:b", token: "t" }, false],
    ] as const) {
      const { service, ports, queue, command, auth } = queuedSetup();
      queue.claim = claim;
      const sent = service.dispatch({ ...command, type: "steer", runId: "r" }, auth);
      if (passes) await expect(sent).resolves.toBeDefined();
      else await expect(sent).rejects.toMatchObject({ code: "LEASE_HELD" });
      expect(ports.execution.command).toHaveBeenCalledTimes(passes ? 1 : 0);
    }
  });
  it("refuses a steer whose row changed after it was checked", async () => {
    const { service, ports, queue, command, auth } = queuedSetup();
    vi.mocked(ports.queue.assertSend)
      .mockResolvedValueOnce(queue)
      .mockResolvedValueOnce({ messages: [{ ...queue.messages[0], text: "edited" }] });
    await expect(
      service.dispatch({ ...command, type: "steer", runId: "r" }, auth),
    ).rejects.toMatchObject({ code: "QUEUE_ROW_CHANGED", delivery: "not-sent" });
    expect(ports.execution.command).not.toHaveBeenCalled();
  });
  it("checks the queue before a rewind, but not for its retry", async () => {
    const { service, ports, receipt, auth } = queuedSetup();
    const rewind = { type: "rewind", sessionId: "s", commandId: "r", blockId: "a" };
    vi.mocked(ports.queue.onlyReportsWait).mockResolvedValue(true);
    await service.dispatch(rewind, auth);
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    await service.dispatch(rewind, auth);
    expect(ports.queue.onlyReportsWait).toHaveBeenCalledExactlyOnceWith("s");
    expect(ports.queue.holdReports).not.toHaveBeenCalled();
    expect(ports.execution.rewind).toHaveBeenCalledTimes(2);
  });
  it("holds waiting reports for the owner's new Stop only", async () => {
    const { service, ports, receipt, auth } = setup();
    const stop = { type: "cancel", sessionId: "s", commandId: "stop", runId: "r" };
    const hold = vi.mocked(ports.queue.holdReports);
    hold.mockImplementation(async () => {
      expect(ports.execution.command).toHaveBeenCalledOnce();
      return true;
    });
    await service.dispatch(stop, auth);
    expect(hold).toHaveBeenCalledExactlyOnceWith("s");
    hold.mockClear();
    for (const principalId of ["crew:run", "management:other", "unknown", undefined])
      await service.dispatch(stop, { ...auth, principalId });
    vi.mocked(ports.execution.command).mockRejectedValueOnce(new Error("refused"));
    await expect(service.dispatch(stop, auth)).rejects.toThrow("refused");
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    await service.dispatch(stop, auth);
    expect(hold).not.toHaveBeenCalled();
  });
  it.each([
    ["a message", { ...send, agentText: true }],
    [
      "a draft",
      { type: "draft", commandId: "c", sessionId: "s", text: "/epic Shop", agentText: true },
    ],
    [
      "a first message",
      {
        type: "create",
        commandId: "c",
        projectId: "p",
        harness: "codex",
        model: "model",
        runtimeMode: "supervised",
        firstTurn: { type: "send", commandId: "first", text: "/epic Shop", agentText: true },
      },
    ],
  ])("takes the owner's rights from %s that the sender marks", async (_name, command) => {
    const { service, ports, auth } = setup();
    await service.dispatch(command, auth);
    expect(vi.mocked(ports.execution.command).mock.calls[0][2]).toEqual({ agentText: true });
    expect(ports.queue.resumeReports).not.toHaveBeenCalled();
    expect(ports.crews.ownerDirective).not.toHaveBeenCalled();
  });
  it("never lets a sender clear the mark", async () => {
    const { service, ports, auth } = setup();
    await expect(service.dispatch({ ...send, agentText: false }, auth)).rejects.toThrow();
    expect(ports.execution.command).not.toHaveBeenCalled();
    await service.dispatch(send, { ...auth, principalId: "management:other" });
    expect(vi.mocked(ports.execution.command).mock.calls[0][2]).toEqual({ agentText: true });
  });
  it("sends an agent's unchanged draft as the agent's, also after a lost reply", async () => {
    const { service, ports, receipt, auth } = setup();
    const command = { ...send, draftBlockId: "draft" };
    vi.mocked(ports.execution.isAgentDraft).mockResolvedValue(true);
    await service.dispatch(command, auth);
    expect(ports.execution.isAgentDraft).toHaveBeenLastCalledWith("s", "draft", send.text);
    // The first send removed the draft, so nothing is left to compare.
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    vi.mocked(ports.execution.isAgentDraft).mockResolvedValue(false);
    await service.dispatch(command, auth);
    for (const call of vi.mocked(ports.execution.command).mock.calls)
      expect(call[2]).toEqual({ agentText: true });
    expect(ports.execution.command).toHaveBeenCalledTimes(2);
    expect(ports.crews.ownerDirective).not.toHaveBeenCalled();
    expect(ports.queue.resumeReports).not.toHaveBeenCalled();
  });
  it("sends a draft that the owner changed as theirs, and acts once for its retry", async () => {
    const { service, ports, receipt, auth } = setup();
    const command = { ...send, draftBlockId: "draft" };
    await service.dispatch(command, auth);
    expect(vi.mocked(ports.execution.command).mock.calls[0][2]).toEqual({ agentText: false });
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    await expect(service.dispatch(command, auth)).resolves.toEqual(receipt);
    expect(ports.crews.ownerDirective).toHaveBeenCalledOnce();
    expect(ports.queue.resumeReports).toHaveBeenCalledOnce();
  });
  it("keeps a changed draft the agent's for any other caller, or with the mark", async () => {
    const { service, ports, auth } = setup();
    const command = { ...send, draftBlockId: "draft" };
    for (const principalId of ["crew:run", "management:other", "unknown", undefined])
      await service.dispatch(command, { ...auth, principalId });
    await service.dispatch({ ...command, agentText: true }, auth);
    expect(ports.execution.command).toHaveBeenCalledTimes(5);
    for (const call of vi.mocked(ports.execution.command).mock.calls)
      expect(call[2]).toEqual({ agentText: true });
    expect(ports.crews.ownerDirective).not.toHaveBeenCalled();
    expect(ports.queue.resumeReports).not.toHaveBeenCalled();
  });
  it("counts an answer as the owner's only from their device", async () => {
    for (const [principalId, agentText] of [
      ["principal", false],
      ["crew:run", true],
      ["management:other", true],
      ["unknown", true],
      [undefined, true],
    ] as const) {
      const { service, ports, auth } = setup();
      const answer = {
        type: "answer",
        commandId: "c",
        sessionId: "s",
        runId: "run",
        requestId: 1,
        reply: { kind: "answered", answers: { q: ["yes"] } },
      };
      await service.dispatch(answer, { ...auth, principalId });
      expect(vi.mocked(ports.execution.command).mock.calls[0][2]).toEqual({ agentText });
    }
  });
  it("never lets an agent clear the conversation", async () => {
    const { service, ports, auth } = setup();
    vi.mocked(ports.execution.isAgentDraft).mockResolvedValue(true);
    for (const mark of [{ agentText: true }, { draftBlockId: "draft" }])
      await expect(
        service.dispatch({ ...send, text: "/clear", ...mark }, auth),
      ).rejects.toMatchObject({ code: "COMMAND_INVALID", delivery: "not-sent" });
    expect(ports.execution.clearConversation).not.toHaveBeenCalled();
  });
  it.each(["management:other", "crew:run", "unknown", undefined])(
    "never clears the conversation for %s",
    async (principalId) => {
      const { service, ports, auth } = setup();
      await expect(
        service.dispatch({ ...send, text: "/clear" }, { ...auth, principalId }),
      ).rejects.toMatchObject({ code: "COMMAND_INVALID", delivery: "not-sent" });
      expect(ports.execution.clearConversation).not.toHaveBeenCalled();
    },
  );
  it("clears the conversation for a draft only when the owner's device changed it", async () => {
    const { service, ports, auth } = setup();
    const clear = { ...send, text: "/clear", draftBlockId: "draft" };
    await expect(
      service.dispatch(clear, { ...auth, principalId: "management:other" }),
    ).rejects.toMatchObject({ code: "COMMAND_INVALID", delivery: "not-sent" });
    expect(ports.execution.clearConversation).not.toHaveBeenCalled();
    await service.dispatch(clear, auth);
    expect(ports.execution.clearConversation).toHaveBeenCalledOnce();
  });
  it("keeps an automatic message the owner's, but it does not end their pause", async () => {
    const { service, ports, auth } = setup();
    await service.dispatch({ ...send, automatic: true }, auth);
    expect(vi.mocked(ports.execution.command).mock.calls[0][2]).toEqual({ agentText: false });
    expect(ports.crews.ownerDirective).toHaveBeenCalledOnce();
    expect(ports.queue.resumeReports).not.toHaveBeenCalled();
  });
  it("lets held reports go on only with a newly accepted message of the owner", async () => {
    const { service, ports, receipt, auth } = setup();
    const resume = vi.mocked(ports.queue.resumeReports);
    let open = false;
    ports.repository.transaction = async (work) => {
      open = true;
      try {
        return await work();
      } finally {
        open = false;
      }
    };
    resume.mockImplementation(async () => {
      expect(open).toBe(true);
      expect(ports.execution.command).toHaveBeenCalledOnce();
    });
    await service.dispatch(send, auth);
    expect(resume).toHaveBeenCalledExactlyOnceWith("s");
    resume.mockClear();
    for (const principalId of ["crew:run", "management:other", "unknown", undefined])
      await service.dispatch(send, { ...auth, principalId });
    vi.mocked(ports.execution.command).mockRejectedValueOnce(new Error("refused"));
    await expect(service.dispatch(send, auth)).rejects.toThrow("refused");
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    await service.dispatch(send, auth);
    expect(resume).not.toHaveBeenCalled();
  });
  it.each(["send", "steer"])(
    "keeps an agent's row its author's in a queued %s and records no owner directive",
    async (type) => {
      const { service, ports, command, receipt, auth } = queuedSetup();
      const author = {
        kind: "delegation" as const,
        runId: "r",
        title: "Child",
        reason: "message" as const,
      };
      vi.mocked(ports.queue.rowSource).mockResolvedValue({ owner: false, author });
      const queuedCommand = { ...command, type, ...(type === "steer" ? { runId: "run" } : {}) };
      await service.dispatch(queuedCommand, auth);
      expect(ports.queue.rowSource).toHaveBeenCalledExactlyOnceWith("s", "q");
      expect(vi.mocked(ports.execution.command).mock.calls[0][2]).toEqual({
        agentText: true,
        author,
      });
      // The retry finds no row any more. It must not turn the text into the owner's either.
      vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
      await service.dispatch(queuedCommand, auth);
      expect(vi.mocked(ports.execution.command).mock.calls[1][2]).toEqual({ agentText: true });
      expect(ports.crews.ownerDirective).not.toHaveBeenCalled();
    },
  );
  it("compacts for the owner's queued /compact and never for an agent's", async () => {
    const { service, ports, queue, auth } = queuedSetup();
    queue.messages[0].text = " /Compact ";
    const compact = {
      type: "compact",
      commandId: "compact",
      sessionId: "s",
      queued: { id: "q", clientId: "desktop", revision: 4 },
    };
    vi.mocked(ports.queue.rowSource).mockResolvedValue({ owner: false });
    await expect(service.dispatch(compact, auth)).rejects.toThrow(/your own message/);
    expect(ports.execution.command).not.toHaveBeenCalled();
    vi.mocked(ports.queue.rowSource).mockResolvedValue({ owner: true });
    await service.dispatch(compact, auth);
    expect(ports.execution.command).toHaveBeenCalledOnce();
  });
  it("takes text for the owner's only from a paired device", async () => {
    const { service, ports, auth } = setup();
    for (const principalId of ["crew:run", "management:chat", "unknown", "", undefined])
      await service.dispatch(send, { ...auth, principalId });
    expect(ports.execution.command).toHaveBeenCalledTimes(5);
    for (const call of vi.mocked(ports.execution.command).mock.calls)
      expect(call[2]).toEqual({ agentText: true });
    expect(ports.crews.ownerDirective).not.toHaveBeenCalled();
  });
  it.each(["content", "attachments", "intent", "Orchestrator", "model"])(
    "blocks queued %s changes before adoption",
    async (change) => {
      const { service, ports, queue, command, auth } = queuedSetup();
      const row = queue.messages[0];
      if (change === "content") row.text = "changed";
      if (change === "attachments") row.attachments.push({ id: "file", size: 5 });
      if (change === "intent") row.intent = "plan";
      // Sent as a normal message, it would start a turn instead of an epic.
      if (change === "Orchestrator") row.intent = "orchestrate";
      if (change === "model") {
        row.modelTarget = { harness: "codex", model: "other", modelSettings: {} };
        vi.mocked(ports.queue.sameModelTarget).mockReturnValue(false);
      }
      await expect(service.dispatch(command, auth)).rejects.toThrow("changed");
      expect(ports.execution.command).not.toHaveBeenCalled();
    },
  );
  it("sends a queued note only as the row holds it, and never as a steer", async () => {
    const noteCard = { id: "note-a", slug: "review", title: "Review", body: "Check the totals" };
    const accepted = queuedSetup();
    // The same note with its fields in another order is the same note.
    const { body, ...rest } = noteCard;
    accepted.queue.messages[0].noteCard = { body, ...rest };
    await accepted.service.dispatch({ ...accepted.command, noteCard }, accepted.auth);
    expect(accepted.ports.execution.command).toHaveBeenCalledOnce();

    for (const [held, sent] of [
      [noteCard, undefined],
      [undefined, noteCard],
      [noteCard, { ...noteCard, body: "Something else" }],
      [{ ...noteCard, id: "not a note id" }, noteCard],
    ]) {
      const { service, ports, queue, command, auth } = queuedSetup();
      if (held) queue.messages[0].noteCard = held;
      const error = await service
        .dispatch({ ...command, ...(sent ? { noteCard: sent } : {}) }, auth)
        .catch((cause: unknown) => cause);
      expect(error).toMatchObject({
        code: "QUEUE_ROW_CHANGED",
        delivery: "not-sent",
        message: "Queued message note changed.",
      });
      expect(ports.execution.command).not.toHaveBeenCalled();
    }

    const steered = queuedSetup();
    steered.queue.messages[0].noteCard = noteCard;
    await expect(
      steered.service.dispatch({ ...steered.command, type: "steer", runId: "r" }, steered.auth),
    ).rejects.toMatchObject({ code: "QUEUE_ROW_CHANGED", delivery: "not-sent" });
    expect(steered.ports.execution.command).not.toHaveBeenCalled();
  });
  it("sends a queued handoff only as the row holds it, and never as a steer", async () => {
    const handoffCard = { from: "claude" as const, to: "codex" as const, brief: "Finish search" };
    const accepted = queuedSetup();
    const { brief, ...rest } = handoffCard;
    accepted.queue.messages[0].handoffCard = { brief, ...rest };
    await accepted.service.dispatch({ ...accepted.command, handoffCard }, accepted.auth);
    expect(accepted.ports.execution.command).toHaveBeenCalledOnce();

    for (const [held, sent] of [
      [handoffCard, undefined],
      [undefined, handoffCard],
      [handoffCard, { ...handoffCard, brief: "Something else" }],
    ]) {
      const { service, ports, queue, command, auth } = queuedSetup();
      if (held) queue.messages[0].handoffCard = held;
      await expect(
        service.dispatch({ ...command, ...(sent ? { handoffCard: sent } : {}) }, auth),
      ).rejects.toMatchObject({
        code: "QUEUE_ROW_CHANGED",
        delivery: "not-sent",
        message: "Queued message handoff changed.",
      });
      expect(ports.execution.command).not.toHaveBeenCalled();
    }

    const steered = queuedSetup();
    steered.queue.messages[0].handoffCard = handoffCard;
    await expect(
      steered.service.dispatch({ ...steered.command, type: "steer", runId: "r" }, steered.auth),
    ).rejects.toMatchObject({ code: "QUEUE_ROW_CHANGED", delivery: "not-sent" });
    expect(steered.ports.execution.command).not.toHaveBeenCalled();
  });
  it("sends a queued inbox item only as the row holds it, and never as a steer", async () => {
    const inboxCard = {
      provider: "github" as const,
      kind: "issue" as const,
      identifier: "#42",
      title: "Shop filters",
      url: "https://example.test/shop/issues/42",
      source: "acme/shop",
      labels: [],
      prompt: "Fix the shop filters",
    };
    const accepted = queuedSetup();
    const { prompt, ...rest } = inboxCard;
    accepted.queue.messages[0].inboxCard = { prompt, ...rest };
    await accepted.service.dispatch({ ...accepted.command, inboxCard }, accepted.auth);
    expect(accepted.ports.execution.command).toHaveBeenCalledOnce();

    for (const [held, sent] of [
      [inboxCard, undefined],
      [undefined, inboxCard],
      [inboxCard, { ...inboxCard, prompt: "Something else" }],
    ]) {
      const { service, ports, queue, command, auth } = queuedSetup();
      if (held) queue.messages[0].inboxCard = held;
      await expect(
        service.dispatch({ ...command, ...(sent ? { inboxCard: sent } : {}) }, auth),
      ).rejects.toMatchObject({
        code: "QUEUE_ROW_CHANGED",
        delivery: "not-sent",
        message: "Queued message inbox item changed.",
      });
      expect(ports.execution.command).not.toHaveBeenCalled();
    }

    const steered = queuedSetup();
    steered.queue.messages[0].inboxCard = inboxCard;
    await expect(
      steered.service.dispatch({ ...steered.command, type: "steer", runId: "r" }, steered.auth),
    ).rejects.toMatchObject({ code: "QUEUE_ROW_CHANGED", delivery: "not-sent" });
    expect(steered.ports.execution.command).not.toHaveBeenCalled();
  });
  it("deduplicated receipt retries bypass stale queue admission", async () => {
    const { service, ports, receipt, command, auth } = queuedSetup();
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    await service.dispatch(command, auth);
    expect(ports.queue.assertSend).not.toHaveBeenCalled();
    expect(ports.execution.assertHostMayRun).not.toHaveBeenCalled();
  });
  it("preserves legacy compact attachment and steer intent equality guards", async () => {
    const { service, queue, auth } = queuedSetup();
    const queued = { id: "q", clientId: "desktop", revision: 4 };
    queue.messages[0].text = "/compact";
    await expect(
      service.dispatch(
        {
          type: "compact",
          commandId: "compact",
          sessionId: "s",
          queued,
          attachments: [{ id: "file", size: 4 }],
        },
        auth,
        { legacy: true },
      ),
    ).rejects.toThrow("attachments or intent changed");
    queue.messages[0].text = "hello";
    queue.messages[0].intent = "plan";
    await expect(
      service.dispatch({ ...send, type: "steer", runId: "run", intent: "plan", queued }, auth, {
        legacy: true,
      }),
    ).resolves.toMatchObject({ revision: 9 });
  });
  it("reconciles an existing Host approval receipt through its exact engine signature after desktop adoption", async () => {
    const { service, ports, auth, receipt } = setup();
    const command = {
      type: "approve",
      sessionId: "s",
      commandId: "approve-existing",
      runId: "desktop",
      requestId: 7,
      approvalOccurrenceId: "7e1c4dc0-6f53-4a8c-b8d8-000000000001",
      decision: "allow",
    };
    vi.mocked(ports.repository.receiptStatus).mockResolvedValue(receipt);
    expect(await service.dispatch(command, auth)).toEqual(receipt);
    expect(ports.execution.command).toHaveBeenCalledExactlyOnceWith(command, auth);
    vi.mocked(ports.execution.command).mockRejectedValue(
      new Error("Command ID was reused with different content"),
    );
    await expect(service.dispatch({ ...command, decision: "deny" }, auth)).rejects.toThrow(
      "different content",
    );
  });
  it("requires an empty queue before clearing or rewinding", async () => {
    const { service, ports, auth } = queuedSetup();
    await expect(service.dispatch({ ...send, text: "/clear" }, auth)).rejects.toThrow(
      "clear queued messages",
    );
    await expect(
      service.dispatch({ type: "rewind", sessionId: "s", commandId: "c", blockId: "a" }, auth),
    ).rejects.toThrow("queued messages before rewinding");
    expect(ports.execution.clearConversation).not.toHaveBeenCalled();
    expect(ports.execution.rewind).not.toHaveBeenCalled();
  });
  it("routes clear and rewind through their dedicated durable execution ports", async () => {
    const { service, ports, auth } = setup();
    await service.dispatch({ ...send, text: "/clear" }, auth);
    await service.dispatch({ type: "rewind", sessionId: "s", commandId: "r", blockId: "a" }, auth);
    expect(ports.execution.clearConversation).toHaveBeenCalledOnce();
    expect(ports.execution.rewind).toHaveBeenCalledOnce();
    expect(ports.execution.command).not.toHaveBeenCalled();
  });
  it("finishes receipt/queue/directive admission when cancellation arrives after acceptance", async () => {
    const { service, ports, command, receipt, auth, events } = queuedSetup();
    const abort = new AbortController();
    vi.mocked(ports.execution.command).mockImplementation(async () => {
      events.push("command");
      abort.abort();
      return receipt;
    });
    await expect(service.dispatch(command, { ...auth, signal: abort.signal })).rejects.toThrow(
      "cancelled",
    );
    expect(events).toContain("consumed");
    expect(events).toContain("directive");
    expect(events).toContain("transaction:end");
  });
  it("kicks the waiting queue after a usage-limit change", async () => {
    const { service, ports, auth } = setup();
    await service.dispatch(
      { type: "usageLimit", sessionId: "s", commandId: "c", action: "dismiss" },
      auth,
    );
    expect(ports.queue.kick).toHaveBeenCalledWith("s");
  });
  it("propagates execution failures without consuming a queued message or directive", async () => {
    const { service, ports, command, auth } = queuedSetup();
    vi.mocked(ports.execution.command).mockRejectedValue(new Error("provider refused"));
    await expect(service.dispatch(command, auth)).rejects.toThrow("provider refused");
    expect(ports.queue.consumed).not.toHaveBeenCalled();
    expect(ports.crews.ownerDirective).not.toHaveBeenCalled();
  });
  it("dispatches browser element selection attachments with inspection fields over WS and HTTP legacy", async () => {
    const { service, ports, auth, receipt } = setup();
    const rect = { x: 4, y: 8, width: 100, height: 32 };
    const browserAnnotation = parseBrowserAnnotation({
      id: "capture-1",
      projectId: "project-a",
      sessionId: "s",
      navigationId: "nav-1",
      capturedAt: "2026-12-05T00:00:00Z",
      pageUrl: "https://example.test/",
      viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
      devicePixelRatio: 1,
      trust: "untrusted-page-data",
      limitations: [],
      comment: "Check alignment",
      element: {
        tag: "button",
        inspectionVersion: 1,
        role: "button",
        interaction: { disabled: false, focusable: true },
        layout: { display: "flex", childBounds: [rect] },
        boxModel: { content: rect, padding: rect, border: rect, margin: rect },
        parentSelector: "body:nth-of-type(1)",
        nodeId: "ephemeral-node",
        parentNodeId: "ephemeral-parent",
        text: "Save",
        selector: "body:nth-of-type(1) > button:nth-of-type(1)",
        path: "body:nth-of-type(1) > button:nth-of-type(1)",
        bounds: rect,
        center: { x: 54, y: 24 },
        ancestry: [{ tag: "body", selectorPart: "body:nth-of-type(1)" }],
        computedStyle: { display: "flex" },
      },
    });
    const command = {
      ...send,
      attachments: [
        {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          name: "browser-element.jpg",
          mimeType: "image/jpeg" as const,
          kind: "image" as const,
          size: 1024,
          browserAnnotation,
        },
      ],
    };
    await expect(service.dispatch(command, auth)).resolves.toEqual(receipt);
    await expect(
      service.dispatch({ ...command, legacyTopLevelIgnored: true }, auth, { legacy: true }),
    ).resolves.toEqual(receipt);
    expect(ports.execution.command).toHaveBeenCalledTimes(2);
    expect(vi.mocked(ports.execution.command).mock.calls[0]?.[0]).toEqual(command);
    expect(vi.mocked(ports.execution.command).mock.calls[1]?.[0]).toEqual(command);
  });
});
