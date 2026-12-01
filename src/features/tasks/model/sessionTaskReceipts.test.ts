// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanReceipts,
  forgetDeletedSessionTasks,
  readReceipt,
  RECEIPT_LIFETIME_MS,
  receiptKey,
  saveReceipt,
  watchChatDeletion,
} from "./sessionTaskReceipts";

const NOW = 2_000_000_000_000;
const sent = { id: "request-a", environmentId: "env", target: '["machine","env","shop"]' };

beforeEach(() => window.localStorage.clear());
afterEach(() => vi.restoreAllMocks());

it("keeps no message text and tells chats and requests apart", async () => {
  const key = await receiptKey("chat", "Fix the secret label");
  saveReceipt(key, sent, NOW);
  expect(key + window.localStorage.getItem(key)).not.toContain("secret");
  expect(readReceipt(key, NOW)).toEqual({ kind: "sent", receipt: { at: NOW, ...sent } });
  expect(await receiptKey("chat", "Fix the secret label")).toBe(key);
  expect(await receiptKey("chat", "Other")).not.toBe(key);
  expect(await receiptKey("other", "Fix the secret label")).not.toBe(key);
});

it("stops using an id after 24 hours, also when the clock goes back later", async () => {
  const key = await receiptKey("chat", "Fix it");
  saveReceipt(key, sent, NOW);
  expect(readReceipt(key, NOW + RECEIPT_LIFETIME_MS - 1)?.kind).toBe("sent");
  expect(readReceipt(key, NOW + RECEIPT_LIFETIME_MS)).toEqual({ kind: "unknown" });

  cleanReceipts(NOW + RECEIPT_LIFETIME_MS);
  expect(window.localStorage.getItem(key)).not.toContain("request-a");
  expect(readReceipt(key, NOW)).toEqual({ kind: "unknown" });
});

it.each(["{", "null", "[]", "{}", JSON.stringify({ at: NOW, id: "request-a" })])(
  "keeps the damaged record %j as a question",
  async (raw) => {
    const key = await receiptKey("chat", "Fix it");
    window.localStorage.setItem(key, raw);
    expect(readReceipt(key, NOW)).toEqual({ kind: "unknown" });
    cleanReceipts(NOW);
    expect(readReceipt(key, NOW)).toEqual({ kind: "unknown" });
  },
);

it("cleans up only its own entries that no request can match", async () => {
  const key = await receiptKey("chat", "Fix it");
  saveReceipt(key, sent, NOW);
  const prefix = key.slice(0, key.indexOf("chat"));
  window.localStorage.setItem(`${prefix}["chat","Fix it"]`, "{}");
  window.localStorage.setItem("other.setting", "kept");
  cleanReceipts(NOW);
  expect(window.localStorage.length).toBe(2);
  expect(readReceipt(key, NOW)?.kind).toBe("sent");
  expect(window.localStorage.getItem("other.setting")).toBe("kept");
});

it("deletes a chat's records, but not those of another chat or Host", async () => {
  const key = await receiptKey("chat", "Fix it");
  const damaged = await receiptKey("chat", "Damaged");
  const other = await receiptKey("chat:2", "Fix it");
  const moved = await receiptKey("chat", "Moved");
  const movedExpired = await receiptKey("chat", "Moved and expired");
  const now = Date.now();
  saveReceipt(key, sent, now);
  saveReceipt(other, sent, now);
  saveReceipt(moved, { ...sent, environmentId: "new-env" }, now);
  saveReceipt(movedExpired, { ...sent, environmentId: "new-env" }, 1);
  window.localStorage.setItem(damaged, "{");
  cleanReceipts(now);

  forgetDeletedSessionTasks("env", "sessions.archive", { sessionId: "chat" });
  forgetDeletedSessionTasks(undefined, "sessions.delete", { sessionId: "chat" });
  expect(readReceipt(key)).toBeDefined();

  forgetDeletedSessionTasks("env", "sessions.delete", { sessionId: "chat" });
  expect(readReceipt(key)).toBeUndefined();
  expect(readReceipt(damaged)).toBeUndefined();
  expect(readReceipt(other)?.kind).toBe("sent");
  expect(readReceipt(moved)?.kind).toBe("sent");
  expect(readReceipt(movedExpired)?.kind).toBe("unknown");
});

it("removes what a running attempt saved after its chat was deleted", async () => {
  const key = await receiptKey("busy", "Fix it");
  const ended = watchChatDeletion("busy");
  forgetDeletedSessionTasks("env", "sessions.delete", { sessionId: "busy" });
  saveReceipt(key, sent);
  ended();
  expect(readReceipt(key)).toBeUndefined();

  // An attempt that starts after the deletion keeps its record.
  const later = watchChatDeletion("busy");
  saveReceipt(key, sent);
  later();
  expect(readReceipt(key)?.kind).toBe("sent");
});
