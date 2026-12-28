import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearComposerDraft, hasUnsentComposerDraft } from "../../sessions/model/draftCache";
import type { OptimisticTurn } from "./remoteSessionTypes";

const host = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  down: false,
  refuse: undefined as undefined | ((method: string, row: string) => boolean),
  before: undefined as undefined | ((method: string, row: string) => Promise<void> | undefined),
  calls: [] as string[],
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: host.invoke, isTauri: () => false }));
vi.mock("./localHost", () => ({
  localHostRequest: async (method: string, params: { sessionId: string; draft: unknown }) => {
    host.calls.push(method);
    await host.before?.(method, params?.sessionId);
    if (host.down) throw new Error("This computer's Host is unavailable.");
    if (host.refuse?.(method, params?.sessionId)) throw new Error("The draft is too large.");
    if (method === "composerDrafts.set")
      host.rows.set(params.sessionId, structuredClone(params.draft));
    if (method === "composerDrafts.clear") host.rows.delete(params.sessionId);
    return { drafts: [...host.rows].map(([sessionId, draft]) => ({ sessionId, draft })) };
  },
}));

import {
  cancelUnsentTurn,
  checkUnsentMessage,
  clearUnsentChat,
  clearUnsentEnvironment,
  explainUnsentMessage,
  handOverUnsentMessage,
  keepUnsentMessage,
  moveUnsentMessages,
  prepareUnsentRetry,
  refreshUnsentMessages,
  removeUnsentMessage,
  resetUnsentMessagesForTests,
  returnUnsentMessage,
  savedUnsentState,
  saveRefusedMessage,
  syncUnsentMessages,
  unlockUnsentMessage,
  unsentAttachmentIds,
  unsentMessages,
  unsentTurnEnd,
  type UnsentFate,
} from "./unsentMessageStore";

const turn = (commandId: string, extra: Partial<OptimisticTurn> = {}): OptimisticTurn => ({
  commandId,
  text: `Text ${commandId}`,
  attachments: [],
  intent: "default",
  startedAt: 1,
  turnModel: { harness: "codex", id: "codex:test", name: "Test" },
  ...extra,
});
const keep = (message: OptimisticTurn, reason = "Busy", chat = "chat") =>
  keepUnsentMessage("env", chat, message, reason);
const ids = (chat = "chat") => unsentMessages("env", chat).map((item) => item.turn.commandId);
const first = (chat = "chat") => unsentMessages("env", chat)[0];
const prepare = (id: string, fate: UnsentFate = "unused") =>
  prepareUnsentRetry("env", id, async () => fate);
/** Changes a row as another window would. */
const changeRow = (row: string, change: object) => {
  const saved = host.rows.get(row) as { message: object };
  host.rows.set(row, { ...saved, message: { ...saved.message, ...change } });
};
const restart = async () => {
  resetUnsentMessagesForTests();
  await syncUnsentMessages();
};
const image = (data: string) => ({
  id: "f",
  name: "shop.png",
  mimeType: "image/png",
  kind: "image" as const,
  size: 3,
  data,
});
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  resetUnsentMessagesForTests();
  host.rows.clear();
  host.down = false;
  host.refuse = undefined;
  host.before = undefined;
  host.calls = [];
  host.invoke.mockReset().mockResolvedValue("/files/shop.png");
});
afterEach(() => {
  resetUnsentMessagesForTests();
  vi.useRealTimers();
});

const noteCard = { id: "note", slug: "review", title: "Review", body: "Check the totals" };
const handoffCard = { from: "claude" as const, to: "codex" as const, brief: "Finish the filters" };
const secondOpinion = { from: "claude" as const, to: "codex" as const };
const inboxCard = {
  provider: "github" as const,
  kind: "issue" as const,
  identifier: "#42",
  title: "Shop filters",
  url: "https://example.test/shop/issues/42",
  source: "acme/shop",
  labels: [],
  prompt: "Work on #42",
};

