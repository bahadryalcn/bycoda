import { expect, it } from "vitest";
import { isHiddenDiscussion, isHiddenDiscussionRow } from "./discussionVisibility";
import { newSession } from "./session";

const inboxAsk = {
  key: "github:example.com:/shop/app/issues/1",
  title: "Filters reset",
  url: "https://example.com/shop/app/issues/1",
  provider: "github" as const,
};

it("hides a discussion's row only while nothing runs or waits", () => {
  const row = { inboxAsk: inboxAsk.key, status: "idle" };
  expect(isHiddenDiscussionRow(row)).toBe(true);
  expect(isHiddenDiscussionRow({ ...row, wakeSources: [] })).toBe(true);
  expect(isHiddenDiscussionRow({ ...row, status: "running" })).toBe(false);
  expect(isHiddenDiscussionRow({ ...row, needsInput: true })).toBe(false);
  expect(isHiddenDiscussionRow({ ...row, waiting: { kind: "background" } })).toBe(false);
  expect(isHiddenDiscussionRow({ ...row, wakeSources: [{}] })).toBe(false);
  expect(isHiddenDiscussionRow({ status: "idle" })).toBe(false);
});

it("hides a loaded discussion only while it neither works nor asks", () => {
  const chat = newSession("codex", "/shop");
  const discussion = { ...chat, inboxAsk };
  expect(isHiddenDiscussion(chat)).toBe(false);
  expect(isHiddenDiscussion(discussion)).toBe(true);
  expect(isHiddenDiscussion({ ...discussion, busy: true })).toBe(false);
  expect(isHiddenDiscussion({ ...discussion, continuingElsewhere: true })).toBe(false);
  expect(
    isHiddenDiscussion({
      ...discussion,
      pendingQuestion: { requestId: 1, title: "Which filter?", questions: [] },
    }),
  ).toBe(false);
});
