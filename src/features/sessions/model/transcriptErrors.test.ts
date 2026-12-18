import { expect, it } from "vitest";
import type { Block } from "./session";
import { collapseTranscriptErrors } from "./transcriptErrors";

const user: Block = { id: "user", role: "user", text: "Continue" };
const limit = "You've hit your weekly limit · resets 8am (Europe/Istanbul)";
const error = (id: string, text = limit): Block => ({ id, role: "system", notice: "error", text });

it("shows one equivalent failure per user attempt without changing stored blocks", () => {
  const message = "Could not save conversation";
  const blocks = [
    user,
    error("one", message),
    error("two", `${message} (HTTP 500)`),
    error("three", message),
  ];
  expect(collapseTranscriptErrors(blocks)).toEqual([user, blocks[1]]);
  expect(blocks).toHaveLength(4);
  expect(blocks[2].text).toBe(`${message} (HTTP 500)`);
});

it("keeps separate failures and repeated failures in separate attempts", () => {
  const blocks = [
    user,
    error("one"),
    error("different", "Could not save conversation"),
    { ...user, id: "retry" },
    error("retry-error"),
  ];
  expect(collapseTranscriptErrors(blocks)).toBe(blocks);
});

it("keeps the latest weekly-limit notice when another attempt hits the same reset", () => {
  const first = error("one");
  const retry = { ...user, id: "retry" };
  const reply: Block = { id: "reply", role: "assistant", text: "Checked the changes." };
  const latest = error("latest", `${limit} (HTTP 429)`);
  const blocks = [user, first, retry, error("duplicate"), reply, latest];
  expect(collapseTranscriptErrors(blocks)).toEqual([user, retry, reply, latest]);
  expect(blocks).toHaveLength(6);
});

it("keeps weekly-limit notices from distinct providers even with the same reset text", () => {
  const blocks: Block[] = [
    { ...user, turnModel: { harness: "claude", id: "opus", name: "Opus" } },
    error("one"),
    { ...user, id: "retry", turnModel: { harness: "codex", id: "gpt", name: "GPT" } },
    error("two"),
  ];
  expect(collapseTranscriptErrors(blocks)).toBe(blocks);
});

it("does not hide assistant output or different reset windows", () => {
  const blocks: Block[] = [
    user,
    error("one"),
    { id: "answer", role: "assistant", text: limit },
    error("later", limit.replace("8am", "9am")),
  ];
  expect(collapseTranscriptErrors(blocks)).toBe(blocks);
});

it("keeps a new failure after a handoff without a new user prompt", () => {
  const blocks: Block[] = [
    user,
    error("one"),
    { id: "handoff", role: "handoff", text: "Handoff" },
    error("two"),
  ];
  expect(collapseTranscriptErrors(blocks)).toBe(blocks);
});

it("hides an assistant or system warning block that echoes the immediately following error notice", () => {
  const quota =
    "Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 100h31m37s.";
  const echo: Block = { id: "echo", role: "assistant", text: `⚠️ ${quota}` };
  const notice = error("err", quota);
  const blocks: Block[] = [user, echo, notice];
  expect(collapseTranscriptErrors(blocks)).toEqual([user, notice]);
  expect(blocks).toHaveLength(3);
});

it("hides a trailing system or prefixed warning block that echoes the preceding error notice", () => {
  const message = "Usage limit reached. Try again later.";
  const notice = error("err", message);
  const trailingSystem: Block = { id: "sys", role: "system", notice: "info", text: message };
  expect(collapseTranscriptErrors([user, notice, trailingSystem])).toEqual([user, notice]);

  const trailingWarning: Block = { id: "warn", role: "assistant", text: `⚠️ ${message}` };
  expect(collapseTranscriptErrors([user, notice, trailingWarning])).toEqual([user, notice]);
});
