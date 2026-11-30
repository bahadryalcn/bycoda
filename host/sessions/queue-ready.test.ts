import { expect, it, vi } from "vitest";
import type { Block, Session } from "../../src/features/sessions/model/session";
import { StoreDatabase } from "../store-db";
import { QueueDrainer } from "./queue-drainer";
import { createStoppedProbe, isSubagentReport, waitsForOwner } from "./queue-ready";
import { SessionQueues } from "./session-queue";
import { STOPPED_BY_USER } from "./sessionRuns";

const row = (id: string, author?: object) => ({ id, text: id, attachments: [], author }) as never;
const stopNote = { id: "s", role: "system", text: STOPPED_BY_USER } as Block;
const interruptNote = {
  id: "i",
  role: "system",
  text: "Host restarted. This turn was interrupted; inspect its work before continuing.",
  notice: "interrupt",
} as Block;
const user = { id: "u", role: "user", text: "go" } as Block;

function world(blocks: Block[], status = "idle") {
  const state = { revision: 1, status, blocks };
  const session = vi.fn(async () => ({
    status: state.status,
    session: { blocks: state.blocks } as unknown as Session,
  }));
  const probe = createStoppedProbe({
    revision: async () => state.revision,
    session,
  });
  return { state, session, probe };
}

it("tells a subagent report from a message somebody chose to send", () => {
  expect(isSubagentReport(row("a", { kind: "delegation" }))).toBe(true);
  expect(isSubagentReport(row("agent_message_1"))).toBe(true);
  // A deliberate `sessions.message` from another conversation or the assistant is not a report.
  expect(isSubagentReport(row("session_control_1"))).toBe(false);
  expect(isSubagentReport(row("a", { kind: "assistant", reason: "nudge" }))).toBe(false);
  expect(isSubagentReport(row("mine"))).toBe(false);
  expect(isSubagentReport(undefined)).toBe(false);
});

it("holds a stopped conversation's queue only while every row is a subagent report", async () => {
  const stopped = async () => true;
  const report = row("agent_message_1");
  expect(await waitsForOwner([report, row("n", { kind: "delegation" })], stopped)).toBe(true);
  // An owner message behind a held report: the queue runs in order again.
  expect(await waitsForOwner([report, row("mine")], stopped)).toBe(false);
  expect(await waitsForOwner([report, row("session_control_1")], stopped)).toBe(false);
  expect(await waitsForOwner([row("session_control_1")], stopped)).toBe(false);
  expect(await waitsForOwner([], stopped)).toBe(false);
  // A conversation that was not stopped takes reports as before.
  expect(await waitsForOwner([report], async () => false)).toBe(false);
  // The conversation is not even read when a deliberate message decides it.
  const read = vi.fn(async () => true);
  expect(await waitsForOwner([row("mine"), report], read)).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

it("sees a conversation the owner stopped, or a restart cut short", async () => {
  expect(await world([user, stopNote]).probe("chat")).toBe(true);
  expect(await world([user]).probe("chat")).toBe(false);
  expect(await world([user], "interrupted").probe("chat")).toBe(true);
  expect(await world([user, interruptNote]).probe("chat")).toBe(true);
});

it("reads the conversation again only after it moved", async () => {
  const { state, session, probe } = world([user, stopNote]);
  expect(await probe("chat")).toBe(true);
  expect(await probe("chat")).toBe(true);
  expect(session).toHaveBeenCalledTimes(1);
  // The owner writes again: the stop note is no longer the last block.
  state.blocks = [user, stopNote, { id: "u2", role: "user", text: "again" } as Block];
  state.revision = 2;
  expect(await probe("chat")).toBe(false);
  expect(session).toHaveBeenCalledTimes(2);
});

it("keeps a child's result waiting for a stopped conversation across a Host restart", async () => {
  const db = new StoreDatabase(":memory:");
  const sent: string[] = [];
  const state = { revision: 1, blocks: [user, stopNote] };
  const start = () => {
    const queues = new SessionQueues(db);
    const stopped = createStoppedProbe({
      revision: async () => state.revision,
      session: async () => ({ status: "idle", session: { blocks: state.blocks } as never }),
    });
    const drainer = new QueueDrainer(queues, {
      ready: async (id) => {
        return !(await waitsForOwner((await queues.get(id)).messages, () => stopped(id)));
      },
      send: (_id, message) => void sent.push(message.id),
      transaction: async (action) => await action(),
    });
    return { queues, drainer };
  };
  const first = start();
  await first.drainer.ready;
  // The queue was empty when the notice arrived, so nothing held it.
  await first.queues.change(
    "chat",
    { messages: [] },
    {
      messages: [
        row("notice", { kind: "delegation", runId: "r1", title: "Child", reason: "completion" }),
      ],
      status: "active",
    },
  );
  await first.drainer.idle();
  expect(sent).toEqual([]);
  await first.drainer.close();
  // Host restart: a new queue and drainer over the same database.
  const second = start();
  await second.drainer.ready;
  await second.drainer.kickAll();
  await second.drainer.idle();
  expect(sent).toEqual([]);
  expect((await second.queues.get("chat")).messages.map((message) => message.id)).toEqual([
    "notice",
  ]);
  // The owner writes again: the notice goes out with that message.
  state.blocks = [...state.blocks, { id: "u2", role: "user", text: "again" } as Block];
  state.revision = 2;
  second.drainer.kick("chat");
  await second.drainer.idle();
  expect(sent).toEqual(["notice"]);
  await second.drainer.close();
  await db.close();
});
