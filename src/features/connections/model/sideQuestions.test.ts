import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SideThreadsChangeParamsSchema,
  SideThreadsReadParamsSchema,
  type SideThread,
  type SideThreadsChange,
} from "../../../shared/model/host-contracts/side-threads";
import { SideQuestions, forgetDeletedSideQuestions, sideQuestionsFor } from "./sideQuestions";

const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const THREAD = uuid(1);
const MESSAGE = uuid(2);
const RUN = uuid(3);

const saved = new Map<string, string>();
const disconnects: (() => void)[] = [];
beforeEach(() => {
  saved.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => {
  for (const disconnect of disconnects.splice(0)) disconnect();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A Host that stores threads and answers when the test says so. */
function setup(existing: SideThread[] = []) {
  const host = {
    threads: new Map(existing.map((thread) => [thread.id, thread])),
    revision: 1,
    changes: [] as SideThreadsChange[],
    fail: undefined as unknown,
    /** The change reached the Host, but its answer was lost. */
    loseAnswer: false,
    /** Holds the answer to a change that the Host has already accepted. */
    hold: undefined as Promise<void> | undefined,
    failReads: false,
    reads: 0,
  };
  const request = vi.fn(async (method: string, params: unknown): Promise<unknown> => {
    if (method === "sessions.sideThreads.read") {
      const { waitMs } = SideThreadsReadParamsSchema.parse(params);
      host.reads += 1;
      if (host.failReads) throw new Error("The read failed.");
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        epoch: "epoch",
        revision: host.revision,
        ids: [...host.threads.keys()],
        threads: [...host.threads.values()],
        live: [],
      };
    }
    const change = SideThreadsChangeParamsSchema.parse(params);
    host.changes.push(change);
    if (host.fail) throw host.fail;
    host.revision += 1;
    const current = host.threads.get(change.threadId);
    if (change.action === "delete") host.threads.delete(change.threadId);
    if (change.action === "ask" && !current?.messages.some(({ id }) => id === change.messageId))
      host.threads.set(change.threadId, {
        id: change.threadId,
        turnId: change.turnId ?? "u1",
        sourceEndBlockId: "a1",
        createdAt: 1,
        ...current,
        updatedAt: host.revision,
        status: "running",
        runId: RUN,
        messages: [
          ...(current?.messages ?? []),
          { id: change.messageId, role: "user", text: change.text, createdAt: 1 },
        ],
      });
    if (change.action === "retry" && current)
      host.threads.set(change.threadId, {
        ...current,
        status: "running",
        runId: RUN,
        updatedAt: host.revision,
      });
    if (change.action === "stop" && current)
      host.threads.set(change.threadId, { ...current, status: "ready", runId: undefined });
    await host.hold;
    if (host.loseAnswer) throw new Error("The outcome is unknown.");
    return { status: "running" };
  });
  const budgetBlock = vi.fn(async (): Promise<string | undefined> => undefined);
  const notify = vi.fn();
  const open = () => {
    const chat = new SideQuestions("environment", "chat");
    disconnects.push(chat.connect({ request: request as never, budgetBlock, notify }));
    return chat;
  };
  const finish = () => {
    const current = host.threads.get(THREAD)!;
    host.revision += 1;
    host.threads.set(THREAD, {
      ...current,
      status: "ready",
      runId: undefined,
      updatedAt: host.revision,
      messages: [
        ...current.messages,
        { id: uuid(9), role: "assistant", text: "Because.", createdAt: 2 },
      ],
    });
  };
  const requestIds = () =>
    host.changes.flatMap((change) => ("requestId" in change ? [change.requestId] : []));
  /** Another pane of the same chat. */
  const reopen = (chat: SideQuestions) => () =>
    void disconnects.push(chat.connect({ request: request as never, budgetBlock, notify }));
  return { host, open, reopen, finish, budgetBlock, notify, requestIds };
}

/** Holds one step of a test until it is released. */
function held() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => (release = resolve));
  return { promise, release };
}

const failedThread = (): SideThread => ({
  id: THREAD,
  turnId: "u1",
  sourceEndBlockId: "a1",
  createdAt: 1,
  updatedAt: 1,
  status: "error",
  messages: [{ id: MESSAGE, role: "user", text: "Why?", createdAt: 1 }],
});

