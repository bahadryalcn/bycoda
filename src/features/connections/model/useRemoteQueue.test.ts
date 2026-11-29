// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetRemoteQueuesForTests, useRemoteQueue } from "./useRemoteQueue";

let root: Root;
let container: HTMLDivElement;
let queue: ReturnType<typeof useRemoteQueue>;
function Probe({ owner }: { owner: string }) {
  queue = useRemoteQueue(owner);
  return null;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetRemoteQueuesForTests();
  container = document.createElement("div");
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

const row = (id: string, text = id) => ({ id, text, attachments: [] });

it("starts loaded and empty: the queue is in memory and nothing is read", async () => {
  await act(async () => root.render(createElement(Probe, { owner: "fresh" })));
  expect(queue.loaded).toBe(true);
  expect(queue.error).toBeUndefined();
  expect(queue.queue.messages).toEqual([]);
});

it("keeps a queued message for a remounted pane and forgets it once the queue empties", async () => {
  await act(async () => root.render(createElement(Probe, { owner: "kept" })));
  await act(async () => queue.enqueue(row("one")));
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(createElement(Probe, { owner: "kept" })));
  expect(queue.queue.messages.map((message) => message.id)).toEqual(["one"]);
  await act(async () => queue.remove("one"));
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(createElement(Probe, { owner: "kept" })));
  expect(queue.queue.messages).toEqual([]);
});

it("keeps each conversation's queue apart when the pane changes conversation", async () => {
  await act(async () => root.render(createElement(Probe, { owner: "old" })));
  await act(async () => queue.enqueue(row("old-row")));
  await act(async () => root.render(createElement(Probe, { owner: "new" })));
  expect(queue.queue.messages).toEqual([]);
  await act(async () => queue.enqueue(row("new-row")));
  expect(queue.queue.messages.map((message) => message.id)).toEqual(["new-row"]);
  await act(async () => root.render(createElement(Probe, { owner: "old" })));
  expect(queue.queue.messages.map((message) => message.id)).toEqual(["old-row"]);
});

it("undoes removal once with a new identity and preserves the hold", async () => {
  await act(async () => root.render(createElement(Probe, { owner: "undo" })));
  await act(async () =>
    queue.enqueue({ id: "old", text: "saved", attachments: [], deliveryUnknown: true } as never),
  );
  const status = queue.queue.status;
  let receipt!: Exclude<ReturnType<typeof queue.removeUndoable>, false>;
  await act(async () => {
    const removed = queue.removeUndoable("old");
    if (!removed) throw new Error("removal failed");
    receipt = removed;
  });
  expect(queue.queue.messages).toEqual([]);
  await act(async () => {
    expect(receipt.undo()).toBe(true);
  });
  expect(queue.queue.messages).toHaveLength(1);
  expect(queue.queue.messages[0]).toMatchObject({ text: "saved", deliveryUnknown: true });
  expect(queue.queue.messages[0].id).not.toBe("old");
  expect(queue.queue.status).toBe(status);
  const restoredId = queue.queue.messages[0].id;
  await act(async () => {
    queue.remove(restoredId);
    receipt.undo();
  });
  expect(queue.queue.messages).toEqual([]);
});

it.each(["chronological", "reverse"] as const)(
  "keeps the original order across several removals undone in %s order",
  async (order) => {
    const rows = ["a", "b", "c"].map((id) => row(id));
    await act(async () => root.render(createElement(Probe, { owner: `undo-${order}` })));
    await act(async () => {
      for (const message of rows) queue.enqueue(message);
    });
    const receipts: Exclude<ReturnType<typeof queue.removeUndoable>, false>[] = [];
    await act(async () => {
      for (const message of rows) {
        const receipt = queue.removeUndoable(message.id);
        if (!receipt) throw new Error("removal failed");
        receipts.push(receipt);
      }
    });
    if (order === "reverse") receipts.reverse();
    for (const receipt of receipts)
      await act(async () => {
        expect(receipt.undo()).toBe(true);
      });
    expect(queue.queue.messages.map((message) => message.text)).toEqual(["a", "b", "c"]);
  },
);
