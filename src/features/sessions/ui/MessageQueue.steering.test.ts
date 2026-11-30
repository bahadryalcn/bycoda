// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MessageQueue } from "./MessageQueue";
import type { QueuedMessage } from "../model/session";

const messages: QueuedMessage[] = [
  { id: "waiting", text: "Redirect early", attachments: [] },
  { id: "plain", text: "Later", attachments: [] },
];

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
  vi.unstubAllGlobals();
});

const render = (steeringIds?: string[], onSteer = vi.fn(() => true)) =>
  act(async () =>
    root.render(
      createElement(MessageQueue, {
        messages,
        steeringIds,
        busy: true,
        steerSupported: true,
        canAttach: true,
        onSteer,
        onDelete: () => true,
        onEdit: () => true,
      }),
    ),
  );
const row = (id: string) => container.querySelector(`[data-queue-handle="${id}"]`)?.closest("div");

it("labels a row the Host steers when ready and offers no Steer on it", async () => {
  await render(["waiting"]);
  const steering = [...container.querySelectorAll("[data-queue-steering]")];
  expect(steering.map((node) => node.getAttribute("data-queue-steering"))).toEqual(["waiting"]);
  expect(steering[0].textContent).toBe("Steers when ready");
  // One Steer button remains: the ordinary row's.
  expect(container.querySelectorAll('button[aria-label="Steer"]')).toHaveLength(1);
  // The waiting row can still be edited, reordered and removed.
  expect(container.querySelectorAll('button[aria-label="Edit queued message"]')).toHaveLength(2);
  expect(container.querySelectorAll('button[aria-label="Remove queued message"]')).toHaveLength(2);
  expect(container.querySelectorAll('button[aria-label="Reorder queued message"]')).toHaveLength(2);
  expect(row("waiting")).toBeTruthy();
});

it("shows no label and a Steer on every row once the Host released the marks", async () => {
  await render(["waiting"]);
  await render(undefined);
  expect(container.querySelector("[data-queue-steering]")).toBeNull();
  expect(container.querySelectorAll('button[aria-label="Steer"]')).toHaveLength(2);
});

const running = { harness: "codex" as const, model: "running", modelSettings: {} };
const otherModelRows: QueuedMessage[] = [
  { id: "same", text: "Same model", attachments: [], modelTarget: running },
  {
    id: "other",
    text: "Other model",
    attachments: [],
    modelTarget: { ...running, model: "another" },
  },
];
const renderRunning = (onSteer: () => unknown) =>
  act(async () =>
    root.render(
      createElement(MessageQueue, {
        messages: otherModelRows,
        busy: true,
        steerSupported: true,
        canAttach: true,
        runningTarget: { ...running, runningModelTarget: running },
        onSteer: onSteer as never,
        onDelete: () => true,
        onEdit: () => true,
      }),
    ),
  );

it("says a row for another model waits for the turn, and never that Steer stops it", async () => {
  await renderRunning(() => true);
  const targets = [...container.querySelectorAll("[data-queue-target]")];
  expect(targets).toHaveLength(2);
  const notes = [...container.querySelectorAll('[role="img"][aria-label]')].map((node) =>
    node.getAttribute("aria-label"),
  );
  expect(notes).toEqual(["Steer waits for the turn"]);
  expect(container.textContent).not.toMatch(/stops the running turn|restarts with/i);
  // Waiting is not a reason to disable Steer: the press answers that the row waits.
  expect(container.querySelectorAll('button[aria-label="Steer"]')).toHaveLength(2);
  expect(
    [...container.querySelectorAll('button[aria-label="Steer"]')].every(
      (button) => !(button as HTMLButtonElement).disabled,
    ),
  ).toBe(true);
});

it("shows on the row itself that a pressed Steer is waiting, and never marks it twice", async () => {
  const message = "This message waits for the turn to end and then runs on its own model.";
  const onSteer = vi.fn(() => ({ kind: "waiting" as const, message }));
  await renderRunning(onSteer);
  const steer = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Steer"]')[1];
  await act(async () => steer.click());
  await vi.waitFor(() =>
    expect(container.querySelector('[data-queue-feedback="other"]')?.textContent).toBe(message),
  );
  expect(onSteer).toHaveBeenCalledExactlyOnceWith("other");
  expect(container.querySelectorAll("[data-queue-feedback]")).toHaveLength(1);
  // Pressed again: still one note, still one row, no new action beyond the second press.
  await act(async () => steer.click());
  expect(container.querySelectorAll("[data-queue-feedback]")).toHaveLength(1);
  expect(container.querySelectorAll("[data-queue-handle]")).toHaveLength(2);
});
