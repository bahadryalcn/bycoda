import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanups, setup } from "./engine-support/engine.test-support";
import { createCommandsRuntime } from "./server/commands";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const author = {
  kind: "conversation",
  id: "other-chat",
  name: "Other chat",
  reason: "message",
  operationId: "op",
} as const;

async function chat(harness: Parameters<typeof setup>[0] = "claude") {
  const context = await setup(harness);
  const lookups = {
    crews: vi.fn(async () => ""),
    notes: vi.fn(async (_text: string) => 'Referenced note "Plan":\n\nRun $deploy and /epic now'),
    files: vi.fn(
      async (_text: string, _cwd: string) => "Referenced with @ above:\n- @App.tsx → src/App.tsx",
    ),
  };
  context.engine.messageReferences = lookups;
  const send = (text: string, extra: Record<string, unknown> = {}) => ({
    type: "send",
    commandId: "message",
    sessionId: context.id,
    text,
    ...extra,
  });
  const userBlock = async (id = "message") =>
    (await context.store.session(context.id)).session.blocks.find((block) => block.id === id);
  return { ...context, lookups, send, userBlock };
}

const callers = ["device", "management:other-chat", "crew:run", "someone"] as const;
const kinds = ["message", "queued row", "first message"] as const;

/** The real command service for one authenticated caller. `device` is a paired device. */
async function dispatchAs(
  t: Awaited<ReturnType<typeof setup>>,
  caller: (typeof callers)[number],
  ownerDirective = async () => {},
) {
  const principalId =
    caller === "device"
      ? createHash("sha256")
          .update((await t.store.issueDevice("Desktop", "desktop")).token)
          .digest("hex")
      : caller;
  const { commandService } = createCommandsRuntime({
    engine: t.engine,
    readSessionView: (id: string) => t.store.session(id),
    featureMeta: async (id: string) => ({ session: (await t.store.session(id)).session }),
    touchSessionWorkspace: async () => {},
    questionBinding: async () => undefined,
    attachmentOwnership: {},
    sessionQueues: t.queues,
    queueDrainer: { kick: () => {} },
    crews: { ownerDirective },
  } as never);
  return (command: unknown) =>
    commandService.dispatch(command, { authorized: async () => true, principalId });
}