it.each([{ inboxCard }, { noteCard }, { handoffCard }, { secondOpinion }])(
  "brings back a message that is only a card: %o",
  async (card) => {
    await keep(turn("one", { text: "", ...card }));
    await restart();
    expect(first().turn).toMatchObject({ text: "", ...card });
  },
);

it("brings back the reason, context and files, and needs no file outside the row", async () => {
  await keep(
    turn("one", {
      refused: true,
      ciContext: "Shop check failed",
      attachments: [
        image("AAAA"),
        {
          id: "h",
          name: "list.txt",
          mimeType: "text/plain",
          kind: "file",
          size: 1,
          hostEnvironmentId: "env",
          data: "BBBB",
        },
      ],
    }),
    "The account was removed",
  );
  expect(host.invoke).not.toHaveBeenCalled();
  expect(JSON.stringify([...host.rows])).not.toContain("BBBB");
  await restart();
  expect(first().reason).toBe("The account was removed");
  expect(first().turn).toMatchObject({ refused: true, ciContext: "Shop check failed" });
  expect(first().turn.attachments).toMatchObject([
    { id: "f", data: "AAAA" },
    { id: "h", hostEnvironmentId: "env" },
  ]);
  expect(first().turn.attachments.some((file) => file.missing)).toBe(false);
  expect(unsentAttachmentIds(["chat"])).toEqual(["f", "h"]);
});

it("writes a large file once, however often its message is saved", async () => {
  const message = turn("one", { attachments: [image("A".repeat(4_000_001))] });
  await keep(message, "First reason");
  await keep(message, "Second reason");
  expect(host.invoke).toHaveBeenCalledTimes(1);
  await restart();
  expect(first().turn.attachments).toMatchObject([{ id: "f", path: "/files/shop.png" }]);
});

it("keeps the mark of an AI's text after a restart, also when the saved mark is damaged", async () => {
  await keep(turn("marked", { agentText: true }));
  const [row, saved] = [...host.rows][0] as [string, { message: { agentText?: unknown } }];
  host.rows.set(row, { ...saved, message: { ...saved.message, agentText: "yes" } });
  await restart();
  expect(first().turn.agentText).toBe(true);
});

it("never lets a message that cannot be saved hold up another", async () => {
  await keep(turn("again"), "First reason");
  await keep(turn("again"), "");
  expect(unsentMessages("env", "chat").map((item) => item.reason)).toEqual(["First reason"]);
  await removeUnsentMessage("env", "again");
  host.refuse = (method, row) => method === "composerDrafts.set" && row.includes(":large:");
  await expect(keep(turn("large"))).rejects.toThrow("too large");
  await keep(turn("small"));
  expect(unsentMessages("env", "chat").map((item) => item.saveError)).toEqual([
    "The draft is too large.",
    undefined,
  ]);
  await expect(syncUnsentMessages()).rejects.toThrow("too large");
  await expect(refreshUnsentMessages()).resolves.toBeUndefined();
  await expect(keep(turn("x".repeat(200)))).rejects.toThrow("cannot be saved");
  expect([...host.rows.keys()]).toEqual(["unsent:small:chat"]);
});

it("keeps a damaged row, and it affects no other message", async () => {
  await keep(turn("one"));
  const good = host.rows.get("unsent:one:chat") as { message: object };
  const bad = { ...good, message: { ...good.message, authorityGeneration: -1 } };
  host.rows.set("unsent:bad:chat", bad);
  host.rows.set("unsent:relay-two:chat", { relay: { messageId: "two" } });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await restart();
  expect(ids()).toEqual(["one"]);
  expect(host.rows.get("unsent:bad:chat")).toEqual(bad);
  expect(host.rows.size).toBe(3);
});

it("never brings back a message that another window sent or deleted", async () => {
  await keep(turn("one"));
  host.rows.clear();
  await refreshUnsentMessages();
  expect(ids()).toEqual([]);
  await keep(turn("two"));
  expect([...host.rows.keys()]).toEqual(["unsent:two:chat"]);
});

