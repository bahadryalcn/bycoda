import { expect, it } from "vitest";
import { newSession } from "../../sessions/model/session";
import {
  canReturnCards,
  cardsCanQueue,
  cardsWaitForTurn,
  contextCapability,
  hasMessageCards,
  hostTakesCards,
  messageCardBlock,
  restoreMessageCards,
  submittedCards,
  withReturnedCards,
} from "./messageCards";

const noteCard = { id: "note-a", slug: "review", title: "Review", body: "Check the totals" };
const handoffCard = {
  from: "claude" as const,
  to: "codex" as const,
  brief: "Finish the shop filters",
  request: "Shop filters",
};

const inboxCard = {
  provider: "github" as const,
  kind: "issue" as const,
  identifier: "#42",
  title: "Shop filters",
  url: "https://example.test/shop/issues/42",
  source: "acme/shop",
  labels: [],
  prompt: "Work on this GitHub issue:\n\n#42 Shop filters",
};

it("sends an inbox item as its own card and keeps it whole in the message", () => {
  expect(submittedCards({ inboxCard }, { asDraft: false })).toEqual({ inboxCard });
  expect(submittedCards({ inboxCard: undefined }, { asDraft: false })).toEqual({});
  expect(hasMessageCards({ inboxCard })).toBe(true);
  expect(messageCardBlock({ inboxCard })).toEqual({ inboxCard });
  expect(cardsCanQueue({ inboxCard })).toBe(true);
  expect(cardsWaitForTurn({ inboxCard, noteCard })).toMatch(/inbox item/);
  // A Host without this would drop the item.
  expect(hostTakesCards({ capabilities: ["sessions.noteContext.v1"] }, { inboxCard })).toBe(false);
  expect(hostTakesCards({ capabilities: ["sessions.inboxCard.v1"] }, { inboxCard })).toBe(true);
});

it("takes cards with a message but not with a draft or a plan", () => {
  const secondOpinion = { from: "claude", to: "codex" };
  const saved = { text: "Check the totals", inboxCard, noteCard, handoffCard, secondOpinion };
  expect(restoreMessageCards(saved)).toEqual({ inboxCard, noteCard, handoffCard, secondOpinion });
  expect(restoreMessageCards({ text: "Check the totals" })).toEqual({});
  for (const name of ["inboxCard", "noteCard", "handoffCard", "secondOpinion"]) {
    expect(() => restoreMessageCards({ [name]: null })).toThrow(name);
    expect(() => restoreMessageCards({ [name]: { title: 1 } })).toThrow(name);
  }
  const options = { inboxCard, noteCard, handoffCard };
  expect(submittedCards(options, { asDraft: false })).toEqual(options);
  expect(submittedCards({ handoffCard: undefined }, { asDraft: false })).toEqual({});
  expect(submittedCards(options, { asDraft: true })).toEqual({});
  expect(submittedCards(options, { asDraft: false, planBlockId: "plan" })).toEqual({});
  expect(submittedCards({ ...options, draftBlockId: "draft" }, { asDraft: false })).toEqual({});
  expect(hasMessageCards({ noteCard: undefined })).toBe(false);
});

it("needs the Host's capability for each card", () => {
  const notesOnly = { capabilities: ["sessions.noteContext.v1"] };
  expect(hostTakesCards(undefined, {})).toBe(true);
  expect(hostTakesCards(undefined, { handoffCard })).toBe(false);
  expect(hostTakesCards(notesOnly, { noteCard })).toBe(true);
  expect(hostTakesCards(notesOnly, { noteCard, handoffCard })).toBe(false);
  expect(
    hostTakesCards(
      { capabilities: [...notesOnly.capabilities, "sessions.handoffCard.v1"] },
      {
        noteCard,
        handoffCard,
      },
    ),
  ).toBe(true);
});

it("shows the handoff without its summary and names why it waits", () => {
  expect(messageCardBlock({ handoffCard })).toEqual({
    secondOpinion: { from: "claude", to: "codex", kind: "handoff", request: "Shop filters" },
  });
  expect(cardsWaitForTurn({ handoffCard })).toMatch(/handoff/);
  expect(cardsWaitForTurn({ noteCard })).toMatch(/note/);
  expect(cardsWaitForTurn({})).toBeUndefined();
});

it("marks a second opinion, keeps its link out of the block and never queues it", () => {
  const meta = { from: "claude" as const, to: "codex" as const, files: 2 };
  const secondOpinion = {
    ...meta,
    source: { sessionId: "host-chat", blockId: "reply", title: "Shop search" },
    model: "codex:chosen",
  };
  expect(submittedCards({ secondOpinion }, { asDraft: false })).toEqual({ secondOpinion });
  expect(messageCardBlock({ secondOpinion })).toEqual({ secondOpinion: meta });
  expect(cardsCanQueue({ secondOpinion })).toBe(false);
  expect(cardsCanQueue({ noteCard, handoffCard })).toBe(true);
  // A Host without this would read the quoted reply as the owner's words.
  expect(hostTakesCards({ capabilities: ["sessions.contextual"] }, { secondOpinion })).toBe(false);
  expect(
    hostTakesCards({ capabilities: [contextCapability("secondOpinion")] }, { secondOpinion }),
  ).toBe(true);
  expect(contextCapability("handoff")).toBe("sessions.handoffCard.v1");
});

it("returns a card only to a free slot", () => {
  const session = newSession("codex", "/shop");
  expect(canReturnCards(session, { inboxCard, noteCard, handoffCard })).toBe(true);
  expect(canReturnCards({ noteCard }, { inboxCard, noteCard, handoffCard })).toBe(true);
  for (const card of [{ inboxCard }, { noteCard }, { handoffCard }])
    expect(canReturnCards(structuredClone(card), card)).toBe(false);
});

it("returns a copy of each card and keeps a newer one", () => {
  const session = newSession("codex", "/shop");
  const returned = withReturnedCards(session, { inboxCard, noteCard, handoffCard });
  expect(returned).toMatchObject({ inboxCard, noteCard, handoffCard });
  expect(returned.inboxCard).not.toBe(inboxCard);
  expect(returned.handoffCard).not.toBe(handoffCard);
  const newerItem = { ...session, inboxCard: { ...inboxCard, identifier: "#43" } };
  expect(withReturnedCards(newerItem, { inboxCard })).toBe(newerItem);
  const newer = { ...handoffCard, brief: "A newer summary" };
  const kept = { ...session, handoffCard: newer };
  expect(withReturnedCards(kept, { handoffCard })).toBe(kept);
});
