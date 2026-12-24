import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { placeStartedSession, startSession } from "../conversation/conversation-session-start";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { HostStore } from "../store";
import { HostDomainRefusalError } from "../domains/context";
import { sessionCompletionNotices } from "./session-completion-notice";
import { SessionQueues } from "./session-queue";

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

async function started() {
  const host = await setup();
  const { engine, store, id, project } = host;
  const place = vi.fn(async () => ({ placed: true as const, folder: "Cart", folderId: "cart" }));
  const start = (title = "Totals") =>
    startSession(
      {
        requestId: "one",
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
    expect(rows[0]?.author).toMatchObject({ kind: "conversation", id: child });
    expect(rows[0]?.text).toMatch(/^Host .*untrusted data/);
    expect(rows[0]?.text).toContain("/stop");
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
  engine.onSettled = await sessionCompletionNotices(store, queues);
  await finish();
  expect((await queues.get(id)).messages).toHaveLength(1);
  await engine.command({ type: "send", sessionId: child, commandId: "again", text: "Again" });
  await waitForTurnStart(2);
  await finish();
  expect((await queues.get(id)).messages).toHaveLength(1);
});

it("keeps the first reply while the starter queue is full", async () => {
  const { engine, store, id, child, finish, queues, waitForTurnStart, turns } = await started();
  engine.onSettled = await sessionCompletionNotices(store, queues);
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
  engine.onSettled = await sessionCompletionNotices(store, queues);
  const starter = await store.session(id);
  await store.save(
    { ...starter, archived: true, revision: starter.revision + 1 },
    { type: "test.archive" },
  );
  await finish();
  expect((await queues.get(id)).messages).toEqual([]);
});
