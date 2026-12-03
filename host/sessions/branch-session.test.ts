import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  ORIGIN_PLACE_NOTES,
  type OriginPlace,
} from "../../src/features/sessions/model/originPlace";
import type { Block, Session } from "../../src/features/sessions/model/session";
import {
  BACKGROUND_OWNER_KEY,
  CREW_TOOLS_KEY,
  CROSS_SUBAGENTS_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  STARTED_BY_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import type { BranchCommand } from "../../src/shared/model/host-contracts/session-branch";
import { PROJECTLESS_PROJECT_ID } from "../../src/shared/model/host-contracts/projectless-sessions";
import { HostDomainAuthorizationError } from "../domains/context";
import { cleanups, managedHistory, setup } from "../engine-support/engine.test-support";
import * as accounts from "../providers/provider-accounts";
import { createSessionIdleGate } from "../providers/provider-children-idle";
import { HostDbClosingError } from "../storage/store-read-pool";
import { branchSession, type BranchPorts } from "./branch-session";
import { branchedSession } from "./branch-transcript";

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const history = (): Block[] => [
  { id: "ask-1", role: "user", text: "Add filters", startedAt: 5, durationMs: 9 },
  { id: "reply-1", role: "assistant", text: "Filters added." },
  { id: "ask-2", role: "user", text: "Add sorting" },
  { id: "reply-2", role: "assistant", text: "Sorting added." },
];

async function setupBranch(
  overrides: Partial<Session> = {},
  host: Partial<HostSession> = {},
  fixture?: Awaited<ReturnType<typeof setup>>,
) {
  const base = fixture ?? (await setup());
  const { store, id, engine } = base;
  const original = await store.session(id);
  const source = await store.save(
    {
      ...original,
      ...host,
      revision: original.revision + 1,
      session: {
        ...original.session,
        title: "codex · Shop search",
        blocks: history(),
        ...overrides,
      },
    },
    { type: "test.source" },
  );
  const ports: BranchPorts = {
    store,
    engine,
    workspaces: {
      workspaceForSession: vi.fn(async () => null),
      releasePrepared: vi.fn(async () => {}),
    },
    authorize: vi.fn(async () => {}),
  };
  const command = (changes: Partial<BranchCommand> = {}): BranchCommand => ({
    type: "branch",
    commandId: "branch-1",
    sessionId: id,
    blockId: "reply-1",
    expectedRevision: source.revision,
    ...changes,
  });
  return { ...base, source, ports, command };
}

describe("branching a conversation", () => {
  it("keeps the history up to the reply and gives it to the model with the first message", async () => {
    vi.spyOn(accounts, "assertHostProviderAccount").mockResolvedValue("shop-account");
    const { engine, store, source, ports, command, turns, waitForTurnStart } = await setupBranch({
      providerSessionId: "provider-chat",
      providerAccountId: "shop-account",
      context: { used: 10, window: 100 },
      modelSettings: { effort: "high", [CROSS_SUBAGENTS_KEY]: "auto" },
      branch: "filters",
    });
    const before = await store.session(source.session.id);
    const receipt = await branchSession(command(), ports);
    const branch = await store.session(receipt.sessionId);
    expect(receipt).toEqual({
      commandId: "branch-1",
      sessionId: branch.session.id,
      revision: branch.revision,
    });
    expect(branch).toMatchObject({
      projectId: source.projectId,
      status: "idle",
      session: {
        title: "codex · ↳ Shop search",
        harness: "codex",
        model: "codex:test",
        runtimeMode: "supervised",
        providerAccountId: "shop-account",
        modelSettings: { effort: "high", [CROSS_SUBAGENTS_KEY]: "auto" },
        cwd: source.session.cwd,
        branch: "filters",
      },
    });
    expect(branch.session.blocks[0].branchOrigin).toEqual({
      sessionId: source.session.id,
      blockId: "reply-1",
      title: "Shop search",
    });
    expect(branch.session.blocks.slice(1).map((block) => block.id)).toEqual(["ask-1", "reply-1"]);
    expect(branch.session.providerSessionId).toBeUndefined();
    expect(branch.session.context).toBeUndefined();
    expect(branch.session.pendingContextReplay).toContain("Filters added.");
    expect(branch.session.pendingContextReplay).not.toContain("sorting");
    expect(await store.session(source.session.id)).toEqual(before);

    await engine.command({
      type: "configure",
      commandId: "default-account",
      sessionId: receipt.sessionId,
      providerAccountId: null,
      model: "codex:test",
      modelSettings: {},
      runtimeMode: "supervised",
    });
    const sent = await engine.command({
      type: "send",
      commandId: "first-message",
      sessionId: receipt.sessionId,
      text: "Try another filter",
    });
    await waitForTurnStart();
    expect(turns[0].input.sessionId).toBe(receipt.sessionId);
    expect(turns[0].input.text).toContain("Filters added.");
    expect(turns[0].input.text).toContain("Try another filter");
    expect(turns[0].input.text).not.toContain("Sorting added.");
    turns[0].input.onEvent({ type: "turn.started" });
    turns[0].finish();
    await engine.waitForRun(receipt.sessionId, sent.runId);
    expect((await store.session(receipt.sessionId)).session.pendingContextReplay).toBeUndefined();
  });

  it("returns the same chat for a repeated or simultaneous request", async () => {
    const { store, source, ports, command } = await setupBranch();
    const [first, second] = await Promise.all([
      branchSession(command(), ports),
      branchSession(command(), ports),
    ]);
    expect(second).toEqual(first);
    await store.save(
      { ...source, revision: source.revision + 1, session: { ...source.session, blocks: [] } },
      { type: "test.cleared" },
    );
    expect(await branchSession(command(), ports)).toEqual(first);
    expect(await store.sessions()).toHaveLength(2);
    await expect(branchSession(command({ blockId: "reply-2" }), ports)).rejects.toThrow();
    expect(await store.sessions()).toHaveLength(2);
  });

  it("copies nothing that belongs to the source alone", async () => {
    const author = { kind: "task", id: "task", name: "Shop", reason: "start" } as const;
    const { store, project, id, ports, command } = await setupBranch({
      modelSettings: { [BACKGROUND_OWNER_KEY]: "{}", [STARTED_BY_KEY]: "starter" },
      queuedMessages: [{ id: "queued", text: "Later", attachments: [] }],
      rewindHistory: [],
      blocks: [
        {
          id: "ask-1",
          role: "user",
          text: "Add filters",
          author,
          providerTurnId: "provider-turn",

          startedAt: 5,
          durationMs: 9,
          turnMetrics: { inputTokens: 100 },
          attachments: [
            {
              id: "file",
              name: "shop.png",
              mimeType: "image/png",
              kind: "image",
              size: 3,
              browserAnnotation: {
                projectId: "shop",
                sessionId: "source",
              } as NonNullable<Block["attachments"]>[number]["browserAnnotation"],
            },
          ],
          btwThreads: [
            {
              id: "side",
              sourceEndBlockId: "reply-1",
              createdAt: 1,
              updatedAt: 1,
              status: "ready",
              messages: [],
              providerThreadId: "provider-side-chat",
            },
          ],
        },
        {
          id: "handoff",
          role: "handoff",
          text: "Summary",
          handoff: {
            from: "claude",
            to: "codex",
            status: "failed",
            pending: true,
            source: {
              from: "claude",
              fromModel: "claude:test",
              fromSettings: {},
              fromProviderSessionId: "provider-old-chat",
            },
          },
        },
        {
          id: "approval",
          role: "approval",
          text: "Run tests",
          approval: { requestId: 1, occurrenceId: "occurrence", decided: "allow" },
        },
        { id: "draft", role: "user", text: "Unsent text", draft: true },
        { id: "unknown", role: "user", text: "Unconfirmed text", followUpDelivery: "uncertain" },
        { id: "reply-1", role: "assistant", text: "Filters added." },
      ],
    });
    const { sessionId } = await branchSession(command(), ports);
    const { session } = await store.session(sessionId);
    const text = JSON.stringify(session);
    for (const secret of [
      "provider-turn",
      "provider-side-chat",
      "provider-old-chat",
      "occurrence",
      "Unsent text",
      "Unconfirmed text",
      "Later",
      "inputTokens",

      BACKGROUND_OWNER_KEY,
      STARTED_BY_KEY,
    ])
      expect(text).not.toContain(secret);
    const ask = session.blocks.find((block) => block.id === "ask-1")!;
    // A copied start time would count the same turn twice in usage.
    expect(ask).toMatchObject({ author, durationMs: 9 });
    expect(ask.startedAt).toBeUndefined();
    expect(ask.attachments![0]).toMatchObject({
      id: "file",
      browserAnnotation: { projectId: "shop", sessionId },
    });
    expect(session.blocks.find((block) => block.id === "handoff")!.handoff).toEqual({
      from: "claude",
      to: "codex",
      status: "failed",
    });
    expect((await store.session(id)).projectId).toBe(project.id);
  });

  it("stops copied work that still ran, and removes every subagent address", async () => {
    const address = { harness: "codex", providerSessionId: "provider-chat", id: "agent" } as const;
    const { store, id, ports, command } = await setupBranch({
      blocks: [
        history()[0],
        {
          id: "subagent",
          role: "tool",
          text: "Agent",
          streaming: true,
          tool: { kind: "agent", status: "in_progress" },
          agentRun: {
            name: "Review",
            address,
            steps: [
              {
                id: "step",
                kind: "tool",
                text: "Agent",
                status: "running",
                agentRun: {
                  name: "Nested",
                  address,
                  steps: [{ id: "read", kind: "tool", text: "Read", status: "completed" }],
                },
              },
            ],
          },
        },
        {
          id: "advisor",
          role: "tool",
          text: "Advisor",
          tool: { kind: "advisor", status: "pending" },
          agentRun: { name: "Advisor", steps: [] },
        },
        {
          id: "shell",
          role: "system",
          text: "",
          shell: {
            command: "shop test",
            output: "The command could not be stopped.",
            exitCode: null,
            terminationFailed: "The command could not be stopped.",
          },
        },
        { id: "done", role: "tool", text: "Read", tool: { kind: "read", status: "completed" } },
        {
          id: "image",
          role: "assistant",
          text: "",
          imageGeneration: { itemId: "image", status: "running" },
        },
        history()[1],
      ],
    });
    const before = await store.session(id);
    const { sessionId } = await branchSession(command(), ports);
    const { session } = await store.session(sessionId);
    const block = (blockId: string) => session.blocks.find((value) => value.id === blockId)!;
    expect(block("subagent").streaming).toBeFalsy();
    expect(block("subagent").tool?.status).toBe("interrupted");
    expect(block("subagent").agentRun).toEqual({
      name: "Review",
      steps: [
        {
          id: "step",
          kind: "tool",
          text: "Agent",
          status: "interrupted",
          agentRun: {
            name: "Nested",
            steps: [{ id: "read", kind: "tool", text: "Read", status: "completed" }],
          },
        },
      ],
    });
    expect(block("advisor").tool?.status).toBe("cancelled");
    expect(block("advisor").agentRun?.endedAt).toBeUndefined();
    expect(block("shell").shell?.terminationFailed).toBeUndefined();
    expect(block("shell").shell?.output).toBe("The command could not be stopped.");
    expect(block("done").tool?.status).toBe("completed");
    expect(block("image").imageGeneration?.status).toBe("stopped");
    expect(JSON.stringify(session.blocks)).not.toContain("provider-chat");
    expect(await store.session(id)).toEqual(before);

    // After its first turn, nothing copied keeps the branch's provider process alive.
    const branch = await store.session(sessionId);
    const gate = (value: HostSession) =>
      createSessionIdleGate(
        { hasActiveRun: () => false },
        {
          session: async () => ({
            ...value,
            session: { ...value.session, providerSessionId: "branch-chat" },
          }),
        },
      );
    expect(await gate(branch).canRetire(sessionId)).toBe(true);
    expect(await gate(before).canRetire(id)).toBe(false);

    // The stopped run is not unfinished work in the branch, also while a later turn runs there.
    const running = await store.save(
      {
        ...branch,
        revision: branch.revision + 1,
        status: "running",
        runId: "run",
        session: {
          ...branch.session,
          blocks: [...branch.session.blocks, { id: "ask-3", role: "user", text: "Add prices" }],
        },
      },
      { type: "test.running" },
    );
    await expect(
      branchSession(
        command({
          commandId: "branch-2",
          sessionId: running.session.id,
          expectedRevision: running.revision,
        }),
        ports,
      ),
    ).resolves.toMatchObject({ commandId: "branch-2" });
  });

  it("limits what a long history sends to the model, but keeps it in the chat", async () => {
    const long = Array.from({ length: 200 }, (_, index): Block[] => [
      { id: `ask-${index}`, role: "user", text: `Question ${index}` },
      { id: `reply-${index}`, role: "assistant", text: "Answer ".repeat(1_000) },
    ]).flat();
    const { store, ports, command } = await setupBranch({ blocks: long });
    const { sessionId } = await branchSession(command({ blockId: "reply-199" }), ports);
    const { session } = await store.session(sessionId);
    expect(session.blocks).toHaveLength(long.length + 1);
    expect(session.pendingContextReplay!.length).toBeLessThanOrEqual(24_000);
  });
});

describe("a branch that is refused", () => {
  const refused = async (
    prepared: Awaited<ReturnType<typeof setupBranch>>,
    changes: Partial<BranchCommand>,
    message: string | RegExp,
  ) => {
    await expect(branchSession(prepared.command(changes), prepared.ports)).rejects.toMatchObject({
      delivery: "not-sent",
      message: expect.stringMatching(message),
    });
    expect(await prepared.store.sessions()).toHaveLength(1);
    expect(await prepared.store.receiptStatus("branch-1")).toBeUndefined();
  };

  it("names a missing, changed or newer reply, or no reply at all", async () => {
    const prepared = await setupBranch();
    const { store, source } = prepared;
    await refused(prepared, { blockId: "gone" }, "reply changed");
    await refused(prepared, { expectedRevision: source.revision + 1 }, "reply changed");
    await refused(prepared, { blockId: "ask-1" }, "completed reply");
    await store.save(
      {
        ...source,
        revision: source.revision + 1,
        session: {
          ...source.session,
          blocks: source.session.blocks.map((block) =>
            block.id === "reply-1" ? { ...block, text: "Other filters added." } : block,
          ),
        },
      },
      { type: "test.changed" },
    );
    await refused(prepared, {}, "reply changed");
    // Another reply's change does not change this one.
    await expect(
      branchSession(prepared.command({ blockId: "reply-2" }), prepared.ports),
    ).resolves.toMatchObject({ commandId: "branch-1" });
  });

  it("refuses the running turn and takes an earlier one", async () => {
    const prepared = await setupBranch({}, { status: "running", runId: "run" });
    await refused(prepared, { blockId: "reply-2" }, "Wait for the work");
    const { sessionId } = await branchSession(prepared.command(), prepared.ports);
    const branch = await prepared.store.session(sessionId);
    expect([branch.status, branch.runId]).toEqual(["idle", undefined]);
  });

  it.each<[string, Block, Partial<HostSession>]>([
    ["open approval", { id: "x", role: "approval", text: "Run", approval: { requestId: 1 } }, {}],
    [
      "Wait for the work",
      {
        id: "x",
        role: "system",
        text: "",
        shell: { command: "test", output: "", exitCode: null, running: true },
      },
      {},
    ],
    [
      "Wait for the work",
      { id: "x", role: "tool", text: "Agent", agentRun: { name: "Review", steps: [] } },
      { status: "running", runId: "run" },
    ],
  ])("waits for unfinished work: %s (%#)", async (message, block, host) => {
    const prepared = await setupBranch(
      { blocks: [history()[0], block, ...history().slice(1)] },
      host,
    );
    await refused(prepared, {}, message);
  });

  it.each([DELEGATION_CHAT_ONLY_KEY, CREW_TOOLS_KEY])(
    "keeps the limits of a conversation that other work owns: %s",
    async (key) => {
      await refused(await setupBranch({ modelSettings: { [key]: "true" } }), {}, "Other work owns");
    },
  );

  it("checks again when it writes", async () => {
    const prepared = await setupBranch();
    const { store, source, ports } = prepared;
    ports.workspaces.workspaceForSession = async () => {
      await store.save(
        { ...source, revision: source.revision + 1, session: { ...source.session, blocks: [] } },
        { type: "test.cleared" },
      );
      return null;
    };
    await refused(prepared, {}, "reply changed");
  });

  it("says that the account is missing before it prepares a place", async () => {
    vi.spyOn(accounts, "assertHostProviderAccount").mockRejectedValue(
      new Error("Provider account is not available on this Host"),
    );
    const prepared = await setupBranch({ providerAccountId: "removed-account" });
    await refused(prepared, {}, "account this conversation uses is not available");
    expect(prepared.ports.workspaces.workspaceForSession).not.toHaveBeenCalled();
  });

  it("stops when the caller loses access before it writes", async () => {
    const prepared = await setupBranch();
    prepared.ports.authorize = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("Device authorization was revoked"));
    await expect(branchSession(prepared.command(), prepared.ports)).rejects.toThrow("revoked");
    expect(await prepared.store.sessions()).toHaveLength(1);
  });
});

