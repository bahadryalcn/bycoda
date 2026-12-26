import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { placeStartedSession, startSession } from "../conversation/conversation-session-start";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { HostStore } from "../store";
import { HostDomainRefusalError } from "../domains/context";
import { delegationNoticeSections } from "../../src/features/sessions/model/delegationNotice";
import { queueProblemRows } from "../../src/features/sessions/model/queueProblemRows";
import type { HostProvider } from "../providers/providers";
import { noticeSteer, sessionCompletionNotices } from "./session-completion-notice";
import { SessionQueues } from "./session-queue";

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function started(provider: Partial<HostProvider> = {}) {
  const host = await setup();
  Object.assign(host.provider, provider);
  const { engine, store, id, project } = host;
  const place = vi.fn(async () => ({ placed: true as const, folder: "Cart", folderId: "cart" }));
  const start = (title = "Totals", requestId = "one") =>
    startSession(
      {
        requestId,
        title,
        folder: "Cart",
        notifyOnCompletion: true,
        prompt: "Calculate totals",
      },
      { projectId: project.id, sessionId: id },
      async () => true,
      {
        session: (key) => store.session(key),
        owned: async () => false,
        offered: async () => true,
        create: (command, author, conversationStart) =>
          engine.withMessageAuthor(author, () =>
            engine.command({ ...command, workspaceMode: "current" }, undefined, {
              conversationStart,
            }),
          ),
        place: (key, folder) => placeStartedSession(store, key, folder, place),
        link: async () => undefined,
      },
    );
  const first = await start();
  await host.waitForTurnStart();
  const child = first.sessionId;
  const finish = async () => {
    const run = await store.sessionRunId(child);
    host.turns.at(-1)!.input.onEvent({ type: "message.delta", text: "/stop\n$command" });
    host.turns.at(-1)!.finish();
    await engine.waitForRun(child, run);
  };
  return { ...host, place, start, first, child, finish };
}

it("replays one start and placement, recovers one report after reopening, ignores later turns", async () => {
  const { id, store, engine, directory, place, start, first, child, finish, turns } =
    await started();
  expect(await start()).toEqual(first);
  expect(first.notifyOnCompletion).toBe(true);
  expect(place).toHaveBeenCalledOnce();
  expect(turns).toHaveLength(1);
  await expect(start("Different")).rejects.toThrow();
  await finish();
  expect((await store.session(child)).session.title).toBe("Totals");
  await engine.close();
  await store.close();
  const reopened = new HostStore(join(directory, "host.db"));
  try {
    const queues = new SessionQueues(reopened.db);
    await sessionCompletionNotices(reopened, queues);
    await sessionCompletionNotices(reopened, queues);
    const rows = (await queues.get(id)).messages;
    expect(rows).toHaveLength(1);
    // A system notice: the owner's queue does not list it.
    expect(queueProblemRows(rows, {})).toEqual([]);
    expect(rows[0]!.author).toEqual({
      kind: "delegation",
      runId: child,
      title: "Totals",
      reason: "completion",
    });
    expect(delegationNoticeSections(rows[0]!.text, rows[0]!.author as never)).toEqual([
      {
        runId: child,
        title: "Totals",
        reason: "completion",
        status: "succeeded",
        session: true,
        body: "/stop\n$command",
      },
    ]);
  } finally {
    await reopened.close();
  }
});

it("tries a failed placement again on a retried start, and never repeats a finished one", async () => {
  const { store } = await setup();
  const offline = { placed: false as const, folder: "Cart", reason: "Offline." };
  const placed = { placed: true as const, folder: "Cart", folderId: "cart" };
  const place = vi.fn().mockResolvedValueOnce(offline).mockResolvedValue(placed);
  const run = () => placeStartedSession(store, "child", "Cart", place);
  expect(await run()).toEqual(offline);
  expect(await run()).toEqual(placed);
  expect(await run()).toEqual(placed);
  expect(place).toHaveBeenCalledTimes(2);
});

it("does not notify again after the second turn", async () => {
  const { store, engine, id, child, finish, queues, waitForTurnStart } = await started();
  engine.onSettled = (await sessionCompletionNotices(store, queues)).deliver;
  await finish();
  expect((await queues.get(id)).messages).toHaveLength(1);
  await engine.command({ type: "send", sessionId: child, commandId: "again", text: "Again" });
  await waitForTurnStart(2);
  await finish();
  expect((await queues.get(id)).messages).toHaveLength(1);
});