it("shares one read between panes and reads again only when something waits", async () => {
  await Promise.all([syncUnsentMessages(), syncUnsentMessages()]);
  await syncUnsentMessages();
  expect(host.calls).toEqual(["composerDrafts.list"]);
});

it("saves a message by itself once the Host answers again", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  host.down = true;
  await expect(keep(turn("one"))).rejects.toThrow("unavailable");
  expect(first()).toMatchObject({ saveError: "This computer's Host is unavailable." });
  host.down = false;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(first().saveError).toBeUndefined();
  expect([...host.rows.keys()]).toEqual(["unsent:one:chat"]);
});

it("moves messages this window never loaded, and keeps the old row until the new one is saved", async () => {
  await keep(turn("one"), "Busy", "tab");
  expect(hasUnsentComposerDraft("tab")).toBe(true);
  resetUnsentMessagesForTests();
  host.refuse = (method) => method === "composerDrafts.set";
  await expect(moveUnsentMessages("env", "tab", "chat")).rejects.toThrow("too large");
  // It is shown in the chat, while the only saved copy is still the tab's.
  expect([ids("tab"), ids()]).toEqual([[], ["one"]]);
  expect([...host.rows.keys()]).toEqual(["unsent:one:tab"]);
  host.refuse = undefined;
  await syncUnsentMessages();
  expect([...host.rows.keys()]).toEqual(["unsent:one:chat"]);
  expect([hasUnsentComposerDraft("tab"), hasUnsentComposerDraft("chat")]).toEqual([false, true]);
});

it("removes every copy that a stopped move left behind", async () => {
  await keep(turn("one"));
  host.rows.set("unsent:one:tab", host.rows.get("unsent:one:chat"));
  await removeUnsentMessage("env", "one");
  expect(host.rows.size).toBe(0);
});

it("does not bring back a message whose removal failed, and removes it later", async () => {
  await keep(turn("one"));
  host.refuse = (method) => method === "composerDrafts.clear";
  await expect(removeUnsentMessage("env", "one")).rejects.toThrow();
  await refreshUnsentMessages();
  expect(ids()).toEqual([]);
  host.refuse = undefined;
  await syncUnsentMessages();
  expect(host.rows.size).toBe(0);
});

it("lets a deleted chat win over a save that is still running", async () => {
  const saving = deferred();
  host.before = (method) => (method === "composerDrafts.set" ? saving.promise : undefined);
  const kept = keep(turn("one"));
  await vi.waitFor(() => expect(host.calls).toContain("composerDrafts.set"));
  clearComposerDraft("chat");
  expect(ids()).toEqual([]);
  saving.resolve();
  await kept;
  await vi.waitFor(() => expect(host.calls).toContain("composerDrafts.clear"));
  expect(host.rows.size).toBe(0);
});

it("deletes the messages of a removed computer only", async () => {
  const ended = vi.fn();
  await keep(turn("one", { onTurnEnded: ended }));
  await keepUnsentMessage("other", "other-chat", turn("two"), "Busy");
  await clearUnsentEnvironment("env");
  expect(ended.mock.calls).toEqual([["cancelled"]]);
  expect([...host.rows.keys()]).toEqual(["unsent:two:other-chat"]);
});

it("reports a deleted message's turn as cancelled once, but not one that only moved", async () => {
  const ended = vi.fn();
  await keep(turn("one", { onTurnEnded: ended }), "Busy", "tab");
  await moveUnsentMessages("env", "tab", "chat");
  clearComposerDraft("tab");
  expect(ended).not.toHaveBeenCalled();
  clearComposerDraft("chat");
  cancelUnsentTurn("one");
  expect(ended.mock.calls).toEqual([["cancelled"]]);
});