describe("a managed workspace prepared for a refused branch", () => {
  /** The workspace exists, and `onPrepared` runs before the branch is written. */
  async function setupPrepared(
    onPrepared: (base: Awaited<ReturnType<typeof setup>>) => Promise<void> | void = () => {},
  ) {
    const base = await setup();
    const prepared = await setupBranch(
      { workspaceId: "workspace", worktreeCwd: base.directory, branch: "by/source" },
      {},
      base,
    );
    const owners: string[] = [];
    const { adapter } = managedHistory();
    adapter.prepareContextualWorkspace = vi.fn(async ({ sessionId }) => {
      owners.push(sessionId);
      await onPrepared(base);
      return { workspaceId: "new-workspace" };
    });
    const releasePrepared = vi.fn(async (_sessionId: string) => {});
    prepared.ports.workspaces = { ...adapter, releasePrepared };
    return { ...prepared, adapter, owners, releasePrepared };
  }
  const clearHistory = async ({ store, id }: Awaited<ReturnType<typeof setup>>) => {
    const current = await store.session(id);
    await store.save(
      { ...current, revision: current.revision + 1, session: { ...current.session, blocks: [] } },
      { type: "test.cleared" },
    );
  };

  const refusal = { code: "CONTEXT_CHANGED", delivery: "not-sent" };
  /** A release that stops at its slow Git check until `finish` is called. */
  function slowRelease(
    releasePrepared: Awaited<ReturnType<typeof setupPrepared>>["releasePrepared"],
    rest: () => Promise<void>,
  ) {
    let finish!: () => void;
    const git = new Promise<void>((resolve) => (finish = resolve));
    releasePrepared.mockImplementation(async () => {
      await git;
      await rest();
    });
    return finish;
  }

  it("is released after the refusal, without the caller's access or database scope", async () => {
    const { ports, command, owners, releasePrepared, store } = await setupPrepared(clearHistory);
    const saved = vi.fn();
    const finish = slowRelease(releasePrepared, async () => {
      expect(store.db.ownsScope).toBe(false);
      await store.transaction(() => store.db.checkAuthorization(), "critical");
      saved();
    });
    let allowed = true;
    await expect(
      store.db.withAuthorization(
        async () => allowed,
        () => store.db.scope(() => branchSession(command(), ports)),
      ),
    ).rejects.toMatchObject(refusal);
    expect(releasePrepared.mock.calls).toEqual([[owners[0]]]);
    expect(saved).not.toHaveBeenCalled();
    allowed = false;
    finish();
    await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
  });

  it("only logs a release that fails, also when the Host closes before it is saved", async () => {
    const { ports, command, releasePrepared, store, engine } = await setupPrepared(clearHistory);
    const finish = slowRelease(releasePrepared, () =>
      store.transaction(async () => {}, "critical"),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(branchSession(command(), ports)).rejects.toMatchObject(refusal);
    await engine.close();
    await store.close();
    finish();
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(
        "An unused branch workspace could not be released",
        expect.any(HostDbClosingError),
      ),
    );
  });

  it("is released when the caller loses access", async () => {
    const { ports, command, owners, releasePrepared } = await setupPrepared();
    ports.authorize = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new HostDomainAuthorizationError());
    await expect(branchSession(command(), ports)).rejects.toThrow("revoked");
    expect(releasePrepared.mock.calls).toEqual([[owners[0]]]);
  });

  it("is kept when the result is unknown, and when there was no access at all", async () => {
    const { ports, command, releasePrepared, adapter, engine } = await setupPrepared();
    adapter.workspaceForCreate = async () => {
      throw new Error("The disk is not available");
    };
    engine.setManagedTurnHistoryAdapter(adapter);
    ports.workspaces = { ...adapter, releasePrepared };
    await expect(branchSession(command(), ports)).rejects.toThrow("disk");
    ports.authorize = async () => {
      throw new HostDomainAuthorizationError();
    };
    await expect(branchSession(command(), ports)).rejects.toThrow("revoked");
    expect(releasePrepared).not.toHaveBeenCalled();
  });

  it("is not used again after the title changed, and the next request works", async () => {
    const { ports, command, owners, adapter, engine, directory, store, releasePrepared } =
      await setupPrepared();
    // The next request does not wait for this release either.
    releasePrepared.mockReturnValue(new Promise(() => {}));
    adapter.prepareContextualWorkspace = vi.fn(async ({ sessionId, idempotencyKey }) => {
      owners.push(sessionId);
      if (idempotencyKey === "branch:branch-1:workspace")
        throw Object.assign(new Error("Idempotency key was already used"), {
          code: "WORKSPACE_IDEMPOTENCY_CONFLICT",
        });
      return { workspaceId: "new-workspace" };
    });
    const destination = join(directory, "destination");
    mkdirSync(destination);
    adapter.workspaceForCreate = async () => ({
      workspaceId: "new-workspace",
      sessionId: owners.at(-1)!,
      path: destination,
      branchRef: "refs/heads/by/new",
      revision: 1,
    });
    engine.setManagedTurnHistoryAdapter(adapter);
    ports.workspaces = { ...adapter, releasePrepared };
    await expect(branchSession(command(), ports)).rejects.toMatchObject({
      code: "CONTEXT_CHANGED",
      delivery: "not-sent",
      message: expect.stringContaining("title or branch changed"),
    });
    expect(releasePrepared.mock.calls).toEqual([[owners[0]]]);
    const { sessionId } = await branchSession(command({ commandId: "branch-2" }), ports);
    expect(sessionId).toBe(owners[1]);
    expect(owners[1]).not.toBe(owners[0]);
    expect(await store.sessions()).toHaveLength(2);
  });

  it("stays an unknown result for any other preparation error", async () => {
    const { ports, command, adapter, releasePrepared } = await setupPrepared();
    ports.workspaces = {
      ...adapter,
      releasePrepared,
      prepareContextualWorkspace: async () => {
        throw new Error("Workspace storage admission is paused");
      },
    };
    await expect(branchSession(command(), ports)).rejects.toThrow(
      "Workspace storage admission is paused",
    );
    expect(releasePrepared).not.toHaveBeenCalled();
  });
});