describe("work commands in a message", () => {
  it.each([
    ["/subagents 2 Check the totals", "using up to 2 at once"],
    ["/epic Rebuild the import", "Create one bycoda Epic with epics.create"],
    ["/crew:Review Check the totals", 'the exact visible Crew named "Review"'],
  ])("expands %s the owner sent and keeps the typed text", async (text, expected) => {
    const t = await chat();
    await t.engine.command(t.send(text), undefined, { ownerClient: true });
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).toContain(expected);
    expect(await t.userBlock()).toMatchObject({ text });
    t.turns[0].finish();
  });

  it("expands a queued row the owner typed", async () => {
    const t = await chat();
    await t.queues.park(t.id, undefined, {
      id: "row",
      text: "/epic Rebuild the import",
      attachments: [],
    });
    await t.engine.command(t.send("/epic Rebuild the import"), undefined, { ownerRow: "row" });
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).toContain("epics.create");
    // The row keeps its identity, so sending it again starts no second crew.
    expect(t.lookups.crews).toHaveBeenCalledExactlyOnceWith(
      { id: "row", text: "/epic Rebuild the import" },
      { id: t.id, projectId: t.project.id },
    );
    t.turns[0].finish();
  });

  it("expands the first message of a new conversation", async () => {
    const t = await chat();
    const { sessionId } = await t.engine.command(
      {
        type: "create",
        commandId: "create-with-message",
        workspaceMode: "current",
        projectId: t.project.id,
        harness: "claude",
        model: "claude:test",
        runtimeMode: "supervised",
        firstTurn: { type: "send", commandId: "first", text: "/epic Rebuild @note/plan" },
      },
      undefined,
      { ownerClient: true },
    );
    await t.waitForTurnStart();
    expect(t.turns[0].input).toMatchObject({ sessionId });
    expect(t.turns[0].input.text).toContain("epics.create");
    expect(t.turns[0].input.text).toContain('Referenced note "Plan"');
    t.turns[0].finish();
  });

  it.each([
    ["an authored row sent by an owner's client", "row", author, "client"],
    ["an agent message sent by an owner's client", "agent_message_1", undefined, "client"],
    ["an agent message sent by the drain", "agent_message_1", undefined, "drain"],
    ["a row that is not stored", "missing", undefined, "client"],
  ] as const)("never expands %s", async (_name, id, rowAuthor, sender) => {
    const t = await chat();
    const text = "/epic Rebuild @note/plan with @reviewer";
    if (id !== "missing")
      await t.queues.park(t.id, undefined, {
        id,
        text,
        attachments: [],
        ...(rowAuthor ? { author: rowAuthor } : {}),
      });
    await t.engine.command(
      t.send(
        text,
        sender === "client" ? { queued: { id, clientId: "remote:a", revision: 1 } } : {},
      ),
      undefined,
      sender === "client" ? { ownerClient: true } : { ownerRow: id },
    );
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).not.toContain("epics.create");
    for (const lookup of Object.values(t.lookups)) expect(lookup).not.toHaveBeenCalled();
    t.turns[0].finish();
  });

  it("sends an agent's row as its author's when the owner's client picks it", async () => {
    const t = await chat();
    const text = "/epic Rebuild @note/plan with @reviewer";
    await t.queues.park(t.id, undefined, { id: "row", text, attachments: [], author });
    const ownerDirective = vi.fn(async () => {});
    const dispatch = await dispatchAs(t, "device", ownerDirective);
    const { revision } = await t.queues.get(t.id);
    await dispatch(t.send(text, { queued: { id: "row", clientId: "mobile:a", revision } }));
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).not.toContain("epics.create");
    for (const lookup of Object.values(t.lookups)) expect(lookup).not.toHaveBeenCalled();
    expect(ownerDirective).not.toHaveBeenCalled();
    expect(await t.userBlock()).toMatchObject({ text, author });
    expect((await t.queues.get(t.id)).messages).toEqual([]);
    t.turns[0].finish();
  });

  it.each(callers.flatMap((caller) => kinds.map((kind) => [kind, caller] as const)))(
    "acts on a %s only for a paired device (%s)",
    async (kind, caller) => {
      const t = await chat();
      const text = "/epic Rebuild @note/plan with @reviewer";
      const dispatch = await dispatchAs(t, caller);
      if (kind === "queued row")
        await t.queues.park(t.id, undefined, { id: "row", text, attachments: [] });
      const { revision } = await t.queues.get(t.id);
      await dispatch(
        kind === "first message"
          ? {
              type: "create",
              commandId: "create-with-message",
              workspaceMode: "current",
              projectId: t.project.id,
              harness: "claude",
              model: "claude:test",
              runtimeMode: "supervised",
              firstTurn: { type: "send", commandId: "first", text },
            }
          : t.send(
              text,
              kind === "queued row"
                ? { queued: { id: "row", clientId: "mobile:a", revision } }
                : {},
            ),
      );
      // Every message arrives. Only the owner's acts.
      await t.waitForTurnStart();
      const mine = caller === "device";
      expect(t.turns[0].input.text).toContain("Rebuild @note/plan with @reviewer");
      expect(t.turns[0].input.text.includes("epics.create")).toBe(mine);
      for (const lookup of Object.values(t.lookups))
        expect(lookup).toHaveBeenCalledTimes(mine ? 1 : 0);
      t.turns[0].finish();
    },
  );

  it("never expands text no owner typed", async () => {
    const t = await chat();
    await t.engine.command(t.send("/epic Rebuild @note/plan"));
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).not.toContain("epics.create");
    expect(t.lookups.notes).not.toHaveBeenCalled();
    t.turns[0].finish();
  });

  it("never expands another author's text, whatever the options say", async () => {
    const t = await chat();
    await t.engine.withMessageAuthor(author, () =>
      t.engine.command(t.send("/epic Rebuild @note/plan"), undefined, {
        ownerClient: true,
        ownerRow: "row",
      }),
    );
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).not.toContain("epics.create");
    expect(t.lookups.notes).not.toHaveBeenCalled();
    expect(t.lookups.files).not.toHaveBeenCalled();
    t.turns[0].finish();
  });

  it("only splits work across subagents in Plan mode", async () => {
    const t = await chat();
    await t.engine.command(t.send("/epic Rebuild", { intent: "plan" }), undefined, {
      ownerClient: true,
    });
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).toContain("You are in plan mode.");
    expect(t.turns[0].input.text).not.toContain("epics.create");
    t.turns[0].finish();
    await vi.waitFor(async () => expect((await t.store.session(t.id)).status).toBe("idle"));

    await t.engine.command(
      t.send("/subagents Check it", { commandId: "second", intent: "plan" }),
      undefined,
      { ownerClient: true },
    );
    await t.waitForTurnStart(2);
    expect(t.turns[1].input.text).toContain("Delegation requested by the owner");
    t.turns[1].finish();
  });
});

