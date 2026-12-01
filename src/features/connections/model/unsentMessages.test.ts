import { expect, it } from "vitest";
import type { OptimisticTurn } from "./remoteSessionTypes";
import type { HostCommand } from "./protocol";
import {
  commandMessageId,
  dropUnsent,
  isPlainMessage,
  keepUnsent,
  refusedCommandTurn,
  unsentBlock,
  type UnsentMessage,
} from "./unsentMessages";

const turn = (commandId: string, text = commandId): OptimisticTurn => ({
  commandId,
  text,
  attachments: [],
  intent: "default",
  startedAt: 1,
  turnModel: { harness: "codex", model: "codex:test" } as OptimisticTurn["turnModel"],
  refused: true,
});

it("keeps every refused message of a burst with its own reason", () => {
  let list: UnsentMessage[] = [];
  list = keepUnsent(list, turn("one"), "The turn was stopped");
  list = keepUnsent(list, turn("two"), "This session is busy");
  list = keepUnsent(list, turn("three"), "The queue is full");
  expect(list.map((item) => [item.turn.text, item.reason])).toEqual([
    ["one", "The turn was stopped"],
    ["two", "This session is busy"],
    ["three", "The queue is full"],
  ]);
});

it("updates a message that fails again in its place and drops only the one that was sent", () => {
  let list = keepUnsent([], turn("one"), "first reason");
  list = keepUnsent(list, turn("two"), "other");
  list = keepUnsent(list, turn("one"), "second reason");
  expect(list.map((item) => [item.turn.commandId, item.reason])).toEqual([
    ["one", "second reason"],
    ["two", "other"],
  ]);
  expect(dropUnsent(list, "one").map((item) => item.turn.commandId)).toEqual(["two"]);
  expect(dropUnsent(list, "missing")).toEqual(list);
  expect(keepUnsent(list, turn("one"), "")[0].reason).toBe("second reason");
});

it("rebuilds a refused message from its saved request, under the message's own id", () => {
  const model = turn("one").turnModel;
  const send: HostCommand = {
    type: "send",
    commandId: "message",
    sessionId: "",
    text: "Check the shop totals",
    ciContext: "Shop check failed",
    attachments: [{ id: "f", name: "shop.txt", mimeType: "text/plain", kind: "file", size: 1 }],
  };
  const create: HostCommand = {
    type: "create",
    commandId: "create",
    projectId: "shop",
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  };
  expect(commandMessageId(create, send)).toBe("message");
  expect(commandMessageId(create)).toBe("create");
  expect(refusedCommandTurn(create, send, "env", model)).toMatchObject({
    commandId: "message",
    text: "Check the shop totals",
    ciContext: "Shop check failed",
    attachments: [{ id: "f", hostEnvironmentId: "env" }],
    refused: true,
  });
  expect(refusedCommandTurn(create, undefined, "env", model)).toBeUndefined();
  // An AI's text stays marked, also as a draft and as a new chat's first message.
  const marked = { commandId: "marked", text: "Check the shop", agentText: true } as const;
  for (const type of ["send", "draft"] as const) {
    const command = { ...marked, type, sessionId: "chat" };
    expect(refusedCommandTurn(command, undefined, "env", model)?.agentText).toBe(true);
    const first = { ...create, firstTurn: { ...marked, type } } as HostCommand;
    expect(refusedCommandTurn(first, undefined, "env", model)?.agentText).toBe(true);
  }
  expect(refusedCommandTurn(send, undefined, "env", model)).not.toHaveProperty("agentText");
  // A queued row still has its text.
  const queued = { id: "row", clientId: "desktop", revision: 1 };
  expect(refusedCommandTurn({ ...send, queued }, undefined, "env", model)).toBeUndefined();
});

it("gives only plain text back to a composer", () => {
  expect(isPlainMessage(turn("one"))).toBe(true);
  expect(isPlainMessage(turn(`request-${"a".repeat(64)}`))).toBe(false);
  const more: Partial<OptimisticTurn>[] = [
    { text: "" },
    { agentText: true },
    { intent: "plan" },
    { ciContext: "Shop check failed" },
    { draft: true },
    { draftBlockId: "draft" },
    { planBlockId: "plan" },
    { onTurnEnded: () => {} },
    { attachments: [{ id: "f", name: "a", mimeType: "text/plain", kind: "file", size: 1 }] },
  ];
  for (const extra of more) expect(isPlainMessage({ ...turn("one"), ...extra })).toBe(false);
});

it("shows the whole text of an unsent message under its own id", () => {
  expect(unsentBlock({ ...turn("one"), agentText: true })).toMatchObject({ agentText: true });
  expect(unsentBlock(turn("one", "Check the shop totals"))).toMatchObject({
    id: "one",
    role: "user",
    text: "Check the shop totals",
    attachments: [],
  });
});