const shows = (chat: SideQuestions, status: string) =>
  vi.waitFor(() => expect(chat.getSnapshot()[0]?.status).toBe(status));

it("shows the question at once, follows the answer and leaves nothing saved", async () => {
  const t = setup();
  const chat = t.open();
  expect(chat.ask(THREAD, MESSAGE, " Why? ", { turnId: "u1" })).toBe(true);
  expect(chat.getSnapshot()).toMatchObject([
    { id: THREAD, turnId: "u1", status: "running", messages: [{ id: MESSAGE, text: "Why?" }] },
  ]);
  expect(chat.ask(THREAD, uuid(5), "Again?", {})).toBe(false);
  await vi.waitFor(() => expect(t.host.threads.size).toBe(1));
  t.finish();
  await shows(chat, "ready");
  expect(chat.getSnapshot()[0]!.messages).toHaveLength(2);
  expect(saved.size).toBe(0);
});

it("keeps the text after an unknown result, also after a restart, and repeats the request", async () => {
  const t = setup();
  t.host.fail = new Error("The outcome is unknown.");
  const chat = t.open();
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await shows(chat, "error");
  disconnects.splice(0).forEach((disconnect) => disconnect());

  const restarted = t.open();
  expect(restarted.getSnapshot()).toMatchObject([
    { status: "error", error: "The outcome is unknown.", messages: [{ text: "Why?" }] },
  ]);
  t.host.fail = undefined;
  restarted.retry(THREAD);
  await vi.waitFor(() => expect(t.host.changes).toHaveLength(2));
  expect(t.host.changes[1]).toEqual(t.host.changes[0]);
  t.finish();
  await shows(restarted, "ready");
  expect(saved.size).toBe(0);
});

it("uses a new request id after a refusal and keeps the message id", async () => {
  const t = setup();
  t.host.fail = Object.assign(new Error("Refused."), { delivery: "not-sent" });
  const chat = t.open();
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await shows(chat, "error");
  t.host.fail = undefined;
  chat.retry(THREAD);
  await vi.waitFor(() => expect(t.host.changes).toHaveLength(2));
  expect(new Set(t.requestIds()).size).toBe(2);
  expect(t.host.changes).toMatchObject([{ messageId: MESSAGE }, { messageId: MESSAGE }]);
});

it("takes the Host's copy when only the answer to the request was lost", async () => {
  const t = setup();
  t.host.loseAnswer = true;
  const chat = t.open();
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await shows(chat, "error");
  chat.refresh();
  await shows(chat, "running");
  expect(chat.getSnapshot()[0]!.messages).toHaveLength(1);
  expect(saved.size).toBe(0);
});

it("sends nothing that a usage budget blocks, for a question or a retry", async () => {
  const t = setup();
  t.budgetBlock.mockResolvedValue("The shop budget is used up.");
  const chat = t.open();
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await shows(chat, "error");
  expect(chat.getSnapshot()[0]).toMatchObject({
    error: "The shop budget is used up.",
    messages: [{ text: "Why?" }],
  });

  const failed = setup([failedThread()]);
  failed.budgetBlock.mockResolvedValue("The shop budget is used up.");
  const other = new SideQuestions("environment", "other");
  disconnects.push(
    other.connect({
      request: (async (method: string) =>
        method === "sessions.sideThreads.read"
          ? { epoch: "epoch", revision: 1, ids: [THREAD], threads: [failedThread()], live: [] }
          : failed.host.changes.push({} as never)) as never,
      budgetBlock: failed.budgetBlock,
      notify: failed.notify,
    }),
  );
  await shows(other, "error");
  other.retry(THREAD);
  await vi.waitFor(() => expect(failed.notify).toHaveBeenCalledWith("The shop budget is used up."));
  await shows(other, "error");
  expect([...t.host.changes, ...failed.host.changes]).toEqual([]);
});

