import { expect, it } from "vitest";
import { serializeBtwBlock } from "./btw";
import { buildConversationReplay } from "./conversationRewind";
import { buildDeterministicHandoff } from "./handoff";
import { buildBudgetedHandoff, handoffHistory } from "./handoffBudget";
import { turnUserRequest } from "./secondOpinion";
import { newSession, type Block } from "./session";
import { subagentMessageAuthor, subagentRelayPrompt } from "./subagentRelay";
import { earlierContextText, lastTurnHasSubagentMessage } from "./subagentRelayText";
import { RESUME_PROMPT } from "./userPromptText";

const agent: Block = {
  id: "agent-row",
  role: "tool",
  text: "Review",
  tool: { callId: "spawn", kind: "agent", status: "completed" },
  agentRun: {
    name: "Reviewer",
    steps: [],
    address: { harness: "codex", providerSessionId: "thread-1", id: "secret-child-id" },
  },
};
const author = subagentMessageAuthor(agent)!;
const relay: Block = {
  id: "relay",
  role: "user",
  text: subagentRelayPrompt(author, "Check the <shop>"),
  author,
};
const owner: Block = { id: "owner", role: "user", text: "Build the shop" };
const answer: Block = { id: "answer", role: "assistant", text: "Done" };
const session = { ...newSession("codex", "/shop"), blocks: [owner, answer, relay] };

it.each([
  ["a rewind or branch replay", () => buildConversationReplay(session.blocks)],
  ["a handoff recap", () => buildDeterministicHandoff(session)],
  ["a saved handoff history", () => JSON.stringify(handoffHistory(session))],
  ["a handoff with a budget", () => buildBudgetedHandoff(session).text],
  ["a second opinion", () => turnUserRequest([relay])],
  ["a side question", () => serializeBtwBlock(relay)],
])("gives %s only a record of a subagent message", (_name, build) => {
  const text = build();
  expect(text).toContain("Earlier provider session");
  expect(text).toContain("Reviewer");
  expect(text).toContain("Check the <shop>");
  for (const hidden of ["secret-child-id", "Pass the user's message", "followup_task", "JSON"])
    expect(text).not.toContain(hidden);
});

it("leaves out a request it cannot read, and changes no other message", () => {
  const damaged = earlierContextText({ ...relay, text: relay.text.slice(0, -1) });
  expect(damaged).toContain("Reviewer");
  expect(damaged).not.toContain("secret-child-id");
  expect(damaged).not.toContain("shop");
  expect(earlierContextText({ text: relay.text })).toBe(relay.text);
  expect(earlierContextText(owner)).toBe(owner.text);
});

it("finds a subagent message at the start of the last turn, in a steer and before a resume", () => {
  const steer: Block = { ...relay, continuationOf: "owner" };
  const resume: Block = { id: "resume", role: "user", text: RESUME_PROMPT };
  expect(lastTurnHasSubagentMessage([owner, answer, relay, answer])).toBe(true);
  expect(lastTurnHasSubagentMessage([owner, answer, steer, answer])).toBe(true);
  expect(lastTurnHasSubagentMessage([relay, answer, resume, answer])).toBe(true);
  expect(lastTurnHasSubagentMessage([relay, answer, owner, answer])).toBe(false);
  expect(lastTurnHasSubagentMessage([resume])).toBe(false);
  expect(lastTurnHasSubagentMessage([])).toBe(false);
});