it("keeps the link of a copied origin row, but not its place", async () => {
  const origin = { sessionId: "first-chat", blockId: "first-reply", title: "Shop" };
  const row = (id: string, text: string, changes: object = {}): Block => ({
    id,
    role: "system",
    text,
    branchOrigin: { ...origin, ...changes },
  });
  const { store, id, ports, command } = await setupBranch({
    blocks: [
      row("placed", `Branched from Shop. ${ORIGIN_PLACE_NOTES.newWorktree}`, {
        place: "newWorktree",
      }),
      row("plain", "Handed off from Shop", { kind: "handoff" }),
      ...history(),
    ],
  });
  const before = await store.session(id);
  const { sessionId } = await branchSession(command(), ports);
  const { session } = await store.session(sessionId);
  expect(session.blocks[0].branchOrigin).toMatchObject({ sessionId: id });
  expect(session.blocks.slice(1, 3)).toEqual([
    row("placed", "Branched from Shop"),
    row("plain", "Handed off from Shop", { kind: "handoff" }),
  ]);
  expect(JSON.stringify(session)).not.toContain(ORIGIN_PLACE_NOTES.newWorktree);
  expect(await store.session(id)).toEqual(before);
});

describe("where a branch works", () => {
  function temporary(prefix: string) {
    const directory = mkdtempSync(join(tmpdir(), prefix));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    return directory;
  }

  /** The row and the replay both say where the branch works. */
  async function expectPlace(store: BranchPorts["store"], sessionId: string, place: OriginPlace) {
    const { session } = await store.session(sessionId);
    expect(session.blocks[0]).toMatchObject({
      text: `Branched from Shop search. ${ORIGIN_PLACE_NOTES[place]}`,
      branchOrigin: { place },
    });
    expect(session.pendingContextReplay).toContain(ORIGIN_PLACE_NOTES[place]);
    expect(session.pendingContextReplay).toContain("Filters added.");
    expect(session.pendingContextReplay!.length).toBeLessThanOrEqual(24_000);
  }

  it("shares the source's worktree, and is refused once it is gone", async () => {
    const base = await setup();
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: base.directory, windowsHide: true });
    git("init", "-b", "main");
    git("config", "user.email", "shop@example.com");
    git("config", "user.name", "Shop");
    git("commit", "--allow-empty", "-m", "Start");
    const worktree = join(temporary("bycoda-branch-worktree-"), "filters");
    git("worktree", "add", "-b", "filters", worktree);
    const prepared = await setupBranch({ worktreeCwd: worktree, branch: "filters" }, {}, base);
    const { store, ports, command } = prepared;
    const { sessionId } = await branchSession(command(), ports);
    const { session } = await store.session(sessionId);
    expect(session).toMatchObject({ worktreeCwd: worktree, branch: "filters" });
    expect(session.workspaceId).toBeUndefined();
    expect(session.blocks[0].text).toBe("Branched from Shop search");
    expect(session.pendingContextReplay).not.toContain("This chat works in");

    git("worktree", "remove", "--force", worktree);
    await expect(branchSession(command({ commandId: "branch-2" }), ports)).rejects.toMatchObject({
      delivery: "not-sent",
      message: expect.stringContaining("checkout is no longer available"),
    });
    expect(await store.sessions()).toHaveLength(2);
  });

  it("never shares a managed workspace", async () => {
    const base = await setup();
    const { engine, directory } = base;
    const destination = join(directory, "destination");
    mkdirSync(destination);
    const { adapter } = managedHistory();
    let owner = "";
    adapter.workspaceForSession = async () => null;
    adapter.prepareContextualWorkspace = vi.fn(async (request) => {
      owner = request.sessionId;
      return { workspaceId: "new-workspace" };
    });
    adapter.workspaceForCreate = async () => ({
      workspaceId: "new-workspace",
      sessionId: owner,
      path: destination,
      branchRef: "refs/heads/by/new",
      revision: 1,
    });
    engine.setManagedTurnHistoryAdapter(adapter);
    const { store, ports, command } = await setupBranch(
      { workspaceId: "workspace", worktreeCwd: directory, branch: "by/source" },
      {},
      base,
    );
    ports.workspaces = { ...adapter, releasePrepared: vi.fn(async () => {}) };
    const first = await branchSession(command(), ports);
    expect(await branchSession(command(), ports)).toEqual(first);
    expect(adapter.prepareContextualWorkspace).toHaveBeenCalledOnce();
    expect((await store.session(first.sessionId)).session).toMatchObject({
      id: owner,
      workspaceId: "new-workspace",
      worktreeCwd: destination,
      branch: "by/new",
    });
    await expectPlace(store, first.sessionId, "newWorktree");
  });

  it("uses the project folder when its policy is the current checkout", async () => {
    const base = await setup();
    const { directory, store, project } = base;
    const { ports, command } = await setupBranch(
      {
        workspaceId: "workspace",
        worktreeCwd: join(directory, "managed"),
        branch: "by/source",
      },
      {},
      base,
    );
    const projectCwd = (await store.project(project.id)).cwd;
    ports.workspaces.prepareContextualWorkspace = async () => ({
      workspaceMode: "current",
      path: projectCwd,
    });
    const { sessionId } = await branchSession(command(), ports);
    const { session } = await store.session(sessionId);
    expect(session.cwd).toBe(projectCwd);
    expect([session.workspaceId, session.worktreeCwd, session.branch]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    await expectPlace(store, sessionId, "projectFolder");
  });

  it("keeps the folder of a chat without a project", async () => {
    const home = temporary("bycoda-branch-home-");
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("HOME", home);
    const base = await setup();
    const created = await base.engine.command({
      type: "create",
      commandId: "projectless",
      projectId: PROJECTLESS_PROJECT_ID,
      harness: "codex",
      model: "codex:test",
      runtimeMode: "supervised",
    });
    const { store, source, ports, command } = await setupBranch(
      {},
      {},
      {
        ...base,
        id: created.sessionId,
      },
    );
    const { sessionId } = await branchSession(command(), ports);
    expect(await store.session(sessionId)).toMatchObject({
      projectId: PROJECTLESS_PROJECT_ID,
      session: { cwd: source.session.cwd },
    });
  });
});

it("does not take over the id of the owner's queued message", () => {
  const source = {
    id: "source",
    title: "Shop",
    harness: "codex",
    blocks: [],
  } as unknown as Session;
  const kept: Block[] = [
    { id: "sent", role: "user", text: "Ask @reviewer", ownerMessageId: "row" },
    { id: "reply", role: "assistant", text: "Done" },
  ];
  const { blocks } = branchedSession({ ...source, id: "branch" }, source, kept, "reply");
  expect(blocks.find(({ id }) => id === "sent")).toBeDefined();
  for (const block of blocks) expect(block).not.toHaveProperty("ownerMessageId");
});
