import { expect, it } from "vitest";
import type { InboxComposerCard } from "../../inbox/public/inboxCard";
import { buildConversationReplay } from "./conversationRewind";
import { buildDeterministicHandoff } from "./handoff";
import { canSteerQueuedHeadIntoBackground } from "./messageQueue";
import { promptLabel } from "./promptOutline";
import { persistableQueue, restoreQueuedMessages } from "./queuePersistence";
import { isQueuedEditEmpty } from "./queuedMessageEdit";
import { turnUserRequest } from "./secondOpinion";
import { inboxCardOf, quotedMessageText } from "./sentInboxCard";
import { newSession, type Block } from "./session";

const inboxCard: InboxComposerCard = {
  provider: "github",
  kind: "issue",
  identifier: "#42",
  title: "Shop filters",
  url: "https://example.test/shop/issues/42",
  source: "acme/shop",
  labels: [],
  prompt: "Work on this GitHub issue: filters reset on reload",
};
const block = { id: "u", role: "user" as const, text: "Start here", inboxCard } as Block;
const row = { id: "q", text: "", attachments: [], inboxCard };

it("quotes the item with its message and leaves other messages as they are", () => {
  expect(quotedMessageText(block)).toBe(`${inboxCard.prompt}\n\nStart here`);
  expect(quotedMessageText({ text: " typed " })).toBe(" typed ");
});

it("gives a replay, a handoff and a second opinion the item once", () => {
  const session = { ...newSession("codex", "/shop"), blocks: [block] };
  for (const text of [
    buildConversationReplay([block]),
    buildDeterministicHandoff(session),
    turnUserRequest([block]),
  ]) {
    expect(text.split("filters reset on reload")).toHaveLength(2);
    expect(text).toContain("Start here");
  }
});

it("names a message without text after its item", () => {
  expect(promptLabel({ ...block, text: "" })).toBe("#42 Shop filters");
  expect(promptLabel(block)).toBe("Start here");
});

it("keeps a queued item when it is saved or edited, and never steers it", () => {
  const restored = restoreQueuedMessages(JSON.parse(JSON.stringify(persistableQueue([row]))));
  expect(restored).toHaveLength(1);
  expect(inboxCardOf(restored![0]!)).toEqual(inboxCard);
  expect(isQueuedEditEmpty(row, { text: "", attachments: [] })).toBe(false);
  const session = {
    ...newSession("codex", "/shop"),
    busy: true,
    backgroundTasks: ["npm run dev"],
    backgroundAgents: 0,
    queuedMessages: [{ ...row, text: "Start here" }],
  };
  expect(canSteerQueuedHeadIntoBackground(session)).toBe(false);
});
