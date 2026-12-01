/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OptimisticTurn } from "../model/remoteSessionTypes";
import type { UnsentMessage } from "../model/unsentMessages";

const host = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  refuse: undefined as undefined | ((method: string) => boolean),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../model/localHost", () => ({
  localHostRequest: async (method: string, params: { sessionId: string; draft: unknown }) => {
    if (host.refuse?.(method)) throw new Error("The disk is full.");
    if (method === "composerDrafts.set")
      host.rows.set(params.sessionId, structuredClone(params.draft));
    if (method === "composerDrafts.clear") host.rows.delete(params.sessionId);
    return { drafts: [...host.rows].map(([sessionId, draft]) => ({ sessionId, draft })) };
  },
}));

import { beginSendAttempt } from "../model/sendAttempts";
import {
  keepUnsentMessage,
  resetUnsentMessagesForTests,
  type UnsentFate,
} from "../model/unsentMessageStore";
import { useUnsentMessages } from "./useUnsentMessages";

const turn = (commandId: string, extra: Partial<OptimisticTurn> = {}): OptimisticTurn => ({
  commandId,
  text: `Text ${commandId}`,
  attachments: [],
  intent: "default",
  startedAt: 1,
  turnModel: { harness: "codex", id: "codex:test", name: "Test" },
  ...extra,
});
let root: Root;
let unsent: ReturnType<typeof useUnsentMessages>;
let check: ReturnType<typeof vi.fn<(message: OptimisticTurn) => Promise<UnsentFate>>>;
const send = vi.fn<(message: UnsentMessage) => boolean>();
const reportError = vi.fn();

function Probe() {
  unsent = useUnsentMessages({
    environmentId: "env",
    chat: "chat",
    tab: "tab",
    online: true,
    check,
    send,
    reportError,
  });
  return null;
}
const show = async () => {
  await act(async () => root.render(createElement(Probe)));
};
const ids = () => unsent.list.map(({ turn: message }) => message.commandId);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  host.rows.clear();
  host.refuse = undefined;
  resetUnsentMessagesForTests();
  check = vi.fn(async () => "unused" as const);
  send.mockReset().mockReturnValue(true);
  reportError.mockReset();
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("also shows what is still with the tab, each message once", async () => {
  await keepUnsentMessage("env", "tab", turn("left"), "Busy");
  await keepUnsentMessage("env", "chat", turn("own"), "Busy");
  await show();
  expect(ids()).toEqual(["left", "own"]);
});

it("is checking until the check ends, and a failed check is repeated by Try again", async () => {
  await keepUnsentMessage("env", "chat", turn("one"), "Busy");
  let fail!: (reason: Error) => void;
  check.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
  await show();
  expect(unsent.checking.has("one")).toBe(true);
  await act(async () => fail(new Error("offline")));
  await vi.waitFor(() => expect(unsent.checking.has("one")).toBe(false));
  check.mockClear();
  await act(() => unsent.retry("one"));
  expect(check).toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
});

it("saves the id before it sends, and accepting the send leaves the row", async () => {
  await keepUnsentMessage("env", "chat", turn("one", { refused: true }), "Busy");
  await show();
  let saved = "";
  send.mockImplementation(({ turn: message }) => {
    saved = JSON.stringify([...host.rows.values()]);
    expect(saved).toContain(message.commandId);
    return true;
  });
  await act(() => unsent.retry("one"));
  expect(send).toHaveBeenCalledOnce();
  expect(saved).toContain("Text one");
  expect(unsent.list).toHaveLength(1);
});

it("sends nothing when the new id cannot be saved", async () => {
  await keepUnsentMessage("env", "chat", turn("one", { refused: true }), "Busy");
  await show();
  host.refuse = (method) => method === "composerDrafts.set";
  await act(() => unsent.retry("one"));
  expect(send).not.toHaveBeenCalled();
  expect(reportError).toHaveBeenCalledOnce();
});

it("changes nothing while the message is being sent", async () => {
  await keepUnsentMessage("env", "chat", turn("one"), "Busy");
  await show();
  let attempt: ReturnType<typeof beginSendAttempt>;
  await act(async () => {
    attempt = beginSendAttempt("env", "one");
  });
  for (const step of [
    () => unsent.retry("one"),
    () => unsent.putBack("tab", "one"),
    () => unsent.remove("one"),
  ]) {
    reportError.mockClear();
    await act(step);
    expect(reportError).toHaveBeenCalledOnce();
  }
  expect(send).not.toHaveBeenCalled();
  expect(ids()).toEqual(["one"]);
  await act(async () => attempt!.end());
  await act(() => unsent.remove("one"));
  expect(ids()).toEqual([]);
});

it("keeps a command whose message box is not free", async () => {
  await keepUnsentMessage("env", "chat", turn("one", { command: true }), "Stopped");
  await show();
  await act(() => unsent.putBack("tab", "one"));
  expect(reportError).toHaveBeenCalledWith(new Error("Clear the message box first."));
  expect(ids()).toEqual(["one"]);
});

it.each([
  ["refuses", () => false],
  [
    "throws",
    () => {
      throw new Error("full");
    },
  ],
])("unlocks the message again when its taker %s", async (_how, give) => {
  await keepUnsentMessage("env", "chat", turn("one"), "Busy");
  await show();
  await act(async () => {
    expect(await unsent.handBack(turn("one"), give, async () => {})).toBe(false);
  });
  expect(unsent.list[0]?.returning).toBeFalsy();
});

it("takes the row away only after the new place has saved it", async () => {
  await keepUnsentMessage("env", "chat", turn("one"), "Busy");
  await show();
  let saved!: () => void;
  let given!: Promise<boolean>;
  await act(async () => {
    given = unsent.handBack(
      turn("one"),
      () => true,
      () => new Promise((resolve) => (saved = resolve)),
    );
    await vi.waitFor(() => expect(saved).toBeDefined());
  });
  expect(ids()).toEqual(["one"]);
  await act(async () => {
    saved();
    expect(await given).toBe(true);
  });
  expect(ids()).toEqual([]);
});