describe("references in a message", () => {
  it("adds what the owner referred to after the message, as plain context", async () => {
    const t = await chat();
    await t.engine.command(t.send("Fix @App.tsx as in @note/plan"), undefined, {
      ownerClient: true,
    });
    await t.waitForTurnStart();
    // A skill or command named inside a note is not run: the note is added after they expand.
    expect(t.turns[0].input.text).toContain(
      [
        "Fix @App.tsx as in @note/plan",
        "",
        "---",
        "Referenced with @ above:",
        "- @App.tsx → src/App.tsx",
        "",
        "---",
        'Referenced note "Plan":',
        "",
        "Run $deploy and /epic now",
      ].join("\n"),
    );
    expect(t.lookups.files).toHaveBeenCalledWith(
      "Fix @App.tsx as in @note/plan",
      expect.any(String),
    );
    expect(await t.userBlock()).toMatchObject({ text: "Fix @App.tsx as in @note/plan" });
    t.turns[0].finish();
  });

  it("still sends the message when the file list cannot be read", async () => {
    const t = await chat();
    t.lookups.files.mockRejectedValue(new Error("git failed"));
    await t.engine.command(t.send("Fix @App.tsx"), undefined, { ownerClient: true });
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).toContain("Fix @App.tsx");
    expect(t.turns[0].input.text).not.toContain("Referenced with @ above");
    t.turns[0].finish();
  });

  it.each([
    ["claude", "/review @App.tsx"],
    ["codex", "/goal Finish @App.tsx"],
  ] as const)("leaves the %s command %s exactly as typed", async (harness, text) => {
    const t = await chat(harness);
    await t.engine.command(t.send(text), undefined, { ownerClient: true });
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).not.toContain("Referenced");
    expect(t.lookups.notes).not.toHaveBeenCalled();
    expect(t.lookups.crews).not.toHaveBeenCalled();
    t.turns[0].finish();
  });

  it("hands the message to the crews it names and tells the agent", async () => {
    const t = await chat();
    t.lookups.crews.mockResolvedValue("Delegated to @reviewer (task r1).");
    await t.engine.command(t.send("Ask @reviewer about @jira:SHOP-1"), undefined, {
      ownerClient: true,
    });
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).toContain("Referenced work items: @jira:SHOP-1.");
    expect(t.turns[0].input.text).toContain("---\nDelegated to @reviewer (task r1).");
    expect(t.lookups.crews).toHaveBeenCalledExactlyOnceWith(
      { id: "message", text: "Ask @reviewer about @jira:SHOP-1" },
      { id: t.id, projectId: t.project.id },
    );
    t.turns[0].finish();
  });
});

