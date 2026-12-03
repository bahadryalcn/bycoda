import { afterEach, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import { shellBlock } from "../../src/features/sessions/model/shellRun";
import { cleanups, setup } from "../engine-support/engine.test-support";
import { readLifecycleActivity } from "./lifecycle";

// The lifecycle endpoint reads `session_state`, while live tool output only reaches memory
// (volatile saves: no row, no checkpoint). The updater stops a Host it is told is idle, so a
// running turn or shell must count from the moment it is accepted until it ends, whatever
// memory holds that SQLite does not.

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Fixture = Awaited<ReturnType<typeof setup>>;

/** The engine fixture without the automations service, which owns this table in the Host. */
async function withAutomationRuns(fixture: Fixture) {
  await fixture.store.db.exec("CREATE TABLE IF NOT EXISTS automation_runs (value TEXT)");
  return fixture;
}

async function activity(store: Fixture["store"]) {
  const read = await readLifecycleActivity(store.db, true);
  expect(read).toBeDefined();
  return {
    sessions: Number(read!.activity.sessions),
    shells: Number(read!.activity.shells),
    running: (read!.runningSessions ?? []).map((row) => String(row.id)),
  };
}

const chunk = (detail: string): HarnessEvent => ({
  type: "tool.updated",
  callId: "cmd",
  kind: "execute",
  detail,
  status: "in_progress",
});

it("counts a turn as running from acceptance through live output until it ends", async () => {
  const { engine, store, id, turns, waitForTurnStart } = await withAutomationRuns(await setup());
  expect(await activity(store)).toEqual({ sessions: 0, shells: 0, running: [] });
  const receipt = await engine.command({
    type: "send",
    commandId: "run",
    sessionId: id,
    text: "Run the tests",
  });
  // Accepted, not yet dispatched: no checkpoint has run.
  expect(await activity(store)).toMatchObject({ sessions: 1, running: [id] });
  await waitForTurnStart();
  expect(await activity(store)).toMatchObject({ sessions: 1, running: [id] });

  const emit = turns[0].input.onEvent;
  emit({
    type: "tool.started",
    callId: "cmd",
    title: "pnpm test",
    kind: "execute",
    status: "in_progress",
  });
  let text = "";
  for (let index = 0; index < 30; index++) {
    text += `${index ? "\n" : ""}line ${index}`;
    emit(chunk(text));
    if (index % 10 === 9) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(await activity(store)).toMatchObject({ sessions: 1, running: [id] });
    }
  }
  // The newest output is only in memory, and the database still says running.
  await vi.waitFor(async () =>
    expect(
      (await store.session(id)).session.blocks.find((block) => block.tool?.callId === "cmd")?.tool
        ?.detail,
    ).toBe(text),
  );
  expect(store.pendingSessionValues().some((value) => value.session.id === id)).toBe(true);
  expect(await activity(store)).toMatchObject({ sessions: 1, running: [id] });

  turns[0].finish();
  await engine.waitForRun(id, receipt.runId);
  // The end is written at once, before any checkpoint or shutdown flush.
  expect(await activity(store)).toEqual({ sessions: 0, shells: 0, running: [] });
  expect(store.pendingSessionValues().some((value) => value.session.id === id)).toBe(false);
});

it("writes a buffered save at once when it starts or ends a turn or a shell", async () => {
  const { store, id } = await withAutomationRuns(await setup());
  const next = async (
    change: (value: Awaited<ReturnType<typeof store.session>>) => typeof value,
    options: { deferred?: boolean; volatile?: boolean },
  ) => {
    const value = await store.session(id);
    await store.save(
      { ...change(value), revision: value.revision + 1, updatedAt: Date.now() },
      { type: "events", events: [] },
      options,
    );
  };
  await next((value) => ({ ...value, status: "running", runId: "run" }), { volatile: true });
  expect(await activity(store)).toMatchObject({ sessions: 1, running: [id] });
  // Output alone stays in memory.
  await next(
    (value) => ({
      ...value,
      session: {
        ...value.session,
        blocks: [...value.session.blocks, { id: "out", role: "assistant", text: "partial" }],
      },
    }),
    { deferred: true },
  );
  expect(store.pendingSessionValues().some((value) => value.session.id === id)).toBe(true);
  await next(
    (value) => ({
      ...value,
      session: {
        ...value.session,
        blocks: [...value.session.blocks, shellBlock("sh", "ls")],
      },
    }),
    { deferred: true },
  );
  expect(await activity(store)).toMatchObject({ sessions: 1, shells: 1 });
  // The earlier output went out with it.
  expect(store.pendingSessionValues().some((value) => value.session.id === id)).toBe(false);
  await next((value) => ({ ...value, status: "idle" }), { volatile: true });
  expect(await activity(store)).toMatchObject({ sessions: 0, shells: 1 });
});

it("counts a running shell until it finishes", async () => {
  let finish!: (result: { output: string; exitCode: number; timedOut: boolean }) => void;
  const shell = vi.fn(
    () =>
      new Promise<{ output: string; exitCode: number; timedOut: boolean }>((resolve) => {
        finish = resolve;
      }),
  );
  const { engine, store, id } = await withAutomationRuns(
    await setup("codex", {}, undefined, shell),
  );
  await engine.command({ type: "shell", commandId: "sh", sessionId: id, line: "git status" });
  expect(await activity(store)).toMatchObject({ sessions: 0, shells: 1 });
  await vi.waitFor(() => expect(shell).toHaveBeenCalled());
  expect(await activity(store)).toMatchObject({ shells: 1 });
  finish({ output: "clean", exitCode: 0, timedOut: false });
  await vi.waitFor(async () => expect((await activity(store)).shells).toBe(0));
  expect(
    (await store.session(id)).session.blocks.find((block) => block.id === "sh")?.shell?.running,
  ).toBeFalsy();
});