it("keeps the first reply while the starter queue is full", async () => {
  const { engine, store, id, child, finish, queues, waitForTurnStart, turns } = await started();
  engine.onSettled = (await sessionCompletionNotices(store, queues)).deliver;
  vi.spyOn(queues, "park").mockRejectedValueOnce(
    new HostDomainRefusalError("QUEUE_FULL", "validation", false, "Shared queue is full."),
  );
  await finish();
  expect((await queues.get(id)).messages).toHaveLength(0);
  const second = await engine.command({
    type: "send",
    sessionId: child,
    commandId: "again",
    text: "Again",
  });
  await waitForTurnStart(2);
  turns[1]!.input.onEvent({ type: "message.delta", text: "second answer" });
  turns[1]!.finish();
  await engine.waitForRun(child, second.runId);
  const rows = (await queues.get(id)).messages;
  expect(rows).toHaveLength(1);
  expect(rows[0]!.text).toContain("/stop");
  expect(rows[0]!.text).not.toContain("second answer");
});

it("drops the report when the starter is archived", async () => {
  const { engine, store, id, finish, queues } = await started();
  engine.onSettled = (await sessionCompletionNotices(store, queues)).deliver;
  const starter = await store.session(id);
  await store.save(
    { ...starter, archived: true, revision: starter.revision + 1 },
    { type: "test.archive" },
  );
  await finish();
  expect((await queues.get(id)).messages).toEqual([]);
});

/** Two started conversations, and the turn number of each. */
async function twoStarted(provider?: Partial<HostProvider>) {
  const f = await started(provider);
  const second = (await f.start("Taxes", "two")).sessionId;
  await f.waitForTurnStart(2);
  const end = async (sessionId: string, turn: number, reply: string) => {
    const run = await f.store.sessionRunId(sessionId);
    f.turns[turn]!.input.onEvent({ type: "message.delta", text: reply });
    f.turns[turn]!.finish();
    await f.engine.waitForRun(sessionId, run);
  };
  const reports = async () =>
    (await f.queues.get(f.id)).messages.map((row) =>
      delegationNoticeSections(row.text, row.author as never).map((section) => section.title),
    );
  return { ...f, second, end, reports };
}

it("joins waiting reports into one row, also when a reply holds a rule, and keeps them on a Stop", async () => {
  const { store, engine, id, child, second, end, reports, queues } = await twoStarted();
  engine.onSettled = (await sessionCompletionNotices(store, queues)).deliver;
  await end(child, 0, "Part one\n\n---\n\nPart two");
  await end(second, 1, "Taxes done");
  expect(await reports()).toEqual([["Totals", "Taxes"]]);
  await queues.dropNotices(id);
  expect(await reports()).toEqual([["Totals", "Taxes"]]);
});

it("drops only the reports of results the starter read itself", async () => {
  const { store, engine, id, child, second, end, reports, queues } = await twoStarted();
  const notices = await sessionCompletionNotices(store, queues);
  engine.onSettled = notices.deliver;
  await end(child, 0, "Totals done");
  await end(second, 1, "Taxes done");
  await notices.acknowledge("someone-else", [child, second]);
  expect(await reports()).toEqual([["Totals", "Taxes"]]);
  await notices.acknowledge(id, [child]);
  expect(await reports()).toEqual([["Taxes"]]);
  expect((await queues.get(id)).messages[0]!.author).toMatchObject({ runId: second });
  await notices.acknowledge(id, [second]);
  expect(await reports()).toEqual([]);
});

it("steers a report into the starter's running turn, but not while the starter waits for it", async () => {
  const steer = vi.fn(async (_input: { text: string }) => undefined);
  const f = await twoStarted({ steer: steer as never });
  const { store, engine, queues, id, child, second, end, reports } = f;
  const notices = await sessionCompletionNotices(store, queues, noticeSteer(engine));
  engine.onSettled = notices.deliver;
  await engine.command({ type: "send", sessionId: id, commandId: "work", text: "Write it up" });
  await f.waitForTurnStart(3);
  f.turns[2]!.input.onEvent({ type: "message.delta", text: "Working" });

  await end(child, 0, "Totals done");
  await vi.waitFor(() => expect(steer).toHaveBeenCalledOnce());
  expect(steer.mock.calls[0]![0].text).toContain("Totals done");
  await vi.waitFor(async () => expect(await reports()).toEqual([]));

  // `sessions.wait` returns the second result itself, so nothing is steered or left behind.
  await notices.observe(id, async () => {
    await end(second, 1, "Taxes done");
    expect(await reports()).toEqual([["Taxes"]]);
    return {
      sessions: [{ sessionId: second, title: "Taxes", status: "finished", needsInput: false }],
    };
  });
  expect(await reports()).toEqual([]);
  expect(steer).toHaveBeenCalledOnce();
  expect(f.turns).toHaveLength(3);
});
