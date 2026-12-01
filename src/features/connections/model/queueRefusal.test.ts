import { expect, it, vi } from "vitest";
import type { QueuedMessage } from "../../sessions";
import type { RemoteQueue } from "./remoteQueue";

vi.mock("./unsentMessageStore", () => ({ keepUnsentMessage: vi.fn(async () => {}) }));
import { keepRefusedRow, nextQueueStep, refusesQueueChange } from "./queueRefusal";
import { keepUnsentMessage } from "./unsentMessageStore";

const row = (id: string, text = id): QueuedMessage => ({ id, text, attachments: [] });

it("takes only a final answer of the Host as a refusal", () => {
  expect(refusesQueueChange("Host rejected request: Shared queue is full.")).toBe(true);
  for (const error of [
    "Host rejected request: [RPC_WS_RETRYABLE] Busy",
    "Host rejected request: [RPC_AUTHORIZATION] Revoked",
    "Host rejected request: Host is stopping",
    "Machine is unreachable right now",
    "The operation outcome is unknown",
  ])
    expect(refusesQueueChange(error), error).toBe(false);
});

it("splits a change into single steps, with the pause first and the resume last", () => {
  const walk = (before: RemoteQueue, target: RemoteQueue) => {
    const queues: RemoteQueue[] = [];
    let queue = before;
    for (let step = nextQueueStep(queue, target); step; step = nextQueueStep(queue, target)) {
      queue = step.after;
      queues.push(queue);
      if (queues.length > 20) throw new Error("The steps never reach the target.");
    }
    return queues;
  };
  const before: RemoteQueue = { messages: [row("a"), row("b"), row("c")], status: "active" };
  const target: RemoteQueue = {
    messages: [row("d"), row("c", "edited"), row("b")],
    status: "paused",
    editingId: "b",
  };
  const paused = walk(before, target);
  expect(paused[0]).toEqual({ ...before, status: "paused" });
  expect(paused.at(-1)).toEqual(target);
  const resumed = walk(target, { ...before, editingId: undefined });
  expect(resumed.slice(0, -1).every((queue) => queue.status === "paused")).toBe(true);
  expect(resumed.at(-1)).toEqual({ ...before, editingId: undefined });
  expect(walk(before, { messages: [], status: "paused" }).at(-1)).toEqual({ messages: [] });
});

it("undoes one step and leaves the others", () => {
  const before: RemoteQueue = { messages: [row("a"), row("b")], status: "active" };
  const removed: RemoteQueue = { messages: [row("b"), row("new")], status: "active" };
  expect(
    nextQueueStep(before, removed)
      ?.undo(removed)
      .messages.map(({ id }) => id),
  ).toEqual(["a", "b", "new"]);
  const added: RemoteQueue = { ...before, messages: [...before.messages, row("new")] };
  const step = nextQueueStep(before, { ...added, editingId: "new" });
  expect(step?.ownerRow).toEqual(row("new"));
  expect(step?.undo({ ...added, editingId: "new" })).toEqual({ ...before, editingId: undefined });
});

it("never counts a row with an author, or only its delivery mark, as the owner's text", () => {
  const author = { kind: "orchestration", name: "Lead" } as unknown as QueuedMessage["author"];
  const stored = { ...row("a"), author };
  const one = (old: QueuedMessage, next: QueuedMessage) =>
    nextQueueStep({ messages: [old] }, { messages: [next] })?.ownerRow;
  expect(one(stored, row("a", "Changed"))).toBeUndefined();
  expect(one({ ...row("a"), deliveryUnknown: true }, row("a"))).toBeUndefined();
  expect(one(row("a"), row("a", "Changed"))).toEqual(row("a", "Changed"));
});

it("keeps an edit under its own id, also when it is kept twice", async () => {
  const keep = vi.mocked(keepUnsentMessage);
  const ids = () => keep.mock.calls.map(([, , turn]) => turn.commandId);
  const edited = row("a", "Changed");
  await keepRefusedRow("host", "chat", edited, true, "Full");
  await keepRefusedRow("host", "chat", edited, true, "Full");
  await keepRefusedRow("host", "chat", row("new"), false, "Full");
  expect(ids()[0]).not.toBe("a");
  expect(ids()[1]).toBe(ids()[0]);
  expect(ids()[2]).toBe("new");
  expect(keep.mock.calls[0][2]).toMatchObject({ text: "Changed", refused: true });
});
