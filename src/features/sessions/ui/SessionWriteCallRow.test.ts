// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalHostSessionRow } from "../../connections/public/localHost";
import type { Block } from "../model/session";
import { ToolCall } from "./AgentTranscriptActivity";
import { LocalSessionReferenceProvider } from "./LocalSessionReferenceContext";
import { StartedByChip, StartedSessionMark } from "./StartedByMarks";

const rows = vi.hoisted(() => new Map<string, LocalHostSessionRow>());
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostIdentity: () => ({ machineId: "local", environmentId: "here" }),
  localHostSessionRows: () => rows,
}));

const GLYPH = 'path[d^="M7 4h10"]';
const row = (title: string) => ({ summary: { title, harness: "codex" } }) as LocalHostSessionRow;
const reference = { locator: { kind: "host", environmentId: "here", sessionId: "target" } };
const open = vi.fn(async () => {});

function call(delivery: string | undefined, status = "completed"): Block {
  const result = delivery && { delivery, sessionId: "target" };
  return {
    id: `call-${delivery}-${status}`,
    role: "tool",
    text: "sessions message",
    tool: {
      kind: "other",
      status,
      preview: { kind: "other", title: "bycoda-conversation:conversation_sessions_message" },
      ...(result ? { detail: JSON.stringify({ requestId: "r", state: "completed", result }) } : {}),
    },
  };
}

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  open.mockClear();
  rows.clear();
  rows.set("target", row("Fix tests"));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const show = (child: ReactElement) =>
  act(async () =>
    root.render(
      createElement(LocalSessionReferenceProvider, {
        value: { open, resolve: async () => ({ title: "Fix tests" }) },
        children: child,
      }),
    ),
  );
const button = (text: string) =>
  [...container.querySelectorAll("button")].find(
    (entry) => entry.textContent === text || entry.getAttribute("aria-label") === text,
  );

it.each([
  ["steered", "joined its running turn"],
  ["queued", "queued"],
  ["started", "started a new chat"],
])("reads a %s call as what happened and opens the target", async (delivery, words) => {
  await show(createElement(ToolCall, { block: call(delivery) }));
  expect(container.querySelector(GLYPH)).not.toBeNull();
  expect(container.textContent).toContain(`Sent to Fix tests${words}`);
  await act(async () => button("Sent to Fix tests")!.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(reference);
});

it("names an unknown target neutrally and says why it cannot be opened", async () => {
  rows.clear();
  rows.set("other", row("Other"));
  await show(createElement(ToolCall, { block: call("queued") }));
  const link = button("Sent to another session")!;
  expect(link.getAttribute("aria-disabled")).toBe("true");
  expect(link.getAttribute("aria-description")).toBe("This session is no longer available.");
  await act(async () => link.click());
  expect(open).not.toHaveBeenCalled();
});

it("shows the neutral in-progress label while the call runs", async () => {
  await show(createElement(ToolCall, { block: call(undefined, "running") }));
  expect(container.textContent).toContain("Sending a message…");
  expect(container.textContent).not.toContain("Sent to");
});

it("marks a started row with the starter's name, or neutrally without one", async () => {
  await show(createElement(StartedSessionMark, { startedBy: "target" }));
  expect(container.querySelector('[role="img"]')!.getAttribute("aria-label")).toBe(
    "Started by Fix tests",
  );
  expect(container.querySelector(GLYPH)).not.toBeNull();
  await show(createElement(StartedSessionMark, { startedBy: "gone" }));
  expect(container.querySelector('[role="img"]')!.getAttribute("aria-label")).toBe(
    "Started by another session",
  );
  await show(createElement(StartedSessionMark, {}));
  expect(container.innerHTML).toBe("");
});

it("opens the starter from the header chip", async () => {
  await show(createElement(StartedByChip, { startedBy: "target", sessionId: "mine" }));
  await act(async () => button("Started by Fix tests")!.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(reference);
});

it("disables the header chip when the starter is gone", async () => {
  rows.clear();
  rows.set("other", row("Other"));
  await show(createElement(StartedByChip, { startedBy: "target", sessionId: "mine" }));
  const chip = button("Started by another session")!;
  expect(chip.getAttribute("aria-disabled")).toBe("true");
  expect(chip.getAttribute("aria-description")).toBe("This session is no longer available.");
});

it("shows no header chip for a session the user started", async () => {
  await show(createElement(StartedByChip, { sessionId: "mine" }));
  expect(container.innerHTML).toBe("");
});
