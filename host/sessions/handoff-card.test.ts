import { expect, it } from "vitest";
import {
  holdHandoff,
  pendingHandoff,
  settleHandoffDelivery,
} from "../../src/features/sessions/model/handoff";
import { newSession } from "../../src/features/sessions/model/session";
import { withHandoffCard } from "./handoff-card";

const card = { from: "claude" as const, to: "codex" as const, brief: "Finish the shop filters." };

it("adds a summary only once when its first message never reached the provider", () => {
  const first = withHandoffCard(newSession("codex", "/shop"), card);
  const { session } = settleHandoffDelivery(holdHandoff(first, "run"), "run");
  expect(withHandoffCard(session, card)).toBe(session);
  expect(pendingHandoff(session)?.text).toBe(card.brief);
});

it("keeps a summary that still waits when another one is sent", () => {
  const first = withHandoffCard(newSession("codex", "/shop"), card);
  const both = withHandoffCard(first, { ...card, brief: "Check the prices." });
  expect(pendingHandoff(both)?.text).toBe(`Check the prices.\n\n${card.brief}`);
  expect(both.blocks.filter((block) => block.handoff?.pending)).toHaveLength(1);
});
