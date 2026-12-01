import { expect, it } from "vitest";
import type { BoardEpic } from "../model/epicClient";
import { epicIsOpen, sessionEpics } from "./SessionEpics";

const epic = (id: string, status: string, createdAt: number, origin: unknown) =>
  ({ id, status, createdAt, origin }) as BoardEpic;
const own = { kind: "session", sessionId: "chat", messageId: "m1" };

it("shows every open epic this conversation's messages started, newest first", () => {
  const rows = [
    epic("old", "done", 1, own),
    epic("plan", "awaiting-approval", 2, own),
    epic("run", "running", 3, own),
    epic("other-chat", "running", 4, { ...own, sessionId: "other" }),
    epic("board", "running", 5, { kind: "board" }),
    epic("no-message", "running", 6, { kind: "session", sessionId: "chat" }),
    epic("no-origin", "running", 7, undefined),
  ];
  expect(sessionEpics(rows, "chat").map((row) => row.id)).toEqual(["run", "plan"]);
});

it("keeps a cancelled epic open while any of its tasks did not stop", () => {
  const stuck = { ...epic("stuck", "cancelled", 1, own), unstoppedTaskIds: ["task"] };
  const rows = [stuck, epic("newer", "done", 2, own)];
  expect(sessionEpics(rows, "chat").map((row) => row.id)).toEqual(["stuck"]);
  expect(epicIsOpen(stuck)).toBe(true);
  expect(epicIsOpen({ ...stuck, unstoppedTaskIds: [] })).toBe(false);
});

it("keeps the newest result when nothing is open", () => {
  const rows = [epic("first", "done", 1, own), epic("second", "cancelled", 2, own)];
  expect(sessionEpics(rows, "chat").map((row) => row.id)).toEqual(["second"]);
  expect(sessionEpics([], "chat")).toEqual([]);
});
