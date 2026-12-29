// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageQueue } from "./MessageQueue";
import { QueueRemovalNotice } from "./QueueRemovalNotice";
import type { QueuedMessage } from "../model/session";
import {
  beginDeliveryProgress,
  clearDeliveryProgress,
  updateDeliveryProgress,
} from "../model/deliveryProgress";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("removes once without confirmation and keeps Undo after the last row disappears", async () => {
  const undo = vi.fn(() => true);
  const remove = vi.fn();
  function Harness() {
    const [messages, setMessages] = useState<QueuedMessage[]>([
      { id: "q1", text: "saved message", attachments: [] },
    ]);
    return createElement(MessageQueue, {
      messages,
      canAttach: true,
      onDelete: (id) => {
        remove(id);
        const retained = messages;
        setMessages([]);
        return {
          undo: () => {
            setMessages(retained);
            return undo();
          },
        };
      },
    });
  }
  await act(async () => root.render(createElement(Harness)));
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Remove queued message"]')!
      .click(),
  );
  expect(remove).toHaveBeenCalledExactlyOnceWith("q1");
  expect(container.querySelector("[data-queue-handle]")).toBeNull();
  expect(container.querySelector("[data-queue-summary]")).toBeNull();
  expect(container.textContent).toContain("Message removed");
  expect(container.textContent).not.toContain("Confirm delete");
  const action = [...container.querySelectorAll("button")].find(
    (node) => node.textContent === "Undo",
  )!;
  await act(async () => action.click());
  expect(undo).toHaveBeenCalledOnce();
  expect(container.querySelector("[data-queue-handle]")).not.toBeNull();
  expect(container.querySelector("[data-queue-removal]")).toBeNull();
});