it("forgets the callback of a message that was handed over", async () => {
  const ended = vi.fn();
  await keep(turn("one", { onTurnEnded: ended }));
  expect(unsentTurnEnd("one")).toBe(ended);
  await removeUnsentMessage("env", "one");
  await keep(turn("one"));
  expect(unsentTurnEnd("one")).toBeUndefined();
});

it("marks a message before its text goes to the composer, and removes it after a slow draft save", async () => {
  await keep(turn("one"));
  const draft = deferred();
  const putBack = vi.fn(() => {
    expect(host.rows.get("unsent:one:chat")).toMatchObject({ message: { returning: true } });
    return true;
  });
  expect(await returnUnsentMessage("env", "one", putBack, () => draft.promise)).toBe(true);
  await refreshUnsentMessages();
  expect(first()).toMatchObject({ returning: true });
  // Nothing puts it into a composer a second time.
  expect(await returnUnsentMessage("env", "one", putBack, () => draft.promise)).toBe(false);
  expect(putBack).toHaveBeenCalledTimes(1);
  draft.resolve();
  await vi.waitFor(() => expect(host.rows.size).toBe(0));
  expect(ids()).toEqual([]);
});

it("keeps a returned message marked while its draft cannot be saved, then removes it", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await keep(turn("one"));
  const saveDraft = vi.fn().mockRejectedValueOnce(new Error("Disk full")).mockResolvedValue(null);
  expect(await returnUnsentMessage("env", "one", () => true, saveDraft)).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(first()).toMatchObject({ returning: true });
  expect(host.rows.size).toBe(1);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(saveDraft).toHaveBeenCalledTimes(2);
  expect([ids(), host.rows.size]).toEqual([[], 0]);
});

it("keeps a returned message marked after a restart until the owner takes this copy", async () => {
  await keep(turn("one"));
  await returnUnsentMessage(
    "env",
    "one",
    () => true,
    () => new Promise(() => {}),
  );
  await restart();
  expect(first()).toMatchObject({ returning: true });
  await unlockUnsentMessage("one");
  await restart();
  expect(first().returning).toBeUndefined();
});

it("does not remove a message the owner took back while its draft was being saved", async () => {
  await keep(turn("one"));
  const draft = deferred();
  await returnUnsentMessage(
    "env",
    "one",
    () => true,
    () => draft.promise,
  );
  await unlockUnsentMessage("one");
  draft.resolve();
  await refreshUnsentMessages();
  expect(first()).toMatchObject({ turn: { commandId: "one" } });
  expect(first().returning).toBeUndefined();
});

const intents = ["default", "plan", "build", "orchestrate"] as const;
it.each(intents)("keeps the %s intent", async (intent) => {
  await keep(turn("one", { intent }));
  await restart();
  expect(first().turn).toMatchObject({ commandId: "one", intent });
});

it("never sends a message with an unknown intent as a normal turn", async () => {
  await keep(turn("one"));
  changeRow("unsent:one:chat", { intent: "later" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await restart();
  expect([ids(), host.rows.size]).toEqual([[], 1]);
});

it("finishes a move although another message cannot be saved", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await keep(turn("one"), "Busy", "tab");
  host.refuse = (method, row) => method === "composerDrafts.set" && row.includes(":large:");
  await expect(keep(turn("large"), "Busy", "other-chat")).rejects.toThrow("too large");
  await expect(moveUnsentMessages("env", "tab", "chat")).resolves.toBeUndefined();
  expect([...host.rows.keys()]).toEqual(["unsent:one:chat"]);
  // The move is over: a later message in the tab stays there.
  await keep(turn("two"), "Busy", "tab");
  await refreshUnsentMessages();
  expect([ids("tab"), ids()]).toEqual([["two"], ["one"]]);
});

it("clears a deleted chat only after its messages have moved out of it", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await keep(turn("one"));
  host.rows.set("unsent:relay-two:chat", { relay: {} });
  resetUnsentMessagesForTests();
  host.refuse = (method) => method === "composerDrafts.set";
  const moved = moveUnsentMessages("env", "chat", "tab");
  const cleared = clearUnsentChat("chat");
  await expect(moved).rejects.toThrow("too large");
  await expect(cleared).rejects.toThrow();
  expect(host.rows.has("unsent:one:chat")).toBe(true);
  host.refuse = undefined;
  await syncUnsentMessages();
  expect([...host.rows.keys()]).toEqual(["unsent:one:tab"]);
});

