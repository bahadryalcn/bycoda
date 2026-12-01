import { beforeEach, expect, it, vi } from "vitest";
import { clearComposerDraft, hasUnsentComposerDraft } from "../../sessions/model/draftCache";
import type { OptimisticTurn } from "./remoteSessionTypes";
import { dropUnsent, keepUnsent } from "./unsentMessages";

const host = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  down: false,
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: host.invoke }));
vi.mock("./localHost", () => ({
  localHostRequest: async (method: string, params: { sessionId: string; draft: unknown }) => {
    if (host.down) throw new Error("This computer's Host is unavailable.");
    if (method === "composerDrafts.set")
      host.rows.set(params.sessionId, structuredClone(params.draft));
    if (method === "composerDrafts.clear") host.rows.delete(params.sessionId);
    return { drafts: [...host.rows].map(([sessionId, draft]) => ({ sessionId, draft })) };
  },
}));

import {
  cancelUnsentTurn,
  changeUnsentMessages,
  moveUnsentMessages,
  resetUnsentMessagesForTests,
  syncUnsentMessages,
  unsentMessages,
  unsentRow,
} from "./unsentMessageStore";

const row = unsentRow("env", "chat");
const turn = (commandId: string, extra: Partial<OptimisticTurn> = {}): OptimisticTurn => ({
  commandId,
  text: `Text ${commandId}`,
  attachments: [],
  intent: "default",
  startedAt: 1,
  turnModel: { harness: "codex", id: "codex:test", name: "Test" },
  ...extra,
});
const keep = (message: OptimisticTurn, reason = "Busy", target = row) =>
  changeUnsentMessages(target, (list) => keepUnsent(list, message, reason));
const ids = (target = row) => unsentMessages(target).map((item) => item.turn.commandId);

beforeEach(() => {
  resetUnsentMessagesForTests();
  host.rows.clear();
  host.down = false;
  host.invoke.mockReset().mockResolvedValue("/files/shop.png");
});

it("brings messages back after a restart with their reason, context and files", async () => {
  await keep(
    turn("one", {
      refused: true,
      ciContext: "Shop check failed",
      attachments: [
        { id: "f", name: "shop.png", mimeType: "image/png", kind: "image", size: 3, data: "AAAA" },
        {
          id: "h",
          name: "list.txt",
          mimeType: "text/plain",
          kind: "file",
          size: 1,
          hostEnvironmentId: "env",
        },
      ],
    }),
    "The account was removed",
  );
  await keep(turn("two"));
  expect(JSON.stringify([...host.rows])).not.toContain("AAAA");
  resetUnsentMessagesForTests();
  await syncUnsentMessages(row);
  expect(ids()).toEqual(["one", "two"]);
  const [{ turn: restored, reason }] = unsentMessages(row);
  expect(reason).toBe("The account was removed");
  expect(restored).toMatchObject({ refused: true, ciContext: "Shop check failed" });
  expect(restored.attachments).toMatchObject([
    { id: "f", path: "/files/shop.png" },
    { id: "h", hostEnvironmentId: "env" },
  ]);
  expect(restored.attachments.some((file) => file.missing)).toBe(false);
});

it("keeps the mark of an AI's text after a restart, also when the saved mark is damaged", async () => {
  await keep(turn("marked", { agentText: true }));
  await keep(turn("owner"));
  const restored = async () => {
    resetUnsentMessagesForTests();
    await syncUnsentMessages(row);
    return unsentMessages(row).map((item) => item.turn.agentText);
  };
  expect(await restored()).toEqual([true, undefined]);
  const saved = structuredClone(host.rows.get(row)) as { messages: { agentText?: unknown }[] };
  saved.messages[0].agentText = "yes";
  host.rows.set(row, saved);
  expect(await restored()).toEqual([true, undefined]);
});

it("never brings back a message that another window already sent", async () => {
  await keep(turn("one"));
  const other = structuredClone(host.rows.get(row));
  await changeUnsentMessages(row, (list) => dropUnsent(list, "one"));
  // This window still shows it, but the Host's row no longer has it.
  host.rows.set(row, other);
  await syncUnsentMessages(row);
  expect(ids()).toEqual(["one"]);
  host.rows.delete(row);
  await keep(turn("two"));
  expect(ids()).toEqual(["two"]);
});

it("keeps a change that could not be saved and saves it once the Host answers", async () => {
  host.down = true;
  await expect(keep(turn("one"))).rejects.toThrow("unavailable");
  expect(ids()).toEqual(["one"]);
  host.down = false;
  await syncUnsentMessages(row);
  resetUnsentMessagesForTests();
  await syncUnsentMessages(row);
  expect(ids()).toEqual(["one"]);
});

it("moves a new chat's messages to the chat, and removes them when it is deleted", async () => {
  const tab = unsentRow("env", "tab");
  await keep(turn("one"), "Busy", tab);
  expect(hasUnsentComposerDraft("tab")).toBe(true);
  await moveUnsentMessages(tab, row);
  expect([ids(tab), ids()]).toEqual([[], ["one"]]);
  expect([...host.rows.keys()]).toEqual([row]);
  expect(hasUnsentComposerDraft("tab")).toBe(false);
  expect(hasUnsentComposerDraft("chat")).toBe(true);
  clearComposerDraft("chat");
  expect(ids()).toEqual([]);
  expect(hasUnsentComposerDraft("chat")).toBe(false);
});

it("reports a deleted message's turn as cancelled once, but not one that only moved", async () => {
  const ended = vi.fn();
  const tab = unsentRow("env", "tab");
  await keep(turn("one", { onTurnEnded: ended }), "Busy", tab);
  await moveUnsentMessages(tab, row);
  clearComposerDraft("tab");
  expect(ended).not.toHaveBeenCalled();
  clearComposerDraft("chat");
  cancelUnsentTurn("one");
  expect(ended.mock.calls).toEqual([["cancelled"]]);
});
