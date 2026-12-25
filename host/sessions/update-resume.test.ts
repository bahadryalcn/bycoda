import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CONTINUE_PROMPT } from "../../src/features/sessions/model/userPromptText";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { HostLimits } from "../limits";
import { recordStoppedTurns, resumeAfterUpdate, UPDATE_RESUME_WINDOW_MS } from "./update-resume";

afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});

/** A conversation whose turn the stop of version 1.0.0 cut short, with one message waiting. */
async function interruptedChat() {
  const fixture = await setup();
  const { engine, store, id, directory, queues, turns, waitForTurnStart } = fixture;
  const { runId } = await engine.command({
    type: "send",
    commandId: "first",
    sessionId: id,
    text: "Work",
  });
  await waitForTurnStart();
  turns[0]!.input.onEvent({ type: "session.started" });
  recordStoppedTurns(directory, "1.0.0", engine.runningTurns());
  turns[0]!.finish();
  await engine.waitForRun(id, runId);
  const settled = await store.session(id);
  await store.save(
    {
      ...settled,
      status: "interrupted",
      revision: settled.revision + 1,
      session: { ...settled.session, providerSessionId: "thread" },
    },
    { type: "test.interrupted" },
  );
  await queues.change(
    id,
    { messages: [] },
    { messages: [{ id: "next", text: "Then this", attachments: [] }], status: "active" },
  );
  await queues.hold(id, "Host stopped. This turn was interrupted.");
  const resume = (version = "1.0.1", ordinary = true) =>
    resumeAfterUpdate({
      dataDir: directory,
      version,
      engine,
      queues,
      isOrdinaryChat: async () => ordinary,
    });
  return { ...fixture, resume };
}

it("continues a turn the update cut short, once, and releases the messages behind it", async () => {
  const { resume, id, turns, waitForTurnStart, queues, provider } = await interruptedChat();

  expect(await resume()).toEqual([id]);
  await waitForTurnStart(2);
  expect(turns[1]!.input.text).toContain(CONTINUE_PROMPT);
  expect((await queues.get(id)).status).toBe("active");

  expect(await resume()).toEqual([]);
  expect(provider.send).toHaveBeenCalledTimes(2);
  turns[1]!.finish();
});

it("keeps the owner's pause while the turn continues", async () => {
  const { resume, id, queues, turns, waitForTurnStart } = await interruptedChat();
  await queues.update(id, (queue) => ({ ...queue, status: "active" }));
  await queues.hold(id, "stopped");
  await resume();
  await waitForTurnStart(2);
  expect((await queues.get(id)).status).toBe("paused");
  turns[1]!.finish();
});

it("leaves the conversation to the owner after a restart of the same version", async () => {
  const { resume, provider } = await interruptedChat();
  expect(await resume("1.0.0")).toEqual([]);
  // The note is spent: a later update must not revive this turn.
  expect(await resume("1.0.1")).toEqual([]);
  expect(provider.send).toHaveBeenCalledTimes(1);
});

it("leaves alone work that recovers itself, a switched-off setting and an old stop", async () => {
  const managed = await interruptedChat();
  expect(await managed.resume("1.0.1", false)).toEqual([]);

  const off = await interruptedChat();
  await new HostLimits(off.store).save({
    agentDefaults: { autoContinueInterrupted: false },
    expectedAgentDefaultsVersion: 0,
  });
  expect(await off.resume()).toEqual([]);

  const old = await interruptedChat();
  const path = join(old.directory, "stopped-turns.json");
  const note = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(
    path,
    JSON.stringify({ ...note, stoppedAt: note.stoppedAt - UPDATE_RESUME_WINDOW_MS - 1 }),
  );
  expect(await old.resume()).toEqual([]);
  for (const { provider } of [managed, off, old]) expect(provider.send).toHaveBeenCalledTimes(1);
});

it("does not repeat a turn the owner already continued", async () => {
  const { resume, engine, id, turns, waitForTurnStart, provider, directory } =
    await interruptedChat();
  await engine.command({ type: "send", commandId: "mine", sessionId: id, text: "Go on" });
  await waitForTurnStart(2);
  expect(await resume()).toEqual([]);
  expect(provider.send).toHaveBeenCalledTimes(2);
  expect(existsSync(join(directory, "stopped-turns.json"))).toBe(false);
  turns[1]!.finish();
});