it("clears a deleted chat later when that failed, also rows this window never saw", async () => {
  await keep(turn("one"));
  await keep(turn("two"), "Busy", "other-chat");
  host.rows.set("unsent:unseen:chat", {});
  host.refuse = (method) => method === "composerDrafts.clear";
  await expect(clearUnsentChat("chat")).rejects.toThrow();
  host.refuse = undefined;
  await syncUnsentMessages();
  expect([...host.rows.keys()]).toEqual(["unsent:two:other-chat"]);
});

it("deletes a removed computer's messages later, but not one that was kept since then", async () => {
  await keep(turn("one"));
  host.refuse = (method) => method === "composerDrafts.clear";
  await expect(clearUnsentEnvironment("env")).rejects.toThrow();
  host.refuse = undefined;
  await syncUnsentMessages();
  expect(host.rows.size).toBe(0);
  host.down = true;
  await expect(clearUnsentEnvironment("env")).rejects.toThrow();
  host.down = false;
  await keep(turn("two"));
  await syncUnsentMessages();
  expect([...host.rows.keys()]).toEqual(["unsent:two:chat"]);
});

it("shows a refused message only once it is saved", async () => {
  host.refuse = (method) => method === "composerDrafts.set";
  await expect(saveRefusedMessage("env", "chat", turn("one"), "Busy")).rejects.toThrow();
  expect([ids(), await savedUnsentState("env", "one")]).toEqual([[], undefined]);
  host.refuse = undefined;
  await saveRefusedMessage("env", "chat", turn("one"), "Busy");
  await restart();
  expect(await savedUnsentState("env", "one")).toBe("refused");
  expect(first()).toMatchObject({ reason: "Busy", turn: { refused: true } });
  await keep(turn("two"));
  expect(await savedUnsentState("env", "two")).toBe("unused");
  host.refuse = (method) => method === "composerDrafts.set";
  // Only in this window, so it proves nothing.
  await expect(keep(turn("three", { refused: true }))).rejects.toThrow();
  expect(await savedUnsentState("env", "three")).toBeUndefined();
});

it("explains a failed attempt, but never brings back a message that was taken", async () => {
  await keep(turn("one"), "First reason");
  await explainUnsentMessage("env", "one", "Second reason");
  await restart();
  expect(first().reason).toBe("Second reason");
  await handOverUnsentMessage("env", "one");
  await explainUnsentMessage("env", "one", "Third reason");
  expect([ids(), host.rows.size]).toEqual([[], 0]);
});

it("checks a message without changing its id, and leaves no copy with its old id", async () => {
  await saveRefusedMessage("env", "chat", turn("one"), "Busy");
  expect(await checkUnsentMessage("env", "one", async () => "unused")).toBe("unused");
  expect(ids()).toEqual(["one"]);
  host.rows.set("unsent:one:tab", host.rows.get("unsent:one:chat"));
  const { commandId } = (await prepare("one"))!.turn;
  expect([...ids("tab"), ...ids()]).toEqual([commandId]);
  expect(host.rows.size).toBe(1);
});

it("saves a new id for a refused message and uses it again after a restart", async () => {
  await saveRefusedMessage("env", "chat", turn("one"), "Busy");
  const ready = (await prepare("one"))!;
  const { commandId } = ready.turn;
  expect(commandId).not.toBe("one");
  expect(host.rows.get("unsent:one:chat")).toMatchObject({ message: { id: commandId } });
  await restart();
  // A second window, or this one after a restart, sends it under the same id.
  expect((await prepare(commandId))!.turn.commandId).toBe(commandId);
  expect(await prepare("one")).toBeUndefined();
});

