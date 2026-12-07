import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import type { Block, Session } from "../../src/features/sessions/model/session";
import {
  NATIVE_TOOLS_KEY,
  NATIVE_TOOLS_READ_ONLY,
  ReadOnlyUnsupportedError,
} from "../../src/integrations/harness/core/nativeToolLimits";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import {
  SideThreadsReadResultSchema,
  type SideThreadsChange,
} from "../../src/shared/model/host-contracts/side-threads";
import { HostDomainAuthorizationError, HostDomainRefusalError } from "../domains/context";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { SideThreads } from "./side-threads";

const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const THREAD = uuid(1);
const allow = async () => {};
// A run starts and ends with real database commits, and every read of its state queues behind
// them. One commit can take seconds on a loaded runner, far past the default 1 s.
const STORE_WAIT = { timeout: 15_000, interval: 20 };

type RunInput = {
  prompt: string;
  signal: AbortSignal;
  onEvent: (event: HarnessEvent) => void;
  [key: string]: unknown;
};

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Holds one step of a test until it is released. */
function held() {
  let arrive!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const wait = () => {
    arrive();
    return released;
  };
  return { reached, release, wait };
}

const history = (): Block[] => [
  { id: "u1", role: "user", text: "Add filters to the shop", startedAt: 1, durationMs: 5 },
  { id: "a1", role: "assistant", text: "Filters added." },
  { id: "u2", role: "user", text: "Now add sorting", startedAt: 9 },
  { id: "a2", role: "assistant", text: "Working on sorting." },
];

/** A chat whose second turn is still running, and a provider the test answers by hand. */
async function setupSide(overrides: Partial<Session> = {}, deadlineMs?: number) {
  const { store, id } = await setup("claude");
  const save = async (session: Partial<Session>, host: Partial<HostSession> = {}) => {
    const current = await store.session(id);
    return store.save(
      {
        ...current,
        ...host,
        revision: current.revision + 1,
        session: { ...current.session, ...session },
      },
      { type: "test.save" },
    );
  };
  await save({ harness: "claude", model: "sonnet", blocks: history(), ...overrides });
  const runs: { input: RunInput; resolve(text: string): void; reject(error: Error): void }[] = [];
  const run = vi.fn((input: RunInput) => {
    return new Promise<string>((resolve, reject) => {
      runs.push({ input, resolve, reject });
      input.signal.addEventListener("abort", () => reject(new Error("cancelled")));
    });
  });
  const create = () => {
    const side = new SideThreads(store, { run: run as never, deadlineMs });
    cleanups.unshift(() => side.close());
    return side;
  };
  const side = create();
  const ask = (number: number, extra: Partial<SideThreadsChange> = {}) =>
    ({
      action: "ask",
      sessionId: id,
      threadId: THREAD,
      requestId: uuid(100 + number),
      messageId: uuid(200 + number),
      text: `Question ${number}?`,
      ...extra,
    }) as SideThreadsChange;
  const read = async (from = side) => {
    const result = await from.read({ sessionId: id }, allow);
    // What goes over the wire must match the strict contract.
    return SideThreadsReadResultSchema.parse(result);
  };
  const thread = async (from = side) => (await read(from)).threads[0];
  const started = (count: number) => vi.waitFor(() => expect(runs).toHaveLength(count), STORE_WAIT);
  const status = (value: string, from = side) =>
    vi.waitFor(async () => expect((await thread(from))?.status).toBe(value), STORE_WAIT);
  return { store, id, save, side, create, ask, read, thread, run, runs, started, status };
}

