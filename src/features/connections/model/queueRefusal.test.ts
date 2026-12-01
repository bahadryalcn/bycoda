import { expect, it, vi } from "vitest";
import type { QueuedMessage } from "../../sessions";
import type { RemoteQueue } from "./remoteQueue";

vi.mock("./unsentMessageStore", () => ({
  refreshUnsentMessages: vi.fn(async () => {}),
  removeUnsentMessage: vi.fn(async () => {}),
  saveRefusedMessage: vi.fn(async () => {}),
}));
import {
  forgetRefusedRow,
  keepRefusedRow,
  nextQueueStep,
  refusesQueueChange,
} from "./queueRefusal";
import {
  refreshUnsentMessages,
  removeUnsentMessage,
  saveRefusedMessage,
} from "./unsentMessageStore";

const row = (id: string, text = id): QueuedMessage => ({ id, text, attachments: [] });

it("takes only a final answer of the Host as a refusal", () => {
  expect(refusesQueueChange("Host rejected request: Shared queue is full.")).toBe(true);
  for (const error of [
    "Host rejected request: [RPC_WS_RETRYABLE] Busy",
    "Host rejected request: [RPC_WS_RETRYABLE] Wait for the queued send before changing its order.",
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
  const before: RemoteQueue = { messages: [row("a"), row("b")], status: "paused" };
  const removed: RemoteQueue = { messages: [row("b"), row("new")], status: "active" };
  expect(
    nextQueueStep(before, removed)
      ?.undo?.(removed)
      .messages.map(({ id }) => id),
  ).toEqual(["a", "b", "new"]);
  expect(nextQueueStep(before, removed)?.undo?.(removed).status).toBe("paused");
  const added: RemoteQueue = { ...before, messages: [...before.messages, row("new")] };
  const step = nextQueueStep(before, { ...added, editingId: "new" });
  expect(step?.ownerRow).toEqual(row("new"));
  expect(step?.undo?.({ ...added, editingId: "new" })).toEqual({ ...before, editingId: undefined });
});

it("pauses a running queue before its rows change, and has no undo for that pause", () => {
  const before: RemoteQueue = {
    messages: [row("a"), row("b")],
    status: "active",
    editingId: "a",
  };
  const targets: RemoteQueue[] = [
    { ...before, messages: [row("a", "Changed"), row("b")] },
    { ...before, messages: [row("b")], editingId: undefined },
    { ...before, messages: [row("b"), row("a")] },
    { ...before, editingId: undefined },
  ];
  for (const target of targets) {
    const step = nextQueueStep(before, target)!;
    expect(step.after).toEqual({ ...before, status: "paused" });
    expect(step.undo).toBeUndefined();
    // Undoing the next step keeps the pause.
    const change = nextQueueStep(step.after, target)!;
    expect(change.holds).toBe(true);
    expect(change.undo!(target).status).toBe("paused");
  }
  // A new message at the end changes nothing that is queued.
  const added = { ...before, messages: [...before.messages, row("c")] };
  expect(nextQueueStep(before, added)?.after).toEqual(added);
});

it("never counts a row with an author, or only its delivery mark, as the owner's text", () => {
  const author = { kind: "orchestration", name: "Lead" } as unknown as QueuedMessage["author"];
  const stored = { ...row("a"), author };
  const one = (old: QueuedMessage, next: QueuedMessage) =>
    nextQueueStep({ messages: [old], status: "paused" }, { messages: [next], status: "paused" })
      ?.ownerRow;
  expect(one(stored, row("a", "Changed"))).toBeUndefined();
  expect(one({ ...row("a"), deliveryUnknown: true }, row("a"))).toBeUndefined();
  const modelTarget = { harness: "codex" as const, model: "other", modelSettings: {} };
  // The text itself stays queued, so a copy could send it twice.
  expect(one(row("a"), { ...row("a"), modelTarget, intent: "plan" })).toBeUndefined();
  expect(one(row("a"), row("a", "Changed"))).toEqual(row("a", "Changed"));
});

it("keeps a row under the given id, and marks it when an agent may have written it", async () => {
  const keep = vi.mocked(saveRefusedMessage);
  keep.mockClear();
  const changed = row("a", "Changed");
  await keepRefusedRow("host", "chat", changed, { commandId: "copy", reason: "Full" });
  await keepRefusedRow("host", "chat", changed, {
    commandId: "copy",
    reason: "Full",
    agentText: true,
  });
  expect(keep.mock.calls[0][2]).toMatchObject({ commandId: "copy", text: "Changed" });
  expect(keep.mock.calls[0][2]).not.toHaveProperty("agentText");
  expect(keep.mock.calls[0][3]).toBe("Full");
  expect(keep.mock.calls[1][2]).toMatchObject({ commandId: "copy", agentText: true });
});

it("reads the saved messages before it removes a copy", async () => {
  vi.mocked(refreshUnsentMessages).mockRejectedValueOnce(new Error("offline"));
  await expect(forgetRefusedRow("host", "copy")).rejects.toThrow("offline");
  expect(removeUnsentMessage).not.toHaveBeenCalled();
  await forgetRefusedRow("host", "copy");
  expect(removeUnsentMessage).toHaveBeenCalledExactlyOnceWith("host", "copy");
});

it("rejects when the text is not saved", async () => {
  vi.mocked(saveRefusedMessage).mockRejectedValueOnce(new Error("Disk is full"));
  await expect(
    keepRefusedRow("host", "chat", row("a"), { commandId: "a", reason: "Full" }),
  ).rejects.toThrow("Disk is full");
});