it("prepares nothing when its new id cannot be saved or a check fails", async () => {
  await saveRefusedMessage("env", "chat", turn("one"), "Busy");
  host.refuse = (method) => method === "composerDrafts.set";
  await expect(prepare("one")).rejects.toThrow("too large");
  expect(ids()).toEqual(["one"]);
  host.refuse = undefined;
  const offline = async () => Promise.reject(new Error("offline"));
  await expect(prepareUnsentRetry("env", "one", offline)).rejects.toThrow("offline");
  await expect(prepare("one", "pending")).rejects.toThrow("already being sent");
  expect(host.rows.get("unsent:one:chat")).toMatchObject({ message: { id: "one" } });
});

it("takes the id another window saved, also when this window has an unsaved change", async () => {
  await saveRefusedMessage("env", "chat", turn("one"), "Busy");
  host.refuse = (method) => method === "composerDrafts.set";
  await expect(keep(turn("one", { refused: true }), "Another reason")).rejects.toThrow();
  host.refuse = undefined;
  changeRow("unsent:one:chat", { id: "new-id", refused: undefined });
  expect(await prepare("one")).toBeUndefined();
  expect(ids()).toEqual(["new-id"]);
  expect(host.rows.get("unsent:one:chat")).toMatchObject({ message: { id: "new-id" } });
});

it("sends nothing that another window has taken, also with an unsaved change here", async () => {
  await saveRefusedMessage("env", "chat", turn("one"), "Busy");
  host.refuse = (method) => method === "composerDrafts.set";
  await expect(keep(turn("one", { refused: true }), "Another reason")).rejects.toThrow();
  host.refuse = undefined;
  host.rows.clear();
  expect(await prepare("one")).toBeUndefined();
  expect([ids(), host.rows.size]).toEqual([[], 0]);
});

it("removes a sent message and locks one whose outcome is unclear", async () => {
  await keep(turn("sent"));
  expect(await prepare("sent", "sent")).toBeUndefined();
  expect(host.rows.size).toBe(0);
  await keep(turn("unclear"));
  expect(await prepare("unclear", "unclear")).toBeUndefined();
  await restart();
  expect(first()).toMatchObject({ returning: true });
  expect(await prepare("unclear")).toBeUndefined();
  // The owner's own choice sends it under a new id, because the old one may have been used.
  await unlockUnsentMessage("unclear");
  expect((await prepare("unclear"))!.turn.commandId).not.toBe("unclear");
});

it("keeps a message in the list until every row is cleared for the outbox", async () => {
  await keep(turn("one"));
  host.rows.set("unsent:one:tab", host.rows.get("unsent:one:chat"));
  host.refuse = (method, row) => method === "composerDrafts.clear" && row === "unsent:one:tab";
  await expect(handOverUnsentMessage("env", "one")).rejects.toThrow();
  host.refuse = undefined;
  await handOverUnsentMessage("env", "one");
  expect([ids(), ids("tab"), host.rows.size]).toEqual([[], [], 0]);
  // A first send has no row. A later refusal shows the message again.
  await handOverUnsentMessage("env", "one");
  await saveRefusedMessage("env", "chat", turn("one"), "Busy");
  expect(ids()).toEqual(["one"]);
});

it("puts nothing back when the mark cannot be saved or the composer refuses", async () => {
  await keep(turn("one"));
  const putBack = vi.fn(() => false);
  host.refuse = (method) => method === "composerDrafts.set";
  await expect(returnUnsentMessage("env", "one", putBack, async () => {})).rejects.toThrow();
  expect(putBack).not.toHaveBeenCalled();
  host.refuse = undefined;
  expect(await returnUnsentMessage("env", "one", putBack, async () => {})).toBe(false);
  await restart();
  expect(first()).toMatchObject({ turn: { commandId: "one" } });
  expect(first().returning).toBeUndefined();
});