it("repeats a retry with an unknown result, and uses a new id once the thread changed", async () => {
  const t = setup([failedThread()]);
  const chat = t.open();
  await shows(chat, "error");
  t.host.fail = new Error("The outcome is unknown.");
  for (const count of [1, 2]) {
    chat.retry(THREAD);
    await vi.waitFor(() => expect(t.notify).toHaveBeenCalledTimes(count));
  }
  expect(new Set(t.requestIds()).size).toBe(1);

  // The retry did run, and failed again.
  t.host.threads.set(THREAD, { ...failedThread(), updatedAt: 50 });
  chat.refresh();
  await vi.waitFor(() => expect(chat.getSnapshot()[0]!.updatedAt).toBe(50));
  chat.retry(THREAD);
  await vi.waitFor(() => expect(t.requestIds()).toHaveLength(3));
  expect(new Set(t.requestIds()).size).toBe(2);
});

it("stops a question that is still on its way by the run the Host gave it", async () => {
  const t = setup();
  const reply = held();
  t.host.hold = reply.promise;
  const chat = t.open();
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await vi.waitFor(() => expect(t.host.changes).toHaveLength(1));
  chat.stop(THREAD);
  reply.release();
  await vi.waitFor(() =>
    expect(t.host.changes.at(-1)).toMatchObject({ action: "stop", runId: RUN }),
  );
  await shows(chat, "ready");
});

describe.each(["ask", "retry"] as const)("a question (%s) that has not left yet", (action) => {
  const start = async () => {
    const t = setup(action === "retry" ? [failedThread()] : []);
    const budget = held();
    t.budgetBlock.mockImplementation(async () => void (await budget.promise));
    const chat = t.open();
    if (action === "ask") chat.ask(THREAD, MESSAGE, "Why?", {});
    else {
      await shows(chat, "error");
      chat.retry(THREAD);
    }
    await vi.waitFor(() => expect(t.budgetBlock).toHaveBeenCalledOnce());
    return { ...t, chat, budget };
  };

  it("is not sent after Stop, and a later Retry sends it once", async () => {
    const t = await start();
    t.chat.stop(THREAD);
    t.budget.release();
    await shows(t.chat, "error");
    expect(t.host.changes).toEqual([]);
    expect(t.chat.getSnapshot()).toMatchObject([{ messages: [{ text: "Why?" }] }]);
    expect(saved.size).toBe(action === "ask" ? 1 : 0);
    expect(t.notify).not.toHaveBeenCalled();

    t.chat.retry(THREAD);
    await vi.waitFor(() => expect(t.host.changes).toMatchObject([{ action }]));
  });

  it("is not sent after Delete, but the Host still gets the delete", async () => {
    const t = await start();
    t.chat.delete(THREAD);
    t.budget.release();
    await vi.waitFor(() => expect(t.host.changes).toMatchObject([{ action: "delete" }]));
    await vi.waitFor(() => expect(saved.size).toBe(0));
    expect(t.host.changes).toHaveLength(1);
    expect(t.chat.getSnapshot()).toEqual([]);
  });

  it("is not sent after its last pane closed, and its text stays", async () => {
    const t = await start();
    disconnects.splice(0).forEach((disconnect) => disconnect());
    t.budget.release();
    await shows(t.chat, "error");
    expect(t.host.changes).toEqual([]);
    expect(t.chat.getSnapshot()).toMatchObject([{ messages: [{ text: "Why?" }] }]);
  });

  it("is not sent when a pane reopens before the budget check ends", async () => {
    const t = await start();
    const reopen = t.reopen(t.chat);
    disconnects.splice(0).forEach((disconnect) => disconnect());
    await Promise.resolve();
    reopen();
    t.budget.release();
    await shows(t.chat, "error");
    expect(t.host.changes).toEqual([]);
    t.chat.retry(THREAD);
    await vi.waitFor(() => expect(t.host.changes).toMatchObject([{ action }]));
  });

  it("is sent when its only pane moved", async () => {
    const t = await start();
    const reopen = t.reopen(t.chat);
    disconnects.splice(0).forEach((disconnect) => disconnect());
    reopen();
    t.budget.release();
    await vi.waitFor(() => expect(t.host.changes).toMatchObject([{ action }]));
  });

  it("is sent through the other pane when one of two panes closed", async () => {
    const t = await start();
    const request = vi.fn(async () => {
      throw new Error("The outcome is unknown.");
    });
    const [closeFirst] = disconnects.splice(0);
    disconnects.push(
      t.chat.connect({
        request: request as never,
        budgetBlock: async () => undefined,
        notify: vi.fn(),
      }),
    );
    closeFirst!();
    t.budget.release();
    await vi.waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        "sessions.sideThreads.change",
        expect.objectContaining({ action }),
      ),
    );
    expect(t.host.changes).toEqual([]);
  });
});