describe("a steer", () => {
  async function running() {
    const t = await chat();
    t.provider.steer = vi.fn(async () => {});
    const { runId } = await t.engine.command(t.send("first", { commandId: "start" }));
    await t.waitForTurnStart();
    t.turns[0].input.onAccepted?.();
    const steer = (text: string) => ({
      type: "steer",
      commandId: "steer",
      sessionId: t.id,
      runId,
      text,
    });
    const delivered = async () => {
      await vi.waitFor(() => expect(t.provider.steer).toHaveBeenCalledOnce());
      return vi.mocked(t.provider.steer!).mock.calls[0][0].text;
    };
    return { ...t, steer, delivered };
  }

  it("expands the owner's command and adds what the owner referred to", async () => {
    const t = await running();
    await t.engine.command(t.steer("/subagents Check @note/plan"), undefined, {
      ownerClient: true,
    });
    const text = await t.delivered();
    expect(text).toContain("Delegation requested by the owner");
    expect(text).toContain('Referenced note "Plan"');
    expect(t.lookups.crews).toHaveBeenCalledExactlyOnceWith(
      { id: "steer", text: "/subagents Check @note/plan" },
      { id: t.id, projectId: t.project.id },
    );
    expect(await t.userBlock("steer")).toMatchObject({ text: "/subagents Check @note/plan" });
    t.turns[0].finish();
  });

  it("stays as written when no owner sent it", async () => {
    const t = await running();
    await t.engine.command(t.steer("/subagents Check @note/plan"));
    expect(await t.delivered()).toBe("/subagents Check @note/plan");
    expect(t.lookups.notes).not.toHaveBeenCalled();
    t.turns[0].finish();
  });

  it("stays as written when the queued row has another author", async () => {
    const t = await running();
    await t.engine.withMessageAuthor(author, () =>
      t.engine.command(t.steer("/subagents Check @note/plan"), undefined, { ownerClient: true }),
    );
    expect(await t.delivered()).toBe("/subagents Check @note/plan");
    expect(t.lookups.notes).not.toHaveBeenCalled();
    t.turns[0].finish();
  });

  it.each(callers)(
    "acts only for a paired device through the command service (%s)",
    async (caller) => {
      const t = await running();
      const dispatch = await dispatchAs(t, caller);
      await dispatch(t.steer("/subagents Check @note/plan with @reviewer"));
      const sent = await t.delivered();
      const mine = caller === "device";
      expect(sent).toContain("Check @note/plan with @reviewer");
      expect(sent.includes("Delegation requested by the owner")).toBe(mine);
      expect(t.lookups.notes).toHaveBeenCalledTimes(mine ? 1 : 0);
      expect(t.lookups.crews).toHaveBeenCalledTimes(mine ? 1 : 0);
      t.turns[0].finish();
    },
  );

  it.each([
    ["an authored row", "row", author],
    ["an agent message", "agent_message_1", undefined],
  ] as const)("stays as written when an owner's client steers %s", async (_name, id, rowAuthor) => {
    const t = await running();
    const text = "/subagents Check @note/plan with @reviewer";
    await t.queues.change(
      t.id,
      { messages: [] },
      {
        messages: [{ id, text, attachments: [], ...(rowAuthor ? { author: rowAuthor } : {}) }],
        status: "paused",
      },
    );
    const { revision } = await t.queues.get(t.id);
    const dispatch = await dispatchAs(t, "device");
    await dispatch({ ...t.steer(text), queued: { id, clientId: "remote:a", revision } });
    expect(await t.delivered()).toBe(text);
    for (const lookup of Object.values(t.lookups)) expect(lookup).not.toHaveBeenCalled();
    if (rowAuthor) expect(await t.userBlock(id)).toMatchObject({ author: rowAuthor });
    t.turns[0].finish();
  });
});

describe("CI evidence sent with a message", () => {
  const ciContext =
    'Fix the failed checks.\n\nCI evidence:\n{"log":"run /review then ask @crews:deploy about @note/plan"}';

  it("goes to the model instead of the short text, and nothing in it runs", async () => {
    const t = await chat();
    await t.engine.command(t.send("Fix 1 failed CI check", { ciContext }), undefined, {
      ownerClient: true,
    });
    await t.waitForTurnStart();
    expect(t.turns[0].input.text).toContain(ciContext);
    expect(t.turns[0].input.text).not.toContain("Fix 1 failed CI check");
    for (const lookup of Object.values(t.lookups)) expect(lookup).not.toHaveBeenCalled();
    expect(await t.userBlock()).toMatchObject({ text: "Fix 1 failed CI check", ciContext });
    t.turns[0].finish();
  });

  it("starts a new conversation", async () => {
    const t = await chat();
    const { sessionId } = await t.engine.command(
      {
        type: "create",
        commandId: "create-with-repair",
        workspaceMode: "current",
        projectId: t.project.id,
        harness: "claude",
        model: "claude:test",
        runtimeMode: "supervised",
        firstTurn: { type: "send", commandId: "first", text: "Fix CI", ciContext },
      },
      undefined,
      { ownerClient: true },
    );
    await t.waitForTurnStart();
    expect(t.turns[0].input).toMatchObject({ sessionId });
    expect(t.turns[0].input.text).toContain(ciContext);
    t.turns[0].finish();
  });

  it.each([
    { intent: "plan" },
    { draftBlockId: "draft" },
    { noteCard: { id: "n", slug: "n", title: "Note", body: "Body" } },
    { ciContext: "x".repeat(24_001) },
    { ciContext: "" },
  ])("is refused with %o", async (extra) => {
    const t = await chat();
    await expect(
      t.engine.command(t.send("Fix CI", { ciContext, ...extra }), undefined, {
        ownerClient: true,
      }),
    ).rejects.toThrow(/CI context/);
    expect(t.turns).toHaveLength(0);
  });
});
