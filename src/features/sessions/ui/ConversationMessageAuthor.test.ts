// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalHostSessionRow } from "../../connections/public/localHost";
import type { SessionMessageAuthor as Author } from "../model/session";
import { LocalSessionReferenceProvider } from "./LocalSessionReferenceContext";
import { MessageQueue } from "./MessageQueue";
import { SessionMessageAuthor } from "./SessionMessageAuthor";

const rows = vi.hoisted(() => new Map<string, LocalHostSessionRow>());
vi.mock("../../connections/public/localHost", async (original) => ({
  ...(await original<typeof import("../../connections/public/localHost")>()),
  localHostIdentity: () => ({ machineId: "local", environmentId: "here" }),
  localHostSessionRows: () => rows,
}));

const GLYPH = 'path[d^="M7 4h10"]';
const author = (reason: "message" | "kickoff"): Author => ({
  kind: "conversation",
  id: "sender",
  name: "Fix tests",
  reason,
  operationId: "request",
});
const reference = { locator: { kind: "host", environmentId: "here", sessionId: "sender" } };
const open = vi.fn(async () => {});

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  open.mockClear();
  rows.clear();
  rows.set("sender", {} as LocalHostSessionRow);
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
const chip = (text: string) =>
  [...container.querySelectorAll("button")].find((entry) => entry.textContent === text);

it.each([
  ["message", "Fix tests wrote"],
  ["kickoff", "Started by Fix tests"],
] as const)("labels a %s from another session and opens its sender", async (reason, label) => {
  await show(createElement(SessionMessageAuthor, { author: author(reason) }));
  const button = chip(label)!;
  expect(button.querySelector(GLYPH)).not.toBeNull();
  expect(button.getAttribute("aria-disabled")).toBeNull();
  await act(async () => button.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(reference);
});

it("shows the sender's logo and live title once the Host lists it", async () => {
  rows.set("sender", {
    summary: { title: "codex · Benchmark agents", harness: "codex" },
  } as LocalHostSessionRow);
  await show(createElement(SessionMessageAuthor, { author: author("kickoff") }));
  const button = chip("Started by Benchmark agents")!;
  expect(button.querySelector(GLYPH)).toBeNull();
  expect(button.querySelector("svg, img")).not.toBeNull();
});

it("disables the label and says why when the sender is gone", async () => {
  rows.clear();
  rows.set("other", {} as LocalHostSessionRow);
  await show(createElement(SessionMessageAuthor, { author: author("message") }));
  const button = chip("Fix tests wrote")!;
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.getAttribute("aria-description")).toBe("This session is no longer available.");
  await act(async () => button.click());
  expect(open).not.toHaveBeenCalled();
});

it("does not call a sender gone before the Host has listed any session", async () => {
  rows.clear();
  await show(createElement(SessionMessageAuthor, { author: author("message") }));
  expect(chip("Fix tests wrote")!.getAttribute("aria-disabled")).toBeNull();
});

it("marks a row another session queued and opens its sender", async () => {
  await show(
    createElement(MessageQueue, {
      messages: [{ id: "row", text: "Check the shop", attachments: [], author: author("message") }],
      status: "paused",
      canAttach: true,
    }),
  );
  const button = chip("Fix tests wrote")!;
  expect(button.querySelector(GLYPH)).not.toBeNull();
  await act(async () => button.click());
  expect(open).toHaveBeenCalledExactlyOnceWith(reference);
});