describe("side questions on the Host", () => {
  it("answers read-only from the history during a turn and leaves the chat alone", async () => {
    const t = await setupSide();
    const before = await t.store.session(t.id);
    expect(await t.side.change(t.ask(1), allow)).toEqual({ status: "running" });
    await t.started(1);

    const { input } = t.runs[0]!;
    expect(input).toMatchObject({ harness: "claude", intent: "plan", ephemeral: true });
    expect(input.modelSettings).toMatchObject({ [NATIVE_TOOLS_KEY]: NATIVE_TOOLS_READ_ONLY });
    expect(input).not.toHaveProperty("threadId");
    expect(input.prompt).toContain("Filters added.");
    expect(input.prompt).toContain("User: Question 1?");
    // The turn that still runs is not part of the context.
    expect(input.prompt).not.toContain("Working on sorting.");

    input.onEvent({ type: "message.delta", text: "Because" } as HarnessEvent);
    await vi.waitFor(
      async () => expect((await t.thread())?.pendingBlocks?.[0]).toMatchObject({ text: "Because" }),
      STORE_WAIT,
    );
    t.runs[0]!.resolve("Because of the shop.");
    await t.status("ready");
    const thread = (await t.thread())!;
    expect(thread).toMatchObject({ turnId: "u1", sourceEndBlockId: "a1" });
    expect(thread.messages.map(({ role, text }) => [role, text])).toEqual([
      ["user", "Question 1?"],
      ["assistant", "Because of the shop."],
    ]);
    expect(thread).not.toHaveProperty("pendingBlocks");
    expect(await t.store.session(t.id)).toEqual(before);
  });

  it("continues with the earlier messages and refuses a second question meanwhile", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    await expect(t.side.change(t.ask(2), allow)).rejects.toBeInstanceOf(HostDomainRefusalError);
    t.runs[0]!.resolve("First answer.");
    await t.status("ready");
    await t.side.change(t.ask(2), allow);
    await t.started(2);
    expect(t.runs[1]!.input.prompt).toContain("Assistant: First answer.");
    expect(t.runs[1]!.input.prompt).toContain("User: Question 2?");
  });

  it("runs a repeated request once, also after an answer and a restart", async () => {
    const t = await setupSide();
    const [first, second] = await Promise.all([
      t.side.change(t.ask(1), allow),
      t.side.change(t.ask(1), allow),
    ]);
    expect([first, second]).toEqual([{ status: "running" }, { status: "running" }]);
    await t.started(1);
    t.runs[0]!.resolve("Done.");
    await t.status("ready");
    expect(await t.side.change(t.ask(1), allow)).toEqual({ status: "ready" });
    expect(await t.create().change(t.ask(1), allow)).toEqual({ status: "ready" });
    // The same question under a new request id is not asked again either.
    expect(await t.side.change(t.ask(1, { requestId: uuid(900) }), allow)).toEqual({
      status: "ready",
    });
    await expect(t.side.change(t.ask(1, { text: "Changed?" }), allow)).rejects.toThrow();
    expect(t.run).toHaveBeenCalledTimes(1);
    expect((await t.thread())!.messages).toHaveLength(2);
  });

  it("keeps the question after a failure and retries it once per request", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    t.runs[0]!.reject(new Error("The provider is overloaded."));
    await t.status("error");
    expect(await t.thread()).toMatchObject({
      error: "The provider is overloaded.",
      messages: [{ text: "Question 1?" }],
    });
    const retry: SideThreadsChange = {
      action: "retry",
      sessionId: t.id,
      threadId: THREAD,
      requestId: uuid(50),
    };
    await t.side.change(retry, allow);
    await t.side.change(retry, allow);
    await t.started(2);
    t.runs[1]!.resolve("Here it is.");
    await t.status("ready");
    expect((await t.thread())!.messages).toHaveLength(2);
    await expect(t.side.change({ ...retry, requestId: uuid(51) }, allow)).rejects.toBeInstanceOf(
      HostDomainRefusalError,
    );
    expect(t.run).toHaveBeenCalledTimes(2);
  });

  it("keeps a stopped partial answer, and a late Stop cannot end a newer run", async () => {
    const t = await setupSide();
    const stop = (runId: string): SideThreadsChange => ({
      action: "stop",
      sessionId: t.id,
      threadId: THREAD,
      runId,
    });
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    t.runs[0]!.input.onEvent({ type: "message.delta", text: "Partly" } as HarnessEvent);
    const runId = (await t.thread())!.runId!;
    expect(await t.side.change(stop(runId), allow)).toEqual({ status: "ready" });
    expect(t.runs[0]!.input.signal.aborted).toBe(true);
    expect((await t.thread())!.messages[1]).toMatchObject({ role: "assistant", text: "Partly" });

    await t.side.change(t.ask(2), allow);
    await t.started(2);
    expect(await t.side.change(stop(runId), allow)).toEqual({ status: "running" });
    expect(t.runs[1]!.input.signal.aborted).toBe(false);
  });

  it("never brings a deleted side question back", async () => {
    const t = await setupSide();
    const remove: SideThreadsChange = { action: "delete", sessionId: t.id, threadId: THREAD };
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    await t.side.change(remove, allow);
    expect(t.runs[0]!.input.signal.aborted).toBe(true);
    expect(await t.side.change(t.ask(1), allow)).toEqual({ status: "deleted" });
    await expect(t.side.change(t.ask(2), allow)).rejects.toThrow(/deleted/);
    // The delete arrives before the question it belongs to.
    const other = uuid(2);
    await t.side.change({ ...remove, threadId: other }, allow);
    await expect(t.side.change(t.ask(3, { threadId: other }), allow)).rejects.toThrow(/deleted/);
    expect((await t.read()).ids).toEqual([]);
    expect(t.run).toHaveBeenCalledTimes(1);
  });

  it("shows an unfinished answer as interrupted after a restart, with Retry", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    await t.side.close();
    expect(t.runs[0]!.input.signal.aborted).toBe(true);
    await expect(t.side.change(t.ask(2), allow)).rejects.toBeInstanceOf(HostDomainRefusalError);

    const restarted = t.create();
    expect(await t.thread(restarted)).toMatchObject({
      status: "error",
      errorCode: "interrupted",
      messages: [{ text: "Question 1?" }],
    });
    await restarted.change(
      { action: "retry", sessionId: t.id, threadId: THREAD, requestId: uuid(50) },
      allow,
    );
    await t.started(2);
    t.runs[1]!.resolve("After the restart.");
    await t.status("ready", restarted);
  });

  it("stops at the deadline and says why", async () => {
    const t = await setupSide({}, 30);
    await t.side.change(t.ask(1), allow);
    await t.status("error");
    expect(await t.thread()).toMatchObject({ errorCode: "timedOut" });
    expect(t.runs[0]!.input.signal.aborted).toBe(true);
  });

  it("stops and removes everything when the chat is deleted", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    await t.store.deleteSession(t.id, undefined, { staleRunning: true });
    // At the commit, without a wait.
    expect(t.runs[0]!.input.signal.aborted).toBe(true);
    await t.side.close();
    const rows = await t.store.db.prepare("SELECT count(*) AS count FROM side_threads").get();
    expect(Number(rows!.count)).toBe(0);
    await expect(t.create().read({ sessionId: t.id }, allow)).rejects.toThrow(/not found/);
  });

  it("refuses a question when the shutdown begins during its last access check", async () => {
    const t = await setupSide();
    const gate = held();
    let checks = 0;
    // The third check is the last one before the change commits.
    const question = t.side.change(t.ask(1), async () => {
      if (++checks === 3) await gate.wait();
    });
    const refused = expect(question).rejects.toBeInstanceOf(HostDomainRefusalError);
    await gate.reached;
    const closing = t.side.close();
    gate.release();
    await refused;
    await closing;
    expect(t.run).not.toHaveBeenCalled();

    // Nothing was saved, so the same request runs after the restart.
    const restarted = t.create();
    expect((await t.read(restarted)).ids).toEqual([]);
    expect(await restarted.change(t.ask(1), allow)).toEqual({ status: "running" });
    await t.started(1);
  });

  it.each(["chat", "thread", "shutdown"] as const)(
    "never asks the provider when the %s ends during the check before its start",
    async (end) => {
      const t = await setupSide();
      const gate = held();
      let checks = 0;
      // Three checks belong to the change. The fourth is the one before the provider starts.
      await t.side.change(t.ask(1), async () => {
        if (++checks === 4) await gate.wait();
      });
      await gate.reached;
      if (end === "chat") await t.store.deleteSession(t.id, undefined, { staleRunning: true });
      else if (end === "thread")
        await t.side.change({ action: "delete", sessionId: t.id, threadId: THREAD }, allow);
      const closing = end === "shutdown" ? t.side.close() : undefined;
      gate.release();
      await (closing ?? t.side.close());
      expect(t.run).not.toHaveBeenCalled();
    },
  );

  it("starts no waiting phone question when the shutdown frees the places", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1), allow);
    await t.side.change(
      t.ask(2, { threadId: uuid(2), requestId: uuid(102), messageId: uuid(202) }),
      allow,
    );
    await t.started(2);
    const waiting = t.side.phone.ask(
      { sessionId: t.id, question: "Why?" },
      { id: "phone", authorize: allow },
    );
    const refused = expect(waiting).rejects.toThrow(/stopped before/);
    await t.side.close();
    await refused;
    expect(t.run).toHaveBeenCalledTimes(2);
    for (const { input } of t.runs) expect(input.signal.aborted).toBe(true);
  });

  it("stops and explains when the worktree is removed and the chat stays", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    await t.save({ worktreeRemoved: true });
    await t.status("error");
    expect(t.runs[0]!.input.signal.aborted).toBe(true);
    expect(await t.thread()).toMatchObject({
      errorCode: "workingDirectoryRequired",
      messages: [{ text: "Question 1?" }],
    });
  });

  it.each([
    ["cursor", "providerUnsupported", { harness: "cursor" }],
    ["grok", "providerUnsupported", { harness: "grok" }],
    ["fx", "providerUnsupported", { harness: "fx" }],
    ["no folder", "workingDirectoryRequired", { cwd: "~", scratchWorkspace: undefined }],
    ["an unknown account", "accountUnavailable", { providerAccountId: "missing-shop-account" }],
  ] as const)("starts no provider for %s and keeps the question", async (_, code, change) => {
    const t = await setupSide(change as Partial<Session>);
    await t.side.change(t.ask(1), allow);
    await t.status("error");
    expect(await t.thread()).toMatchObject({
      errorCode: code,
      messages: [{ text: "Question 1?" }],
    });
    expect(t.run).not.toHaveBeenCalled();
  });

  it("never uses another provider's model, which would drop the read-only setting", async () => {
    const t = await setupSide();
    await t.side.change(
      t.ask(1, { model: "codex:gpt-5", modelSettings: { effort: "high" } }),
      allow,
    );
    await t.started(1);
    expect(String(t.runs[0]!.input.model)).not.toContain("gpt-5");
    expect(t.runs[0]!.input.modelSettings).toMatchObject({
      [NATIVE_TOOLS_KEY]: NATIVE_TOOLS_READ_ONLY,
    });
  });

  it("checks access before the change and again before the provider starts", async () => {
    const t = await setupSide();
    const denied = async () => {
      throw new HostDomainAuthorizationError();
    };
    await expect(t.side.change(t.ask(1), denied)).rejects.toThrow(/revoked/);
    await expect(t.side.read({ sessionId: t.id }, denied)).rejects.toThrow(/revoked/);
    expect((await t.read()).ids).toEqual([]);

    // Allowed for the whole change, revoked before the run starts.
    let checks = 0;
    await t.side.change(t.ask(2), async () => {
      if (++checks > 3) throw new HostDomainAuthorizationError();
    });
    await t.status("error");
    expect(t.run).not.toHaveBeenCalled();
  });

  it("refuses chats that other work manages, and chats without a finished turn", async () => {
    const t = await setupSide({ orchestrationLeadId: "lead" });
    await expect(t.side.change(t.ask(1), allow)).rejects.toThrow(/existing work owner/);
    await t.save({ orchestrationLeadId: undefined, blocks: history().slice(2) });
    await expect(t.side.change(t.ask(1), allow)).rejects.toThrow(/first answer/);
    expect((await t.read()).ids).toEqual([]);
  });

  it("keeps the question when its turn is gone", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1, { turnId: "removed" }), allow);
    await t.status("error");
    expect(await t.thread()).toMatchObject({ errorCode: "turnUnavailable" });
  });

  it("names an outdated CLI that cannot be limited to reading, and keeps the question", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    t.runs[0]!.reject(new ReadOnlyUnsupportedError("Claude Code"));
    await t.status("error");
    expect(await t.thread()).toMatchObject({
      errorCode: "providerOutdated",
      messages: [{ text: "Question 1?" }],
    });
  });

  it("sends only the live answer while it streams, and the whole thread for other changes", async () => {
    const t = await setupSide();
    const readAfter = async (seen: { epoch: string; revision: number }) =>
      SideThreadsReadResultSchema.parse(
        await t.side.read(
          { sessionId: t.id, epoch: seen.epoch, afterRevision: seen.revision, waitMs: 5_000 },
          allow,
        ),
      );
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    const first = await t.read();
    const { runId } = first.threads[0]!;

    const held = readAfter(first);
    t.runs[0]!.input.onEvent({ type: "message.delta", text: "Because" } as HarnessEvent);
    const streamed = await held;
    expect(streamed.threads).toEqual([]);
    expect(streamed.ids).toEqual([THREAD]);
    expect(streamed.live).toMatchObject([
      { threadId: THREAD, runId, pendingBlocks: [{ text: "Because" }] },
    ]);
    expect(JSON.stringify(streamed)).not.toContain("Question 1?");

    // A client that missed more than streamed text, or knows nothing yet, gets the whole thread.
    for (const seen of [
      { epoch: first.epoch, revision: 0 },
      { epoch: "older", revision: streamed.revision },
    ]) {
      const whole = await readAfter(seen);
      expect(whole.live).toEqual([]);
      expect(whole.threads).toMatchObject([
        { runId, messages: [{ text: "Question 1?" }], pendingBlocks: [{ text: "Because" }] },
      ]);
    }

    t.runs[0]!.resolve("Because of the shop.");
    await t.status("ready");
    const done = await readAfter(streamed);
    expect(done.live).toEqual([]);
    expect(done.threads).toMatchObject([{ status: "ready" }]);
    expect(done.threads[0]!.messages).toHaveLength(2);
    expect(done.threads[0]).not.toHaveProperty("pendingBlocks");
  });

  it("returns only what changed, and everything again for another epoch", async () => {
    const t = await setupSide();
    await t.side.change(t.ask(1), allow);
    await t.started(1);
    t.runs[0]!.resolve("Done.");
    await t.status("ready");
    // The run's own last change comes right after its answer is saved.
    await t.side.close();
    const side = t.create();
    const first = await t.read(side);
    const seen = { sessionId: t.id, epoch: first.epoch, afterRevision: first.revision };
    expect(await side.read(seen, allow)).toMatchObject({ ids: [THREAD], threads: [] });

    const held = side.read({ ...seen, waitMs: 5_000 }, allow);
    await side.change(
      { action: "model", sessionId: t.id, threadId: THREAD, model: "opus", modelSettings: {} },
      allow,
    );
    expect((await held).threads).toMatchObject([{ id: THREAD, model: "opus" }]);
    expect((await side.read({ ...seen, epoch: "older" }, allow)).threads).toHaveLength(1);
  });
});