describe.each(["ask", "retry"] as const)("a stopped question (%s) with a lost reply", (action) => {
  const start = async () => {
    const t = setup(action === "retry" ? [failedThread()] : []);
    const chat = t.open();
    const reply = held();
    t.host.hold = reply.promise;
    t.host.loseAnswer = true;
    if (action === "ask") {
      await vi.waitFor(() => expect(t.host.reads).toBe(1));
      chat.ask(THREAD, MESSAGE, "Why?", {});
    } else {
      await shows(chat, "error");
      chat.retry(THREAD);
    }
    await vi.waitFor(() => expect(t.host.changes).toHaveLength(1));
    chat.stop(THREAD);
    const lose = () => {
      t.host.hold = undefined;
      t.host.loseAnswer = false;
      reply.release();
    };
    return { ...t, chat, lose, reply };
  };
  const stops = (t: { host: { changes: SideThreadsChange[] } }) =>
    t.host.changes.filter((change) => change.action === "stop");

  it("stops the run that the Host started", async () => {
    const t = await start();
    t.reply.release();
    await shows(t.chat, "ready");
    expect(stops(t)).toMatchObject([{ threadId: THREAD, runId: RUN }]);
  });

  it("keeps the Stop until a read succeeds, also after a reconnect", async () => {
    const t = await start();
    const reopen = t.reopen(t.chat);
    t.host.failReads = true;
    t.reply.release();
    await vi.waitFor(() =>
      expect(t.chat.getSnapshot()).toMatchObject([
        { status: "error", error: expect.stringContaining("not confirmed the stop") },
      ]),
    );
    expect(stops(t)).toEqual([]);
    disconnects.splice(0).forEach((disconnect) => disconnect());
    t.host.failReads = false;
    t.host.loseAnswer = false;
    reopen();
    await shows(t.chat, "ready");
    expect(stops(t)).toMatchObject([{ threadId: THREAD, runId: RUN }]);
  });

  it("keeps the Stop when only the read after a good reply fails", async () => {
    const t = await start();
    t.host.failReads = true;
    t.lose();
    await vi.waitFor(() =>
      expect(t.chat.getSnapshot()[0]!.error).toContain("not confirmed the stop"),
    );
    t.host.failReads = false;
    t.chat.refresh();
    await shows(t.chat, "ready");
    expect(stops(t)).toHaveLength(1);
  });

  it("takes no new question until then, and Retry repeats the same request", async () => {
    const t = await start();
    t.host.failReads = true;
    t.reply.release();
    await vi.waitFor(() =>
      expect(t.chat.getSnapshot()[0]!.error).toContain("not confirmed the stop"),
    );
    expect(t.chat.ask(THREAD, uuid(5), "Other?", {})).toBe(false);
    t.host.loseAnswer = false;
    t.chat.retry(THREAD);
    await vi.waitFor(() => expect(t.requestIds()).toHaveLength(2));
    expect(new Set(t.requestIds()).size).toBe(1);
    expect(stops(t)).toEqual([]);
  });

  it("reads only a few times by itself, and not without a pane", async () => {
    const t = await start();
    vi.useFakeTimers();
    try {
      t.host.failReads = true;
      t.reply.release();
      await vi.advanceTimersByTimeAsync(60_000);
      const { reads } = t.host;
      expect(reads).toBeLessThan(12);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(t.host.reads).toBe(reads);
      disconnects.splice(0).forEach((disconnect) => disconnect());
      await vi.advanceTimersByTimeAsync(600_000);
      expect(t.host.reads).toBe(reads);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("does not send a question that waits behind another one while the pane closes", async () => {
  const t = setup();
  const reply = held();
  t.host.hold = reply.promise;
  const chat = t.open();
  const reopen = t.reopen(chat);
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await vi.waitFor(() => expect(t.host.changes).toHaveLength(1));
  const waiting = uuid(11);
  chat.ask(waiting, uuid(12), "How?", {});
  disconnects.splice(0).forEach((disconnect) => disconnect());
  await Promise.resolve();
  reopen();
  reply.release();
  await vi.waitFor(() =>
    expect(chat.getSnapshot().find(({ id }) => id === waiting)).toMatchObject({
      status: "error",
      messages: [{ text: "How?" }],
    }),
  );
  expect(t.host.changes).toMatchObject([{ action: "ask", threadId: THREAD }]);
});

it("does not send a stopped question that waits behind another one", async () => {
  const t = setup();
  const reply = held();
  t.host.hold = reply.promise;
  const chat = t.open();
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await vi.waitFor(() => expect(t.host.changes).toHaveLength(1));
  const waiting = uuid(11);
  chat.ask(waiting, uuid(12), "How?", {});
  chat.stop(waiting);
  reply.release();
  await vi.waitFor(() =>
    expect(chat.getSnapshot().find(({ id }) => id === waiting)).toMatchObject({
      status: "error",
      messages: [{ text: "How?" }],
    }),
  );
  // The accepted question keeps running.
  expect(t.host.changes).toMatchObject([{ action: "ask", threadId: THREAD }]);
  expect(t.host.threads.get(THREAD)?.status).toBe("running");
});

it("stops an earlier try with an unknown result when its resend is stopped", async () => {
  const t = setup();
  const chat = t.open();
  t.host.loseAnswer = true;
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await shows(chat, "error");
  t.host.loseAnswer = false;
  const budget = held();
  t.budgetBlock.mockImplementation(async () => void (await budget.promise));
  chat.retry(THREAD);
  await vi.waitFor(() => expect(t.budgetBlock).toHaveBeenCalledTimes(2));
  chat.stop(THREAD);
  budget.release();
  await vi.waitFor(() =>
    expect(t.host.changes).toMatchObject([{ action: "ask" }, { action: "stop", runId: RUN }]),
  );
});

it("tells the Host about a deleted question with an unknown result", async () => {
  const t = setup();
  t.host.fail = new Error("The outcome is unknown.");
  const chat = t.open();
  chat.ask(THREAD, MESSAGE, "Why?", {});
  await shows(chat, "error");
  chat.delete(THREAD);
  expect(chat.getSnapshot()).toEqual([]);
  await vi.waitFor(() => expect(t.notify).toHaveBeenCalled());
  // The delete failed, so the question is still there.
  expect(chat.getSnapshot()).toMatchObject([{ messages: [{ text: "Why?" }] }]);

  t.host.fail = undefined;
  chat.delete(THREAD);
  await vi.waitFor(() => expect(saved.size).toBe(0));
  expect(chat.getSnapshot()).toEqual([]);
  expect(t.host.changes.at(-1)).toMatchObject({ action: "delete", threadId: THREAD });
});

it("keeps working for the other pane when one of two panes closes", async () => {
  const t = setup();
  const chat = t.open();
  const second = chat.connect({
    request: (async () => {
      throw new Error("closed pane");
    }) as never,
    budgetBlock: async () => undefined,
    notify: vi.fn(),
  });
  second();
  expect(chat.ask(THREAD, MESSAGE, "Why?", {})).toBe(true);
  await vi.waitFor(() => expect(t.host.changes).toHaveLength(1));
});

it("adds live answers to the stored thread, but not those of another run", async () => {
  const running: SideThread = { ...failedThread(), status: "running", runId: RUN };
  const block = (text: string) => ({ id: "answer", role: "assistant", text });
  const update = (runId: string, text: string) => ({
    threadId: THREAD,
    runId,
    pendingBlocks: [block(text)],
  });
  const done: SideThread = { ...failedThread(), status: "ready", updatedAt: 2 };
  const results = [
    { threads: [running], live: [] },
    { threads: [], live: [update(RUN, "Because")] },
    { threads: [], live: [update(uuid(77), "Wrong run")] },
    { threads: [done], live: [] },
  ];
  const seen: unknown[] = [];
  const chat = new SideQuestions("environment", "live");
  chat.subscribe(() => seen.push(chat.getSnapshot()[0]));
  let reads = 0;
  disconnects.push(
    chat.connect({
      request: (async () => ({
        epoch: "epoch",
        revision: reads + 1,
        ids: [THREAD],
        ...results[Math.min(reads++, results.length - 1)],
      })) as never,
      budgetBlock: async () => undefined,
      notify: vi.fn(),
    }),
  );
  await shows(chat, "ready");
  expect(seen).toHaveLength(4);
  // The stored question stays while only the answer moves.
  for (const thread of seen)
    expect(thread).toMatchObject({ messages: [{ id: MESSAGE, text: "Why?" }] });
  for (const thread of seen.slice(1, 3))
    expect(thread).toMatchObject({ status: "running", pendingBlocks: [block("Because")] });
  expect(seen[3]).not.toHaveProperty("pendingBlocks");
});

it("forgets saved text and the open chat when the conversation is deleted", async () => {
  const t = setup();
  let fail!: (error: Error) => void;
  const ports = {
    request: ((method: string) =>
      method === "sessions.sideThreads.read"
        ? Promise.resolve({ epoch: "epoch", revision: 1, ids: [], threads: [], live: [] })
        : new Promise((_, reject) => (fail = reject))) as never,
    budgetBlock: t.budgetBlock,
    notify: t.notify,
  };
  const open = (sessionId: string) => {
    const chat = sideQuestionsFor("environment", sessionId);
    disconnects.push(chat.connect(ports));
    chat.ask(THREAD, MESSAGE, "Why?", {});
    return chat;
  };
  const deleted = open("deleted-chat");
  const failDeleted = await vi.waitFor(() => {
    expect(fail).toBeTypeOf("function");
    return fail;
  });
  open("other-chat");
  expect(saved.size).toBe(2);

  forgetDeletedSideQuestions("environment", "sessions.archive", { sessionId: "deleted-chat" });
  expect(saved.size).toBe(2);
  forgetDeletedSideQuestions("environment", "sessions.delete", { sessionId: "deleted-chat" });
  expect([...saved.keys()]).toEqual(["bycoda.sideQuestions.v1:environment:other-chat"]);
  expect(sideQuestionsFor("environment", "deleted-chat")).not.toBe(deleted);

  // A late failure of the question does not save its text again.
  failDeleted(new Error("The outcome is unknown."));
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect([...saved.keys()]).toEqual(["bycoda.sideQuestions.v1:environment:other-chat"]);
  expect(deleted.getSnapshot()).toEqual([]);
  expect(deleted.ask(THREAD, MESSAGE, "Again?", {})).toBe(false);

  // Text saved before this start goes too, although no pane opened its chat.
  saved.set("bycoda.sideQuestions.v1:environment:unopened", "[]");
  forgetDeletedSideQuestions("environment", "sessions.delete", { sessionId: "unopened" });
  expect(saved.size).toBe(1);
});

it("forgets the chats a worktree removal deleted, but not the ones it kept", () => {
  const key = (sessionId: string) => `bycoda.sideQuestions.v1:environment:${sessionId}`;
  for (const id of ["tree-1", "tree-2", "elsewhere"]) saved.set(key(id), "[]");
  const removed = { sessionIds: ["tree-1", "tree-2"], projectCwd: "/shop" };
  const remove = (params: unknown, result: unknown) =>
    forgetDeletedSideQuestions("environment", "git.worktreeRemove", params, result);

  remove({ keepSessions: true }, removed);
  remove({}, removed);
  remove({ keepSessions: false }, undefined);
  remove({ keepSessions: false }, { sessionIds: "tree-1" });
  expect(saved.size).toBe(3);

  remove({ keepSessions: false }, removed);
  expect([...saved.keys()]).toEqual([key("elsewhere")]);
});

it("takes nothing while the machine is not connected", () => {
  const chat = new SideQuestions("environment", "offline");
  expect(chat.ask(THREAD, MESSAGE, "Why?", {})).toBe(false);
  expect(chat.getSnapshot()).toEqual([]);
});