it("keeps a rejected queue edit open until the queue accepts a retry", async () => {
  const attachments = [
    {
      id: "a",
      name: "shot.png",
      mimeType: "image/png",
      kind: "image" as const,
      size: 1,
      data: "AA==",
    },
  ];
  const onEdit = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  await act(async () =>
    root.render(
      createElement(MessageQueue, {
        messages: [{ id: "q1", text: "saved [image1]", attachments }],
        canAttach: true,
        onEdit,
      }),
    ),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Edit queued message"]')!.click(),
  );
  const field = document.body.querySelector("textarea")!;
  const save = () =>
    [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Save")!;
  await act(async () => {
    field.value = "edited [image1]";
    field.setSelectionRange(field.value.length, field.value.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => save().click());
  expect(document.body.querySelector("textarea")).toBe(field);
  expect(field.value).toBe("edited [image1]");
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not save changes.",
  );
  await act(async () => save().click());
  expect(onEdit.mock.calls).toEqual([
    ["q1", "edited [image1]", attachments],
    ["q1", "edited [image1]", attachments],
  ]);
  expect(document.body.querySelector("textarea")).toBeNull();
});

it("disposes retained removal recovery when the queue unmounts", async () => {
  const dispose = vi.fn();
  await act(async () =>
    root.render(
      createElement(MessageQueue, {
        messages: [{ id: "q1", text: "saved message", attachments: [] }],
        canAttach: true,
        onDelete: () => ({ undo: () => true, dispose }),
      }),
    ),
  );
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('button[aria-label="Remove queued message"]')!
      .click(),
  );
  expect(container.querySelector("[data-queue-removal]")).not.toBeNull();
  expect(dispose).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(dispose).toHaveBeenCalledOnce();
});

it("expires after five seconds and clears its timer on unmount", async () => {
  vi.useFakeTimers();
  const dismiss = vi.fn();
  await act(async () =>
    root.render(
      createElement(QueueRemovalNotice, {
        id: "removed",
        onUndo: async () => true,
        onDismiss: dismiss,
        disabled: false,
      }),
    ),
  );
  await act(async () => vi.advanceTimersByTime(4999));
  expect(dismiss).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  expect(dismiss).toHaveBeenCalledExactlyOnceWith("removed");
  await act(async () => root.render(null));
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps recovery available across pending and failed restores", async () => {
  vi.useFakeTimers();
  let reject!: (error: Error) => void;
  const undo = vi.fn(
    () =>
      new Promise<boolean>((_resolve, fail) => {
        reject = fail;
      }),
  );
  const dismiss = vi.fn();
  await act(async () =>
    root.render(
      createElement(QueueRemovalNotice, {
        id: "removed",
        onUndo: undo,
        onDismiss: dismiss,
        disabled: false,
      }),
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  await act(async () => vi.advanceTimersByTime(6000));
  expect(dismiss).not.toHaveBeenCalled();
  await act(async () => reject(new Error("offline")));
  await act(async () => vi.advanceTimersByTime(6000));
  expect(dismiss).not.toHaveBeenCalled();
  expect(container.querySelector<HTMLButtonElement>("button")!.disabled).toBe(false);
});

it("shows thrown remove and undo errors even while another delivery is waiting or accepted", async () => {
  const sessionId = "queue-error-visibility";
  const rowA: QueuedMessage = { id: "row-a", text: "First message", attachments: [] };
  const rowB: QueuedMessage = { id: "row-b", text: "Second message", attachments: [] };

  // 1. Leave row A in waiting delivery state, throw on removing row B: feedback must be visible
  //    and both rows must remain.
  const waitingProgress = beginDeliveryProgress(sessionId, rowA.id, "syncing");
  updateDeliveryProgress(sessionId, waitingProgress, "waiting", "Host busy");
  try {
    await act(async () =>
      root.render(
        createElement(MessageQueue, {
          sessionId,
          messages: [rowA, rowB],
          canAttach: true,
          onDelete: (id) => {
            if (id === rowB.id) throw new Error("Could not remove second row");
            return true;
          },
          onSteer: (id) => {
            if (id === rowA.id) throw new Error("Host busy");
            return true;
          },
        }),
      ),
    );
    const removeButtons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Remove queued message"]',
    );
    expect(removeButtons).toHaveLength(2);
    await act(async () => removeButtons[1]!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not remove second row",
    );
    expect(container.textContent).toContain("First message");
    expect(container.textContent).toContain("Second message");

    // Matching visible delivery error for the same send action and row A is deduplicated.
    const steerButtons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Steer"]',
    );
    await act(async () => steerButtons[0]!.click());
    expect(container.querySelector('[role="alert"]')).toBeNull();

    // Restored queue with an old waiting notice ("Host busy") on row A: clicking Send next and
    // getting a different refusal (e.g. open edit) must show the new error, while a matching
    // error stays deduplicated.
    let sendNextError = "Finish editing the queued message first.";
    await act(async () =>
      root.render(
        createElement(MessageQueue, {
          sessionId,
          status: "restored",
          messages: [rowA, rowB],
          canAttach: true,
          onResume: () => {
            throw new Error(sendNextError);
          },
        }),
      ),
    );
    const sendNext = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(
        (node) => node.textContent === "Send next",
      )!;
    await act(async () => sendNext().click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Finish editing the queued message first.",
    );

    sendNextError = "Host busy";
    await act(async () => sendNext().click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => clearDeliveryProgress(sessionId, waitingProgress));
  }

  // 2. While a prior delivery is in the temporary accepted state (before its timer expires),
  //    removing another row that throws and failing Undo must both show visible feedback.
  const acceptedProgress = beginDeliveryProgress(sessionId, "row-sent", "syncing");
  updateDeliveryProgress(sessionId, acceptedProgress, "accepted");
  try {
    let failUndo = false;
    function Harness() {
      const [messages, setMessages] = useState<QueuedMessage[]>([rowA, rowB]);
      return createElement(MessageQueue, {
        sessionId,
        messages,
        canAttach: true,
        onDelete: (id) => {
          if (id === rowB.id) throw new Error("Remove refused during accepted");
          const retained = messages;
          setMessages((current) => current.filter((row) => row.id !== id));
          return {
            undo: async () => {
              if (failUndo) throw new Error("Undo refused during accepted");
              setMessages(retained);
              return true;
            },
          };
        },
      });
    }
    await act(async () => root.render(createElement(Harness)));
    const buttons = container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Remove queued message"]',
    );
    await act(async () => buttons[1]!.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Remove refused during accepted",
    );

    // Remove row A so its Undo notice appears, then fail Undo while accepted delivery is still active.
    failUndo = true;
    await act(async () =>
      container
        .querySelectorAll<HTMLButtonElement>('button[aria-label="Remove queued message"]')[0]!
        .click(),
    );
    const undoButton = [...container.querySelectorAll("button")].find(
      (node) => node.textContent === "Undo",
    )!;
    await act(async () => undoButton.click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Undo refused during accepted",
    );
  } finally {
    await act(async () => clearDeliveryProgress(sessionId, acceptedProgress));
  }
});
