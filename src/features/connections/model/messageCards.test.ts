import { expect, it } from "vitest";
import { newSession } from "../../sessions/model/session";
import {
  cardsCanQueue,
  cardsWaitForTurn,
  contextCapability,
  hasMessageCards,
  hostTakesCards,
  messageCardBlock,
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

it("takes cards with a message but not with a draft or a plan", () => {
  const options = { noteCard, handoffCard };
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

it("returns a copy of each card and keeps a newer one", () => {
  const session = newSession("codex", "/shop");
  const returned = withReturnedCards(session, { noteCard, handoffCard });
  expect(returned).toMatchObject({ noteCard, handoffCard });
  expect(returned.handoffCard).not.toBe(handoffCard);
  const newer = { ...handoffCard, brief: "A newer summary" };
  const kept = { ...session, handoffCard: newer };
  expect(withReturnedCards(kept, { handoffCard })).toBe(kept);
});
